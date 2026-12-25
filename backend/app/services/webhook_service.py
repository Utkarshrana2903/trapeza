import json
import random
import time
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta

import httpx
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.metrics import record_webhook_delivery_metric
from app.core.security import sign_webhook_payload
from app.models.entities import WebhookDelivery, WebhookEndpoint, WebhookEvent
from app.models.enums import WebhookEventStatus

DEFAULT_RETRY_BASE_SECONDS = 5.0
DEFAULT_RETRY_MAX_SECONDS = 300.0
WEBHOOK_HTTP_TIMEOUT_SECONDS = 8.0


@dataclass(frozen=True)
class OutboxBatchSummary:
    picked: int
    delivered: int
    retrying: int
    dead_lettered: int


def mask_signing_secret(secret: str) -> str:
    if len(secret) <= 12:
        return "whsec_****"
    return f"{secret[:10]}...{secret[-4:]}"


def compute_backoff_seconds(
    attempt_number: int,
    *,
    base_seconds: float = DEFAULT_RETRY_BASE_SECONDS,
    max_seconds: float = DEFAULT_RETRY_MAX_SECONDS,
) -> float:
    """Compute exponential backoff with ±15% jitter to prevent retry thundering herds."""
    exp_delay = min(max_seconds, base_seconds * (2 ** max(0, attempt_number - 1)))
    jitter = random.uniform(0.85, 1.15)
    return round(exp_delay * jitter, 3)


def _endpoint_matches(endpoint: WebhookEndpoint, event: WebhookEvent) -> bool:
    if not endpoint.is_active or endpoint.mode != event.mode:
        return False
    subs = endpoint.subscribed_events or []
    return "*" in subs or event.event_type in subs


async def dispatch_single_event(
    db: AsyncSession,
    event: WebhookEvent,
    *,
    http_client: httpx.AsyncClient,
    retry_base_seconds: float = DEFAULT_RETRY_BASE_SECONDS,
) -> WebhookEventStatus:
    """Sign and deliver one outbox event to all matching active merchant endpoints."""
    ep_res = await db.execute(
        select(WebhookEndpoint).where(
            WebhookEndpoint.merchant_id == event.merchant_id,
            WebhookEndpoint.is_active.is_(True),
        )
    )
    endpoints = [ep for ep in ep_res.scalars().all() if _endpoint_matches(ep, event)]

    if not endpoints:
        # No active subscriber registered for this event type/mode -> mark delivered
        event.status = WebhookEventStatus.DELIVERED
        event.next_retry_at = None
        event.last_error = None
        record_webhook_delivery_metric("delivered")
        return WebhookEventStatus.DELIVERED

    raw_body = json.dumps(event.payload, separators=(",", ":"), sort_keys=True, default=str).encode(
        "utf-8"
    )
    next_attempt = event.attempt_count + 1
    timestamp = int(time.time())

    all_succeeded = True
    errors: list[str] = []

    for ep in endpoints:
        signature = sign_webhook_payload(ep.signing_secret, timestamp, raw_body)
        headers = {
            "Content-Type": "application/json",
            "User-Agent": "Trapeza-Webhooks/0.3",
            "X-Trapeza-Event-Id": str(event.id),
            "X-Trapeza-Event-Type": event.event_type,
            "X-Trapeza-Signature": signature,
            "X-Trapeza-Attempt": str(next_attempt),
        }
        started = time.perf_counter()
        http_status: int | None = None
        excerpt: str | None = None
        err_msg: str | None = None
        succeeded = False

        try:
            resp = await http_client.post(
                ep.url,
                content=raw_body,
                headers=headers,
                timeout=WEBHOOK_HTTP_TIMEOUT_SECONDS,
            )
            http_status = resp.status_code
            excerpt = resp.text[:500] if resp.text else ""
            if 200 <= resp.status_code < 300:
                succeeded = True
            else:
                err_msg = f"HTTP {resp.status_code}: {excerpt[:180]}"
        except Exception as exc:
            err_msg = f"{type(exc).__name__}: {str(exc)[:220]}"

        latency_ms = max(1, int((time.perf_counter() - started) * 1000))

        db.add(
            WebhookDelivery(
                merchant_id=event.merchant_id,
                webhook_event_id=event.id,
                endpoint_id=ep.id,
                attempt_number=next_attempt,
                http_status=http_status,
                latency_ms=latency_ms,
                request_headers={
                    "X-Trapeza-Event-Id": headers["X-Trapeza-Event-Id"],
                    "X-Trapeza-Event-Type": headers["X-Trapeza-Event-Type"],
                    "X-Trapeza-Signature": headers["X-Trapeza-Signature"],
                    "X-Trapeza-Attempt": headers["X-Trapeza-Attempt"],
                },
                response_body_excerpt=excerpt,
                error_message=err_msg,
                succeeded=succeeded,
            )
        )

        if not succeeded:
            all_succeeded = False
            errors.append(f"{ep.url} -> {err_msg}")

    event.attempt_count = next_attempt
    if all_succeeded:
        event.status = WebhookEventStatus.DELIVERED
        event.next_retry_at = None
        event.last_error = None
        record_webhook_delivery_metric("delivered")
        return WebhookEventStatus.DELIVERED

    event.last_error = "; ".join(errors)[:1000]
    if event.attempt_count >= event.max_attempts:
        event.status = WebhookEventStatus.DEAD_LETTERED
        event.next_retry_at = None
        record_webhook_delivery_metric("dead_lettered")
        return WebhookEventStatus.DEAD_LETTERED

    delay = compute_backoff_seconds(next_attempt, base_seconds=retry_base_seconds)
    event.status = WebhookEventStatus.PENDING
    event.next_retry_at = datetime.now(UTC) + timedelta(seconds=delay)
    record_webhook_delivery_metric("retrying")
    return WebhookEventStatus.PENDING


async def process_outbox_batch(
    db: AsyncSession,
    *,
    http_client: httpx.AsyncClient,
    batch_size: int = 25,
    retry_base_seconds: float = DEFAULT_RETRY_BASE_SECONDS,
) -> OutboxBatchSummary:
    """Claim due PENDING outbox events with SKIP LOCKED and dispatch them safely."""
    now = datetime.now(UTC)
    stmt = (
        select(WebhookEvent)
        .where(
            WebhookEvent.status == WebhookEventStatus.PENDING,
            (WebhookEvent.next_retry_at.is_(None) | (WebhookEvent.next_retry_at <= now)),
        )
        .order_by(WebhookEvent.created_at.asc())
        .limit(batch_size)
        .with_for_update(skip_locked=True)
    )
    events = list((await db.execute(stmt)).scalars().all())
    if not events:
        return OutboxBatchSummary(picked=0, delivered=0, retrying=0, dead_lettered=0)

    delivered = 0
    retrying = 0
    dead_lettered = 0

    for event in events:
        outcome = await dispatch_single_event(
            db,
            event,
            http_client=http_client,
            retry_base_seconds=retry_base_seconds,
        )
        if outcome == WebhookEventStatus.DELIVERED:
            delivered += 1
        elif outcome == WebhookEventStatus.DEAD_LETTERED:
            dead_lettered += 1
        else:
            retrying += 1

    await db.commit()
    return OutboxBatchSummary(
        picked=len(events),
        delivered=delivered,
        retrying=retrying,
        dead_lettered=dead_lettered,
    )
