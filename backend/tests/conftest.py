from collections.abc import AsyncIterator

import pytest_asyncio

from app.core.database import admin_engine, engine


@pytest_asyncio.fixture(autouse=True)
async def _dispose_db_pools() -> AsyncIterator[None]:
    yield
    await engine.dispose()
    await admin_engine.dispose()
