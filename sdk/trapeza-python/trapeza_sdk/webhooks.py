import hashlib
import hmac
import time

from trapeza_sdk.exceptions import WebhookSignatureError


def sign_webhook_payload(secret: str, timestamp: int, raw_body: bytes) -> str:
    """Compute an X-Trapeza-Signature header value (t=<unix_ts>,v1=<hmac_sha256>)."""
    signed_payload = f"{timestamp}.".encode() + raw_body
    digest = hmac.new(secret.encode("utf-8"), signed_payload, hashlib.sha256).hexdigest()
    return f"t={timestamp},v1={digest}"


def parse_signature_header(header_value: str) -> tuple[int, list[str]]:
    timestamp: int | None = None
    signatures: list[str] = []

    for part in header_value.split(","):
        piece = part.strip()
        if not piece or "=" not in piece:
            continue
        k, v = piece.split("=", 1)
        if k == "t":
            try:
                timestamp = int(v)
            except ValueError as exc:
                raise WebhookSignatureError("Invalid timestamp in X-Trapeza-Signature") from exc
        elif k == "v1":
            signatures.append(v)

    if timestamp is None or not signatures:
        raise WebhookSignatureError("Malformed X-Trapeza-Signature header (missing t or v1)")
    return timestamp, signatures


def verify_webhook_signature(
    raw_body: bytes,
    signature_header: str,
    signing_secret: str,
    *,
    tolerance_seconds: int = 300,
    now_timestamp: int | None = None,
) -> bool:
    """Verify HMAC-SHA256 signature in constant time and reject stale replay timestamps."""
    if not signature_header:
        raise WebhookSignatureError("Missing X-Trapeza-Signature header")

    ts, signatures = parse_signature_header(signature_header)
    now = now_timestamp if now_timestamp is not None else int(time.time())
    if tolerance_seconds > 0 and abs(now - ts) > tolerance_seconds:
        raise WebhookSignatureError(
            f"Webhook timestamp outside tolerance window ({abs(now - ts)}s > {tolerance_seconds}s)"
        )

    signed_payload = f"{ts}.".encode() + raw_body
    expected = hmac.new(
        signing_secret.encode("utf-8"),
        signed_payload,
        hashlib.sha256,
    ).hexdigest()

    if not any(hmac.compare_digest(expected, candidate) for candidate in signatures):
        raise WebhookSignatureError("Webhook HMAC-SHA256 signature mismatch")
    return True