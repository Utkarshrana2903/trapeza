import asyncio
import hashlib
import json
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Any
from uuid import UUID

from fastapi import HTTPException, status
from redis.asyncio import Redis
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import set_rls_merchant_context
from app.models.entities import IdempotencyRecord
from app.models.enums import IdempotencyStatus

IDEMPOTENCY_LOCK_TTL_SECONDS = 30
CONCURRENT_WAIT_ATTEMPTS = 25
CONCURRENT_WAIT_INTERVAL_SECONDS = 0.05

_RELEASE_LOCK_LUA = """
if redis.call("GET", KEYS[1]) == ARGV[1] then
    return redis.call("DEL", KEYS[1])
end
return 0
"""


@dataclass(frozen=True)
class IdempotencyGuardResult:
    is_replay: bool
    idempotency_key: str
    fingerprint: str
    lock_key: str
    lock_acquired: bool
    cached_status_code: int | None = None
    cached_body: dict[str, Any] | None = None


def compute_request_fingerprint(method: str, path: str, payload: dict[str, Any]) -> str:
    canonical = json.dumps(
        {"method": method.upper(), "path": path, "body": payload},
        sort_keys=True,
        separators=(",", ":"),
        default=str,
    )
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()


def _lock_key(merchant_id: UUID, idempotency_key: str) -> str:
    return f"idem:lock:{merchant_id}:{idempotency_key}"


async def _fetch_record(
    db: AsyncSession,
    *,
    merchant_id: UUID,
    idempotency_key: str,
) -> IdempotencyRecord | None:
    res = await db.execute(
        select(IdempotencyRecord).where(
            IdempotencyRecord.merchant_id == merchant_id,
            IdempotencyRecord.idempotency_key == idempotency_key,
        )
    )
    return res.scalar_one_or_none()


async def begin_idempotent_request(
    db: AsyncSession,
    redis: Redis,
    *,
    merchant_id: UUID,
    idempotency_key: str | None,
    method: str,
    path: str,
    payload: dict[str, Any],
) -> IdempotencyGuardResult:
    """Validate Idempotency-Key, detect payload tampering (409), or return cached replay."""
    if not idempotency_key or len(idempotency_key.strip()) < 4:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Idempotency-Key header (min 4 chars) is required for this endpoint",
        )

    clean_key = idempotency_key.strip()
    if len(clean_key) > 128:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Idempotency-Key header must be at most 128 characters",
        )

    fingerprint = compute_request_fingerprint(method, path, payload)
    lkey = _lock_key(merchant_id, clean_key)

    # 1. Fast-path check in PostgreSQL for already-completed requests
    existing = await _fetch_record(db, merchant_id=merchant_id, idempotency_key=clean_key)
    if existing is not None:
        if existing.request_fingerprint != fingerprint:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="Idempotency-Key already used with a different request payload",
            )
        if existing.status == IdempotencyStatus.COMPLETED and existing.response_body is not None:
            return IdempotencyGuardResult(
                is_replay=True,
                idempotency_key=clean_key,
                fingerprint=fingerprint,
                lock_key=lkey,
                lock_acquired=False,
                cached_status_code=existing.response_status_code or status.HTTP_200_OK,
                cached_body=existing.response_body,
            )

    # 2. Attempt atomic Redis SET NX lock storing the request fingerprint
    acquired = bool(await redis.set(lkey, fingerprint, nx=True, ex=IDEMPOTENCY_LOCK_TTL_SECONDS))
    if acquired:
        # Re-check PostgreSQL after acquiring lock in case another worker just committed
        await db.rollback()
        await set_rls_merchant_context(db, merchant_id)
        existing = await _fetch_record(db, merchant_id=merchant_id, idempotency_key=clean_key)
        if existing is not None:
            await release_idempotency_lock(redis, lock_key=lkey, fingerprint=fingerprint)
            if existing.request_fingerprint != fingerprint:
                raise HTTPException(
                    status_code=status.HTTP_409_CONFLICT,
                    detail="Idempotency-Key already used with a different request payload",
                )
            if (
                existing.status == IdempotencyStatus.COMPLETED
                and existing.response_body is not None
            ):
                return IdempotencyGuardResult(
                    is_replay=True,
                    idempotency_key=clean_key,
                    fingerprint=fingerprint,
                    lock_key=lkey,
                    lock_acquired=False,
                    cached_status_code=existing.response_status_code or status.HTTP_200_OK,
                    cached_body=existing.response_body,
                )

        return IdempotencyGuardResult(
            is_replay=False,
            idempotency_key=clean_key,
            fingerprint=fingerprint,
            lock_key=lkey,
            lock_acquired=True,
        )

    # 3. Another concurrent request currently holds the Redis lock
    inflight_fp = await redis.get(lkey)
    if inflight_fp is not None and str(inflight_fp) != fingerprint:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Idempotency-Key is currently in progress with a different request payload",
        )

    # Wait briefly for the winning in-flight request to commit so identical retries replay cleanly
    for _ in range(CONCURRENT_WAIT_ATTEMPTS):
        await asyncio.sleep(CONCURRENT_WAIT_INTERVAL_SECONDS)
        await db.rollback()
        await set_rls_merchant_context(db, merchant_id)
        existing = await _fetch_record(db, merchant_id=merchant_id, idempotency_key=clean_key)
        if existing is not None:
            if existing.request_fingerprint != fingerprint:
                raise HTTPException(
                    status_code=status.HTTP_409_CONFLICT,
                    detail="Idempotency-Key already used with a different request payload",
                )
            if (
                existing.status == IdempotencyStatus.COMPLETED
                and existing.response_body is not None
            ):
                return IdempotencyGuardResult(
                    is_replay=True,
                    idempotency_key=clean_key,
                    fingerprint=fingerprint,
                    lock_key=lkey,
                    lock_acquired=False,
                    cached_status_code=existing.response_status_code or status.HTTP_200_OK,
                    cached_body=existing.response_body,
                )

    raise HTTPException(
        status_code=status.HTTP_409_CONFLICT,
        detail="A request with this Idempotency-Key is still in progress; retry shortly",
    )


def attach_completed_idempotency_record(
    db: AsyncSession,
    *,
    merchant_id: UUID,
    guard: IdempotencyGuardResult,
    method: str,
    path: str,
    status_code: int,
    response_body: dict[str, Any],
) -> IdempotencyRecord:
    """Attach the completed idempotency record inside the SAME DB transaction as the mutation."""
    record = IdempotencyRecord(
        merchant_id=merchant_id,
        idempotency_key=guard.idempotency_key,
        request_method=method.upper(),
        request_path=path,
        request_fingerprint=guard.fingerprint,
        status=IdempotencyStatus.COMPLETED,
        response_status_code=status_code,
        response_body=response_body,
        locked_until=datetime.now(UTC) + timedelta(seconds=IDEMPOTENCY_LOCK_TTL_SECONDS),
    )
    db.add(record)
    return record


async def release_idempotency_lock(
    redis: Redis,
    *,
    lock_key: str,
    fingerprint: str,
) -> None:
    script = redis.register_script(_RELEASE_LOCK_LUA)
    await script(keys=[lock_key], args=[fingerprint])
