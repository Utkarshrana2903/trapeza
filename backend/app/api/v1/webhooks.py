from datetime import UTC, datetime
from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query, Request, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import get_db
from app.core.deps import PrincipalContext, require_principal
from app.core.security import generate_webhook_secret
from app.models.entities import WebhookDelivery, WebhookEndpoint, WebhookEvent
from app.models.enums import MerchantMode, TeamRole, WebhookEventStatus
from app.schemas.webhooks import (
    WebhookDeliveryResponse,
    WebhookEndpointCreateRequest,
    WebhookEndpointResponse,
    WebhookEndpointSecretResponse,
    WebhookEndpointUpdateRequest,
    WebhookEventResponse,
)
from app.services.audit_service import record_audit_log
from app.services.webhook_service import mask_signing_secret

router = APIRouter(prefix="/webhooks", tags=["Webhooks & Outbox Inspector"])


def _to_endpoint_response(ep: WebhookEndpoint) -> WebhookEndpointResponse:
    return WebhookEndpointResponse(
        id=ep.id,
        merchant_id=ep.merchant_id,
        url=ep.url,
        description=ep.description,
        signing_secret_preview=mask_signing_secret(ep.signing_secret),
        subscribed_events=list(ep.subscribed_events),
        is_active=ep.is_active,
        mode=ep.mode,
        created_at=ep.created_at,
    )


def _to_endpoint_secret_response(ep: WebhookEndpoint) -> WebhookEndpointSecretResponse:
    return WebhookEndpointSecretResponse(
        id=ep.id,
        merchant_id=ep.merchant_id,
        url=ep.url,
        description=ep.description,
        signing_secret_preview=mask_signing_secret(ep.signing_secret),
        signing_secret=ep.signing_secret,
        subscribed_events=list(ep.subscribed_events),
        is_active=ep.is_active,
        mode=ep.mode,
        created_at=ep.created_at,
    )


@router.get("/endpoints", response_model=list[WebhookEndpointResponse])
async def list_webhook_endpoints(
    _principal: Annotated[
        PrincipalContext,
        Depends(require_principal(any_scopes=("webhooks:read", "webhooks:write"))),
    ],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> list[WebhookEndpointResponse]:
    rows = (
        (await db.execute(select(WebhookEndpoint).order_by(WebhookEndpoint.created_at.desc())))
        .scalars()
        .all()
    )
    return [_to_endpoint_response(ep) for ep in rows]


@router.post(
    "/endpoints",
    response_model=WebhookEndpointSecretResponse,
    status_code=status.HTTP_201_CREATED,
)
async def create_webhook_endpoint(
    payload: WebhookEndpointCreateRequest,
    request: Request,
    principal: Annotated[
        PrincipalContext,
        Depends(
            require_principal(
                any_scopes=("webhooks:write", "payments:write"),
                allowed_roles=(TeamRole.OWNER, TeamRole.DEVELOPER),
                secret_key_only=True,
            )
        ),
    ],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> WebhookEndpointSecretResponse:
    if not payload.url.startswith(("http://", "https://")):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Webhook endpoint URL must start with http:// or https://",
        )

    ep = WebhookEndpoint(
        merchant_id=principal.merchant_id,
        url=payload.url,
        description=payload.description,
        signing_secret=generate_webhook_secret(),
        subscribed_events=payload.subscribed_events,
        is_active=True,
        mode=payload.mode,
    )
    db.add(ep)
    await db.flush()
    await db.refresh(ep)

    record_audit_log(
        db,
        merchant_id=principal.merchant_id,
        actor_user_id=principal.actor_user_id,
        actor_api_key_id=principal.actor_api_key_id,
        action="webhook_endpoint.created",
        resource_type="webhook_endpoint",
        resource_id=str(ep.id),
        ip_address=request.client.host if request.client else None,
        details={"url": ep.url, "subscribed_events": ep.subscribed_events},
    )
    resp = _to_endpoint_secret_response(ep)
    await db.commit()
    return resp


@router.patch("/endpoints/{endpoint_id}", response_model=WebhookEndpointResponse)
async def update_webhook_endpoint(
    endpoint_id: UUID,
    payload: WebhookEndpointUpdateRequest,
    request: Request,
    principal: Annotated[
        PrincipalContext,
        Depends(
            require_principal(
                any_scopes=("webhooks:write", "payments:write"),
                allowed_roles=(TeamRole.OWNER, TeamRole.DEVELOPER),
                secret_key_only=True,
            )
        ),
    ],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> WebhookEndpointResponse:
    ep = (
        await db.execute(select(WebhookEndpoint).where(WebhookEndpoint.id == endpoint_id))
    ).scalar_one_or_none()
    if ep is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Webhook endpoint not found",
        )

    if payload.url is not None:
        if not payload.url.startswith(("http://", "https://")):
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Webhook endpoint URL must start with http:// or https://",
            )
        ep.url = payload.url
    if payload.description is not None:
        ep.description = payload.description
    if payload.subscribed_events is not None:
        ep.subscribed_events = payload.subscribed_events
    if payload.is_active is not None:
        ep.is_active = payload.is_active

    record_audit_log(
        db,
        merchant_id=principal.merchant_id,
        actor_user_id=principal.actor_user_id,
        actor_api_key_id=principal.actor_api_key_id,
        action="webhook_endpoint.updated",
        resource_type="webhook_endpoint",
        resource_id=str(ep.id),
        ip_address=request.client.host if request.client else None,
        details={"url": ep.url, "is_active": ep.is_active},
    )
    await db.flush()
    await db.refresh(ep)
    resp = _to_endpoint_response(ep)
    await db.commit()
    return resp


