import secrets
from datetime import UTC, datetime
from typing import Any
from uuid import UUID

from fastapi import HTTPException, status
from redis.asyncio import Redis
from sqlalchemy import case, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.deps import PrincipalContext
from app.core.metrics import (
    record_ledger_volume,
    record_payment_metric,
    set_circuit_breaker_metric,
)
from app.models.entities import (
    JournalEntry,
    LedgerAccount,
    LedgerLine,
    PaymentIntent,
    Refund,
    WebhookEvent,
)
from app.models.enums import (
    FraudDecision,
    JournalReferenceType,
    LedgerDirection,
    PaymentIntentStatus,
    RefundStatus,
    WebhookEventStatus,
)
from app.schemas.payments import (
    JournalEntryDetailResponse,
    LedgerLineDetailResponse,
    PaymentIntentConfirmRequest,
    PaymentIntentCreateRequest,
    PaymentIntentResponse,
    RefundCreateRequest,
    RefundResponse,
    SplitTransferCreateRequest,
    SplitTransferResponse,
)
from app.services.audit_service import record_audit_log
from app.services.card_simulator import CardOutcome, authorize_with_card_network
from app.services.fraud_service import (
    evaluate_payment_risk,
    record_failed_payment_signal,
)
from app.services.idempotency_service import (
    IdempotencyGuardResult,
    attach_completed_idempotency_record,
)
from app.services.ledger_service import (
    PostingLine,
    calculate_platform_fee_minor,
    compute_normal_balance,
    get_accounts_by_codes,
    post_journal_entry,
)


def _enqueue_outbox_event(
    db: AsyncSession,
    *,
    principal: PrincipalContext,
    event_type: str,
    data: dict[str, Any],
) -> WebhookEvent:
    """Write webhook event inside the active ACID transaction (Transactional Outbox)."""
    event = WebhookEvent(
        merchant_id=principal.merchant_id,
        event_type=event_type,
        payload={
            "event_type": event_type,
            "merchant_id": str(principal.merchant_id),
            "mode": principal.mode.value,
            "created_at": datetime.now(UTC).isoformat(),
            "data": data,
        },
        status=WebhookEventStatus.PENDING,
        next_retry_at=datetime.now(UTC),
        mode=principal.mode,
    )
    db.add(event)
    return event


async def _load_journal_detail(
    db: AsyncSession,
    journal_entry_id: UUID,
) -> JournalEntryDetailResponse:
    je_res = await db.execute(select(JournalEntry).where(JournalEntry.id == journal_entry_id))
    je = je_res.scalar_one()

    rows = (
        await db.execute(
            select(LedgerLine, LedgerAccount)
            .join(LedgerAccount, LedgerAccount.id == LedgerLine.account_id)
            .where(LedgerLine.journal_entry_id == journal_entry_id)
            .order_by(LedgerLine.direction.asc(), LedgerAccount.code.asc())
        )
    ).all()

    line_models: list[LedgerLineDetailResponse] = []
    debits = 0
    credits = 0
    for line, acc in rows:
        if line.direction == LedgerDirection.DEBIT:
            debits += line.amount_minor
        else:
            credits += line.amount_minor
        line_models.append(
            LedgerLineDetailResponse(
                id=line.id,
                account_id=acc.id,
                account_code=acc.code,
                account_name=acc.name,
                account_type=acc.account_type,
                direction=line.direction,
                amount_minor=line.amount_minor,
                currency=line.currency,
                created_at=line.created_at,
            )
        )

    return JournalEntryDetailResponse(
        id=je.id,
        merchant_id=je.merchant_id,
        reference_type=je.reference_type,
        reference_id=je.reference_id,
        description=je.description,
        idempotency_key=je.idempotency_key,
        currency=je.currency,
        mode=je.mode,
        posted_at=je.posted_at,
        total_debits_minor=debits,
        total_credits_minor=credits,
        lines=line_models,
    )


