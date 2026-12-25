from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Query, Request, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import get_db
from app.core.deps import PrincipalContext, require_principal
from app.models.entities import JournalEntry, LedgerAccount, LedgerLine
from app.models.enums import JournalReferenceType, LedgerDirection, TeamRole
from app.schemas.payments import (
    JournalEntryDetailResponse,
    LedgerAccountBalanceResponse,
    LedgerAccountCreateRequest,
    LedgerLineDetailResponse,
    TrialBalanceResponse,
)
from app.schemas.webhooks import ReconciliationReportResponse
from app.services.audit_service import record_audit_log
from app.services.ledger_service import compute_trial_balance, list_account_balances
from app.services.reconciliation_service import run_ledger_reconciliation

router = APIRouter(prefix="/ledger", tags=["Double-Entry Ledger"])


@router.get("/accounts", response_model=list[LedgerAccountBalanceResponse])
async def list_ledger_accounts_with_balances(
    _principal: Annotated[
        PrincipalContext,
        Depends(require_principal(required_scopes=("ledger:read",))),
    ],
    db: Annotated[AsyncSession, Depends(get_db)],
    currency: Annotated[str | None, Query(min_length=3, max_length=3)] = None,
) -> list[LedgerAccountBalanceResponse]:
    snapshots = await list_account_balances(db, currency=currency.upper() if currency else None)
    return [
        LedgerAccountBalanceResponse(
            id=s.account.id,
            code=s.account.code,
            name=s.account.name,
            account_type=s.account.account_type,
            sub_entity_ref=s.account.sub_entity_ref,
            currency=s.account.currency,
            is_active=s.account.is_active,
            total_debits_minor=s.total_debits_minor,
            total_credits_minor=s.total_credits_minor,
            balance_minor=s.balance_minor,
        )
        for s in snapshots
    ]


@router.post(
    "/accounts",
    response_model=LedgerAccountBalanceResponse,
    status_code=status.HTTP_201_CREATED,
)
async def create_ledger_account(
    payload: LedgerAccountCreateRequest,
    request: Request,
    principal: Annotated[
        PrincipalContext,
        Depends(
            require_principal(
                any_scopes=("ledger:write", "transfers:write"),
                allowed_roles=(TeamRole.OWNER, TeamRole.FINANCE, TeamRole.DEVELOPER),
                secret_key_only=True,
            )
        ),
    ],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> LedgerAccountBalanceResponse:
    currency = payload.currency.upper()
    existing = await db.execute(
        select(LedgerAccount).where(
            LedgerAccount.code == payload.code,
            LedgerAccount.currency == currency,
        )
    )
    if existing.scalar_one_or_none() is not None:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=f"Ledger account '{payload.code}' ({currency}) already exists",
        )

    acc = LedgerAccount(
        merchant_id=principal.merchant_id,
        code=payload.code,
        name=payload.name,
        account_type=payload.account_type,
        sub_entity_ref=payload.sub_entity_ref,
        currency=currency,
    )
    db.add(acc)
    await db.flush()

    record_audit_log(
        db,
        merchant_id=principal.merchant_id,
        actor_user_id=principal.actor_user_id,
        actor_api_key_id=principal.actor_api_key_id,
        action="ledger_account.created",
        resource_type="ledger_account",
        resource_id=str(acc.id),
        ip_address=request.client.host if request.client else None,
        details={"code": acc.code, "account_type": acc.account_type.value, "currency": currency},
    )
    await db.commit()

    return LedgerAccountBalanceResponse(
        id=acc.id,
        code=acc.code,
        name=acc.name,
        account_type=acc.account_type,
        sub_entity_ref=acc.sub_entity_ref,
        currency=acc.currency,
        is_active=acc.is_active,
        total_debits_minor=0,
        total_credits_minor=0,
        balance_minor=0,
    )


