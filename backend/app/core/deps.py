from collections.abc import Callable, Coroutine
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Annotated, Any
from uuid import UUID

import jwt
from fastapi import Depends, Header, HTTPException, status
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from sqlalchemy import select, text, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import get_db, set_rls_merchant_context, set_rls_user_context
from app.core.security import decode_token, hash_api_key
from app.models.entities import ApiKey, Merchant, MerchantMembership, User
from app.models.enums import ApiKeyType, MerchantMode, MerchantStatus, TeamRole

bearer_scheme = HTTPBearer(auto_error=False)


@dataclass(frozen=True)
class MerchantContext:
    user: User
    merchant: Merchant
    role: TeamRole


@dataclass(frozen=True)
class ApiKeyContext:
    api_key_id: UUID
    merchant_id: UUID
    key_type: ApiKeyType
    mode: MerchantMode
    scopes: tuple[str, ...]


async def get_current_user(
    credentials: Annotated[HTTPAuthorizationCredentials | None, Depends(bearer_scheme)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> User:
    if credentials is None or not credentials.credentials:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Missing authentication token",
        )
    try:
        decoded = decode_token(credentials.credentials)
        if decoded.get("type") != "access":
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="Invalid token type",
            )
        user_id = UUID(str(decoded["sub"]))
    except (jwt.PyJWTError, KeyError, ValueError) as exc:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid or expired access token",
        ) from exc

    res = await db.execute(select(User).where(User.id == user_id))
    user = res.scalar_one_or_none()
    if user is None or not user.is_active:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="User not found or inactive",
        )
    return user


async def get_merchant_context(
    current_user: Annotated[User, Depends(get_current_user)],
    db: Annotated[AsyncSession, Depends(get_db)],
    x_merchant_id: Annotated[UUID | None, Header(alias="X-Merchant-Id")] = None,
) -> MerchantContext:
    if x_merchant_id is None:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="X-Merchant-Id header is required for merchant-scoped operations",
        )

    await set_rls_user_context(db, current_user.id)
    mem_res = await db.execute(
        select(MerchantMembership).where(
            MerchantMembership.merchant_id == x_merchant_id,
            MerchantMembership.user_id == current_user.id,
        )
    )
    membership = mem_res.scalar_one_or_none()
    if membership is None:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="You do not have access to this merchant workspace",
        )

    m_res = await db.execute(select(Merchant).where(Merchant.id == x_merchant_id))
    merchant = m_res.scalar_one_or_none()
    if merchant is None or merchant.status != MerchantStatus.ACTIVE:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Merchant account is unavailable or suspended",
        )

    await set_rls_merchant_context(db, merchant.id)
    return MerchantContext(user=current_user, merchant=merchant, role=membership.role)


def require_merchant_roles(
    *allowed_roles: TeamRole,
) -> Callable[[MerchantContext], Coroutine[Any, Any, MerchantContext]]:
    async def role_guard(
        ctx: Annotated[MerchantContext, Depends(get_merchant_context)],
    ) -> MerchantContext:
        if ctx.role not in allowed_roles:
            allowed_str = ", ".join(r.value for r in allowed_roles)
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail=f"Requires one of roles: {allowed_str}",
            )
        return ctx

    return role_guard


async def get_api_key_context(
    db: Annotated[AsyncSession, Depends(get_db)],
    credentials: Annotated[HTTPAuthorizationCredentials | None, Depends(bearer_scheme)] = None,
    x_api_key: Annotated[str | None, Header(alias="X-API-Key")] = None,
) -> ApiKeyContext:
    raw_key = x_api_key
    if not raw_key and credentials and credentials.credentials.startswith(("pk_", "sk_")):
        raw_key = credentials.credentials

    if not raw_key:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Missing API key (provide X-API-Key or Bearer pk_/sk_ token)",
        )

    key_hash = hash_api_key(raw_key.strip())
    res = await db.execute(
        text(
            """
            SELECT id, merchant_id, key_type::text AS key_type,
                   mode::text AS mode, scopes, revoked_at
            FROM resolve_api_key(:key_hash)
            """
        ),
        {"key_hash": key_hash},
    )
    row = res.mappings().first()
    if row is None or row["revoked_at"] is not None:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid or revoked API key",
        )

    merchant_id = UUID(str(row["merchant_id"]))
    api_key_id = UUID(str(row["id"]))

    m_res = await db.execute(select(Merchant).where(Merchant.id == merchant_id))
    merchant = m_res.scalar_one_or_none()
    if merchant is None or merchant.status != MerchantStatus.ACTIVE:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Merchant account is suspended",
        )

    await set_rls_merchant_context(db, merchant_id)
    await db.execute(
        update(ApiKey).where(ApiKey.id == api_key_id).values(last_used_at=datetime.now(UTC))
    )
    await db.commit()
    # Re-bind transaction-local RLS context for downstream queries in the route handler
    await set_rls_merchant_context(db, merchant_id)

    scopes = tuple(str(s) for s in (row["scopes"] or []))
    return ApiKeyContext(
        api_key_id=api_key_id,
        merchant_id=merchant_id,
        key_type=ApiKeyType(str(row["key_type"])),
        mode=MerchantMode(str(row["mode"])),
        scopes=scopes,
    )


def require_api_scopes(
    *required_scopes: str,
    secret_only: bool = False,
) -> Callable[[ApiKeyContext], Coroutine[Any, Any, ApiKeyContext]]:
    async def scope_guard(
        ctx: Annotated[ApiKeyContext, Depends(get_api_key_context)],
    ) -> ApiKeyContext:
        if secret_only and ctx.key_type != ApiKeyType.SECRET:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="This endpoint requires a secret API key (sk_test_ / sk_live_)",
            )
        missing = [s for s in required_scopes if s not in ctx.scopes and "*" not in ctx.scopes]
        if missing:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail=f"API key missing required scope(s): {', '.join(missing)}",
            )
        return ctx

    return scope_guard
