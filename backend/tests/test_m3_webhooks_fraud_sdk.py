import asyncio
import json
import sys
import time
import uuid
from dataclasses import dataclass, field

import httpx
import pytest
from sqlalchemy import update

if "/sdk/trapeza-python" not in sys.path:
    sys.path.insert(0, "/sdk/trapeza-python")

from trapeza_sdk import (  # noqa: E402
    TrapezaClient,
    WebhookSignatureError,
    verify_webhook_signature,
)

from app.core.database import AdminSessionLocal  # noqa: E402
from app.models.entities import WebhookEvent  # noqa: E402
from app.services.reconciliation_service import run_ledger_reconciliation  # noqa: E402

BASE_URL = "http://127.0.0.1:8100"
RECEIVER_PORT = 18999


@dataclass
class ReceivedWebhook:
    path: str
    headers: dict[str, str]
    raw_body: bytes


@dataclass
class ReceiverState:
    fail_paths: set[str] = field(default_factory=set)
    received: list[ReceivedWebhook] = field(default_factory=list)


async def _start_webhook_receiver(
    state: ReceiverState,
) -> asyncio.AbstractServer:
    async def handle(
        reader: asyncio.StreamReader,
        writer: asyncio.StreamWriter,
    ) -> None:
        try:
            raw_head = await asyncio.wait_for(reader.readuntil(b"\r\n\r\n"), timeout=5.0)
            header_lines = raw_head.decode("latin-1").split("\r\n")
            req_parts = header_lines[0].split(" ")
            path = req_parts[1] if len(req_parts) >= 2 else "/"

            headers: dict[str, str] = {}
            for line in header_lines[1:]:
                if ":" in line:
                    k, v = line.split(":", 1)
                    headers[k.strip().lower()] = v.strip()

            content_len = int(headers.get("content-length", "0"))
            body = await asyncio.wait_for(reader.readexactly(content_len), timeout=5.0)
            state.received.append(ReceivedWebhook(path=path, headers=headers, raw_body=body))

            if path in state.fail_paths:
                resp_body = b'{"error":"simulated merchant outage"}'
                resp = (
                    b"HTTP/1.1 500 Internal Server Error\r\n"
                    b"Content-Type: application/json\r\n"
                    + f"Content-Length: {len(resp_body)}\r\n".encode()
                    + b"Connection: close\r\n\r\n"
                    + resp_body
                )
            else:
                resp_body = b'{"received":true}'
                resp = (
                    b"HTTP/1.1 200 OK\r\n"
                    b"Content-Type: application/json\r\n"
                    + f"Content-Length: {len(resp_body)}\r\n".encode()
                    + b"Connection: close\r\n\r\n"
                    + resp_body
                )
            writer.write(resp)
            await writer.drain()
        finally:
            writer.close()
            await writer.wait_closed()

    return await asyncio.start_server(handle, host="0.0.0.0", port=RECEIVER_PORT)


async def _create_test_merchant_and_key() -> tuple[str, str]:
    email = f"m3_{uuid.uuid4().hex[:8]}@trapeza.dev"
    async with httpx.AsyncClient(base_url=BASE_URL, timeout=15.0) as client:
        reg = await client.post(
            "/api/v1/auth/register",
            json={
                "email": email,
                "full_name": "M3 Webhook Tester",
                "password": "Password123!",
                "merchant_name": f"M3 Merchant {uuid.uuid4().hex[:6]}",
            },
        )
        assert reg.status_code == 201, reg.text
        merchant_id = str(reg.json()["memberships"][0]["merchant_id"])

        login = await client.post(
            "/api/v1/auth/login",
            json={"email": email, "password": "Password123!"},
        )
        assert login.status_code == 200
        access = login.json()["access_token"]

        key_res = await client.post(
            "/api/v1/api-keys",
            headers={
                "Authorization": f"Bearer {access}",
                "X-Merchant-Id": merchant_id,
            },
            json={
                "name": "M3 Full Scope Key",
                "key_type": "SECRET",
                "mode": "TEST",
                "scopes": [
                    "payments:read",
                    "payments:write",
                    "refunds:write",
                    "webhooks:read",
                    "webhooks:write",
                    "ledger:read",
                ],
            },
        )
        assert key_res.status_code == 201, key_res.text
        return merchant_id, str(key_res.json()["raw_key"])


