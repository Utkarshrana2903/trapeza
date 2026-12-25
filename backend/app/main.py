from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from typing import Annotated

from fastapi import Depends, FastAPI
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
from app.core.redis import redis_client


@asynccontextmanager
async def lifespan(_app: FastAPI) -> AsyncIterator[None]:
    yield
    await redis_client.aclose()
    await engine.dispose()
    await admin_engine.dispose()


app = FastAPI(
    title=f"{settings.app_name} API",
    version="0.3.0",
    description="Multi-Tenant Payment Gateway, Immutable Double-Entry Ledger & Webhook Platform",
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=[
        "http://localhost:3005",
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
    ],
)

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
        "version": "0.3.0",
        "postgres": "connected",
        "db_role": db_user,
        "redis": "connected" if pong else "error",
    }
