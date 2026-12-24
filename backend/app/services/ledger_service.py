from dataclasses import dataclass
from uuid import UUID

from fastapi import HTTPException, status
from sqlalchemy import case, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.entities import JournalEntry, LedgerAccount, LedgerLine
from app.models.enums import (
    AccountType,
    JournalReferenceType,
    LedgerDirection,
    MerchantMode,
)

DEFAULT_PLATFORM_FEE_BPS = 200  # 2.00% processing fee


@dataclass(frozen=True)
class PostingLine:
    account_id: UUID
    direction: LedgerDirection
    amount_minor: int


@dataclass(frozen=True)
class AccountBalanceSnapshot:
    account: LedgerAccount
    total_debits_minor: int
    total_credits_minor: int
    balance_minor: int


@dataclass(frozen=True)
class TrialBalanceSnapshot:
    currency: str
    total_debits_minor: int
    total_credits_minor: int
    net_difference_minor: int
    is_balanced: bool
    journal_entry_count: int
    ledger_line_count: int


def calculate_platform_fee_minor(amount_minor: int, fee_bps: int = DEFAULT_PLATFORM_FEE_BPS) -> int:
    """Compute exact integer-paise processing fee while ensuring merchant net >= 1 paisa."""
    if amount_minor <= 1 or fee_bps <= 0:
        return 0
    fee = (amount_minor * fee_bps) // 10_000
    return min(fee, amount_minor - 1)


def compute_normal_balance(
    account_type: AccountType,
    total_debits_minor: int,
    total_credits_minor: int,
) -> int:
    """Apply standard double-entry normal balance polarity."""
    if account_type in (AccountType.ASSET, AccountType.EXPENSE):
        return total_debits_minor - total_credits_minor
    return total_credits_minor - total_debits_minor


async def get_account_by_code(
    db: AsyncSession,
    *,
    code: str,
    currency: str = "INR",
) -> LedgerAccount:
    res = await db.execute(
        select(LedgerAccount).where(
            LedgerAccount.code == code,
            LedgerAccount.currency == currency,
            LedgerAccount.is_active.is_(True),
        )
    )
    account = res.scalar_one_or_none()
    if account is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Active ledger account '{code}' ({currency}) not found for merchant",
        )
    return account


async def get_accounts_by_codes(
    db: AsyncSession,
    *,
    codes: list[str],
    currency: str = "INR",
) -> dict[str, LedgerAccount]:
    unique_codes = list(dict.fromkeys(codes))
    res = await db.execute(
        select(LedgerAccount).where(
            LedgerAccount.code.in_(unique_codes),
            LedgerAccount.currency == currency,
            LedgerAccount.is_active.is_(True),
        )
    )
    found = {a.code: a for a in res.scalars().all()}
    missing = [c for c in unique_codes if c not in found]
    if missing:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Ledger account(s) not found for currency {currency}: {', '.join(missing)}",
        )
    return found


async def post_journal_entry(
    db: AsyncSession,
    *,
    merchant_id: UUID,
    reference_type: JournalReferenceType,
    reference_id: str,
    description: str,
    idempotency_key: str,
    lines: list[PostingLine],
    currency: str = "INR",
    mode: MerchantMode = MerchantMode.TEST,
) -> JournalEntry:
    """Append an immutable, balanced double-entry journal entry with deterministic row locking."""
    if len(lines) < 2:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="A double-entry journal entry requires at least 2 ledger lines",
        )

    debit_sum = 0
    credit_sum = 0
    for line in lines:
        if line.amount_minor <= 0:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Every ledger line amount_minor must be a positive integer",
            )
        if line.direction == LedgerDirection.DEBIT:
            debit_sum += line.amount_minor
        else:
            credit_sum += line.amount_minor

    if debit_sum != credit_sum:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=(
                f"Unbalanced journal entry: total debits ({debit_sum}) "
                f"!= total credits ({credit_sum})"
            ),
        )

    # Return existing entry if this exact ledger idempotency key already posted
    existing_res = await db.execute(
        select(JournalEntry).where(
            JournalEntry.merchant_id == merchant_id,
            JournalEntry.idempotency_key == idempotency_key,
        )
    )
    existing = existing_res.scalar_one_or_none()
    if existing is not None:
        return existing

    # Deterministic ascending row-level lock across all touched accounts prevents deadlocks
    sorted_account_ids = sorted({line.account_id for line in lines}, key=str)
    locked_res = await db.execute(
        select(LedgerAccount)
        .where(LedgerAccount.id.in_(sorted_account_ids))
        .order_by(LedgerAccount.id.asc())
        .with_for_update()
    )
    locked_accounts = {acc.id: acc for acc in locked_res.scalars().all()}

    if len(locked_accounts) != len(sorted_account_ids):
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="One or more target ledger accounts do not exist in this merchant workspace",
        )

    for acc in locked_accounts.values():
        if not acc.is_active:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"Ledger account '{acc.code}' is inactive",
            )
        if acc.currency != currency:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=(
                    f"Currency mismatch on account '{acc.code}': "
                    f"expected {currency}, got {acc.currency}"
                ),
            )

    journal_entry = JournalEntry(
        merchant_id=merchant_id,
        reference_type=reference_type,
        reference_id=reference_id,
        description=description,
        idempotency_key=idempotency_key,
        currency=currency,
        mode=mode,
    )
    db.add(journal_entry)
    await db.flush()

    db.add_all(
        [
            LedgerLine(
                merchant_id=merchant_id,
                journal_entry_id=journal_entry.id,
                account_id=line.account_id,
                direction=line.direction,
                amount_minor=line.amount_minor,
                currency=currency,
            )
            for line in lines
        ]
    )
    await db.flush()
    return journal_entry


