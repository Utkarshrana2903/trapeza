import asyncio
import json
import sys
import uuid
from dataclasses import dataclass, field
from typing import Any

import httpx

if "/sdk/trapeza-python" not in sys.path:
    sys.path.insert(0, "/sdk/trapeza-python")

from trapeza_sdk import TrapezaClient, verify_webhook_signature  # noqa: E402

BASE_URL = "http://127.0.0.1:8100"
PROOF_WEBHOOK_PORT = 19015


@dataclass
class ProofHit:
    path: str
    headers: dict[str, str]
    raw_body: bytes


@dataclass
class ProofReceiver:
    hits: list[ProofHit] = field(default_factory=list)


async def _start_receiver(receiver: ProofReceiver) -> asyncio.AbstractServer:
    async def handle(
        reader: asyncio.StreamReader,
        writer: asyncio.StreamWriter,
    ) -> None:
        try:
            raw_head = await asyncio.wait_for(reader.readuntil(b"\r\n\r\n"), timeout=5.0)
            lines = raw_head.decode("latin-1").split("\r\n")
            path = lines[0].split(" ")[1] if len(lines[0].split(" ")) >= 2 else "/"
            headers: dict[str, str] = {}
            for line in lines[1:]:
                if ":" in line:
                    k, v = line.split(":", 1)
                    headers[k.strip().lower()] = v.strip()
            length = int(headers.get("content-length", "0"))
            body = await asyncio.wait_for(reader.readexactly(length), timeout=5.0)
            receiver.hits.append(ProofHit(path=path, headers=headers, raw_body=body))

            resp_body = b'{"status":"accepted"}'
            writer.write(
                b"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\n"
                + f"Content-Length: {len(resp_body)}\r\nConnection: close\r\n\r\n".encode()
                + resp_body
            )
            await writer.drain()
        finally:
            writer.close()
            await writer.wait_closed()

    return await asyncio.start_server(handle, host="0.0.0.0", port=PROOF_WEBHOOK_PORT)


async def _mint_scoped_key(email: str, password: str, label: str) -> tuple[str, str]:
    async with httpx.AsyncClient(base_url=BASE_URL, timeout=15.0) as client:
        login = await client.post(
            "/api/v1/auth/login",
            json={"email": email, "password": password},
        )
        login.raise_for_status()
        access = str(login.json()["access_token"])

        me = await client.get(
            "/api/v1/auth/me",
            headers={"Authorization": f"Bearer {access}"},
        )
        me.raise_for_status()
        merchant_id = str(me.json()["memberships"][0]["merchant_id"])

        # Clear any prior test velocity keys so the proof always starts clean
        await client.post(
            "/api/v1/payment-intents/fraud/reset",
            headers={"Authorization": f"Bearer {access}", "X-Merchant-Id": merchant_id},
        )

        key_resp = await client.post(
            "/api/v1/api-keys",
            headers={"Authorization": f"Bearer {access}", "X-Merchant-Id": merchant_id},
            json={
                "name": label,
                "key_type": "SECRET",
                "mode": "TEST",
                "scopes": [
                    "payments:read",
                    "payments:write",
                    "refunds:write",
                    "transfers:write",
                    "webhooks:read",
                    "webhooks:write",
                    "ledger:read",
                ],
            },
        )
        key_resp.raise_for_status()
        data = key_resp.json()
        return str(data["id"]), str(data["raw_key"])


async def _cleanup_key_and_endpoint(
    email: str,
    password: str,
    key_id: str,
    endpoint_id: str | None = None,
) -> None:
    async with httpx.AsyncClient(base_url=BASE_URL, timeout=15.0) as client:
        login = await client.post(
            "/api/v1/auth/login",
            json={"email": email, "password": password},
        )
        if login.status_code != 200:
            return
        access = str(login.json()["access_token"])
        me = await client.get(
            "/api/v1/auth/me",
            headers={"Authorization": f"Bearer {access}"},
        )
        merchant_id = str(me.json()["memberships"][0]["merchant_id"])
        headers = {"Authorization": f"Bearer {access}", "X-Merchant-Id": merchant_id}
        if endpoint_id:
            await client.delete(f"/api/v1/webhooks/endpoints/{endpoint_id}", headers=headers)
        await client.delete(f"/api/v1/api-keys/{key_id}", headers=headers)


