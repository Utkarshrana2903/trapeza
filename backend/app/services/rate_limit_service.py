import math
import time
import uuid
from dataclasses import dataclass
from pathlib import Path
from typing import Any
from uuid import UUID

from fastapi import HTTPException, Response, status
from redis.asyncio import Redis

_LUA_PATH = Path(__file__).resolve().parent.parent / "lua" / "rate_limit_sliding_window.lua"
_SLIDING_WINDOW_SCRIPT = _LUA_PATH.read_text(encoding="utf-8")


@dataclass(frozen=True)
class RateLimitResult:
    allowed: bool
    limit: int
    remaining: int
    reset_epoch_seconds: int
    retry_after_seconds: int


async def check_merchant_rate_limit(
    redis: Redis,
    *,
    merchant_id: UUID,
    limit_rpm: int,
    window_seconds: int = 60,
) -> RateLimitResult:
    """Atomically check and record a request against the merchant's sliding window."""
    key = f"rl:merchant:{merchant_id}"
    now_ms = int(time.time() * 1000)
    window_ms = window_seconds * 1000
    member_id = f"{now_ms}:{uuid.uuid4().hex}"

    script = redis.register_script(_SLIDING_WINDOW_SCRIPT)
    raw: list[Any] = await script(
        keys=[key],
        args=[now_ms, window_ms, limit_rpm, member_id],
    )

    allowed = int(raw[0]) == 1
    remaining = max(0, int(raw[1]))
    reset_ms = int(raw[2])
    limit = int(raw[3])
    reset_epoch = math.ceil(reset_ms / 1000)
    retry_after = max(1, math.ceil((reset_ms - now_ms) / 1000)) if not allowed else 0

    return RateLimitResult(
        allowed=allowed,
        limit=limit,
        remaining=remaining,
        reset_epoch_seconds=reset_epoch,
        retry_after_seconds=retry_after,
    )


def apply_rate_limit_headers(response: Response, result: RateLimitResult) -> None:
    response.headers["X-RateLimit-Limit"] = str(result.limit)
    response.headers["X-RateLimit-Remaining"] = str(result.remaining)
    response.headers["X-RateLimit-Reset"] = str(result.reset_epoch_seconds)


async def enforce_merchant_rate_limit(
    redis: Redis,
    response: Response,
    *,
    merchant_id: UUID,
    limit_rpm: int,
    window_seconds: int = 60,
) -> RateLimitResult:
    result = await check_merchant_rate_limit(
        redis,
        merchant_id=merchant_id,
        limit_rpm=limit_rpm,
        window_seconds=window_seconds,
    )
    apply_rate_limit_headers(response, result)
    if not result.allowed:
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail=(
                f"Rate limit exceeded ({result.limit} req/min). "
                f"Retry in {result.retry_after_seconds}s."
            ),
            headers={
                "X-RateLimit-Limit": str(result.limit),
                "X-RateLimit-Remaining": "0",
                "X-RateLimit-Reset": str(result.reset_epoch_seconds),
                "Retry-After": str(result.retry_after_seconds),
            },
        )
    return result
