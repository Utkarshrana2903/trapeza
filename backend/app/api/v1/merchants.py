from typing import Annotated

from fastapi import APIRouter, Depends, Query
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from app.core.database import get_db
from app.core.deps import MerchantContext, get_merchant_context
from app.models.entities import AuditLog, LedgerAccount, MerchantMembership
from app.schemas.merchant import (
    AuditLogResponse,
    LedgerAccountSummary,
    MerchantWorkspaceResponse,
    TeamMemberResponse,
)

router = APIRouter(prefix="/merchants", tags=["Merchants & Governance"])


@router.get("/me", response_model=MerchantWorkspaceResponse)
async def get_current_merchant_workspace(
    ctx: Annotated[MerchantContext, Depends(get_merchant_context)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> MerchantWorkspaceResponse:
    # RLS guarantees this query only returns accounts for ctx.merchant.id
    acc_res = await db.execute(select(LedgerAccount).order_by(LedgerAccount.code.asc()))
    accounts = [LedgerAccountSummary.model_validate(a) for a in acc_res.scalars().all()]

    return MerchantWorkspaceResponse(
        id=ctx.merchant.id,
        name=ctx.merchant.name,
        slug=ctx.merchant.slug,
        mode_default=ctx.merchant.mode_default,
        rate_limit_rpm=ctx.merchant.rate_limit_rpm,
        status=ctx.merchant.status,
        your_role=ctx.role,
        ledger_accounts=accounts,
        created_at=ctx.merchant.created_at,
    )


@router.get("/team", response_model=list[TeamMemberResponse])
async def list_merchant_team(
    ctx: Annotated[MerchantContext, Depends(get_merchant_context)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> list[TeamMemberResponse]:
    res = await db.execute(
        select(MerchantMembership)
        .options(selectinload(MerchantMembership.user))
        .where(MerchantMembership.merchant_id == ctx.merchant.id)
        .order_by(MerchantMembership.created_at.asc())
    )
    return [
        TeamMemberResponse(
            user_id=m.user_id,
            email=m.user.email,
            full_name=m.user.full_name,
            role=m.role,
            joined_at=m.created_at,
        )
        for m in res.scalars().all()
    ]


@router.get("/audit-logs", response_model=list[AuditLogResponse])
async def list_audit_logs(
    ctx: Annotated[MerchantContext, Depends(get_merchant_context)],
    db: Annotated[AsyncSession, Depends(get_db)],
    limit: Annotated[int, Query(ge=1, le=200)] = 50,
) -> list[AuditLog]:
    # RLS isolates audit_logs to ctx.merchant.id automatically
    _ = ctx
    res = await db.execute(select(AuditLog).order_by(AuditLog.created_at.desc()).limit(limit))
    return list(res.scalars().all())