@router.post(
    "/endpoints/{endpoint_id}/rotate-secret",
    response_model=WebhookEndpointSecretResponse,
)
async def rotate_webhook_secret(
    endpoint_id: UUID,
    request: Request,
    principal: Annotated[
        PrincipalContext,
        Depends(
            require_principal(
                any_scopes=("webhooks:write", "payments:write"),
                allowed_roles=(TeamRole.OWNER, TeamRole.DEVELOPER),
                secret_key_only=True,
            )
        ),
    ],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> WebhookEndpointSecretResponse:
    ep = (
        await db.execute(select(WebhookEndpoint).where(WebhookEndpoint.id == endpoint_id))
    ).scalar_one_or_none()
    if ep is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Webhook endpoint not found",
        )

    ep.signing_secret = generate_webhook_secret()
    record_audit_log(
        db,
        merchant_id=principal.merchant_id,
        actor_user_id=principal.actor_user_id,
        actor_api_key_id=principal.actor_api_key_id,
        action="webhook_endpoint.secret_rotated",
        resource_type="webhook_endpoint",
        resource_id=str(ep.id),
        ip_address=request.client.host if request.client else None,
        details={"url": ep.url},
    )
    await db.flush()
    await db.refresh(ep)
    resp = _to_endpoint_secret_response(ep)
    await db.commit()
    return resp


@router.delete("/endpoints/{endpoint_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_webhook_endpoint(
    endpoint_id: UUID,
    request: Request,
    principal: Annotated[
        PrincipalContext,
        Depends(
            require_principal(
                any_scopes=("webhooks:write", "payments:write"),
                allowed_roles=(TeamRole.OWNER, TeamRole.DEVELOPER),
                secret_key_only=True,
            )
        ),
    ],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> None:
    ep = (
        await db.execute(select(WebhookEndpoint).where(WebhookEndpoint.id == endpoint_id))
    ).scalar_one_or_none()
    if ep is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Webhook endpoint not found",
        )

    record_audit_log(
        db,
        merchant_id=principal.merchant_id,
        actor_user_id=principal.actor_user_id,
        actor_api_key_id=principal.actor_api_key_id,
        action="webhook_endpoint.deleted",
        resource_type="webhook_endpoint",
        resource_id=str(ep.id),
        ip_address=request.client.host if request.client else None,
        details={"url": ep.url},
    )
    await db.delete(ep)
    await db.commit()


