from typing import Any
from uuid import UUID

from sqlalchemy.ext.asyncio import AsyncSession

from app.models.entities import AuditLog


def record_audit_log(
    db: AsyncSession,
    *,
    merchant_id: UUID,
    action: str,
    resource_type: str,
    resource_id: str,
    actor_user_id: UUID | None = None,
    actor_api_key_id: UUID | None = None,
    ip_address: str | None = None,
    details: dict[str, Any] | None = None,
) -> AuditLog:
    """Attach an append-only audit record to the active merchant-scoped DB transaction."""
    entry = AuditLog(
        merchant_id=merchant_id,
        actor_user_id=actor_user_id,
        actor_api_key_id=actor_api_key_id,
        action=action,
        resource_type=resource_type,
        resource_id=resource_id,
        ip_address=ip_address,
        details=details or {},
    )
    db.add(entry)
    return entry