@pytest.mark.asyncio
async def test_live_worker_hmac_webhook_delivery_and_sdk_verification() -> None:
    _merchant_id, api_key = await _create_test_merchant_and_key()
    state = ReceiverState()
    server = await _start_webhook_receiver(state)

    try:
        async with TrapezaClient(api_key, base_url=BASE_URL) as sdk:
            ep = await sdk.create_webhook_endpoint(
                url=f"http://backend:{RECEIVER_PORT}/webhook-ok",
                subscribed_events=["payment.succeeded"],
                description="M3 live worker receiver",
            )
            secret = str(ep["signing_secret"])
            assert secret.startswith("whsec_")

            pi = await sdk.create_payment_intent(
                amount_minor=45000,
                external_ref=f"sdk_order_{uuid.uuid4().hex[:8]}",
                confirm=True,
                payment_method="pm_card_visa",
                client_ip="198.51.100.10",
            )
            assert pi["status"] == "SUCCEEDED"

            # Wait up to 8s for real trapeza-worker container to sign & deliver event
            delivered_ev: dict[str, object] | None = None
            for _ in range(32):
                events = await sdk.list_webhook_events(event_type="payment.succeeded")
                if events and events[0]["status"] == "DELIVERED":
                    delivered_ev = events[0]
                    break
                await asyncio.sleep(0.25)

            assert delivered_ev is not None, "trapeza-worker did not deliver event in time"
            deliveries = delivered_ev["deliveries"]
            assert isinstance(deliveries, list) and len(deliveries) >= 1
            assert deliveries[0]["http_status"] == 200
            assert deliveries[0]["succeeded"] is True

            ok_hits = [r for r in state.received if r.path == "/webhook-ok"]
            assert len(ok_hits) >= 1
            hit = ok_hits[0]
            sig_header = hit.headers["x-trapeza-signature"]

            # Verify genuine signature via trapeza-python SDK
            assert verify_webhook_signature(hit.raw_body, sig_header, secret) is True

            # Tampered body must be rejected
            with pytest.raises(WebhookSignatureError):
                verify_webhook_signature(hit.raw_body + b"tampered", sig_header, secret)

            # Stale replay timestamp outside tolerance window must be rejected
            with pytest.raises(WebhookSignatureError):
                verify_webhook_signature(
                    hit.raw_body,
                    sig_header,
                    secret,
                    tolerance_seconds=60,
                    now_timestamp=int(time.time()) + 3600,
                )

            payload_json = json.loads(hit.raw_body.decode("utf-8"))
            assert payload_json["data"]["payment_intent_id"] == pi["id"]
    finally:
        server.close()
        await server.wait_closed()


@pytest.mark.asyncio
async def test_webhook_backoff_dlq_and_one_click_replay_recovery() -> None:
    _merchant_id, api_key = await _create_test_merchant_and_key()
    state = ReceiverState(fail_paths={"/webhook-flaky"})
    server = await _start_webhook_receiver(state)

    try:
        async with TrapezaClient(api_key, base_url=BASE_URL) as sdk:
            await sdk.create_webhook_endpoint(
                url=f"http://backend:{RECEIVER_PORT}/webhook-flaky",
                subscribed_events=["payment.succeeded"],
                description="Flaky receiver for DLQ + Replay test",
            )

            await sdk.create_payment_intent(
                amount_minor=22000,
                confirm=True,
                payment_method="pm_card_visa",
                client_ip="198.51.100.20",
            )

            events = await sdk.list_webhook_events(event_type="payment.succeeded")
            assert len(events) == 1
            event_id = str(events[0]["id"])

            # Cap max_attempts=2 on this test event so DLQ transition completes quickly
            async with AdminSessionLocal() as admin_db:
                await admin_db.execute(
                    update(WebhookEvent)
                    .where(WebhookEvent.id == uuid.UUID(event_id))
                    .values(max_attempts=2)
                )
                await admin_db.commit()

            # Wait up to 12s for trapeza-worker to exhaust 2 attempts and move to DEAD_LETTERED
            dlq_event: dict[str, object] | None = None
            for _ in range(48):
                listed = await sdk.list_webhook_events(status="DEAD_LETTERED")
                if any(e["id"] == event_id for e in listed):
                    dlq_event = next(e for e in listed if e["id"] == event_id)
                    break
                await asyncio.sleep(0.25)

            assert dlq_event is not None, "Event did not transition to DEAD_LETTERED"
            assert dlq_event["attempt_count"] == 2
            dlq_deliveries = dlq_event["deliveries"]
            assert isinstance(dlq_deliveries, list) and len(dlq_deliveries) == 2
            assert all(d["http_status"] == 500 for d in dlq_deliveries)

            # Fix the merchant endpoint and trigger 1-click manual Replay
            state.fail_paths.discard("/webhook-flaky")
            replayed = await sdk.replay_webhook_event(event_id)
            assert replayed["status"] == "PENDING"

            # Wait up to 8s for worker to deliver Attempt 3 and mark DELIVERED
            recovered: dict[str, object] | None = None
            for _ in range(32):
                listed = await sdk.list_webhook_events(status="DELIVERED")
                if any(e["id"] == event_id for e in listed):
                    recovered = next(e for e in listed if e["id"] == event_id)
                    break
                await asyncio.sleep(0.25)

            assert recovered is not None, "Replayed DLQ event was not delivered"
            assert recovered["attempt_count"] == 3
            rec_deliveries = recovered["deliveries"]
            assert isinstance(rec_deliveries, list) and rec_deliveries[-1]["http_status"] == 200
    finally:
        server.close()
        await server.wait_closed()