async def _attach_deliveries(
    db: AsyncSession,
    events: list[WebhookEvent],
) -> list[WebhookEventResponse]:
    if not events:
        return []

    event_ids = [ev.id for ev in events]
    d_rows = (
        (
            await db.execute(
                select(WebhookDelivery)
                .where(WebhookDelivery.webhook_event_id.in_(event_ids))
                .order_by(WebhookDelivery.delivered_at.asc())
            )
        )
        .scalars()
        .all()
    )

    by_event: dict[UUID, list[WebhookDeliveryResponse]] = {ev.id: [] for ev in events}
    for d in d_rows:
        by_event[d.webhook_event_id].append(WebhookDeliveryResponse.model_validate(d))

    return [
        WebhookEventResponse(
            id=ev.id,
            merchant_id=ev.merchant_id,
            event_type=ev.event_type,
            payload=ev.payload,
            status=ev.status,
            attempt_count=ev.attempt_count,
            max_attempts=ev.max_attempts,
            next_retry_at=ev.next_retry_at,
            last_error=ev.last_error,
            mode=ev.mode,
            created_at=ev.created_at,
            deliveries=by_event[ev.id],
        )
        for ev in events
    ]


@router.get("/events", response_model=list[WebhookEventResponse])
async def list_webhook_events(
    _principal: Annotated[
        PrincipalContext,
        Depends(require_principal(any_scopes=("webhooks:read", "webhooks:write"))),
    ],
    db: Annotated[AsyncSession, Depends(get_db)],
    status_filter: Annotated[WebhookEventStatus | None, Query(alias="status")] = None,
    event_type: Annotated[str | None, Query()] = None,
    mode: Annotated[MerchantMode | None, Query()] = None,
    limit: Annotated[int, Query(ge=1, le=200)] = 50,
) -> list[WebhookEventResponse]:
    stmt = select(WebhookEvent).order_by(WebhookEvent.created_at.desc()).limit(limit)
    if status_filter is not None:
        stmt = stmt.where(WebhookEvent.status == status_filter)
    if event_type is not None:
        stmt = stmt.where(WebhookEvent.event_type == event_type)
    if mode is not None:
        stmt = stmt.where(WebhookEvent.mode == mode)

    events = list((await db.execute(stmt)).scalars().all())
    return await _attach_deliveries(db, events)


@router.get("/events/{event_id}", response_model=WebhookEventResponse)
async def get_webhook_event(
    event_id: UUID,
    _principal: Annotated[
        PrincipalContext,
        Depends(require_principal(any_scopes=("webhooks:read", "webhooks:write"))),
    ],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> WebhookEventResponse:
    ev = (
        await db.execute(select(WebhookEvent).where(WebhookEvent.id == event_id))
    ).scalar_one_or_none()
    if ev is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Webhook event not found",
        )
    return (await _attach_deliveries(db, [ev]))[0]


@router.post("/events/{event_id}/replay", response_model=WebhookEventResponse)
async def replay_webhook_event(
    event_id: UUID,
    request: Request,
    principal: Annotated[
        PrincipalContext,
        Depends(
            require_principal(
                any_scopes=("webhooks:write", "payments:write"),
                allowed_roles=(TeamRole.OWNER, TeamRole.DEVELOPER),
                secret_key_only=True,
            )
        ),
    ],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> WebhookEventResponse:
    """One-click manual replay: re-queues a DELIVERED or DEAD_LETTERED event for delivery."""
    ev = (
        await db.execute(select(WebhookEvent).where(WebhookEvent.id == event_id).with_for_update())
    ).scalar_one_or_none()
    if ev is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Webhook event not found",
        )

    prev_status = ev.status.value
    ev.status = WebhookEventStatus.PENDING
    ev.next_retry_at = datetime.now(UTC)
    ev.last_error = None
    if ev.attempt_count >= ev.max_attempts:
        ev.max_attempts = ev.attempt_count + 3

    record_audit_log(
        db,
        merchant_id=principal.merchant_id,
        actor_user_id=principal.actor_user_id,
        actor_api_key_id=principal.actor_api_key_id,
        action="webhook_event.replayed",
        resource_type="webhook_event",
        resource_id=str(ev.id),
        ip_address=request.client.host if request.client else None,
        details={"previous_status": prev_status, "event_type": ev.event_type},
    )
    await db.flush()
    await db.refresh(ev)
    resp = (await _attach_deliveries(db, [ev]))[0]
    await db.commit()
    return resp
