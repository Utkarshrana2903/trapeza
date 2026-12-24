from datetime import UTC, datetime
from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Request, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import get_db
from app.core.deps import (
    ApiKeyContext,
    MerchantContext,
    get_api_key_context,
    get_merchant_context,
    require_merchant_roles,
)
from app.core.security import generate_api_key
from app.models.entities import ApiKey, Merchant
from app.models.enums import TeamRole
from app.schemas.merchant import (
    ApiKeyCreatedResponse,
    ApiKeyCreateRequest,
    ApiKeyResponse,
    ApiKeyWhoAmIResponse,
)
from app.services.audit_service import record_audit_log

router = APIRouter(prefix="/api-keys", tags=["Scoped API Keys"])


@router.get("", response_model=list[ApiKeyResponse])
async def list_api_keys(
    ctx: Annotated[MerchantContext, Depends(get_merchant_context)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> list[ApiKey]:
    _ = ctx
    res = await db.execute(select(ApiKey).order_by(ApiKey.created_at.desc()))
    return list(res.scalars().all())


@router.post("", response_model=ApiKeyCreatedResponse, status_code=status.HTTP_201_CREATED)
async def create_api_key(
    payload: ApiKeyCreateRequest,
    request: Request,
    ctx: Annotated[
        MerchantContext,
        Depends(require_merchant_roles(TeamRole.OWNER, TeamRole.DEVELOPER)),
    ],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> ApiKeyCreatedResponse:
    raw_key, key_prefix, key_hash = generate_api_key(payload.key_type, payload.mode)
    api_key = ApiKey(
        merchant_id=ctx.merchant.id,
        name=payload.name,
        key_prefix=key_prefix,
        key_type=payload.key_type,
        mode=payload.mode,
        key_hash=key_hash,
        scopes=payload.scopes,
        created_by_user_id=ctx.user.id,
    )
    db.add(api_key)
    await db.flush()

    record_audit_log(
        db,
        merchant_id=ctx.merchant.id,
        actor_user_id=ctx.user.id,
        action="api_key.created",
        resource_type="api_key",
        resource_id=str(api_key.id),
        ip_address=request.client.host if request.client else None,
        details={
            "name": api_key.name,
            "key_prefix": api_key.key_prefix,
            "key_type": api_key.key_type.value,
            "mode": api_key.mode.value,
            "scopes": api_key.scopes,
        },
    )
    await db.commit()

    return ApiKeyCreatedResponse(
        id=api_key.id,
        merchant_id=api_key.merchant_id,
        name=api_key.name,
        key_prefix=api_key.key_prefix,
        key_type=api_key.key_type,
        mode=api_key.mode,
        scopes=api_key.scopes,
        last_used_at=api_key.last_used_at,
        revoked_at=api_key.revoked_at,
        created_at=api_key.created_at,
        raw_key=raw_key,
    )


@router.delete("/{key_id}", status_code=status.HTTP_204_NO_CONTENT)
async def revoke_api_key(
    key_id: UUID,
    request: Request,
    ctx: Annotated[
        MerchantContext,
        Depends(require_merchant_roles(TeamRole.OWNER, TeamRole.DEVELOPER)),
    ],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> None:
    res = await db.execute(select(ApiKey).where(ApiKey.id == key_id))
    api_key = res.scalar_one_or_none()
    if api_key is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="API key not found",
        )
    if api_key.revoked_at is None:
        api_key.revoked_at = datetime.now(UTC)
        record_audit_log(
            db,
            merchant_id=ctx.merchant.id,
            actor_user_id=ctx.user.id,
            action="api_key.revoked",
            resource_type="api_key",
            resource_id=str(api_key.id),
            ip_address=request.client.host if request.client else None,
            details={"key_prefix": api_key.key_prefix, "name": api_key.name},
        )
        await db.commit()


@router.get("/whoami", response_model=ApiKeyWhoAmIResponse)
async def api_key_whoami(
    ctx: Annotated[ApiKeyContext, Depends(get_api_key_context)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> ApiKeyWhoAmIResponse:
    m_res = await db.execute(select(Merchant).where(Merchant.id == ctx.merchant_id))
    merchant = m_res.scalar_one()
    return ApiKeyWhoAmIResponse(
        api_key_id=ctx.api_key_id,
        merchant_id=ctx.merchant_id,
        merchant_name=merchant.name,
        merchant_slug=merchant.slug,
        key_type=ctx.key_type,
        mode=ctx.mode,
        scopes=list(ctx.scopes),
    )
