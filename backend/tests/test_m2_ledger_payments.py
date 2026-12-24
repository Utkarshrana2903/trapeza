import asyncio
import uuid

import httpx
import pytest
from sqlalchemy import select, update

from app.core.database import AdminSessionLocal
from app.models.entities import Merchant, WebhookEvent

BASE_URL = "http://127.0.0.1:8100"
LOGEON_KEY = "sk_test_logeon_dev_000000000000000000000000000001"
DROMIKOS_KEY = "sk_test_dromikos_dev_0000000000000000000000000001"


async def _get_account_balance(
    client: httpx.AsyncClient,
    api_key: str,
    code: str,
) -> int:
    res = await client.get(
        "/api/v1/ledger/accounts",
        headers={"X-API-Key": api_key},
    )
    assert res.status_code == 200, res.text
    for acc in res.json():
        if acc["code"] == code:
            return int(acc["balance_minor"])
    raise AssertionError(f"Account {code} not found")


@pytest.mark.asyncio
async def test_concurrent_idempotency_storm_and_payload_conflict() -> None:
    async with httpx.AsyncClient(base_url=BASE_URL, timeout=15.0) as client:
        before_clearing = await _get_account_balance(client, LOGEON_KEY, "1000_CARD_CLEARING")
        before_payable = await _get_account_balance(client, LOGEON_KEY, "2000_MERCHANT_PAYABLE")
        before_fees = await _get_account_balance(client, LOGEON_KEY, "4000_PLATFORM_FEES")

        idem_key = f"m2-storm-{uuid.uuid4().hex}"
        payload = {
            "amount_minor": 50000,  # ₹500.00 -> ₹490.00 merchant + ₹10.00 fee (2%)
            "currency": "INR",
            "external_ref": f"lgn_booking_{uuid.uuid4().hex[:8]}",
            "confirm": True,
            "payment_method": "pm_card_visa",
        }
        headers = {"X-API-Key": LOGEON_KEY, "Idempotency-Key": idem_key}

        # Fire 5 identical concurrent requests simultaneously
        responses = await asyncio.gather(
            *[
                client.post("/api/v1/payment-intents", json=payload, headers=headers)
                for _ in range(5)
            ]
        )

        statuses = [r.status_code for r in responses]
        assert all(s == 201 for s in statuses), f"Unexpected statuses: {statuses}"

        bodies = [r.json() for r in responses]
        ids = {b["id"] for b in bodies}
        je_ids = {b["journal_entry_id"] for b in bodies}
        assert len(ids) == 1, "Idempotency failed: created multiple PaymentIntents"
        assert len(je_ids) == 1 and next(iter(je_ids)) is not None
        assert all(b["status"] == "SUCCEEDED" for b in bodies)

        # Balance must increase ONCE (₹500.00 = ₹490.00 + ₹10.00), not 5x
        assert (
            await _get_account_balance(client, LOGEON_KEY, "1000_CARD_CLEARING") - before_clearing
            == 50000
        )
        assert (
            await _get_account_balance(client, LOGEON_KEY, "2000_MERCHANT_PAYABLE") - before_payable
            == 49000
        )
        assert (
            await _get_account_balance(client, LOGEON_KEY, "4000_PLATFORM_FEES") - before_fees
            == 1000
        )

        # Reusing the same Idempotency-Key with a DIFFERENT amount must return 409 Conflict
        mutated = {**payload, "amount_minor": 60000}
        conflict = await client.post("/api/v1/payment-intents", json=mutated, headers=headers)
        assert conflict.status_code == 409


@pytest.mark.asyncio
async def test_card_presets_decline_and_3ds_challenge_flow() -> None:
    async with httpx.AsyncClient(base_url=BASE_URL, timeout=15.0) as client:
        # 1. Insufficient funds -> FAILED, no journal entry posted
        declined = await client.post(
            "/api/v1/payment-intents",
            headers={
                "X-API-Key": LOGEON_KEY,
                "Idempotency-Key": f"m2-dec-{uuid.uuid4().hex}",
            },
            json={
                "amount_minor": 25000,
                "confirm": True,
                "payment_method": "pm_card_insufficient_funds",
            },
        )
        assert declined.status_code == 201
        dec_body = declined.json()
        assert dec_body["status"] == "FAILED"
        assert dec_body["failure_code"] == "insufficient_funds"
        assert dec_body["journal_entry_id"] is None

        # 2. 3DS Challenge -> REQUIRES_ACTION -> confirm with 3DS auth -> SUCCEEDED
        created_3ds = await client.post(
            "/api/v1/payment-intents",
            headers={
                "X-API-Key": LOGEON_KEY,
                "Idempotency-Key": f"m2-3ds-init-{uuid.uuid4().hex}",
            },
            json={
                "amount_minor": 40000,
                "confirm": True,
                "payment_method": "pm_card_3ds",
            },
        )
        assert created_3ds.status_code == 201
        pi_3ds = created_3ds.json()
        assert pi_3ds["status"] == "REQUIRES_ACTION"
        assert pi_3ds["journal_entry_id"] is None

        completed_3ds = await client.post(
            f"/api/v1/payment-intents/{pi_3ds['id']}/confirm",
            headers={
                "X-API-Key": LOGEON_KEY,
                "Idempotency-Key": f"m2-3ds-done-{uuid.uuid4().hex}",
            },
            json={"payment_method": "pm_card_3ds", "three_ds_authenticated": True},
        )
        assert completed_3ds.status_code == 200
        done_body = completed_3ds.json()
        assert done_body["status"] == "SUCCEEDED"
        assert done_body["journal_entry_id"] is not None