async def list_account_balances(
    db: AsyncSession,
    *,
    currency: str | None = None,
) -> list[AccountBalanceSnapshot]:
    """Compute exact live balances for all RLS-visible merchant ledger accounts."""
    debit_expr = func.coalesce(
        func.sum(
            case(
                (LedgerLine.direction == LedgerDirection.DEBIT, LedgerLine.amount_minor),
                else_=0,
            )
        ),
        0,
    )
    credit_expr = func.coalesce(
        func.sum(
            case(
                (LedgerLine.direction == LedgerDirection.CREDIT, LedgerLine.amount_minor),
                else_=0,
            )
        ),
        0,
    )

    stmt = (
        select(
            LedgerAccount,
            debit_expr.label("total_debits_minor"),
            credit_expr.label("total_credits_minor"),
        )
        .outerjoin(LedgerLine, LedgerLine.account_id == LedgerAccount.id)
        .group_by(LedgerAccount.id)
        .order_by(LedgerAccount.code.asc())
    )
    if currency is not None:
        stmt = stmt.where(LedgerAccount.currency == currency)

    rows = (await db.execute(stmt)).all()
    snapshots: list[AccountBalanceSnapshot] = []
    for account, debits_raw, credits_raw in rows:
        debits = int(debits_raw or 0)
        credits = int(credits_raw or 0)
        snapshots.append(
            AccountBalanceSnapshot(
                account=account,
                total_debits_minor=debits,
                total_credits_minor=credits,
                balance_minor=compute_normal_balance(account.account_type, debits, credits),
            )
        )
    return snapshots


async def compute_trial_balance(
    db: AsyncSession,
    *,
    currency: str = "INR",
) -> TrialBalanceSnapshot:
    """Verify SUM(DEBIT) == SUM(CREDIT) across the current merchant's RLS-scoped ledger."""
    debit_expr = func.coalesce(
        func.sum(
            case(
                (LedgerLine.direction == LedgerDirection.DEBIT, LedgerLine.amount_minor),
                else_=0,
            )
        ),
        0,
    )
    credit_expr = func.coalesce(
        func.sum(
            case(
                (LedgerLine.direction == LedgerDirection.CREDIT, LedgerLine.amount_minor),
                else_=0,
            )
        ),
        0,
    )

    line_row = (
        await db.execute(
            select(
                debit_expr.label("debits"),
                credit_expr.label("credits"),
                func.count(LedgerLine.id).label("line_count"),
            ).where(LedgerLine.currency == currency)
        )
    ).one()

    je_count = int(
        (
            await db.execute(
                select(func.count(JournalEntry.id)).where(JournalEntry.currency == currency)
            )
        ).scalar_one()
    )

    debits = int(line_row.debits or 0)
    credits = int(line_row.credits or 0)
    diff = debits - credits

    return TrialBalanceSnapshot(
        currency=currency,
        total_debits_minor=debits,
        total_credits_minor=credits,
        net_difference_minor=diff,
        is_balanced=(diff == 0),
        journal_entry_count=je_count,
        ledger_line_count=int(line_row.line_count or 0),
    )
