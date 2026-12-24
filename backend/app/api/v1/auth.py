import re
from datetime import UTC, datetime
from typing import Annotated
from uuid import UUID

import jwt
from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from app.core.database import get_db, set_rls_merchant_context, set_rls_user_context
from app.core.deps import get_current_user
from app.core.security import (
    create_access_token,
    create_refresh_token,
    decode_token,
    hash_password,
    verify_password,
)
from app.models.entities import (
    LedgerAccount,
    Merchant,
    MerchantMembership,
    RefreshToken,
    User,
)
from app.models.enums import AccountType, MerchantMode, TeamRole
from app.schemas.auth import (
    LoginRequest,
    MerchantMembershipSummary,
    RefreshRequest,
    RegisterRequest,
    TokenResponse,
    UserResponse,
)

router = APIRouter(prefix="/auth", tags=["Authentication"])


def _slugify(name: str) -> str:
    slug = re.sub(r"[^a-z0-9]+", "-", name.lower()).strip("-")
    return slug or "merchant"


async def _load_user_response(db: AsyncSession, user: User) -> UserResponse:
    await set_rls_user_context(db, user.id)
    res = await db.execute(
        select(MerchantMembership)
        .options(selectinload(MerchantMembership.merchant))
        .where(MerchantMembership.user_id == user.id)
        .order_by(MerchantMembership.created_at.asc())
    )
    memberships = [
        MerchantMembershipSummary(
            merchant_id=m.merchant_id,
            merchant_name=m.merchant.name,
            merchant_slug=m.merchant.slug,
            mode_default=m.merchant.mode_default,
            role=m.role,
        )
        for m in res.scalars().all()
    ]
    return UserResponse(
        id=user.id,
        email=user.email,
        full_name=user.full_name,
        memberships=memberships,
    )


@router.post("/register", response_model=UserResponse, status_code=status.HTTP_201_CREATED)
async def register(
    payload: RegisterRequest,
    db: Annotated[AsyncSession, Depends(get_db)],
) -> UserResponse:
    existing = await db.execute(select(User).where(User.email == payload.email.lower()))
    if existing.scalar_one_or_none():
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Email is already registered",
        )

    user = User(
        email=payload.email.lower(),
        full_name=payload.full_name,
        password_hash=hash_password(payload.password),
    )
    db.add(user)
    await db.flush()

    if payload.merchant_name:
        base_slug = _slugify(payload.merchant_name)
        slug_check = await db.execute(select(Merchant).where(Merchant.slug == base_slug))
        slug = f"{base_slug}-{str(user.id)[:6]}" if slug_check.scalar_one_or_none() else base_slug

        merchant = Merchant(
            name=payload.merchant_name,
            slug=slug,
            mode_default=MerchantMode.TEST,
            rate_limit_rpm=120,
        )
        db.add(merchant)
        await db.flush()

        # Bind RLS context so membership and baseline chart of accounts pass WITH CHECK
        await set_rls_merchant_context(db, merchant.id)
        db.add(
            MerchantMembership(
                merchant_id=merchant.id,
                user_id=user.id,
                role=TeamRole.OWNER,
            )
        )
        db.add_all(
            [
                LedgerAccount(
                    merchant_id=merchant.id,
                    code="1000_CARD_CLEARING",
                    name="Customer Card Settlement Clearing",
                    account_type=AccountType.ASSET,
                    currency="INR",
                ),
                LedgerAccount(
                    merchant_id=merchant.id,
                    code="2000_MERCHANT_PAYABLE",
                    name=f"{merchant.name} Settlement Payable",
                    account_type=AccountType.LIABILITY,
                    currency="INR",
                ),
                LedgerAccount(
                    merchant_id=merchant.id,
                    code="4000_PLATFORM_FEES",
                    name="Trapeza Processing Fee Revenue",
                    account_type=AccountType.REVENUE,
                    currency="INR",
                ),
            ]
        )

    await db.commit()
    return await _load_user_response(db, user)


@router.post("/login", response_model=TokenResponse)
async def login(
    payload: LoginRequest,
    db: Annotated[AsyncSession, Depends(get_db)],
) -> TokenResponse:
    res = await db.execute(select(User).where(User.email == payload.email.lower()))
    user = res.scalar_one_or_none()
    if user is None or not verify_password(payload.password, user.password_hash):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid email or password",
        )
    if not user.is_active:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Account is deactivated",
        )

    refresh_jwt, jti, expires_at = create_refresh_token(user.id)
    db.add(RefreshToken(user_id=user.id, token_jti=jti, expires_at=expires_at))
    await db.commit()

    return TokenResponse(
        access_token=create_access_token(user.id, user.email),
        refresh_token=refresh_jwt,
    )


@router.post("/refresh", response_model=TokenResponse)
async def refresh_tokens(
    payload: RefreshRequest,
    db: Annotated[AsyncSession, Depends(get_db)],
) -> TokenResponse:
    try:
        decoded = decode_token(payload.refresh_token)
        if decoded.get("type") != "refresh":
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="Invalid token type",
            )
        user_id = UUID(str(decoded["sub"]))
        jti = str(decoded["jti"])
    except (jwt.PyJWTError, KeyError, ValueError) as exc:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid or expired refresh token",
        ) from exc

    res = await db.execute(
        select(RefreshToken).where(
            RefreshToken.token_jti == jti,
            RefreshToken.user_id == user_id,
        )
    )
    stored = res.scalar_one_or_none()
    now = datetime.now(UTC)

    if stored is None:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Refresh token not recognized",
        )

    if stored.revoked_at is not None:
        # Refresh token replay detected: revoke all active sessions for this user
        await db.execute(
            update(RefreshToken)
            .where(RefreshToken.user_id == user_id, RefreshToken.revoked_at.is_(None))
            .values(revoked_at=now)
        )
        await db.commit()
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Refresh token replay detected; all active sessions revoked",
        )

    if stored.expires_at <= now:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Refresh token expired",
        )

    user_res = await db.execute(select(User).where(User.id == user_id))
    user = user_res.scalar_one_or_none()
    if user is None or not user.is_active:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="User not found or inactive",
        )

    stored.revoked_at = now
    new_refresh_jwt, new_jti, new_expires_at = create_refresh_token(user.id)
    db.add(RefreshToken(user_id=user.id, token_jti=new_jti, expires_at=new_expires_at))
    await db.commit()

    return TokenResponse(
        access_token=create_access_token(user.id, user.email),
        refresh_token=new_refresh_jwt,
    )


@router.post("/logout", status_code=status.HTTP_204_NO_CONTENT)
async def logout(
    payload: RefreshRequest,
    db: Annotated[AsyncSession, Depends(get_db)],
) -> None:
    try:
        decoded = decode_token(payload.refresh_token)
        jti = str(decoded.get("jti", ""))
    except jwt.PyJWTError:
        return

    if jti:
        await db.execute(
            update(RefreshToken)
            .where(RefreshToken.token_jti == jti, RefreshToken.revoked_at.is_(None))
            .values(revoked_at=datetime.now(UTC))
        )
        await db.commit()


@router.get("/me", response_model=UserResponse)
async def get_me(
    current_user: Annotated[User, Depends(get_current_user)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> UserResponse:
    return await _load_user_response(db, current_user)