@router.get("/journal-entries", response_model=list[JournalEntryDetailResponse])
async def list_journal_entries(
    _principal: Annotated[
        PrincipalContext,
        Depends(require_principal(required_scopes=("ledger:read",))),
    ],
    db: Annotated[AsyncSession, Depends(get_db)],
    reference_type: Annotated[JournalReferenceType | None, Query()] = None,
    reference_id: Annotated[str | None, Query()] = None,
    limit: Annotated[int, Query(ge=1, le=200)] = 50,
) -> list[JournalEntryDetailResponse]:
    stmt = select(JournalEntry).order_by(JournalEntry.posted_at.desc()).limit(limit)
    if reference_type is not None:
        stmt = stmt.where(JournalEntry.reference_type == reference_type)
    if reference_id is not None:
        stmt = stmt.where(JournalEntry.reference_id == reference_id)

    entries = list((await db.execute(stmt)).scalars().all())
    if not entries:
        return []

    je_ids = [e.id for e in entries]
    line_rows = (
        await db.execute(
            select(LedgerLine, LedgerAccount)
            .join(LedgerAccount, LedgerAccount.id == LedgerLine.account_id)
            .where(LedgerLine.journal_entry_id.in_(je_ids))
            .order_by(LedgerLine.direction.asc(), LedgerAccount.code.asc())
        )
    ).all()

    lines_by_je: dict[str, list[LedgerLineDetailResponse]] = {str(e.id): [] for e in entries}
    for line, acc in line_rows:
        lines_by_je[str(line.journal_entry_id)].append(
            LedgerLineDetailResponse(
                id=line.id,
                account_id=acc.id,
                account_code=acc.code,
                account_name=acc.name,
                account_type=acc.account_type,
                direction=line.direction,
                amount_minor=line.amount_minor,
                currency=line.currency,
                created_at=line.created_at,
            )
        )

    results: list[JournalEntryDetailResponse] = []
    for je in entries:
        je_lines = lines_by_je[str(je.id)]
        debits = sum(ln.amount_minor for ln in je_lines if ln.direction == LedgerDirection.DEBIT)
        credits = sum(ln.amount_minor for ln in je_lines if ln.direction == LedgerDirection.CREDIT)
        results.append(
            JournalEntryDetailResponse(
                id=je.id,
                merchant_id=je.merchant_id,
                reference_type=je.reference_type,
                reference_id=je.reference_id,
                description=je.description,
                idempotency_key=je.idempotency_key,
                currency=je.currency,
                mode=je.mode,
                posted_at=je.posted_at,
                total_debits_minor=debits,
                total_credits_minor=credits,
                lines=je_lines,
            )
        )
    return results


@router.get("/trial-balance", response_model=TrialBalanceResponse)
async def get_trial_balance(
    _principal: Annotated[
        PrincipalContext,
        Depends(require_principal(required_scopes=("ledger:read",))),
    ],
    db: Annotated[AsyncSession, Depends(get_db)],
    currency: Annotated[str, Query(min_length=3, max_length=3)] = "INR",
) -> TrialBalanceResponse:
    snap = await compute_trial_balance(db, currency=currency.upper())
    return TrialBalanceResponse(
        currency=snap.currency,
        total_debits_minor=snap.total_debits_minor,
        total_credits_minor=snap.total_credits_minor,
        net_difference_minor=snap.net_difference_minor,
        is_balanced=snap.is_balanced,
        journal_entry_count=snap.journal_entry_count,
        ledger_line_count=snap.ledger_line_count,
    )


@router.get("/reconciliation", response_model=ReconciliationReportResponse)
async def get_ledger_reconciliation(
    principal: Annotated[
        PrincipalContext,
        Depends(require_principal(required_scopes=("ledger:read",))),
    ],
    db: Annotated[AsyncSession, Depends(get_db)],
    currency: Annotated[str, Query(min_length=3, max_length=3)] = "INR",
) -> ReconciliationReportResponse:
    return await run_ledger_reconciliation(
        db,
        currency=currency.upper(),
        merchant_id=principal.merchant_id,
    )