@pytest.mark.asyncio
async def test_partial_refund_and_over_refund_guard() -> None:
    async with httpx.AsyncClient(base_url=BASE_URL, timeout=15.0) as client:
        pi_res = await client.post(
            "/api/v1/payment-intents",
            headers={
                "X-API-Key": LOGEON_KEY,
                "Idempotency-Key": f"m2-ref-pi-{uuid.uuid4().hex}",
            },
            json={"amount_minor": 30000, "confirm": True, "payment_method": "pm_card_visa"},
        )
        assert pi_res.status_code == 201
        pi_id = pi_res.json()["id"]

        before_payable = await _get_account_balance(client, LOGEON_KEY, "2000_MERCHANT_PAYABLE")

        # Refund ₹120.00 (12000 paise) -> succeeds
        ref1 = await client.post(
            "/api/v1/refunds",
            headers={
                "X-API-Key": LOGEON_KEY,
                "Idempotency-Key": f"m2-ref-1-{uuid.uuid4().hex}",
            },
            json={"payment_intent_id": pi_id, "amount_minor": 12000, "reason": "partial_cancel"},
        )
        assert ref1.status_code == 201, ref1.text
        assert ref1.json()["status"] == "SUCCEEDED"
        assert ref1.json()["journal_entry_id"] is not None

        after_payable = await _get_account_balance(client, LOGEON_KEY, "2000_MERCHANT_PAYABLE")
        assert before_payable - after_payable == 12000

        # Attempt to refund ₹200.00 (only ₹180.00 left) -> rejected with 400
        over_ref = await client.post(
            "/api/v1/refunds",
            headers={
                "X-API-Key": LOGEON_KEY,
                "Idempotency-Key": f"m2-ref-over-{uuid.uuid4().hex}",
            },
            json={"payment_intent_id": pi_id, "amount_minor": 20000},
        )
        assert over_ref.status_code == 400


@pytest.mark.asyncio
async def test_dromikos_split_settlement_and_trial_balance() -> None:
    async with httpx.AsyncClient(base_url=BASE_URL, timeout=15.0) as client:
        before_rest = await _get_account_balance(client, DROMIKOS_KEY, "2100_RESTAURANT_TRUFFLES")
        before_rider = await _get_account_balance(client, DROMIKOS_KEY, "2200_RIDER_VIKRAM")
        before_comm = await _get_account_balance(client, DROMIKOS_KEY, "4100_DROMIKOS_COMMISSION")

        # 1. Customer pays ₹1,000.00 -> ₹980.00 net to 2000_MERCHANT_PAYABLE + ₹20.00 Trapeza fee
        order_ref = f"drm_order_{uuid.uuid4().hex[:8]}"
        pi_res = await client.post(
            "/api/v1/payment-intents",
            headers={
                "X-API-Key": DROMIKOS_KEY,
                "Idempotency-Key": f"m2-drm-pay-{uuid.uuid4().hex}",
            },
            json={
                "amount_minor": 100000,
                "external_ref": order_ref,
                "confirm": True,
                "payment_method": "pm_card_visa",
            },
        )
        assert pi_res.status_code == 201, pi_res.text

        # 2. On DELIVERED, split ₹980.00: Restaurant ₹780, Rider ₹100, Comm ₹100
        split_res = await client.post(
            "/api/v1/transfers",
            headers={
                "X-API-Key": DROMIKOS_KEY,
                "Idempotency-Key": f"m2-drm-split-{uuid.uuid4().hex}",
            },
            json={
                "reference_id": order_ref,
                "description": f"Split settlement for delivered order {order_ref}",
                "source_account_code": "2000_MERCHANT_PAYABLE",
                "allocations": [
                    {"destination_account_code": "2100_RESTAURANT_TRUFFLES", "amount_minor": 78000},
                    {"destination_account_code": "2200_RIDER_VIKRAM", "amount_minor": 10000},
                    {"destination_account_code": "4100_DROMIKOS_COMMISSION", "amount_minor": 10000},
                ],
            },
        )
        assert split_res.status_code == 201, split_res.text
        split_body = split_res.json()
        assert split_body["total_amount_minor"] == 98000
        assert len(split_body["lines"]) == 4

        assert (
            await _get_account_balance(client, DROMIKOS_KEY, "2100_RESTAURANT_TRUFFLES")
            - before_rest
            == 78000
        )
        assert (
            await _get_account_balance(client, DROMIKOS_KEY, "2200_RIDER_VIKRAM") - before_rider
            == 10000
        )
        assert (
            await _get_account_balance(client, DROMIKOS_KEY, "4100_DROMIKOS_COMMISSION")
            - before_comm
            == 10000
        )

        # 3. Verify Trial Balance stays strictly zero-sum
        tb = await client.get(
            "/api/v1/ledger/trial-balance",
            headers={"X-API-Key": DROMIKOS_KEY},
        )
        assert tb.status_code == 200
        tb_body = tb.json()
        assert tb_body["is_balanced"] is True
        assert tb_body["net_difference_minor"] == 0
        assert tb_body["total_debits_minor"] == tb_body["total_credits_minor"]

    # 4. Verify transactional outbox recorded transfer.settled atomically
    async with AdminSessionLocal() as admin_db:
        events = (
            (
                await admin_db.execute(
                    select(WebhookEvent).where(WebhookEvent.event_type == "transfer.settled")
                )
            )
            .scalars()
            .all()
        )
        assert any(e.payload.get("data", {}).get("reference_id") == order_ref for e in events)


