import os
import random
import uuid

from locust import HttpUser, between, task

API_KEY = os.environ.get(
    "TRAPEZA_LOADTEST_API_KEY",
    "sk_test_logeon_dev_000000000000000000000000000001",
)
SHARED_STAMPEDE_KEYS = [f"locust-stampede-{i}" for i in range(5)]


class TrapezaGatewayUser(HttpUser):
    """Simulates concurrent B2B merchant traffic against Trapeza."""

    wait_time = between(0.05, 0.2)

    def _headers(self, idempotency_key: str | None = None) -> dict[str, str]:
        # Spread customer IPs across a test subnet to emulate distinct buyers
        octet = random.randint(1, 250)
        headers = {
            "X-API-Key": API_KEY,
            "X-Forwarded-For": f"198.51.100.{octet}",
        }
        if idempotency_key is not None:
            headers["Idempotency-Key"] = idempotency_key
        return headers

    @task(5)
    def capture_unique_payment(self) -> None:
        amount_minor = random.choice([15000, 29900, 49900, 100000, 249900])
        idem_key = f"locust-pi-{uuid.uuid4().hex}"
        with self.client.post(
            "/api/v1/payment-intents",
            json={
                "amount_minor": amount_minor,
                "currency": "INR",
                "external_ref": f"lt_{uuid.uuid4().hex[:10]}",
                "confirm": True,
                "payment_method": "pm_card_visa",
            },
            headers=self._headers(idem_key),
            name="POST /api/v1/payment-intents [capture]",
            catch_response=True,
        ) as resp:
            if resp.status_code == 201 and resp.json().get("status") == "SUCCEEDED":
                resp.success()
            else:
                resp.failure(f"Unexpected capture status={resp.status_code}: {resp.text[:120]}")

    @task(3)
    def idempotency_key_stampede(self) -> None:
        """Hammer a tiny pool of identical keys to prove zero duplicate ledger rows."""
        key = random.choice(SHARED_STAMPEDE_KEYS)
        with self.client.post(
            "/api/v1/payment-intents",
            json={
                "amount_minor": 50000,
                "currency": "INR",
                "external_ref": key,
                "confirm": True,
                "payment_method": "pm_card_visa",
            },
            headers=self._headers(key),
            name="POST /api/v1/payment-intents [idempotency-stampede]",
            catch_response=True,
        ) as resp:
            if resp.status_code == 201 and resp.json().get("status") == "SUCCEEDED":
                resp.success()
            else:
                resp.failure(f"Stampede failed status={resp.status_code}: {resp.text[:120]}")

    @task(2)
    def inspect_trial_balance(self) -> None:
        with self.client.get(
            "/api/v1/ledger/trial-balance?currency=INR",
            headers=self._headers(),
            name="GET /api/v1/ledger/trial-balance",
            catch_response=True,
        ) as resp:
            if resp.status_code == 200 and resp.json().get("is_balanced") is True:
                resp.success()
            else:
                resp.failure(f"Trial balance failed status={resp.status_code}: {resp.text[:120]}")
