from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, Header, HTTPException, Query, Request, Response, status
from fastapi.responses import JSONResponse
from redis.asyncio import Redis
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import get_db
from app.core.deps import PrincipalContext, require_principal
from app.core.metrics import set_circuit_breaker_metric
from app.core.redis import get_redis
from app.models.entities import PaymentIntent
from app.models.enums import MerchantMode, PaymentIntentStatus, TeamRole
from app.schemas.payments import (
    CircuitBreakerResponse,
    PaymentIntentConfirmRequest,
    PaymentIntentCreateRequest,
    PaymentIntentResponse,
)
from app.services.card_simulator import get_circuit_breaker_status, reset_circuit_breaker
from app.services.fraud_service import reset_fraud_signals
from app.services.idempotency_service import begin_idempotent_request, release_idempotency_lock
from app.services.payment_service import (
    cancel_payment_intent,
    confirm_payment_intent,
    create_payment_intent,
)

router = APIRouter(prefix="/payment-intents", tags=["Payments & Card Simulator"])


def _extract_client_ip(request: Request) -> str | None:
    forwarded = request.headers.get("X-Forwarded-For")
    if forwarded:
        return forwarded.split(",")[0].strip()
    return request.client.host if request.client else None


@router.get("/simulator/circuit-breaker", response_model=CircuitBreakerResponse)
async def inspect_circuit_breaker(
    _principal: Annotated[
        PrincipalContext,
        Depends(require_principal(required_scopes=("payments:read",), enforce_rate_limit=False)),
    ],
    redis: Annotated[Redis, Depends(get_redis)],
) -> CircuitBreakerResponse:
    cb = await get_circuit_breaker_status(redis)
    set_circuit_breaker_metric(cb.state.value)
    return CircuitBreakerResponse(
        state=cb.state.value,
        failure_count=cb.failure_count,
        failure_threshold=cb.failure_threshold,
        open_until_epoch=cb.open_until_epoch,
    )


@router.post("/simulator/circuit-breaker/reset", response_model=CircuitBreakerResponse)
async def reset_simulator_circuit_breaker(
    _principal: Annotated[
        PrincipalContext,
        Depends(
            require_principal(
                required_scopes=("payments:write",),
                allowed_roles=(TeamRole.OWNER, TeamRole.DEVELOPER),
                secret_key_only=True,
                enforce_rate_limit=False,
            )
        ),
    ],
    redis: Annotated[Redis, Depends(get_redis)],
) -> CircuitBreakerResponse:
    await reset_circuit_breaker(redis)
    cb = await get_circuit_breaker_status(redis)
    set_circuit_breaker_metric(cb.state.value)
    return CircuitBreakerResponse(
        state=cb.state.value,
        failure_count=cb.failure_count,
        failure_threshold=cb.failure_threshold,
        open_until_epoch=cb.open_until_epoch,
    )


@router.post("/fraud/reset")
async def reset_merchant_fraud_signals(
    principal: Annotated[
        PrincipalContext,
        Depends(
            require_principal(
                required_scopes=("payments:write",),
                allowed_roles=(TeamRole.OWNER, TeamRole.DEVELOPER),
                secret_key_only=True,
                enforce_rate_limit=False,
            )
        ),
    ],
    redis: Annotated[Redis, Depends(get_redis)],
) -> dict[str, int]:
    cleared = await reset_fraud_signals(redis, merchant_id=principal.merchant_id)
    return {"cleared_keys": cleared}


@router.post(
    "",
    response_model=PaymentIntentResponse,
    status_code=status.HTTP_201_CREATED,
)
async def create_payment_intent_endpoint(
    payload: PaymentIntentCreateRequest,
    request: Request,
    response: Response,
    principal: Annotated[
        PrincipalContext,
        Depends(
            require_principal(
                required_scopes=("payments:write",),
                allowed_roles=(TeamRole.OWNER, TeamRole.DEVELOPER),
                secret_key_only=True,
            )
        ),
    ],
    db: Annotated[AsyncSession, Depends(get_db)],
    redis: Annotated[Redis, Depends(get_redis)],
    idempotency_key: Annotated[str | None, Header(alias="Idempotency-Key")] = None,
) -> PaymentIntentResponse | JSONResponse:
    guard = await begin_idempotent_request(
        db,
        redis,
        merchant_id=principal.merchant_id,
        idempotency_key=idempotency_key,
        method="POST",
        path=request.url.path,
        payload=payload.model_dump(mode="json"),
    )
    if guard.is_replay and guard.cached_body is not None:
        headers = {**principal.rate_limit_headers(), "X-Idempotency-Replayed": "true"}
        return JSONResponse(
            status_code=guard.cached_status_code or status.HTTP_201_CREATED,
            content=guard.cached_body,
            headers=headers,
        )

    try:
        result = await create_payment_intent(
            db,
            redis,
            principal=principal,
            payload=payload,
            guard=guard,
            request_path=request.url.path,
            ip_address=_extract_client_ip(request),
        )
        response.headers["X-Idempotency-Replayed"] = "false"
        return result
    finally:
        if guard.lock_acquired:
            await release_idempotency_lock(
                redis, lock_key=guard.lock_key, fingerprint=guard.fingerprint
            )


