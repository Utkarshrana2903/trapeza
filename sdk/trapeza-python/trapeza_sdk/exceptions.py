from typing import Any


class TrapezaError(Exception):
    """Base exception for the Trapeza Python SDK."""


class TrapezaAPIError(TrapezaError):
    def __init__(self, status_code: int, detail: str, body: Any = None) -> None:
        self.status_code = status_code
        self.detail = detail
        self.body = body
        super().__init__(f"Trapeza API error {status_code}: {detail}")


class WebhookSignatureError(TrapezaError):
    """Raised when an inbound X-Trapeza-Signature header is invalid or expired."""