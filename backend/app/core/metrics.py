from prometheus_client import CONTENT_TYPE_LATEST, Counter, Gauge, Histogram, generate_latest

HTTP_REQUESTS_TOTAL = Counter(
    "trapeza_http_requests_total",
    "Total HTTP requests served by Trapeza API",
    ["method", "route", "status_code"],
)

HTTP_REQUEST_DURATION_SECONDS = Histogram(
    "trapeza_http_request_duration_seconds",
    "HTTP request latency distribution in seconds",
    ["method", "route"],
    buckets=(0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1.0, 2.5, 5.0),
)

PAYMENTS_TOTAL = Counter(
    "trapeza_payments_total",
    "Payment intent authorization outcomes by status and fraud verdict",
    ["status", "fraud_decision"],
)

LEDGER_VOLUME_MINOR_TOTAL = Counter(
    "trapeza_ledger_volume_minor_total",
    "Total posted double-entry ledger volume in minor currency units (paise)",
    ["reference_type", "currency"],
)

CIRCUIT_BREAKER_STATE = Gauge(
    "trapeza_circuit_breaker_state",
    "Card network circuit breaker state (0=CLOSED, 1=HALF_OPEN, 2=OPEN)",
)

WEBHOOK_DELIVERIES_TOTAL = Counter(
    "trapeza_webhook_deliveries_total",
    "Outbound webhook delivery outcomes processed by trapeza-worker",
    ["outcome"],
)

IDEMPOTENCY_REPLAYS_TOTAL = Counter(
    "trapeza_idempotency_replays_total",
    "Idempotent HTTP responses served directly from cache",
    ["route"],
)

_CB_STATE_MAP: dict[str, float] = {
    "CLOSED": 0.0,
    "HALF_OPEN": 1.0,
    "OPEN": 2.0,
}

# Initialize gauge to healthy CLOSED at startup
CIRCUIT_BREAKER_STATE.set(0.0)


def record_http_request(
    *,
    method: str,
    route: str,
    status_code: int,
    duration_seconds: float,
) -> None:
    HTTP_REQUESTS_TOTAL.labels(
        method=method,
        route=route,
        status_code=str(status_code),
    ).inc()
    HTTP_REQUEST_DURATION_SECONDS.labels(method=method, route=route).observe(
        max(0.0, duration_seconds)
    )


def record_payment_metric(*, status: str, fraud_decision: str) -> None:
    PAYMENTS_TOTAL.labels(status=status, fraud_decision=fraud_decision).inc()


def record_ledger_volume(
    *,
    reference_type: str,
    currency: str,
    amount_minor: int,
) -> None:
    if amount_minor > 0:
        LEDGER_VOLUME_MINOR_TOTAL.labels(
            reference_type=reference_type,
            currency=currency.upper(),
        ).inc(amount_minor)


def set_circuit_breaker_metric(state: str) -> None:
    CIRCUIT_BREAKER_STATE.set(_CB_STATE_MAP.get(state.upper(), 0.0))


def record_webhook_delivery_metric(outcome: str) -> None:
    WEBHOOK_DELIVERIES_TOTAL.labels(outcome=outcome.lower()).inc()


def record_idempotency_replay(route: str) -> None:
    IDEMPOTENCY_REPLAYS_TOTAL.labels(route=route).inc()


def render_prometheus_metrics() -> tuple[bytes, str]:
    return generate_latest(), CONTENT_TYPE_LATEST