@pytest.mark.asyncio
async def test_per_merchant_redis_lua_rate_limiter() -> None:
    unique_email = f"rl_{uuid.uuid4().hex[:8]}@trapeza.dev"
    async with httpx.AsyncClient(base_url=BASE_URL, timeout=15.0) as client:
        reg = await client.post(
            "/api/v1/auth/register",
            json={
                "email": unique_email,
                "full_name": "Rate Limit Tester",
                "password": "Password123!",
                "merchant_name": f"RL Shop {uuid.uuid4().hex[:6]}",
            },
        )
        assert reg.status_code == 201, reg.text
        merchant_id = reg.json()["memberships"][0]["merchant_id"]

        # Lower this dedicated test merchant's RPM to 5 in DB
        async with AdminSessionLocal() as admin_db:
            await admin_db.execute(
                update(Merchant)
                .where(Merchant.id == uuid.UUID(merchant_id))
                .values(rate_limit_rpm=5)
            )
            await admin_db.commit()

        login = await client.post(
            "/api/v1/auth/login",
            json={"email": unique_email, "password": "Password123!"},
        )
        headers = {
            "Authorization": f"Bearer {login.json()['access_token']}",
            "X-Merchant-Id": merchant_id,
        }

        for idx in range(5):
            r = await client.get("/api/v1/ledger/accounts", headers=headers)
            assert r.status_code == 200, r.text
            assert r.headers["X-RateLimit-Limit"] == "5"
            assert int(r.headers["X-RateLimit-Remaining"]) == 4 - idx

        blocked = await client.get("/api/v1/ledger/accounts", headers=headers)
        assert blocked.status_code == 429
        assert "Retry-After" in blocked.headers


@pytest.mark.asyncio
async def test_card_network_circuit_breaker_opens_and_recovers() -> None:
    async with httpx.AsyncClient(base_url=BASE_URL, timeout=15.0) as client:
        # Start from clean CLOSED breaker state
        reset = await client.post(
            "/api/v1/payment-intents/simulator/circuit-breaker/reset",
            headers={"X-API-Key": LOGEON_KEY},
        )
        assert reset.status_code == 200
        assert reset.json()["state"] == "CLOSED"

        try:
            # 3 consecutive bank timeouts return 502 and open the circuit breaker
            for idx in range(3):
                r = await client.post(
                    "/api/v1/payment-intents",
                    headers={
                        "X-API-Key": LOGEON_KEY,
                        "Idempotency-Key": f"m2-cb-timeout-{idx}-{uuid.uuid4().hex}",
                    },
                    json={
                        "amount_minor": 10000,
                        "confirm": True,
                        "payment_method": "pm_card_timeout",
                    },
                )
                assert r.status_code == 502, r.text
                if idx == 2:
                    assert r.headers.get("X-Circuit-Breaker") == "OPEN"

            # Next call (even with a healthy Visa card) fails fast with 503 while OPEN
            fast_fail = await client.post(
                "/api/v1/payment-intents",
                headers={
                    "X-API-Key": LOGEON_KEY,
                    "Idempotency-Key": f"m2-cb-fastfail-{uuid.uuid4().hex}",
                },
                json={
                    "amount_minor": 10000,
                    "confirm": True,
                    "payment_method": "pm_card_visa",
                },
            )
            assert fast_fail.status_code == 503
            assert fast_fail.headers.get("X-Circuit-Breaker") == "OPEN"
        finally:
            await client.post(
                "/api/v1/payment-intents/simulator/circuit-breaker/reset",
                headers={"X-API-Key": LOGEON_KEY},
            )

        # After reset, valid Visa card settles normally
        recovered = await client.post(
            "/api/v1/payment-intents",
            headers={
                "X-API-Key": LOGEON_KEY,
                "Idempotency-Key": f"m2-cb-recover-{uuid.uuid4().hex}",
            },
            json={
                "amount_minor": 10000,
                "confirm": True,
                "payment_method": "pm_card_visa",
            },
        )
        assert recovered.status_code == 201
        assert recovered.json()["status"] == "SUCCEEDED"
