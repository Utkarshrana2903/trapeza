from typing import Annotated

from fastapi import APIRouter, Depends, Header, Request, Response, status
from fastapi.responses import JSONResponse
from redis.asyncio import Redis
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import get_db
from app.core.deps import PrincipalContext, require_principal
from app.core.redis import get_redis
from app.models.enums import TeamRole
from app.schemas.payments import SplitTransferCreateRequest, SplitTransferResponse
from app.services.idempotency_service import begin_idempotent_request, release_idempotency_lock
from app.services.payment_service import create_split_transfer

router = APIRouter(prefix="/transfers", tags=["Split Settlements & Transfers"])


@router.post("", response_model=SplitTransferResponse, status_code=status.HTTP_201_CREATED)
async def create_split_transfer_endpoint(
    payload: SplitTransferCreateRequest,
    request: Request,
    response: Response,
    principal: Annotated[
        PrincipalContext,
        Depends(
            require_principal(
                required_scopes=("transfers:write",),
                allowed_roles=(TeamRole.OWNER, TeamRole.FINANCE),
                secret_key_only=True,
            )
        ),
    ],
    db: Annotated[AsyncSession, Depends(get_db)],
    redis: Annotated[Redis, Depends(get_redis)],
    idempotency_key: Annotated[str | None, Header(alias="Idempotency-Key")] = None,
) -> SplitTransferResponse | JSONResponse:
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
        result = await create_split_transfer(
            db,
            principal=principal,
            payload=payload,
            guard=guard,
            request_path=request.url.path,
            ip_address=request.client.host if request.client else None,
        )
        response.headers["X-Idempotency-Replayed"] = "false"
        return result
    finally:
        if guard.lock_acquired:
            await release_idempotency_lock(
                redis, lock_key=guard.lock_key, fingerprint=guard.fingerprint
            )
