import uuid
from types import TracebackType
from typing import Any

import httpx

from trapeza_sdk.exceptions import TrapezaAPIError


class TrapezaClient:
    """Async Python SDK for Logeon, Dromikos, and B2B merchants integrating with Trapeza."""

    def __init__(
        self,
        api_key: str,
        *,
        base_url: str = "http://localhost:8100",
        timeout: float = 15.0,
    ) -> None:
        self._api_key = api_key
        self._base_url = base_url.rstrip("/")
        self._client = httpx.AsyncClient(
            base_url=self._base_url,
            timeout=timeout,
            headers={"X-API-Key": self._api_key},
        )

    async def aclose(self) -> None:
        await self._client.aclose()

    async def __aenter__(self) -> "TrapezaClient":
        return self

    async def __aexit__(
        self,
        exc_type: type[BaseException] | None,
        exc: BaseException | None,
        tb: TracebackType | None,
    ) -> None:
        await self.aclose()

    async def _request(
        self,
        method: str,
        path: str,
        *,
        json_body: dict[str, Any] | None = None,
        params: dict[str, Any] | None = None,
        idempotency_key: str | None = None,
        extra_headers: dict[str, str] | None = None,
    ) -> Any:
        headers: dict[str, str] = {}
        if idempotency_key is not None:
            headers["Idempotency-Key"] = idempotency_key
        if extra_headers:
            headers.update(extra_headers)

        resp = await self._client.request(
            method,
            path,
            json=json_body,
            params=params,
            headers=headers,
        )
        if resp.status_code >= 400:
            detail = resp.text
            body: Any = None
            try:
                body = resp.json()
                if isinstance(body, dict) and "detail" in body:
                    detail = str(body["detail"])
            except Exception:
                pass
            raise TrapezaAPIError(resp.status_code, detail, body=body)
        if resp.status_code == 204:
            return None
        return resp.json()

    async def create_payment_intent(
        self,
        *,
        amount_minor: int,
        currency: str = "INR",
        external_ref: str | None = None,
        metadata: dict[str, Any] | None = None,
        confirm: bool = False,
        payment_method: str | None = None,
        three_ds_authenticated: bool = False,
        idempotency_key: str | None = None,
        client_ip: str | None = None,
    ) -> dict[str, Any]:
        payload: dict[str, Any] = {
            "amount_minor": amount_minor,
            "currency": currency,
            "external_ref": external_ref,
            "metadata": metadata or {},
            "confirm": confirm,
            "payment_method": payment_method,
            "three_ds_authenticated": three_ds_authenticated,
        }
        headers = {"X-Forwarded-For": client_ip} if client_ip else None
        result: dict[str, Any] = await self._request(
            "POST",
            "/api/v1/payment-intents",
            json_body=payload,
            idempotency_key=idempotency_key or f"sdk_pi_{uuid.uuid4().hex}",
            extra_headers=headers,
        )
        return result

    async def confirm_payment_intent(
        self,
        payment_intent_id: str,
        *,
        payment_method: str = "pm_card_visa",
        three_ds_authenticated: bool = False,
        idempotency_key: str | None = None,
    ) -> dict[str, Any]:
        result: dict[str, Any] = await self._request(
            "POST",
            f"/api/v1/payment-intents/{payment_intent_id}/confirm",
            json_body={
                "payment_method": payment_method,
                "three_ds_authenticated": three_ds_authenticated,
            },
            idempotency_key=idempotency_key or f"sdk_cfm_{uuid.uuid4().hex}",
        )
        return result

    async def create_refund(
        self,
        *,
        payment_intent_id: str,
        amount_minor: int | None = None,
        reason: str = "requested_by_customer",
        idempotency_key: str | None = None,
    ) -> dict[str, Any]:
        result: dict[str, Any] = await self._request(
            "POST",
            "/api/v1/refunds",
            json_body={
                "payment_intent_id": payment_intent_id,
                "amount_minor": amount_minor,
                "reason": reason,
            },
            idempotency_key=idempotency_key or f"sdk_ref_{uuid.uuid4().hex}",
        )
        return result

    async def create_split_transfer(
        self,
        *,
        reference_id: str,
        description: str,
        allocations: list[dict[str, Any]],
        source_account_code: str = "2000_MERCHANT_PAYABLE",
        currency: str = "INR",
        idempotency_key: str | None = None,
    ) -> dict[str, Any]:
        result: dict[str, Any] = await self._request(
            "POST",
            "/api/v1/transfers",
            json_body={
                "reference_id": reference_id,
                "description": description,
                "source_account_code": source_account_code,
                "currency": currency,
                "allocations": allocations,
            },
            idempotency_key=idempotency_key or f"sdk_trf_{uuid.uuid4().hex}",
        )
        return result

    async def create_webhook_endpoint(
        self,
        *,
        url: str,
        subscribed_events: list[str] | None = None,
        description: str | None = None,
    ) -> dict[str, Any]:
        payload: dict[str, Any] = {
            "url": url,
            "description": description,
        }
        if subscribed_events is not None:
            payload["subscribed_events"] = subscribed_events
        result: dict[str, Any] = await self._request(
            "POST",
            "/api/v1/webhooks/endpoints",
            json_body=payload,
        )
        return result

    async def list_webhook_events(
        self,
        *,
        status: str | None = None,
        event_type: str | None = None,
    ) -> list[dict[str, Any]]:
        params: dict[str, Any] = {}
        if status is not None:
            params["status"] = status
        if event_type is not None:
            params["event_type"] = event_type
        result: list[dict[str, Any]] = await self._request(
            "GET",
            "/api/v1/webhooks/events",
            params=params or None,
        )
        return result

    async def replay_webhook_event(self, event_id: str) -> dict[str, Any]:
        result: dict[str, Any] = await self._request(
            "POST",
            f"/api/v1/webhooks/events/{event_id}/replay",
        )
        return result

    async def get_reconciliation(self, *, currency: str = "INR") -> dict[str, Any]:
        result: dict[str, Any] = await self._request(
            "GET",
            "/api/v1/ledger/reconciliation",
            params={"currency": currency},
        )
        return result