async def run_ecosystem_proof() -> dict[str, Any]:
    receiver = ProofReceiver()
    server = await _start_receiver(receiver)
    logeon_key_id = ""
    logeon_ep_id: str | None = None
    dromikos_key_id = ""

    try:
        # 1. LOGEON LIVE EVENTS: VIP Ticket Capture + Live Worker HMAC Webhook Verification
        logeon_key_id, logeon_key = await _mint_scoped_key(
            "owner@logeon.dev", "Trapeza123!", f"Ecosystem Proof {uuid.uuid4().hex[:6]}"
        )
        async with TrapezaClient(logeon_key, base_url=BASE_URL) as logeon_sdk:
            ep = await logeon_sdk.create_webhook_endpoint(
                url=f"http://backend:{PROOF_WEBHOOK_PORT}/logeon/payments",
                subscribed_events=["payment.succeeded"],
                description="Logeon booking confirmation listener",
            )
            logeon_ep_id = str(ep["id"])
            wh_secret = str(ep["signing_secret"])

            booking_ref = f"lgn_vip_{uuid.uuid4().hex[:8]}"
            logeon_pi = await logeon_sdk.create_payment_intent(
                amount_minor=249900,
                external_ref=booking_ref,
                confirm=True,
                payment_method="pm_card_visa",
                metadata={"event": "Classical Symphony Night", "seats": ["A1", "A2"]},
                client_ip="198.51.100.11",
            )
            assert logeon_pi["status"] == "SUCCEEDED"

            verified_webhook = False
            for _ in range(32):
                matched = [
                    h
                    for h in receiver.hits
                    if h.path == "/logeon/payments"
                    and booking_ref in h.raw_body.decode("utf-8", errors="ignore")
                ]
                if matched:
                    hit = matched[0]
                    assert verify_webhook_signature(
                        hit.raw_body, hit.headers["x-trapeza-signature"], wh_secret
                    )
                    verified_webhook = True
                    break
                await asyncio.sleep(0.25)

            assert verified_webhook, "Logeon HMAC webhook not delivered in time"
            logeon_recon = await logeon_sdk.get_reconciliation(currency="INR")
            assert logeon_recon["is_balanced"] is True

        # 2. DROMIKOS LOGISTICS: ₹1,000 Order Capture + ₹980 4-Leg Multi-Party Split Settlement
        dromikos_key_id, dromikos_key = await _mint_scoped_key(
            "owner@dromikos.dev", "Trapeza123!", f"Ecosystem Proof {uuid.uuid4().hex[:6]}"
        )
        async with TrapezaClient(dromikos_key, base_url=BASE_URL) as dromikos_sdk:
            order_ref = f"drm_ord_{uuid.uuid4().hex[:8]}"
            dromikos_pi = await dromikos_sdk.create_payment_intent(
                amount_minor=100000,
                external_ref=order_ref,
                confirm=True,
                payment_method="pm_card_visa",
                metadata={"restaurant": "Truffles Koramangala", "rider": "Vikram"},
                client_ip="198.51.100.22",
            )
            assert dromikos_pi["status"] == "SUCCEEDED"

            split = await dromikos_sdk.create_split_transfer(
                reference_id=f"{order_ref}_delivered",
                description=f"Dromikos delivered split for {order_ref}",
                source_account_code="2000_MERCHANT_PAYABLE",
                allocations=[
                    {"destination_account_code": "2100_RESTAURANT_TRUFFLES", "amount_minor": 78000},
                    {"destination_account_code": "2200_RIDER_VIKRAM", "amount_minor": 10000},
                    {"destination_account_code": "4100_DROMIKOS_COMMISSION", "amount_minor": 10000},
                ],
            )
            assert split["total_amount_minor"] == 98000
            assert len(split["lines"]) == 4

            dromikos_recon = await dromikos_sdk.get_reconciliation(currency="INR")
            assert dromikos_recon["is_balanced"] is True

        return {
            "status": "verified",
            "logeon": {
                "booking_ref": booking_ref,
                "payment_intent_id": logeon_pi["id"],
                "amount_inr": "2499.00",
                "hmac_webhook_verified": True,
                "ledger_balanced": logeon_recon["is_balanced"],
            },
            "dromikos": {
                "order_ref": order_ref,
                "payment_intent_id": dromikos_pi["id"],
                "split_journal_entry_id": split["journal_entry_id"],
                "split_legs": len(split["lines"]),
                "net_split_inr": "980.00",
                "ledger_balanced": dromikos_recon["is_balanced"],
            },
        }
    finally:
        server.close()
        await server.wait_closed()
        if logeon_key_id:
            await _cleanup_key_and_endpoint(
                "owner@logeon.dev", "Trapeza123!", logeon_key_id, logeon_ep_id
            )
        if dromikos_key_id:
            await _cleanup_key_and_endpoint("owner@dromikos.dev", "Trapeza123!", dromikos_key_id)


def main() -> None:
    result = asyncio.run(run_ecosystem_proof())
    print(json.dumps(result, indent=2))


if __name__ == "__main__":
    main()