@router.get("", response_model=list[PaymentIntentResponse])
async def list_payment_intents(
    _principal: Annotated[
        PrincipalContext,
        Depends(require_principal(required_scopes=("payments:read",))),
    ],
    db: Annotated[AsyncSession, Depends(get_db)],
    status_filter: Annotated[PaymentIntentStatus | None, Query(alias="status")] = None,
    mode: Annotated[MerchantMode | None, Query()] = None,
    limit: Annotated[int, Query(ge=1, le=200)] = 50,
) -> list[PaymentIntentResponse]:
    stmt = select(PaymentIntent).order_by(PaymentIntent.created_at.desc()).limit(limit)
    if status_filter is not None:
        stmt = stmt.where(PaymentIntent.status == status_filter)
    if mode is not None:
        stmt = stmt.where(PaymentIntent.mode == mode)
    rows = (await db.execute(stmt)).scalars().all()
    return [PaymentIntentResponse.model_validate(r) for r in rows]


@router.get("/{payment_intent_id}", response_model=PaymentIntentResponse)
async def get_payment_intent(
    payment_intent_id: UUID,
    _principal: Annotated[
        PrincipalContext,
        Depends(require_principal(required_scopes=("payments:read",))),
    ],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> PaymentIntentResponse:
    res = await db.execute(select(PaymentIntent).where(PaymentIntent.id == payment_intent_id))
    pi = res.scalar_one_or_none()
    if pi is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="PaymentIntent not found",
        )
    return PaymentIntentResponse.model_validate(pi)


@router.post("/{payment_intent_id}/confirm", response_model=PaymentIntentResponse)
async def confirm_payment_intent_endpoint(
    payment_intent_id: UUID,
    payload: PaymentIntentConfirmRequest,
    request: Request,
    response: Response,
    principal: Annotated[
        PrincipalContext,
        Depends(
            require_principal(
                any_scopes=("payments:write", "checkout:confirm"),
                allowed_roles=(TeamRole.OWNER, TeamRole.DEVELOPER),
                secret_key_only=False,
            )
        ),
    ],
    db: Annotated[AsyncSession, Depends(get_db)],
    redis: Annotated[Redis, Depends(get_redis)],
    idempotency_key: Annotated[str | None, Header(alias="Idempotency-Key")] = None,
) -> PaymentIntentResponse | JSONResponse:
    guard = await begin_idempotent_request(
        db,
        redis,
        merchant_id=principal.merchant_id,
        idempotency_key=idempotency_key,
        method="POST",
        path=request.url.path,
        payload=payload.model_dump(mode="json"),
    )
    if guard.is_replay and guard.cached_body is not None:
        headers = {**principal.rate_limit_headers(), "X-Idempotency-Replayed": "true"}
        return JSONResponse(
            status_code=guard.cached_status_code or status.HTTP_200_OK,
            content=guard.cached_body,
            headers=headers,
        )

    try:
        result = await confirm_payment_intent(
            db,
            redis,
            principal=principal,
            payment_intent_id=payment_intent_id,
            payload=payload,
            guard=guard,
            request_path=request.url.path,
            ip_address=_extract_client_ip(request),
        )
        response.headers["X-Idempotency-Replayed"] = "false"
        return result
    finally:
        if guard.lock_acquired:
            await release_idempotency_lock(
                redis, lock_key=guard.lock_key, fingerprint=guard.fingerprint
            )


@router.post("/{payment_intent_id}/cancel", response_model=PaymentIntentResponse)
async def cancel_payment_intent_endpoint(
    payment_intent_id: UUID,
    request: Request,
    response: Response,
    principal: Annotated[
        PrincipalContext,
        Depends(
            require_principal(
                required_scopes=("payments:write",),
                allowed_roles=(TeamRole.OWNER, TeamRole.DEVELOPER),
                secret_key_only=True,
            )
        ),
    ],
    db: Annotated[AsyncSession, Depends(get_db)],
    redis: Annotated[Redis, Depends(get_redis)],
    idempotency_key: Annotated[str | None, Header(alias="Idempotency-Key")] = None,
) -> PaymentIntentResponse | JSONResponse:
    guard = await begin_idempotent_request(
        db,
        redis,
        merchant_id=principal.merchant_id,
        idempotency_key=idempotency_key,
        method="POST",
        path=request.url.path,
        payload={"payment_intent_id": str(payment_intent_id)},
    )
    if guard.is_replay and guard.cached_body is not None:
        headers = {**principal.rate_limit_headers(), "X-Idempotency-Replayed": "true"}
        return JSONResponse(
            status_code=guard.cached_status_code or status.HTTP_200_OK,
            content=guard.cached_body,
            headers=headers,
        )

    try:
        result = await cancel_payment_intent(
            db,
            principal=principal,
            payment_intent_id=payment_intent_id,
            guard=guard,
            request_path=request.url.path,
            ip_address=_extract_client_ip(request),
        )
        response.headers["X-Idempotency-Replayed"] = "false"
        return result
    finally:
        if guard.lock_acquired:
            await release_idempotency_lock(
                redis, lock_key=guard.lock_key, fingerprint=guard.fingerprint
            )