async def _authorize_and_post_payment(
    db: AsyncSession,
    redis: Redis,
    *,
    principal: PrincipalContext,
    pi: PaymentIntent,
    payment_method: str,
    three_ds_authenticated: bool,
    ledger_idem_key: str,
    ip_address: str | None,
) -> None:
    # 1. Real-time Redis fraud & velocity check prior to card network call
    risk = await evaluate_payment_risk(
        redis,
        merchant_id=principal.merchant_id,
        amount_minor=pi.amount_minor,
        payment_method=payment_method,
        ip_address=ip_address,
    )
    pi.fraud_score = risk.score
    pi.fraud_decision = risk.decision
    if risk.reasons:
        pi.extra_metadata = {**pi.extra_metadata, "fraud_reasons": list(risk.reasons)}

    if risk.decision == FraudDecision.BLOCK:
        record_payment_metric(
            status=PaymentIntentStatus.FAILED.value, fraud_decision=risk.decision.value
        )
        pi.status = PaymentIntentStatus.FAILED
        pi.failure_code = "fraud_blocked"
        pi.failure_message = (
            f"Blocked by real-time velocity engine "
            f"(score={risk.score}, signals={', '.join(risk.reasons)})"
        )
        _enqueue_outbox_event(
            db,
            principal=principal,
            event_type="payment.failed",
            data={
                "payment_intent_id": str(pi.id),
                "external_ref": pi.external_ref,
                "amount_minor": pi.amount_minor,
                "currency": pi.currency,
                "failure_code": pi.failure_code,
                "failure_message": pi.failure_message,
                "fraud_score": pi.fraud_score,
                "fraud_decision": pi.fraud_decision.value,
            },
        )
        return

    # 2. Authorize against circuit-breaker card simulator
    try:
        auth = await authorize_with_card_network(
            redis,
            payment_method=payment_method,
            amount_minor=pi.amount_minor,
            three_ds_authenticated=three_ds_authenticated,
        )
        set_circuit_breaker_metric("CLOSED")
    except HTTPException as exc:
        if exc.status_code == status.HTTP_503_SERVICE_UNAVAILABLE:
            set_circuit_breaker_metric("OPEN")
        raise
    pi.payment_method_hint = f"card_****_{auth.card_last4}"

    if auth.outcome == CardOutcome.REQUIRES_ACTION:
        pi.status = PaymentIntentStatus.REQUIRES_ACTION
        record_payment_metric(status=pi.status.value, fraud_decision=pi.fraud_decision.value)
        pi.failure_code = auth.failure_code
        pi.failure_message = auth.failure_message
        return

    if auth.outcome == CardOutcome.DECLINED:
        await record_failed_payment_signal(
            redis,
            merchant_id=principal.merchant_id,
            payment_method=payment_method,
            ip_address=ip_address,
        )
        pi.status = PaymentIntentStatus.FAILED
        pi.failure_code = auth.failure_code
        record_payment_metric(status=pi.status.value, fraud_decision=pi.fraud_decision.value)
        pi.failure_message = auth.failure_message
        _enqueue_outbox_event(
            db,
            principal=principal,
            event_type="payment.failed",
            data={
                "payment_intent_id": str(pi.id),
                "external_ref": pi.external_ref,
                "amount_minor": pi.amount_minor,
                "currency": pi.currency,
                "failure_code": pi.failure_code,
                "failure_message": pi.failure_message,
                "fraud_score": pi.fraud_score,
                "fraud_decision": pi.fraud_decision.value,
            },
        )
        return

    # 3. SUCCEEDED -> Post balanced double-entry journal entry (Clearing -> Merchant + Fee)
    accounts = await get_accounts_by_codes(
        db,
        codes=["1000_CARD_CLEARING", "2000_MERCHANT_PAYABLE", "4000_PLATFORM_FEES"],
        currency=pi.currency,
    )
    fee_minor = calculate_platform_fee_minor(pi.amount_minor)
    merchant_net_minor = pi.amount_minor - fee_minor

    lines = [
        PostingLine(
            account_id=accounts["1000_CARD_CLEARING"].id,
            direction=LedgerDirection.DEBIT,
            amount_minor=pi.amount_minor,
        ),
        PostingLine(
            account_id=accounts["2000_MERCHANT_PAYABLE"].id,
            direction=LedgerDirection.CREDIT,
            amount_minor=merchant_net_minor,
        ),
    ]
    if fee_minor > 0:
        lines.append(
            PostingLine(
                account_id=accounts["4000_PLATFORM_FEES"].id,
                direction=LedgerDirection.CREDIT,
                amount_minor=fee_minor,
            )
        )

    je = await post_journal_entry(
        db,
        merchant_id=principal.merchant_id,
        reference_type=JournalReferenceType.PAYMENT,
        reference_id=str(pi.id),
        description=f"Payment capture {pi.external_ref or pi.id}",
        idempotency_key=ledger_idem_key,
        lines=lines,
        currency=pi.currency,
        mode=principal.mode,
    )

    pi.status = PaymentIntentStatus.SUCCEEDED
    pi.failure_code = None
    record_payment_metric(status=pi.status.value, fraud_decision=pi.fraud_decision.value)
    record_ledger_volume(
        reference_type=JournalReferenceType.PAYMENT.value,
        currency=pi.currency,
        amount_minor=pi.amount_minor,
    )
    pi.failure_message = None
    pi.journal_entry_id = je.id

    _enqueue_outbox_event(
        db,
        principal=principal,
        event_type="payment.succeeded",
        data={
            "payment_intent_id": str(pi.id),
            "payment_provider_ref": str(pi.id),
            "external_ref": pi.external_ref,
            "amount_minor": pi.amount_minor,
            "fee_minor": fee_minor,
            "net_merchant_minor": merchant_net_minor,
            "currency": pi.currency,
            "journal_entry_id": str(je.id),
            "fraud_score": pi.fraud_score,
            "fraud_decision": pi.fraud_decision.value,
        },
    )


