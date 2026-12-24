import uuid

import httpx
import pytest
from sqlalchemy import select, text
from sqlalchemy.exc import DBAPIError, ProgrammingError

from app.core.database import (
    AdminSessionLocal,
    AsyncSessionLocal,
    set_rls_merchant_context,
)
from app.models.entities import JournalEntry, LedgerAccount, LedgerLine, Merchant
from app.models.enums import AccountType, JournalReferenceType, LedgerDirection

BASE_URL = "http://127.0.0.1:8100"


@pytest.mark.asyncio
async def test_health_runs_under_non_superuser_role() -> None:
    async with httpx.AsyncClient(base_url=BASE_URL) as client:
        res = await client.get("/health")
        assert res.status_code == 200
        body = res.json()
        assert body["status"] == "ok"
        assert body["db_role"] == "trapeza_app"
        assert body["redis"] == "connected"


@pytest.mark.asyncio
async def test_auth_refresh_rotation_and_replay_revocation() -> None:
    async with httpx.AsyncClient(base_url=BASE_URL) as client:
        login = await client.post(
            "/api/v1/auth/login",
            json={"email": "owner@logeon.dev", "password": "Trapeza123!"},
        )
        assert login.status_code == 200
        tokens = login.json()

        me = await client.get(
            "/api/v1/auth/me",
            headers={"Authorization": f"Bearer {tokens['access_token']}"},
        )
        assert me.status_code == 200
        me_body = me.json()
        assert me_body["email"] == "owner@logeon.dev"
        assert len(me_body["memberships"]) == 1
        assert me_body["memberships"][0]["merchant_slug"] == "logeon-events"

        # Rotate refresh token once -> succeeds
        rotated = await client.post(
            "/api/v1/auth/refresh",
            json={"refresh_token": tokens["refresh_token"]},
        )
        assert rotated.status_code == 200
        new_tokens = rotated.json()
        assert new_tokens["refresh_token"] != tokens["refresh_token"]

        # Replay old refresh token -> rejected & revokes active sessions
        replay = await client.post(
            "/api/v1/auth/refresh",
            json={"refresh_token": tokens["refresh_token"]},
        )
        assert replay.status_code == 401

        # Newly rotated token must now also be revoked because replay occurred
        after_replay = await client.post(
            "/api/v1/auth/refresh",
            json={"refresh_token": new_tokens["refresh_token"]},
        )
        assert after_replay.status_code == 401


@pytest.mark.asyncio
async def test_postgres_rls_strict_cross_tenant_isolation() -> None:
    async with AdminSessionLocal() as admin_db:
        logeon = (
            await admin_db.execute(select(Merchant).where(Merchant.slug == "logeon-events"))
        ).scalar_one()
        dromikos = (
            await admin_db.execute(select(Merchant).where(Merchant.slug == "dromikos-logistics"))
        ).scalar_one()

    # 1. With NO tenant context set, trapeza_app must see 0 ledger_accounts
    async with AsyncSessionLocal() as app_db:
        unscoped = (await app_db.execute(select(LedgerAccount))).scalars().all()
        assert len(unscoped) == 0

    # 2. With Logeon context set, trapeza_app sees ONLY Logeon accounts
    async with AsyncSessionLocal() as app_db:
        await set_rls_merchant_context(app_db, logeon.id)
        logeon_accounts = (await app_db.execute(select(LedgerAccount))).scalars().all()
        assert len(logeon_accounts) >= 4
        assert all(a.merchant_id == logeon.id for a in logeon_accounts)

        # Cross-tenant write attempt (inserting a Dromikos row under Logeon context) must fail
        app_db.add(
            LedgerAccount(
                merchant_id=dromikos.id,
                code=f"9999_ILLEGAL_{uuid.uuid4().hex[:6]}",
                name="Cross-Tenant Breach Attempt",
                account_type=AccountType.LIABILITY,
                currency="INR",
            )
        )
        with pytest.raises(DBAPIError):
            await app_db.flush()
        await app_db.rollback()

    # 3. HTTP layer: Logeon owner cannot inspect Dromikos workspace
    async with httpx.AsyncClient(base_url=BASE_URL) as client:
        login = await client.post(
            "/api/v1/auth/login",
            json={"email": "owner@logeon.dev", "password": "Trapeza123!"},
        )
        access = login.json()["access_token"]

        ok_res = await client.get(
            "/api/v1/merchants/me",
            headers={"Authorization": f"Bearer {access}", "X-Merchant-Id": str(logeon.id)},
        )
        assert ok_res.status_code == 200
        assert ok_res.json()["slug"] == "logeon-events"

        cross_res = await client.get(
            "/api/v1/merchants/me",
            headers={"Authorization": f"Bearer {access}", "X-Merchant-Id": str(dromikos.id)},
        )
        assert cross_res.status_code == 403


