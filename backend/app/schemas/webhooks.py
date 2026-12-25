from datetime import datetime
from typing import Any
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field

from app.models.enums import MerchantMode, WebhookEventStatus


class WebhookEndpointCreateRequest(BaseModel):
    url: str = Field(min_length=8, max_length=500)
    description: str | None = Field(default=None, max_length=255)
    subscribed_events: list[str] = Field(
        default_factory=lambda: [
            "payment.succeeded",
            "payment.failed",
            "refund.created",
            "transfer.settled",
        ]
    )
    mode: MerchantMode = MerchantMode.TEST


class WebhookEndpointUpdateRequest(BaseModel):
    url: str | None = Field(default=None, min_length=8, max_length=500)
    description: str | None = Field(default=None, max_length=255)
    subscribed_events: list[str] | None = None
    is_active: bool | None = None


class WebhookEndpointResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: UUID
    merchant_id: UUID
    url: str
    description: str | None
    signing_secret_preview: str
    subscribed_events: list[str]
    is_active: bool
    mode: MerchantMode
    created_at: datetime


class WebhookEndpointSecretResponse(WebhookEndpointResponse):
    signing_secret: str


class WebhookDeliveryResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: UUID
    webhook_event_id: UUID
    endpoint_id: UUID
    attempt_number: int
    http_status: int | None
    latency_ms: int | None
    request_headers: dict[str, Any]
    response_body_excerpt: str | None
    error_message: str | None
    succeeded: bool
    delivered_at: datetime


class WebhookEventResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: UUID
    merchant_id: UUID
    event_type: str
    payload: dict[str, Any]
    status: WebhookEventStatus
    attempt_count: int
    max_attempts: int
    next_retry_at: datetime | None
    last_error: str | None
    mode: MerchantMode
    created_at: datetime
    deliveries: list[WebhookDeliveryResponse] = []


class MerchantReconciliationItem(BaseModel):
    merchant_id: UUID
    merchant_slug: str
    currency: str
    total_debits_minor: int
    total_credits_minor: int
    net_difference_minor: int
    is_balanced: bool
    journal_entry_count: int
    ledger_line_count: int


class ReconciliationReportResponse(BaseModel):
    checked_at: datetime
    currency: str
    total_debits_minor: int
    total_credits_minor: int
    net_difference_minor: int
    is_balanced: bool
    unbalanced_journal_entries: int
    orphan_journal_entries: int
    merchant_count: int
    merchants: list[MerchantReconciliationItem]
