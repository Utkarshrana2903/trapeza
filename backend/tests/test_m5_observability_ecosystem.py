import asyncio
import uuid

import httpx
import pytest
from sqlalchemy import func, select

from app.core.database import AdminSessionLocal
from app.models.entities import JournalEntry
from app.scripts.ecosystem_proof import run_ecosystem_proof
from app.services.reconciliation_service import run_ledger_reconciliation

BASE_URL = "http://127.0.0.1:8100"


async def _create_m5_merchant_key() -> tuple[str, str]:
    email = f"m5_{uuid.uuid4().hex[:8]}@trapeza.dev"
    async with httpx.AsyncClient(base_url=BASE_URL, timeout=15.0) as client:
        reg = await client.post(
            "/api/v1/auth/register",
            json={
                "email": email,
                "full_name": "M5 Observability Tester",
                "password": "Password123!",
                "merchant_name": f"M5 Merchant {uuid.uuid4().hex[:6]}",
            },
        )
        assert reg.status_code == 201, reg.text
        merchant_id = str(reg.json()["memberships"][0]["merchant_id"])

        login = await client.post(
            "/api/v1/auth/login",
            json={"email": email, "password": "Password123!"},
        )
        assert login.status_code == 200
        access = str(login.json()["access_token"])

        key_res = await client.post(
            "/api/v1/api-keys",
            headers={
                "Authorization": f"Bearer {access}",
                "X-Merchant-Id": merchant_id,
            },
            json={
                "name": "M5 Load Key",
                "key_type": "SECRET",
                "mode": "TEST",
                "scopes": ["payments:read", "payments:write", "ledger:read"],
            },
        )
        assert key_res.status_code == 201, key_res.text
        return merchant_id, str(key_res.json()["raw_key"])


@pytest.mark.asyncio
async def test_prometheus_metrics_and_trace_correlation_headers() -> None:
    _merchant_id, api_key = await _create_m5_merchant_key()

    async with httpx.AsyncClient(base_url=BASE_URL, timeout=15.0) as client:
        pi_res = await client.post(
            "/api/v1/payment-intents",
            headers={
                "X-API-Key": api_key,
                "Idempotency-Key": f"m5-obs-{uuid.uuid4().hex}",
                "X-Forwarded-For": "198.51.100.88",
            },
            json={
                "amount_minor": 19900,
                "currency": "INR",
                "external_ref": "m5_trace_check",
                "confirm": True,
                "payment_method": "pm_card_visa",
            },
        )
        assert pi_res.status_code == 201, pi_res.text
        assert "x-request-id" in pi_res.headers
        assert "x-trace-id" in pi_res.headers
        assert len(pi_res.headers["x-trace-id"]) == 32

        metrics_res = await client.get("/metrics")
        assert metrics_res.status_code == 200
        body = metrics_res.text
        assert "trapeza_http_requests_total" in body
        assert "trapeza_http_request_duration_seconds" in body
        assert "trapeza_payments_total" in body
        assert "trapeza_ledger_volume_minor_total" in body
        assert "trapeza_circuit_breaker_state" in body


@pytest.mark.asyncio
async def test_20_way_concurrent_idempotency_stampede_posts_single_journal_entry() -> None:
    merchant_id, api_key = await _create_m5_merchant_key()
    stampede_key = f"m5-stampede-{uuid.uuid4().hex}"
    payload = {
        "amount_minor": 75000,
        "currency": "INR",
        "external_ref": "m5_20way_stampede",
        "confirm": True,
        "payment_method": "pm_card_visa",
    }

    async with httpx.AsyncClient(base_url=BASE_URL, timeout=20.0) as client:

        async def fire(idx: int) -> httpx.Response:
            return await client.post(
                "/api/v1/payment-intents",
                headers={
                    "X-API-Key": api_key,
                    "Idempotency-Key": stampede_key,
                    "X-Forwarded-For": f"198.51.100.{10 + idx}",
                },
                json=payload,
            )

        responses = await asyncio.gather(*(fire(i) for i in range(20)))

    assert all(r.status_code == 201 for r in responses)
    unique_pi_ids = {r.json()["id"] for r in responses}
    assert len(unique_pi_ids) == 1

    replayed_count = sum(1 for r in responses if r.headers.get("x-idempotency-replayed") == "true")
    assert replayed_count == 19

    # Verify PostgreSQL contains strictly 1 journal entry for this merchant
    async with AdminSessionLocal() as admin_db:
        je_count = int(
            (
                await admin_db.execute(
                    select(func.count(JournalEntry.id)).where(
                        JournalEntry.merchant_id == uuid.UUID(merchant_id)
                    )
                )
            ).scalar_one()
        )
        assert je_count == 1


@pytest.mark.asyncio
async def test_classical_greek_ecosystem_end_to_end_proof() -> None:
    result = await run_ecosystem_proof()
    assert result["status"] == "verified"
    assert result["logeon"]["hmac_webhook_verified"] is True
    assert result["logeon"]["ledger_balanced"] is True
    assert result["dromikos"]["split_legs"] == 4
    assert result["dromikos"]["ledger_balanced"] is True

    async with AdminSessionLocal() as admin_db:
        global_recon = await run_ledger_reconciliation(admin_db, currency="INR")
        assert global_recon.is_balanced is True
        assert global_recon.net_difference_minor == 0
        assert global_recon.unbalanced_journal_entries == 0
        assert global_recon.orphan_journal_entries == 0