@pytest.mark.asyncio
async def test_realtime_fraud_velocity_blocks_burst_and_flags_high_value() -> None:
    _merchant_id, api_key = await _create_test_merchant_and_key()
    attacker_ip = "203.0.113.77"

    async with TrapezaClient(api_key, base_url=BASE_URL) as sdk:
        # 1. Three consecutive declined card attempts build velocity score
        for idx in range(3):
            dec = await sdk.create_payment_intent(
                amount_minor=15000,
                confirm=True,
                payment_method="pm_card_insufficient_funds",
                client_ip=attacker_ip,
                idempotency_key=f"fraud-dec-{idx}-{uuid.uuid4().hex}",
            )
            assert dec["status"] == "FAILED"
            assert dec["failure_code"] == "insufficient_funds"

        # 2. Fourth attempt from same card/IP must be BLOCKED by fraud engine before card network
        blocked = await sdk.create_payment_intent(
            amount_minor=15000,
            confirm=True,
            payment_method="pm_card_insufficient_funds",
            client_ip=attacker_ip,
            idempotency_key=f"fraud-blk-{uuid.uuid4().hex}",
        )
        assert blocked["status"] == "FAILED"
        assert blocked["fraud_decision"] == "BLOCK"
        assert blocked["fraud_score"] >= 70
        assert blocked["failure_code"] == "fraud_blocked"
        assert blocked["journal_entry_id"] is None

        # 3. Clean IP with ₹60,000.00 ticket is flagged REVIEW (score >= 40) yet still settles
        high_val = await sdk.create_payment_intent(
            amount_minor=6_000_000,
            confirm=True,
            payment_method="pm_card_visa",
            client_ip="198.51.100.99",
            idempotency_key=f"fraud-rev-{uuid.uuid4().hex}",
        )
        assert high_val["status"] == "SUCCEEDED"
        assert high_val["fraud_decision"] == "REVIEW"
        assert high_val["fraud_score"] >= 40


@pytest.mark.asyncio
async def test_global_and_per_merchant_ledger_reconciliation() -> None:
    _merchant_id, api_key = await _create_test_merchant_and_key()

    async with TrapezaClient(api_key, base_url=BASE_URL) as sdk:
        await sdk.create_payment_intent(
            amount_minor=35000,
            confirm=True,
            payment_method="pm_card_visa",
            client_ip="198.51.100.50",
        )
        merchant_recon = await sdk.get_reconciliation(currency="INR")
        assert merchant_recon["is_balanced"] is True
        assert merchant_recon["net_difference_minor"] == 0
        assert merchant_recon["unbalanced_journal_entries"] == 0
        assert merchant_recon["orphan_journal_entries"] == 0

    async with AdminSessionLocal() as admin_db:
        global_recon = await run_ledger_reconciliation(admin_db, currency="INR")
        assert global_recon.is_balanced is True
        assert global_recon.net_difference_minor == 0
        assert global_recon.unbalanced_journal_entries == 0
        assert global_recon.orphan_journal_entries == 0
        assert global_recon.merchant_count >= 2
