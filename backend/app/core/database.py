from collections.abc import AsyncGenerator
from uuid import UUID

from sqlalchemy import text
from sqlalchemy.ext.asyncio import (
    AsyncSession,
    async_sessionmaker,
    create_async_engine,
)
from sqlalchemy.orm import DeclarativeBase

from app.core.config import settings

# Non-superuser runtime engine (enforces PostgreSQL Row-Level Security)
engine = create_async_engine(
    settings.database_url,
    echo=False,
    pool_size=20,
    max_overflow=30,
    pool_pre_ping=True,
)

# Privileged engine strictly for Alembic migrations and initial tenant seeding
admin_engine = create_async_engine(
    settings.database_admin_url,
    echo=False,
    pool_size=5,
    max_overflow=5,
    pool_pre_ping=True,
)

AsyncSessionLocal = async_sessionmaker(
    bind=engine,
    class_=AsyncSession,
    expire_on_commit=False,
    autoflush=False,
)

AdminSessionLocal = async_sessionmaker(
    bind=admin_engine,
    class_=AsyncSession,
    expire_on_commit=False,
    autoflush=False,
)


class Base(DeclarativeBase):
    pass


async def get_db() -> AsyncGenerator[AsyncSession, None]:
    async with AsyncSessionLocal() as session:
        try:
            yield session
        except Exception:
            await session.rollback()
            raise


async def set_rls_merchant_context(db: AsyncSession, merchant_id: UUID) -> None:
    """Bind transaction-local merchant tenant context for PostgreSQL RLS."""
    await db.execute(
        text("SELECT set_config('app.current_merchant_id', :mid, true)"),
        {"mid": str(merchant_id)},
    )


async def set_rls_user_context(db: AsyncSession, user_id: UUID) -> None:
    """Bind transaction-local user identity context for membership discovery."""
    await db.execute(
        text("SELECT set_config('app.current_user_id', :uid, true)"),
        {"uid": str(user_id)},
    )
