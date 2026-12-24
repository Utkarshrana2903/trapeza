from datetime import datetime
from typing import Any
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field

from app.models.enums import (
    AccountType,
    FraudDecision,
    JournalReferenceType,
    LedgerDirection,
    MerchantMode,
    PaymentIntentStatus,
    RefundStatus,
)


class PaymentIntentCreateRequest(BaseModel):
    amount_minor: int = Field(gt=0, le=100_000_000)
    currency: str = Field(default="INR", min_length=3, max_length=3)
    external_ref: str | None = Field(default=None, max_length=128)
    metadata: dict[str, Any] = Field(default_factory=dict)
    confirm: bool = False
    payment_method: str | None = Field(default=None, max_length=64)
    three_ds_authenticated: bool = False


class PaymentIntentConfirmRequest(BaseModel):
    payment_method: str = Field(default="pm_card_visa", min_length=4, max_length=64)
    three_ds_authenticated: bool = False


class PaymentIntentResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: UUID
    merchant_id: UUID
    external_ref: str | None
    amount_minor: int
    currency: str
    status: PaymentIntentStatus
    payment_method_hint: str | None
    failure_code: str | None
    failure_message: str | None
    fraud_score: int
    fraud_decision: FraudDecision
    mode: MerchantMode
    metadata: dict[str, Any] = Field(validation_alias="extra_metadata")
    client_secret: str
    journal_entry_id: UUID | None
    created_at: datetime
    updated_at: datetime


class RefundCreateRequest(BaseModel):
    payment_intent_id: UUID
    amount_minor: int | None = Field(default=None, gt=0)
    reason: str | None = Field(default="requested_by_customer", max_length=120)


class RefundResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: UUID
    merchant_id: UUID
    payment_intent_id: UUID
    amount_minor: int
    currency: str
    reason: str | None
    status: RefundStatus
    journal_entry_id: UUID | None
    created_at: datetime


class SplitAllocationItem(BaseModel):
    destination_account_code: str = Field(min_length=2, max_length=80)
    amount_minor: int = Field(gt=0)


class SplitTransferCreateRequest(BaseModel):
    reference_id: str = Field(min_length=2, max_length=128)
    description: str = Field(min_length=3, max_length=255)
    source_account_code: str = Field(default="2000_MERCHANT_PAYABLE", max_length=80)
    currency: str = Field(default="INR", min_length=3, max_length=3)
    allocations: list[SplitAllocationItem] = Field(min_length=1, max_length=20)
    enforce_source_balance: bool = True


class LedgerLineDetailResponse(BaseModel):
    id: UUID
    account_id: UUID
    account_code: str
    account_name: str
    account_type: AccountType
    direction: LedgerDirection
    amount_minor: int
    currency: str
    created_at: datetime


class JournalEntryDetailResponse(BaseModel):
    id: UUID
    merchant_id: UUID
    reference_type: JournalReferenceType
    reference_id: str
    description: str
    idempotency_key: str
    currency: str
    mode: MerchantMode
    posted_at: datetime
    total_debits_minor: int
    total_credits_minor: int
    lines: list[LedgerLineDetailResponse]


class SplitTransferResponse(BaseModel):
    journal_entry_id: UUID
    reference_id: str
    source_account_code: str
    total_amount_minor: int
    currency: str
    mode: MerchantMode
    posted_at: datetime
    lines: list[LedgerLineDetailResponse]


class LedgerAccountCreateRequest(BaseModel):
    code: str = Field(min_length=2, max_length=80)
    name: str = Field(min_length=2, max_length=160)
    account_type: AccountType
    sub_entity_ref: str | None = Field(default=None, max_length=128)
    currency: str = Field(default="INR", min_length=3, max_length=3)


class LedgerAccountBalanceResponse(BaseModel):
    id: UUID
    code: str
    name: str
    account_type: AccountType
    sub_entity_ref: str | None
    currency: str
    is_active: bool
    total_debits_minor: int
    total_credits_minor: int
    balance_minor: int


class TrialBalanceResponse(BaseModel):
    currency: str
    total_debits_minor: int
    total_credits_minor: int
    net_difference_minor: int
    is_balanced: bool
    journal_entry_count: int
    ledger_line_count: int


class CircuitBreakerResponse(BaseModel):
    state: str
    failure_count: int
    failure_threshold: int
    open_until_epoch: float | None
