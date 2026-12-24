import asyncio
from typing import TypedDict

from sqlalchemy import select

from app.core.database import AdminSessionLocal, admin_engine
from app.core.security import generate_webhook_secret, hash_api_key, hash_password
from app.models.entities import (
    ApiKey,
    LedgerAccount,
    Merchant,
    MerchantMembership,
    User,
    WebhookEndpoint,
)
from app.models.enums import AccountType, ApiKeyType, MerchantMode, TeamRole

DEV_PASSWORD = "Trapeza123!"


class TenantSeed(TypedDict):
    name: str
    slug: str
    rate_limit_rpm: int
    users: list[tuple[str, str, TeamRole]]
    accounts: list[tuple[str, str, AccountType, str | None]]
    api_keys: list[tuple[str, str, ApiKeyType, MerchantMode, list[str]]]
    webhook_url: str
    webhook_events: list[str]


TENANTS: list[TenantSeed] = [
    {
        "name": "Logeon Live Events",
        "slug": "logeon-events",
        "rate_limit_rpm": 300,
        "users": [
            ("owner@logeon.dev", "Aarav Mehta", TeamRole.OWNER),
            ("dev@logeon.dev", "Priya Nair", TeamRole.DEVELOPER),
            ("finance@logeon.dev", "Kabir Sharma", TeamRole.FINANCE),
        ],
        "accounts": [
            ("1000_CARD_CLEARING", "Customer Card Settlement Clearing", AccountType.ASSET, None),
            ("2000_MERCHANT_PAYABLE", "Logeon Settlement Payable", AccountType.LIABILITY, None),
            ("4000_PLATFORM_FEES", "Trapeza Processing Fee Revenue", AccountType.REVENUE, None),
            ("5000_REFUNDS_CONTRA", "Customer Refunds & Reversals", AccountType.EXPENSE, None),
        ],
        "api_keys": [
            (
                "Logeon Local Secret Key",
                "sk_test_logeon_dev_000000000000000000000000000001",
                ApiKeyType.SECRET,
                MerchantMode.TEST,
                [
                    "payments:read",
                    "payments:write",
                    "refunds:write",
                    "webhooks:read",
                    "ledger:read",
                ],
            ),
            (
                "Logeon Local Publishable Key",
                "pk_test_logeon_dev_000000000000000000000000000001",
                ApiKeyType.PUBLISHABLE,
                MerchantMode.TEST,
                ["checkout:confirm"],
            ),
        ],
        "webhook_url": "http://host.docker.internal:8000/api/v1/webhooks/payments",
        "webhook_events": ["payment.succeeded", "payment.failed", "refund.created"],
    },
    {
        "name": "Dromikos Logistics",
        "slug": "dromikos-logistics",
        "rate_limit_rpm": 300,
        "users": [
            ("owner@dromikos.dev", "Rohan Kulkarni", TeamRole.OWNER),
            ("dev@dromikos.dev", "Ananya Iyer", TeamRole.DEVELOPER),
            ("finance@dromikos.dev", "Siddharth Rao", TeamRole.FINANCE),
        ],
        "accounts": [
            ("1000_CARD_CLEARING", "Customer Card Settlement Clearing", AccountType.ASSET, None),
            ("2000_MERCHANT_PAYABLE", "Dromikos Settlement Pool", AccountType.LIABILITY, None),
            (
                "2100_RESTAURANT_TRUFFLES",
                "Truffles Koramangala Payable",
                AccountType.LIABILITY,
                "restaurant:truffles-koramangala",
            ),
            (
                "2200_RIDER_VIKRAM",
                "Vikram Delivery Partner Payable",
                AccountType.LIABILITY,
                "rider:vikram",
            ),
            ("4000_PLATFORM_FEES", "Trapeza Processing Fee Revenue", AccountType.REVENUE, None),
            ("4100_DROMIKOS_COMMISSION", "Dromikos Platform Commission", AccountType.REVENUE, None),
        ],
        "api_keys": [
            (
                "Dromikos Local Secret Key",
                "sk_test_dromikos_dev_0000000000000000000000000001",
                ApiKeyType.SECRET,
                MerchantMode.TEST,
                [
                    "payments:read",
                    "payments:write",
                    "refunds:write",
                    "transfers:write",
                    "webhooks:read",
                    "ledger:read",
                ],
            ),
            (
                "Dromikos Local Publishable Key",
                "pk_test_dromikos_dev_0000000000000000000000000001",
                ApiKeyType.PUBLISHABLE,
                MerchantMode.TEST,
                ["checkout:confirm"],
            ),
        ],
        "webhook_url": "http://host.docker.internal:8080/api/v1/orders/webhooks/payments",
        "webhook_events": [
            "payment.succeeded",
            "payment.failed",
            "refund.created",
            "transfer.settled",
        ],
    },
]


