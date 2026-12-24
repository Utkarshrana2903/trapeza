from datetime import datetime
from typing import Any
from uuid import UUID

from pydantic import BaseModel, ConfigDict, EmailStr, Field

from app.models.enums import (
    AccountType,
    ApiKeyType,
    MerchantMode,
    MerchantStatus,
    TeamRole,
)


class LedgerAccountSummary(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: UUID
    code: str
    name: str
    account_type: AccountType
    sub_entity_ref: str | None
    currency: str
    is_active: bool


class MerchantWorkspaceResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: UUID
    name: str
    slug: str
    mode_default: MerchantMode
    rate_limit_rpm: int
    status: MerchantStatus
    your_role: TeamRole
    ledger_accounts: list[LedgerAccountSummary]
    created_at: datetime


class TeamMemberResponse(BaseModel):
    user_id: UUID
    email: EmailStr
    full_name: str
    role: TeamRole
    joined_at: datetime


class ApiKeyCreateRequest(BaseModel):
    name: str = Field(min_length=2, max_length=120)
    key_type: ApiKeyType = ApiKeyType.SECRET
    mode: MerchantMode = MerchantMode.TEST
    scopes: list[str] = Field(
        default_factory=lambda: ["payments:read", "payments:write", "webhooks:read"]
    )


class ApiKeyResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: UUID
    merchant_id: UUID
    name: str
    key_prefix: str
    key_type: ApiKeyType
    mode: MerchantMode
    scopes: list[str]
    last_used_at: datetime | None
    revoked_at: datetime | None
    created_at: datetime


class ApiKeyCreatedResponse(ApiKeyResponse):
    raw_key: str


class ApiKeyWhoAmIResponse(BaseModel):
    api_key_id: UUID
    merchant_id: UUID
    merchant_name: str
    merchant_slug: str
    key_type: ApiKeyType
    mode: MerchantMode
    scopes: list[str]


class AuditLogResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: UUID
    merchant_id: UUID
    actor_user_id: UUID | None
    actor_api_key_id: UUID | None
    action: str
    resource_type: str
    resource_id: str
    ip_address: str | None
    details: dict[str, Any]
    created_at: datetime