async def create_payment_intent(
    db: AsyncSession,
    redis: Redis,
    *,
    principal: PrincipalContext,
    payload: PaymentIntentCreateRequest,
    guard: IdempotencyGuardResult,
    request_path: str,
    ip_address: str | None,
) -> PaymentIntentResponse:
    currency = payload.currency.upper()
    pi = PaymentIntent(
        merchant_id=principal.merchant_id,
        external_ref=payload.external_ref,
        amount_minor=payload.amount_minor,
        currency=currency,
        status=PaymentIntentStatus.REQUIRES_PAYMENT_METHOD,
        mode=principal.mode,
        extra_metadata=payload.metadata,
        client_secret=f"pi_secret_{secrets.token_hex(20)}",
    )
    db.add(pi)
    await db.flush()

    if payload.confirm:
        await _authorize_and_post_payment(
            db,
            redis,
            principal=principal,
            pi=pi,
            payment_method=payload.payment_method or "pm_card_visa",
            three_ds_authenticated=payload.three_ds_authenticated,
            ledger_idem_key=f"pi-capture:{pi.id}",
            ip_address=ip_address,
        )

    record_audit_log(
        db,
        merchant_id=principal.merchant_id,
        actor_user_id=principal.actor_user_id,
        actor_api_key_id=principal.actor_api_key_id,
        action="payment_intent.created",
        resource_type="payment_intent",
        resource_id=str(pi.id),
        ip_address=ip_address,
        details={
            "amount_minor": pi.amount_minor,
            "currency": pi.currency,
            "status": pi.status.value,
            "fraud_decision": pi.fraud_decision.value,
            "external_ref": pi.external_ref,
        },
    )

    await db.flush()
    await db.refresh(pi)
    resp = PaymentIntentResponse.model_validate(pi)
    attach_completed_idempotency_record(
        db,
        merchant_id=principal.merchant_id,
        guard=guard,
        method="POST",
        path=request_path,
        status_code=status.HTTP_201_CREATED,
        response_body=resp.model_dump(mode="json"),
    )
    await db.commit()
    return resp


