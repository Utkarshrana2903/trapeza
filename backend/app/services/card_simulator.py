import time
from dataclasses import dataclass
from enum import StrEnum

from fastapi import HTTPException, status
from redis.asyncio import Redis


class CircuitState(StrEnum):
    CLOSED = "CLOSED"
    OPEN = "OPEN"
    HALF_OPEN = "HALF_OPEN"


class CardOutcome(StrEnum):
    SUCCEEDED = "SUCCEEDED"
    REQUIRES_ACTION = "REQUIRES_ACTION"
    DECLINED = "DECLINED"


@dataclass(frozen=True)
class CardAuthResult:
    outcome: CardOutcome
    network_ref: str
    card_last4: str
    failure_code: str | None = None
    failure_message: str | None = None


@dataclass(frozen=True)
class CircuitBreakerStatus:
    state: CircuitState
    failure_count: int
    failure_threshold: int
    open_until_epoch: float | None


CB_FAILURES_KEY = "cb:card_network:failures"
CB_OPEN_UNTIL_KEY = "cb:card_network:open_until"
CB_FAILURE_THRESHOLD = 3
CB_FAILURE_WINDOW_SECONDS = 60
CB_COOLDOWN_SECONDS = 15

# Test card presets shared across API tests and Hosted Checkout (Milestone 4)
PRESET_ALIASES: dict[str, str] = {
    "pm_card_visa": "4242424242424242",
    "success": "4242424242424242",
    "pm_card_insufficient_funds": "4000000000000002",
    "insufficient_funds": "4000000000000002",
    "pm_card_3ds": "4000000000003000",
    "3ds_challenge": "4000000000003000",
    "pm_card_timeout": "4000000000009999",
    "network_timeout": "4000000000009999",
}


def normalize_card_input(card_token_or_number: str) -> str:
    cleaned = card_token_or_number.strip().lower().replace(" ", "").replace("-", "")
    if cleaned in PRESET_ALIASES:
        return PRESET_ALIASES[cleaned]
    return cleaned


async def get_circuit_breaker_status(redis: Redis) -> CircuitBreakerStatus:
    now = time.time()
    open_until_raw = await redis.get(CB_OPEN_UNTIL_KEY)
    failures_raw = await redis.get(CB_FAILURES_KEY)
    failures = int(failures_raw) if failures_raw is not None else 0

    if open_until_raw is not None:
        open_until = float(open_until_raw)
        if now < open_until:
            return CircuitBreakerStatus(
                state=CircuitState.OPEN,
                failure_count=failures,
                failure_threshold=CB_FAILURE_THRESHOLD,
                open_until_epoch=open_until,
            )
        return CircuitBreakerStatus(
            state=CircuitState.HALF_OPEN,
            failure_count=failures,
            failure_threshold=CB_FAILURE_THRESHOLD,
            open_until_epoch=open_until,
        )

    return CircuitBreakerStatus(
        state=CircuitState.CLOSED,
        failure_count=failures,
        failure_threshold=CB_FAILURE_THRESHOLD,
        open_until_epoch=None,
    )


async def reset_circuit_breaker(redis: Redis) -> None:
    await redis.delete(CB_FAILURES_KEY, CB_OPEN_UNTIL_KEY)


async def _record_network_failure(redis: Redis) -> CircuitBreakerStatus:
    failures = int(await redis.incr(CB_FAILURES_KEY))
    await redis.expire(CB_FAILURES_KEY, CB_FAILURE_WINDOW_SECONDS)
    if failures >= CB_FAILURE_THRESHOLD:
        open_until = time.time() + CB_COOLDOWN_SECONDS
        await redis.set(CB_OPEN_UNTIL_KEY, str(open_until), ex=CB_COOLDOWN_SECONDS + 30)
        return CircuitBreakerStatus(
            state=CircuitState.OPEN,
            failure_count=failures,
            failure_threshold=CB_FAILURE_THRESHOLD,
            open_until_epoch=open_until,
        )
    return await get_circuit_breaker_status(redis)


async def _record_network_success(redis: Redis) -> None:
    await redis.delete(CB_FAILURES_KEY, CB_OPEN_UNTIL_KEY)


async def authorize_with_card_network(
    redis: Redis,
    *,
    payment_method: str,
    amount_minor: int,
    three_ds_authenticated: bool = False,
) -> CardAuthResult:
    """Execute simulated acquiring-bank authorization behind a Redis circuit breaker."""
    cb = await get_circuit_breaker_status(redis)
    if cb.state == CircuitState.OPEN:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail=(
                "Card processor circuit breaker is OPEN due to upstream bank timeouts; "
                "failing fast to protect gateway capacity"
            ),
            headers={"X-Circuit-Breaker": CircuitState.OPEN.value},
        )

    normalized = normalize_card_input(payment_method)
    last4 = normalized[-4:] if len(normalized) >= 4 else "0000"

    # Simulated upstream bank timeout -> infrastructure failure that trips circuit breaker
    if normalized.endswith("9999"):
        updated_cb = await _record_network_failure(redis)
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail=(
                f"Downstream acquiring bank timed out (circuit={updated_cb.state.value}, "
                f"failures={updated_cb.failure_count}/{updated_cb.failure_threshold})"
            ),
            headers={"X-Circuit-Breaker": updated_cb.state.value},
        )

    # Bank responded cleanly -> reset circuit breaker back to CLOSED
    await _record_network_success(redis)

    # Business decline: insufficient funds (healthy bank response, does NOT trip breaker)
    if normalized.endswith("0002"):
        return CardAuthResult(
            outcome=CardOutcome.DECLINED,
            network_ref=f"auth_dec_{int(time.time() * 1000)}",
            card_last4=last4,
            failure_code="insufficient_funds",
            failure_message="Issuing bank declined charge due to insufficient funds",
        )

    # 3DS authentication challenge unless already completed
    if normalized.endswith("3000") and not three_ds_authenticated:
        return CardAuthResult(
            outcome=CardOutcome.REQUIRES_ACTION,
            network_ref=f"auth_3ds_{int(time.time() * 1000)}",
            card_last4=last4,
            failure_code="three_ds_required",
            failure_message="Customer must complete 3D Secure verification to finalize payment",
        )

    _ = amount_minor
    return CardAuthResult(
        outcome=CardOutcome.SUCCEEDED,
        network_ref=f"auth_ok_{int(time.time() * 1000)}",
        card_last4=last4,
    )
