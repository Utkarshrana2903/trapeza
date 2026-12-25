from datetime import UTC, datetime
from uuid import UUID

from sqlalchemy import case, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.entities import JournalEntry, LedgerLine, Merchant
from app.models.enums import LedgerDirection
from app.schemas.webhooks import (
    MerchantReconciliationItem,
    ReconciliationReportResponse,
)


async def run_ledger_reconciliation(
    db: AsyncSession,
    *,
    currency: str = "INR",
    merchant_id: UUID | None = None,
) -> ReconciliationReportResponse:
    """Verify SUM(DEBIT) == SUM(CREDIT) and zero unbalanced/orphan journal entries."""
    cur = currency.upper()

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

    m_stmt = select(Merchant).order_by(Merchant.slug.asc())
    if merchant_id is not None:
        m_stmt = m_stmt.where(Merchant.id == merchant_id)
    merchants = list((await db.execute(m_stmt)).scalars().all())

    line_stmt = (
        select(
            LedgerLine.merchant_id,
            debit_expr.label("debits"),
            credit_expr.label("credits"),
            func.count(LedgerLine.id).label("line_count"),
        )
        .where(LedgerLine.currency == cur)
        .group_by(LedgerLine.merchant_id)
    )
    if merchant_id is not None:
        line_stmt = line_stmt.where(LedgerLine.merchant_id == merchant_id)
    line_rows = {row.merchant_id: row for row in (await db.execute(line_stmt)).all()}

    je_stmt = (
        select(
            JournalEntry.merchant_id,
            func.count(JournalEntry.id).label("je_count"),
        )
        .where(JournalEntry.currency == cur)
        .group_by(JournalEntry.merchant_id)
    )
    if merchant_id is not None:
        je_stmt = je_stmt.where(JournalEntry.merchant_id == merchant_id)
    je_counts = {row.merchant_id: int(row.je_count) for row in (await db.execute(je_stmt)).all()}

    # Per-journal-entry balance & line-count integrity check
    per_je_sub = (
        select(
            JournalEntry.id.label("je_id"),
            debit_expr.label("d"),
            credit_expr.label("c"),
            func.count(LedgerLine.id).label("cnt"),
        )
        .outerjoin(LedgerLine, LedgerLine.journal_entry_id == JournalEntry.id)
        .where(JournalEntry.currency == cur)
        .group_by(JournalEntry.id)
    )
    if merchant_id is not None:
        per_je_sub = per_je_sub.where(JournalEntry.merchant_id == merchant_id)
    per_je_rows = (await db.execute(per_je_sub)).all()

    unbalanced_entries = sum(1 for r in per_je_rows if int(r.d or 0) != int(r.c or 0))
    orphan_entries = sum(1 for r in per_je_rows if int(r.cnt or 0) < 2)

    items: list[MerchantReconciliationItem] = []
    total_debits = 0
    total_credits = 0

    for m in merchants:
        row = line_rows.get(m.id)
        d = int(row.debits) if row is not None else 0
        c = int(row.credits) if row is not None else 0
        l_cnt = int(row.line_count) if row is not None else 0
        j_cnt = je_counts.get(m.id, 0)
        diff = d - c

        total_debits += d
        total_credits += c
        items.append(
            MerchantReconciliationItem(
                merchant_id=m.id,
                merchant_slug=m.slug,
                currency=cur,
                total_debits_minor=d,
                total_credits_minor=c,
                net_difference_minor=diff,
                is_balanced=(diff == 0),
                journal_entry_count=j_cnt,
                ledger_line_count=l_cnt,
            )
        )

    net_diff = total_debits - total_credits
    return ReconciliationReportResponse(
        checked_at=datetime.now(UTC),
        currency=cur,
        total_debits_minor=total_debits,
        total_credits_minor=total_credits,
        net_difference_minor=net_diff,
        is_balanced=(net_diff == 0 and unbalanced_entries == 0 and orphan_entries == 0),
        unbalanced_journal_entries=unbalanced_entries,
        orphan_journal_entries=orphan_entries,
        merchant_count=len(items),
        merchants=items,
    )