async def confirm_payment_intent(
    db: AsyncSession,
    redis: Redis,
    *,
    principal: PrincipalContext,
    payment_intent_id: UUID,
    payload: PaymentIntentConfirmRequest,
    guard: IdempotencyGuardResult,
    request_path: str,
    ip_address: str | None,
) -> PaymentIntentResponse:
    res = await db.execute(
        select(PaymentIntent).where(PaymentIntent.id == payment_intent_id).with_for_update()
    )
    pi = res.scalar_one_or_none()
    if pi is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="PaymentIntent not found",
        )

    confirmable = {
        PaymentIntentStatus.REQUIRES_PAYMENT_METHOD,
        PaymentIntentStatus.REQUIRES_ACTION,
        PaymentIntentStatus.FAILED,
    }
    if pi.status not in confirmable:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=f"Cannot confirm PaymentIntent in status {pi.status.value}",
        )

    await _authorize_and_post_payment(
        db,
        redis,
        principal=principal,
        pi=pi,
        payment_method=payload.payment_method,
        three_ds_authenticated=payload.three_ds_authenticated,
        ledger_idem_key=f"pi-capture:{pi.id}",
        ip_address=ip_address,
    )

    record_audit_log(
        db,
        merchant_id=principal.merchant_id,
        actor_user_id=principal.actor_user_id,
        actor_api_key_id=principal.actor_api_key_id,
        action="payment_intent.confirmed",
        resource_type="payment_intent",
        resource_id=str(pi.id),
        ip_address=ip_address,
        details={
            "status": pi.status.value,
            "failure_code": pi.failure_code,
            "fraud_decision": pi.fraud_decision.value,
        },
    )

    await db.flush()
    await db.refresh(pi)
    resp = PaymentIntentResponse.model_validate(pi)
    attach_completed_idempotency_record(
        db,
        merchant_id=principal.merchant_id,
        guard=guard,
        method="POST",
        path=request_path,
        status_code=status.HTTP_200_OK,
        response_body=resp.model_dump(mode="json"),
    )
    await db.commit()
    return resp


async def cancel_payment_intent(
    db: AsyncSession,
    *,
    principal: PrincipalContext,
    payment_intent_id: UUID,
    guard: IdempotencyGuardResult,
    request_path: str,
    ip_address: str | None,
) -> PaymentIntentResponse:
    res = await db.execute(
        select(PaymentIntent).where(PaymentIntent.id == payment_intent_id).with_for_update()
    )
    pi = res.scalar_one_or_none()
    if pi is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="PaymentIntent not found",
        )

    cancelable = {
        PaymentIntentStatus.REQUIRES_PAYMENT_METHOD,
        PaymentIntentStatus.REQUIRES_ACTION,
        PaymentIntentStatus.FAILED,
    }
    if pi.status not in cancelable:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=f"Cannot cancel PaymentIntent in status {pi.status.value}",
        )

    pi.status = PaymentIntentStatus.CANCELED
    record_audit_log(
        db,
        merchant_id=principal.merchant_id,
        actor_user_id=principal.actor_user_id,
        actor_api_key_id=principal.actor_api_key_id,
        action="payment_intent.canceled",
        resource_type="payment_intent",
        resource_id=str(pi.id),
        ip_address=ip_address,
        details={"external_ref": pi.external_ref},
    )

    await db.flush()
    await db.refresh(pi)
    resp = PaymentIntentResponse.model_validate(pi)
    attach_completed_idempotency_record(
        db,
        merchant_id=principal.merchant_id,
        guard=guard,
        method="POST",
        path=request_path,
        status_code=status.HTTP_200_OK,
        response_body=resp.model_dump(mode="json"),
    )
    await db.commit()
    return resp