async def seed() -> None:
    async with AdminSessionLocal() as db:
        for t in TENANTS:
            m_res = await db.execute(select(Merchant).where(Merchant.slug == t["slug"]))
            merchant = m_res.scalar_one_or_none()
            if merchant is None:
                merchant = Merchant(
                    name=t["name"],
                    slug=t["slug"],
                    mode_default=MerchantMode.TEST,
                    rate_limit_rpm=t["rate_limit_rpm"],
                )
                db.add(merchant)
                await db.flush()

            owner_user: User | None = None
            for email, full_name, role in t["users"]:
                u_res = await db.execute(select(User).where(User.email == email))
                user = u_res.scalar_one_or_none()
                if user is None:
                    user = User(
                        email=email,
                        full_name=full_name,
                        password_hash=hash_password(DEV_PASSWORD),
                    )
                    db.add(user)
                    await db.flush()
                if role == TeamRole.OWNER:
                    owner_user = user

                mem_res = await db.execute(
                    select(MerchantMembership).where(
                        MerchantMembership.merchant_id == merchant.id,
                        MerchantMembership.user_id == user.id,
                    )
                )
                if mem_res.scalar_one_or_none() is None:
                    db.add(
                        MerchantMembership(
                            merchant_id=merchant.id,
                            user_id=user.id,
                            role=role,
                        )
                    )

            for code, name, acc_type, sub_ref in t["accounts"]:
                a_res = await db.execute(
                    select(LedgerAccount).where(
                        LedgerAccount.merchant_id == merchant.id,
                        LedgerAccount.code == code,
                        LedgerAccount.currency == "INR",
                    )
                )
                if a_res.scalar_one_or_none() is None:
                    db.add(
                        LedgerAccount(
                            merchant_id=merchant.id,
                            code=code,
                            name=name,
                            account_type=acc_type,
                            sub_entity_ref=sub_ref,
                            currency="INR",
                        )
                    )

            for key_name, raw_key, key_type, mode, scopes in t["api_keys"]:
                key_hash = hash_api_key(raw_key)
                k_res = await db.execute(select(ApiKey).where(ApiKey.key_hash == key_hash))
                if k_res.scalar_one_or_none() is None:
                    db.add(
                        ApiKey(
                            merchant_id=merchant.id,
                            name=key_name,
                            key_prefix=raw_key[:16],
                            key_type=key_type,
                            mode=mode,
                            key_hash=key_hash,
                            scopes=scopes,
                            created_by_user_id=owner_user.id if owner_user else None,
                        )
                    )

            w_res = await db.execute(
                select(WebhookEndpoint).where(
                    WebhookEndpoint.merchant_id == merchant.id,
                    WebhookEndpoint.url == t["webhook_url"],
                )
            )
            if w_res.scalar_one_or_none() is None:
                db.add(
                    WebhookEndpoint(
                        merchant_id=merchant.id,
                        url=t["webhook_url"],
                        description=f"Default local webhook target for {merchant.name}",
                        signing_secret=generate_webhook_secret(),
                        subscribed_events=list(t["webhook_events"]),
                        mode=MerchantMode.TEST,
                    )
                )

        await db.commit()

    await admin_engine.dispose()
    print("Seeded 2 multi-tenant merchants (Logeon Live Events & Dromikos Logistics):")
    print("  Logeon   -> owner@logeon.dev / dev@logeon.dev / finance@logeon.dev")
    print("  Dromikos -> owner@dromikos.dev / dev@dromikos.dev / finance@dromikos.dev")
    print("  Password -> Trapeza123!")
    print("  Dev Keys -> sk_test_logeon_dev_000000000000000000000000000001")
    print("              sk_test_dromikos_dev_0000000000000000000000000001")


if __name__ == "__main__":
    asyncio.run(seed())
