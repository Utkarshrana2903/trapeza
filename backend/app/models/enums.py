from enum import StrEnum


class MerchantStatus(StrEnum):
    ACTIVE = "ACTIVE"
    SUSPENDED = "SUSPENDED"


class MerchantMode(StrEnum):
    TEST = "TEST"
    LIVE = "LIVE"


class TeamRole(StrEnum):
    OWNER = "OWNER"
    DEVELOPER = "DEVELOPER"
    FINANCE = "FINANCE"


class ApiKeyType(StrEnum):
    PUBLISHABLE = "PUBLISHABLE"
    SECRET = "SECRET"


class AccountType(StrEnum):
    ASSET = "ASSET"
    LIABILITY = "LIABILITY"
    REVENUE = "REVENUE"
    EXPENSE = "EXPENSE"


class LedgerDirection(StrEnum):
    DEBIT = "DEBIT"
    CREDIT = "CREDIT"


class JournalReferenceType(StrEnum):
    PAYMENT = "PAYMENT"
    REFUND = "REFUND"
    SPLIT_TRANSFER = "SPLIT_TRANSFER"
    PAYOUT = "PAYOUT"
    ADJUSTMENT = "ADJUSTMENT"


class PaymentIntentStatus(StrEnum):
    REQUIRES_PAYMENT_METHOD = "REQUIRES_PAYMENT_METHOD"
    REQUIRES_ACTION = "REQUIRES_ACTION"
    PROCESSING = "PROCESSING"
    SUCCEEDED = "SUCCEEDED"
    FAILED = "FAILED"
    CANCELED = "CANCELED"


class FraudDecision(StrEnum):
    ALLOW = "ALLOW"
    REVIEW = "REVIEW"
    BLOCK = "BLOCK"


class RefundStatus(StrEnum):
    PENDING = "PENDING"
    SUCCEEDED = "SUCCEEDED"
    FAILED = "FAILED"


class IdempotencyStatus(StrEnum):
    IN_PROGRESS = "IN_PROGRESS"
    COMPLETED = "COMPLETED"
    FAILED = "FAILED"


class WebhookEventStatus(StrEnum):
    PENDING = "PENDING"
    DELIVERED = "DELIVERED"
    DEAD_LETTERED = "DEAD_LETTERED"