async def create_refund(
    db: AsyncSession,
    *,
    principal: PrincipalContext,
    payload: RefundCreateRequest,
    guard: IdempotencyGuardResult,
    request_path: str,
    ip_address: str | None,
) -> RefundResponse:
    pi_res = await db.execute(
        select(PaymentIntent).where(PaymentIntent.id == payload.payment_intent_id).with_for_update()
    )
    pi = pi_res.scalar_one_or_none()
    if pi is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="PaymentIntent not found",
        )
    if pi.status != PaymentIntentStatus.SUCCEEDED:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Only SUCCEEDED payments can be refunded (current status: {pi.status.value})",
        )

    refunded_so_far = int(
        (
            await db.execute(
                select(func.coalesce(func.sum(Refund.amount_minor), 0)).where(
                    Refund.payment_intent_id == pi.id,
                    Refund.status == RefundStatus.SUCCEEDED,
                )
            )
        ).scalar_one()
    )
    remaining_refundable = pi.amount_minor - refunded_so_far
    refund_amount = (
        payload.amount_minor if payload.amount_minor is not None else remaining_refundable
    )

    if refund_amount <= 0 or refund_amount > remaining_refundable:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=(
                f"Refund amount ({refund_amount} paise) exceeds remaining refundable "
                f"balance ({remaining_refundable} paise)"
            ),
        )

    accounts = await get_accounts_by_codes(
        db,
        codes=["1000_CARD_CLEARING", "2000_MERCHANT_PAYABLE"],
        currency=pi.currency,
    )

    refund = Refund(
        merchant_id=principal.merchant_id,
        payment_intent_id=pi.id,
        amount_minor=refund_amount,
        currency=pi.currency,
        reason=payload.reason,
        status=RefundStatus.SUCCEEDED,
    )
    db.add(refund)
    await db.flush()

    je = await post_journal_entry(
        db,
        merchant_id=principal.merchant_id,
        reference_type=JournalReferenceType.REFUND,
        reference_id=str(refund.id),
        description=f"Refund for payment {pi.external_ref or pi.id}",
        idempotency_key=f"refund:{guard.idempotency_key}",
        lines=[
            PostingLine(
                account_id=accounts["2000_MERCHANT_PAYABLE"].id,
                direction=LedgerDirection.DEBIT,
                amount_minor=refund_amount,
            ),
            PostingLine(
                account_id=accounts["1000_CARD_CLEARING"].id,
                direction=LedgerDirection.CREDIT,
                amount_minor=refund_amount,
            ),
        ],
        currency=pi.currency,
        mode=principal.mode,
    )
    refund.journal_entry_id = je.id
    record_ledger_volume(
        reference_type=JournalReferenceType.REFUND.value,
        currency=pi.currency,
        amount_minor=refund_amount,
    )

    _enqueue_outbox_event(
        db,
        principal=principal,
        event_type="refund.created",
        data={
            "refund_id": str(refund.id),
            "payment_intent_id": str(pi.id),
            "external_ref": pi.external_ref,
            "amount_minor": refund.amount_minor,
            "currency": refund.currency,
            "reason": refund.reason,
            "journal_entry_id": str(je.id),
        },
    )

    record_audit_log(
        db,
        merchant_id=principal.merchant_id,
        actor_user_id=principal.actor_user_id,
        actor_api_key_id=principal.actor_api_key_id,
        action="refund.created",
        resource_type="refund",
        resource_id=str(refund.id),
        ip_address=ip_address,
        details={
            "payment_intent_id": str(pi.id),
            "amount_minor": refund.amount_minor,
            "currency": refund.currency,
        },
    )

    await db.flush()
    await db.refresh(refund)
    resp = RefundResponse.model_validate(refund)
    attach_completed_idempotency_record(
        db,
        merchant_id=principal.merchant_id,
        guard=guard,
        method="POST",
        path=request_path,
        status_code=status.HTTP_201_CREATED,
        response_body=resp.model_dump(mode="json"),
    )
    await db.commit()
    return resp


