import time
import uuid
from collections.abc import AsyncIterator, Awaitable, Callable
from contextlib import asynccontextmanager
from typing import Annotated

import structlog
from fastapi import Depends, FastAPI, Request, Response
from fastapi.middleware.cors import CORSMiddleware
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.v1.api_keys import router as api_keys_router
from app.api.v1.auth import router as auth_router
from app.api.v1.ledger import router as ledger_router
from app.api.v1.merchants import router as merchants_router
from app.api.v1.payments import router as payments_router
from app.api.v1.refunds import router as refunds_router
from app.api.v1.transfers import router as transfers_router
from app.api.v1.webhooks import router as webhooks_router
from app.core.config import settings
from app.core.database import admin_engine, engine, get_db
from app.core.metrics import (
    record_http_request,
    record_idempotency_replay,
    render_prometheus_metrics,
)
from app.core.redis import redis_client
from app.core.telemetry import configure_logging, get_current_trace_id, setup_telemetry

configure_logging("trapeza-api")
log = structlog.get_logger("trapeza.api")


@asynccontextmanager
async def lifespan(_app: FastAPI) -> AsyncIterator[None]:
    log.info("trapeza_api_started", version="0.4.0", environment=settings.environment)
    yield
    await redis_client.aclose()
    await engine.dispose()
    await admin_engine.dispose()


app = FastAPI(
    title=f"{settings.app_name} API",
    version="0.4.0",
    description="Multi-Tenant Payment Gateway, Immutable Double-Entry Ledger & Webhook Platform",
    lifespan=lifespan,
)

setup_telemetry(
    "trapeza-api",
    app=app,
    sync_engines=[engine.sync_engine, admin_engine.sync_engine],
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=[
        "http://localhost:3005",
        "http://127.0.0.1:3005",
        "http://localhost:3000",
        "http://localhost:8080",
    ],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
    expose_headers=[
        "X-RateLimit-Limit",
        "X-RateLimit-Remaining",
        "X-RateLimit-Reset",
        "X-Idempotency-Replayed",
        "X-Circuit-Breaker",
        "X-Request-Id",
        "X-Trace-Id",
    ],
)


@app.middleware("http")
async def observability_middleware(
    request: Request,
    call_next: Callable[[Request], Awaitable[Response]],
) -> Response:
    request_id = request.headers.get("X-Request-Id") or uuid.uuid4().hex
    started = time.perf_counter()
    structlog.contextvars.clear_contextvars()
    structlog.contextvars.bind_contextvars(
        request_id=request_id,
        method=request.method,
        path=request.url.path,
    )

    try:
        response = await call_next(request)
    except Exception:
        duration = time.perf_counter() - started
        route_obj = request.scope.get("route")
        route_path = getattr(route_obj, "path", request.url.path)
        record_http_request(
            method=request.method,
            route=str(route_path),
            status_code=500,
            duration_seconds=duration,
        )
        log.exception("http_request_unhandled_error", duration_ms=round(duration * 1000, 2))
        raise

    duration = time.perf_counter() - started
    route_obj = request.scope.get("route")
    route_path = str(getattr(route_obj, "path", request.url.path))

    if route_path != "/metrics":
        record_http_request(
            method=request.method,
            route=route_path,
            status_code=response.status_code,
            duration_seconds=duration,
        )
        if response.headers.get("X-Idempotency-Replayed") == "true":
            record_idempotency_replay(route_path)

    response.headers["X-Request-Id"] = request_id
    trace_id = get_current_trace_id()
    if trace_id:
        response.headers["X-Trace-Id"] = trace_id

    if route_path not in ("/metrics", "/health"):
        log.info(
            "http_request_completed",
            route=route_path,
            status_code=response.status_code,
            duration_ms=round(duration * 1000, 2),
        )
    return response


app.include_router(auth_router, prefix="/api/v1")
app.include_router(merchants_router, prefix="/api/v1")
app.include_router(api_keys_router, prefix="/api/v1")
app.include_router(payments_router, prefix="/api/v1")
app.include_router(refunds_router, prefix="/api/v1")
app.include_router(transfers_router, prefix="/api/v1")
app.include_router(ledger_router, prefix="/api/v1")
app.include_router(webhooks_router, prefix="/api/v1")


@app.get("/health", tags=["Health"])
async def health_check(db: Annotated[AsyncSession, Depends(get_db)]) -> dict[str, str]:
    role_res = await db.execute(text("SELECT current_user"))
    db_user = str(role_res.scalar_one())
    pong = await redis_client.ping()
    return {
        "status": "ok",
        "service": settings.app_name,
        "version": "0.4.0",
        "postgres": "connected",
        "db_role": db_user,
        "redis": "connected" if pong else "error",
    }


@app.get("/metrics", tags=["Observability"], include_in_schema=False)
async def prometheus_metrics() -> Response:
    body, content_type = render_prometheus_metrics()
    return Response(content=body, media_type=content_type)
