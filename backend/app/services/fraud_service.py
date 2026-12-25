import hashlib
import time
import uuid
from dataclasses import dataclass
from pathlib import Path
from typing import Any
from uuid import UUID

from redis.asyncio import Redis

from app.models.enums import FraudDecision

_LUA_PATH = Path(__file__).resolve().parent.parent / "lua" / "fraud_velocity.lua"
_VELOCITY_SCRIPT = _LUA_PATH.read_text(encoding="utf-8")

ATTEMPT_WINDOW_MS = 60_000  # 1 minute
FAILURE_WINDOW_MS = 300_000  # 5 minutes
HIGH_VALUE_REVIEW_PAISE = 5_000_000  # ₹50,000.00
EXTREME_VALUE_PAISE = 20_000_000  # ₹2,00,000.00
BLOCK_THRESHOLD = 70
REVIEW_THRESHOLD = 40


@dataclass(frozen=True)
class FraudAssessment:
    score: int
    decision: FraudDecision
    reasons: tuple[str, ...]
    ip_attempts_1m: int
    ip_failures_5m: int
    card_failures_5m: int


def _card_fingerprint(payment_method: str) -> str:
    cleaned = payment_method.strip().lower().replace(" ", "").replace("-", "")
    return hashlib.sha256(cleaned.encode("utf-8")).hexdigest()[:16]


def _velocity_keys(
    merchant_id: UUID,
    ip_address: str,
    card_fp: str,
) -> tuple[str, str, str]:
    safe_ip = ip_address.strip() or "unknown"
    return (
        f"fraud:ip_att:{merchant_id}:{safe_ip}",
        f"fraud:ip_fail:{merchant_id}:{safe_ip}",
        f"fraud:card_fail:{merchant_id}:{card_fp}",
    )


async def evaluate_payment_risk(
    redis: Redis,
    *,
    merchant_id: UUID,
    amount_minor: int,
    payment_method: str,
    ip_address: str | None,
) -> FraudAssessment:
    """Evaluate real-time Redis velocity signals and amount anomalies before authorization."""
    ip = ip_address or "127.0.0.1"
    card_fp = _card_fingerprint(payment_method)
    ip_att_key, ip_fail_key, card_fail_key = _velocity_keys(merchant_id, ip, card_fp)

    now_ms = int(time.time() * 1000)
    member_id = f"{now_ms}:{uuid.uuid4().hex}"

    script = redis.register_script(_VELOCITY_SCRIPT)
    raw: list[Any] = await script(
        keys=[ip_att_key, ip_fail_key, card_fail_key],
        args=[now_ms, ATTEMPT_WINDOW_MS, FAILURE_WINDOW_MS, member_id],
    )

    ip_attempts = int(raw[0])
    ip_failures = int(raw[1])
    card_failures = int(raw[2])

    score = 0
    reasons: list[str] = []

    if card_failures >= 3:
        score += 75
        reasons.append(f"card_failure_burst:{card_failures}_in_5m")
    elif card_failures == 2:
        score += 35
        reasons.append("card_repeated_failures:2_in_5m")

    if ip_failures >= 4:
        score += 70
        reasons.append(f"ip_failure_burst:{ip_failures}_in_5m")
    elif ip_failures >= 2:
        score += 25
        reasons.append(f"ip_recent_failures:{ip_failures}_in_5m")

    if ip_attempts >= 20:
        score += 45
        reasons.append(f"ip_velocity_spike:{ip_attempts}_in_1m")

    if amount_minor >= EXTREME_VALUE_PAISE:
        score += 50
        reasons.append("extreme_ticket_amount")
    elif amount_minor >= HIGH_VALUE_REVIEW_PAISE:
        score += 40
        reasons.append("high_ticket_amount")

    bounded_score = min(100, score)
    if bounded_score >= BLOCK_THRESHOLD:
        decision = FraudDecision.BLOCK
    elif bounded_score >= REVIEW_THRESHOLD:
        decision = FraudDecision.REVIEW
    else:
        decision = FraudDecision.ALLOW

    return FraudAssessment(
        score=bounded_score,
        decision=decision,
        reasons=tuple(reasons),
        ip_attempts_1m=ip_attempts,
        ip_failures_5m=ip_failures,
        card_failures_5m=card_failures,
    )


async def record_failed_payment_signal(
    redis: Redis,
    *,
    merchant_id: UUID,
    payment_method: str,
    ip_address: str | None,
) -> None:
    """Increment IP & card failure sliding windows when a charge declines or fails."""
    ip = ip_address or "127.0.0.1"
    card_fp = _card_fingerprint(payment_method)
    _ip_att_key, ip_fail_key, card_fail_key = _velocity_keys(merchant_id, ip, card_fp)

    now_ms = int(time.time() * 1000)
    member = f"{now_ms}:{uuid.uuid4().hex}"
    ttl_seconds = (FAILURE_WINDOW_MS // 1000) + 10

    pipe = redis.pipeline()
    pipe.zadd(ip_fail_key, {member: now_ms})
    pipe.expire(ip_fail_key, ttl_seconds)
    pipe.zadd(card_fail_key, {member: now_ms})
    pipe.expire(card_fail_key, ttl_seconds)
    await pipe.execute()


async def reset_fraud_signals(
    redis: Redis,
    *,
    merchant_id: UUID,
    ip_address: str | None = None,
) -> int:
    """Clear Redis velocity counters for a merchant (useful in tests and admin resets)."""
    pattern = f"fraud:*:{merchant_id}:{ip_address}" if ip_address else f"fraud:*:{merchant_id}:*"
    keys = [str(k) async for k in redis.scan_iter(match=pattern)]
    if not keys:
        return 0
    return int(await redis.delete(*keys))