async def create_split_transfer(
    db: AsyncSession,
    *,
    principal: PrincipalContext,
    payload: SplitTransferCreateRequest,
    guard: IdempotencyGuardResult,
    request_path: str,
    ip_address: str | None,
) -> SplitTransferResponse:
    currency = payload.currency.upper()
    dest_codes = [item.destination_account_code for item in payload.allocations]
    if payload.source_account_code in dest_codes:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Source account cannot also appear as a split destination account",
        )

    all_codes = [payload.source_account_code, *dest_codes]
    accounts = await get_accounts_by_codes(db, codes=all_codes, currency=currency)
    source_acc = accounts[payload.source_account_code]
    total_split = sum(item.amount_minor for item in payload.allocations)

    if payload.enforce_source_balance:
        await db.execute(
            select(LedgerAccount.id).where(LedgerAccount.id == source_acc.id).with_for_update()
        )
        debit_expr = func.coalesce(
            func.sum(
                case(
                    (LedgerLine.direction == LedgerDirection.DEBIT, LedgerLine.amount_minor),
                    else_=0,
                )
            ),
            0,
        )
        credit_expr = func.coalesce(
            func.sum(
                case(
                    (LedgerLine.direction == LedgerDirection.CREDIT, LedgerLine.amount_minor),
                    else_=0,
                )
            ),
            0,
        )
        bal_row = (
            await db.execute(
                select(debit_expr.label("d"), credit_expr.label("c")).where(
                    LedgerLine.account_id == source_acc.id
                )
            )
        ).one()
        current_bal = compute_normal_balance(
            source_acc.account_type, int(bal_row.d or 0), int(bal_row.c or 0)
        )
        if current_bal < total_split:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=(
                    f"Insufficient balance in '{source_acc.code}': "
                    f"available {current_bal} paise, requested {total_split} paise"
                ),
            )

    lines = [
        PostingLine(
            account_id=source_acc.id,
            direction=LedgerDirection.DEBIT,
            amount_minor=total_split,
        ),
        *[
            PostingLine(
                account_id=accounts[item.destination_account_code].id,
                direction=LedgerDirection.CREDIT,
                amount_minor=item.amount_minor,
            )
            for item in payload.allocations
        ],
    ]

    je = await post_journal_entry(
        db,
        merchant_id=principal.merchant_id,
        reference_type=JournalReferenceType.SPLIT_TRANSFER,
        reference_id=payload.reference_id,
        description=payload.description,
        idempotency_key=f"transfer:{guard.idempotency_key}",
        lines=lines,
        currency=currency,
        mode=principal.mode,
    )

    detail = await _load_journal_detail(db, je.id)
    record_ledger_volume(
        reference_type=JournalReferenceType.SPLIT_TRANSFER.value,
        currency=currency,
        amount_minor=total_split,
    )

    _enqueue_outbox_event(
        db,
        principal=principal,
        event_type="transfer.settled",
        data={
            "journal_entry_id": str(je.id),
            "reference_id": payload.reference_id,
            "source_account_code": payload.source_account_code,
            "total_amount_minor": total_split,
            "currency": currency,
            "allocations": [
                {
                    "destination_account_code": item.destination_account_code,
                    "amount_minor": item.amount_minor,
                }
                for item in payload.allocations
            ],
        },
    )

    record_audit_log(
        db,
        merchant_id=principal.merchant_id,
        actor_user_id=principal.actor_user_id,
        actor_api_key_id=principal.actor_api_key_id,
        action="transfer.settled",
        resource_type="journal_entry",
        resource_id=str(je.id),
        ip_address=ip_address,
        details={
            "reference_id": payload.reference_id,
            "total_amount_minor": total_split,
            "currency": currency,
        },
    )

    resp = SplitTransferResponse(
        journal_entry_id=je.id,
        reference_id=payload.reference_id,
        source_account_code=payload.source_account_code,
        total_amount_minor=total_split,
        currency=currency,
        mode=principal.mode,
        posted_at=je.posted_at,
        lines=detail.lines,
    )
    attach_completed_idempotency_record(
        db,
        merchant_id=principal.merchant_id,
        guard=guard,
        method="POST",
        path=request_path,
        status_code=status.HTTP_201_CREATED,
        response_body=resp.model_dump(mode="json"),
    )
    await db.commit()
    return resp