@pytest.mark.asyncio
async def test_api_key_lifecycle_rbac_and_append_only_audit_log() -> None:
    async with AdminSessionLocal() as admin_db:
        logeon = (
            await admin_db.execute(select(Merchant).where(Merchant.slug == "logeon-events"))
        ).scalar_one()

    async with httpx.AsyncClient(base_url=BASE_URL) as client:
        # FINANCE user cannot mint API keys (403)
        fin_login = await client.post(
            "/api/v1/auth/login",
            json={"email": "finance@logeon.dev", "password": "Trapeza123!"},
        )
        fin_headers = {
            "Authorization": f"Bearer {fin_login.json()['access_token']}",
            "X-Merchant-Id": str(logeon.id),
        }
        forbidden = await client.post(
            "/api/v1/api-keys",
            headers=fin_headers,
            json={"name": "Unauthorized Key"},
        )
        assert forbidden.status_code == 403

        # OWNER creates scoped key -> authenticates -> revokes -> rejected
        owner_login = await client.post(
            "/api/v1/auth/login",
            json={"email": "owner@logeon.dev", "password": "Trapeza123!"},
        )
        owner_headers = {
            "Authorization": f"Bearer {owner_login.json()['access_token']}",
            "X-Merchant-Id": str(logeon.id),
        }
        created = await client.post(
            "/api/v1/api-keys",
            headers=owner_headers,
            json={
                "name": "M1 Integration Key",
                "key_type": "SECRET",
                "mode": "TEST",
                "scopes": ["payments:write", "ledger:read"],
            },
        )
        assert created.status_code == 201
        key_data = created.json()
        assert key_data["raw_key"].startswith("sk_test_")

        whoami = await client.get(
            "/api/v1/api-keys/whoami",
            headers={"X-API-Key": key_data["raw_key"]},
        )
        assert whoami.status_code == 200
        assert whoami.json()["merchant_slug"] == "logeon-events"

        revoked = await client.delete(
            f"/api/v1/api-keys/{key_data['id']}",
            headers=owner_headers,
        )
        assert revoked.status_code == 204

        after_revoke = await client.get(
            "/api/v1/api-keys/whoami",
            headers={"X-API-Key": key_data["raw_key"]},
        )
        assert after_revoke.status_code == 401

        logs = await client.get("/api/v1/merchants/audit-logs", headers=owner_headers)
        assert logs.status_code == 200
        actions = [entry["action"] for entry in logs.json()]
        assert "api_key.created" in actions
        assert "api_key.revoked" in actions

    # Append-only immutability check: trapeza_app cannot DELETE from audit_logs
    async with AsyncSessionLocal() as app_db:
        await set_rls_merchant_context(app_db, logeon.id)
        with pytest.raises(ProgrammingError):
            await app_db.execute(text("DELETE FROM audit_logs"))
        await app_db.rollback()


@pytest.mark.asyncio
async def test_deferred_zero_sum_double_entry_trigger() -> None:
    async with AdminSessionLocal() as admin_db:
        dromikos = (
            await admin_db.execute(select(Merchant).where(Merchant.slug == "dromikos-logistics"))
        ).scalar_one()

    async with AsyncSessionLocal() as app_db:
        await set_rls_merchant_context(app_db, dromikos.id)
        accounts = {
            a.code: a for a in (await app_db.execute(select(LedgerAccount))).scalars().all()
        }

        # 1. Balanced 4-leg Dromikos ₹1,000.00 split (100000 = 78000 + 10000 + 12000) -> COMMITS
        good_je = JournalEntry(
            merchant_id=dromikos.id,
            reference_type=JournalReferenceType.SPLIT_TRANSFER,
            reference_id=f"ord_{uuid.uuid4().hex[:8]}",
            description="Balanced ₹1,000 Dromikos split settlement",
            idempotency_key=f"m1-balanced-{uuid.uuid4().hex}",
            currency="INR",
        )
        app_db.add(good_je)
        await app_db.flush()
        app_db.add_all(
            [
                LedgerLine(
                    merchant_id=dromikos.id,
                    journal_entry_id=good_je.id,
                    account_id=accounts["1000_CARD_CLEARING"].id,
                    direction=LedgerDirection.DEBIT,
                    amount_minor=100000,
                    currency="INR",
                ),
                LedgerLine(
                    merchant_id=dromikos.id,
                    journal_entry_id=good_je.id,
                    account_id=accounts["2100_RESTAURANT_TRUFFLES"].id,
                    direction=LedgerDirection.CREDIT,
                    amount_minor=78000,
                    currency="INR",
                ),
                LedgerLine(
                    merchant_id=dromikos.id,
                    journal_entry_id=good_je.id,
                    account_id=accounts["2200_RIDER_VIKRAM"].id,
                    direction=LedgerDirection.CREDIT,
                    amount_minor=10000,
                    currency="INR",
                ),
                LedgerLine(
                    merchant_id=dromikos.id,
                    journal_entry_id=good_je.id,
                    account_id=accounts["4100_DROMIKOS_COMMISSION"].id,
                    direction=LedgerDirection.CREDIT,
                    amount_minor=12000,
                    currency="INR",
                ),
            ]
        )
        await app_db.commit()

    # 2. Unbalanced journal entry (DEBIT 100000 vs CREDIT 90000) -> PostgreSQL ABORTS at COMMIT
    async with AsyncSessionLocal() as app_db:
        await set_rls_merchant_context(app_db, dromikos.id)
        accounts = {
            a.code: a for a in (await app_db.execute(select(LedgerAccount))).scalars().all()
        }
        bad_je = JournalEntry(
            merchant_id=dromikos.id,
            reference_type=JournalReferenceType.PAYMENT,
            reference_id=f"bad_{uuid.uuid4().hex[:8]}",
            description="Unbalanced entry must be rejected by PostgreSQL",
            idempotency_key=f"m1-unbalanced-{uuid.uuid4().hex}",
            currency="INR",
        )
        app_db.add(bad_je)
        await app_db.flush()
        app_db.add_all(
            [
                LedgerLine(
                    merchant_id=dromikos.id,
                    journal_entry_id=bad_je.id,
                    account_id=accounts["1000_CARD_CLEARING"].id,
                    direction=LedgerDirection.DEBIT,
                    amount_minor=100000,
                    currency="INR",
                ),
                LedgerLine(
                    merchant_id=dromikos.id,
                    journal_entry_id=bad_je.id,
                    account_id=accounts["2000_MERCHANT_PAYABLE"].id,
                    direction=LedgerDirection.CREDIT,
                    amount_minor=90000,
                    currency="INR",
                ),
            ]
        )
        with pytest.raises(DBAPIError, match="Unbalanced journal entry"):
            await app_db.commit()
        await app_db.rollback()
