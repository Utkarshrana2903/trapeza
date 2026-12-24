# Trapeza — Multi-Tenant Payment Gateway, Double-Entry Ledger & Webhook Platform

**Trapeza** *(from ancient Greek **trapeza** — τράπεζα, "the banker's table")* is a Stripe / Razorpay-inspired **multi-tenant B2B payment gateway, immutable double-entry ledger, and resilient webhook delivery platform** built for strict financial data integrity, database-enforced tenant isolation, and production observability.

> **Part of a 3-Project Classical Greek Backend Engineering Ecosystem**
>
> 1. **Logeon** *(The Stage — Event Ticketing)*: Flash-sale concurrency control, atomic Redis Lua seat holds, PostgreSQL `FOR UPDATE` row locking, ZSET virtual waiting rooms, and RabbitMQ/Celery PDF/QR fulfillment.
> 2. **Dromikos** *(Built for Speed — Hyperlocal Delivery)*: Horizontally scalable WebSockets via Redis Pub/Sub behind NGINX, Redis Geospatial dispatch (`GEOADD` / `GEOSEARCH`), distributed Lua claim locks, Redpanda event bus, and live OSRM road-snapped MapLibre tracking.
> 3. **Trapeza** *(The Banker's Table — Payment Gateway & Ledger)*: Non-superuser PostgreSQL Row-Level Security (RLS), immutable double-entry accounting in exact integer INR paise, strict idempotency, atomic Redis Lua per-merchant rate limiting, circuit-breaker acquiring bank simulator, HMAC-SHA256 transactional-outbox webhooks with DLQ/replay, real-time fraud velocity checks, and a shared `trapeza-python` SDK.

---

## Systems Architecture

```text
           ┌──────────────────────────────────────────────────────────┐
           │     Merchant Dashboard & Hosted Checkout (Next.js 16)    │
           │ Dev Console • Ledger Explorer • Webhook Inspector (:3005)│
           └────────────────────────────┬─────────────────────────────┘
                                        │ REST + Scoped API Keys / JWT
                                        ▼
           ┌──────────────────────────────────────────────────────────┐
           │           Trapeza FastAPI Gateway (:8100)                │
           │  • Argon2id + Rotating JWT RBAC (OWNER/DEVELOPER/FINANCE)│
           │  • Scoped HMAC-SHA256 API Keys (pk_/sk_, test/live)      │
           │  • Atomic Redis Lua Sliding-Window Rate Limiter          │
           │  • Strict Idempotency-Key Guard & Card Circuit Breaker   │
           └───┬──────────────────────────┬───────────────────────┬───┘
               │                          │                       │
               ▼                          ▼                       ▼
        ┌─────────────────────┐  ┌──────────────────┐  ┌─────────────────────┐
        │   PostgreSQL 16     │  │     Redis 7      │  │   Trapeza Worker    │
        │       (:5435)       │  │     (:6381)      │  │  (Milestone 3)      │
        │ • Non-superuser RLS │  │ • Sliding Window │  │ • Transactional     │
        │   role (trapeza_app)│  │   Rate Limiter   │  │   Outbox Poller     │
        │ • 12 RLS Tables     │  │ • Idempotency NX │  │ • HMAC-SHA256 Sign  │
        │ • Deferred Zero-Sum │  │   In-Flight Lock │  │ • Exp Backoff + DLQ │
        │   Ledger Trigger    │  │ • Circuit Breaker│  │ • Ledger Recon Job  │
        │ • Append-Only Audit │  │ • Fraud Velocity │  └─────────────────────┘
        └─────────────────────┘  └──────────────────┘
```

---

## Tech Stack & Conflict-Free Port Plan

Trapeza uses a dedicated local port block so it runs cleanly alongside **Logeon** and **Dromikos** on the same host with zero collisions.

| Layer | Technologies | Host Port |
| :--- | :--- | :---: |
| **Backend API** | Python 3.12, FastAPI (Async ASGI), Uvicorn, Pydantic v2, `uv` (`/opt/venv`), Ruff, Mypy (`strict = true`) | `8100` |
| **Primary Database** | PostgreSQL 16 + `asyncpg`, SQLAlchemy 2.0 (Async), Alembic, Row-Level Security (RLS), Deferred Zero-Sum Trigger | `5435` |
| **Cache, Rate Limits & Locks** | Redis 7 (`redis.asyncio`, AOF persistence, atomic Lua scripts, circuit breaker state) | `6381` |
| **Security & Cryptography** | Argon2id (`argon2-cffi`), PyJWT rotating refresh tokens, keyed HMAC-SHA256 API keys & webhook signatures | — |
| **Frontend (Milestone 4)** | Next.js 16 (App Router), TypeScript, Tailwind CSS, TanStack Query, Zustand, Framer Motion, Recharts | `3005` |
| **Observability (Milestone 5)** | OpenTelemetry, `structlog`, Prometheus (`:9090`), Grafana (`:3002`), Jaeger (`:16686`) | `9090` / `3002` / `16686` |

---

## Core Engineering & Financial Invariants

All monetary values are stored in **exact integer minor units (INR paise, `1 INR = 100 paise`)** paired with an explicit ISO-4217 `currency` column (`INR`).

1. **Physical Multi-Tenant Isolation (PostgreSQL RLS):** Runtime queries execute exclusively under `trapeza_app` (`NOSUPERUSER NOBYPASSRLS`) while Alembic migrations run under `trapeza_admin`. Twelve merchant-scoped tables enforce `FORCE ROW LEVEL SECURITY` bound per transaction via parameterized `set_config('app.current_merchant_id', :mid, true)`.
2. **Scoped API Key Auth Without Tenant Leaks:** Incoming keys (`pk_test_`, `sk_test_`, `pk_live_`, `sk_live_`) are hashed with a server-side pepper and resolved via a narrow `SECURITY DEFINER` function (`resolve_api_key(p_key_hash)`) before binding RLS.
3. **Append-Only Ledger & Audit Immutability:** `UPDATE` and `DELETE` privileges on `audit_logs`, `journal_entries`, and `ledger_lines` are revoked from `trapeza_app` at the PostgreSQL privilege layer.
4. **Immutable Double-Entry Ledger & Zero-Sum Trigger:** Every payment capture (with automatic 2.00% platform fee split), refund, and multi-party split transfer acquires deterministic ascending locks (`ORDER BY id ASC FOR UPDATE`) on touched `ledger_accounts` to eliminate deadlocks. A `DEFERRABLE INITIALLY DEFERRED` constraint trigger (`trg_enforce_journal_zero_sum`) aborts any `COMMIT` where `SUM(DEBIT) != SUM(CREDIT)` or fewer than 2 lines exist.
5. **Strict Idempotency Layer:** All mutating financial endpoints require an `Idempotency-Key` header. Requests are fingerprinted via canonical SHA-256, guarded by an atomic Redis `SET NX` in-flight lock with short wait-and-replay for concurrent retries, persisted atomically in `idempotency_records`, and rejected with `409 Conflict` on payload mismatch.
6. **Per-Merchant Atomic Redis Lua Rate Limiter:** Exact sliding-window log rate limiting (`app/lua/rate_limit_sliding_window.lua`) enforces each tenant's `rate_limit_rpm` and emits `X-RateLimit-Limit`, `X-RateLimit-Remaining`, `X-RateLimit-Reset`, and `429 Too Many Requests` with `Retry-After`.
7. **Circuit-Breaker Card Network Simulator:** Supports realistic test presets (`pm_card_visa` Success, `pm_card_insufficient_funds` Declined, `pm_card_3ds` 3DS Challenge `REQUIRES_ACTION`, `pm_card_timeout` Bank Timeout `502`) behind a Redis `CLOSED -> OPEN -> HALF_OPEN` circuit breaker that fails fast with `503 Service Unavailable` after 3 consecutive upstream bank timeouts.
8. **Transactional Outbox Readiness:** Settled payments (`payment.succeeded`), declines (`payment.failed`), refunds (`refund.created`), and multi-party splits (`transfer.settled`) insert `webhook_events` rows inside the exact same PostgreSQL transaction as the ledger posting.

### Illustrative Multi-Party Split (Dromikos Order Settlement)

When a ₹1,000.00 Dromikos food order is captured (₹980.00 net to `2000_MERCHANT_PAYABLE` + ₹20.00 Trapeza fee) and settled upon `DELIVERED`:

| Account | Account Type | Leg | Amount (INR) | Amount (paise) |
| :--- | :--- | :---: | :---: | :---: |
| `2000_MERCHANT_PAYABLE` | `LIABILITY` | `DEBIT` | ₹980.00 | `98000` |
| `2100_RESTAURANT_TRUFFLES` | `LIABILITY` | `CREDIT` | ₹780.00 | `78000` |
| `2200_RIDER_VIKRAM` | `LIABILITY` | `CREDIT` | ₹100.00 | `10000` |
| `4100_DROMIKOS_COMMISSION` | `REVENUE` | `CREDIT` | ₹100.00 | `10000` |

`Total Debits (98000) == Total Credits (78000 + 10000 + 10000) -> Net Difference = 0`

---

## Implemented API Surface (v0.2.0 — Milestones 1 & 2)

| Domain | Method | Endpoint | Purpose |
| :--- | :--- | :--- | :--- |
| **Health** | `GET` | `/health` | Verifies PostgreSQL (`trapeza_app` role) and Redis connectivity |
| **Auth & RBAC** | `POST` | `/api/v1/auth/register` | Registers a user and optionally bootstraps a merchant tenant + INR chart of accounts |
| **Auth & RBAC** | `POST` | `/api/v1/auth/login` | Verifies Argon2id hash and issues JWT access + rotating refresh token pair |
| **Auth & RBAC** | `POST` | `/api/v1/auth/refresh` | Single-use refresh-token rotation with full-session revocation on replay |
| **Auth & RBAC** | `POST` | `/api/v1/auth/logout` | Revokes active refresh token `jti` |
| **Auth & RBAC** | `GET` | `/api/v1/auth/me` | Returns authenticated user profile and merchant memberships |
| **Governance** | `GET` | `/api/v1/merchants/me` | Returns RLS-scoped merchant workspace & INR ledger accounts (`X-Merchant-Id`) |
| **Governance** | `GET` | `/api/v1/merchants/team` | Lists merchant team members and roles (`OWNER`, `DEVELOPER`, `FINANCE`) |
| **Governance** | `GET` | `/api/v1/merchants/audit-logs` | Lists RLS-scoped append-only security audit logs |
| **API Keys** | `GET` / `POST` | `/api/v1/api-keys` | Lists or mints scoped API keys (`OWNER`/`DEVELOPER` only; raw key shown once) |
| **API Keys** | `DELETE` | `/api/v1/api-keys/{id}` | Revokes an API key and writes an append-only audit event |
| **API Keys** | `GET` | `/api/v1/api-keys/whoami` | Authenticates an `X-API-Key` / `Bearer sk_...` credential and returns bound tenant metadata |
| **Payments** | `POST` / `GET` | `/api/v1/payment-intents` | Creates (idempotent, optional instant confirm) or lists RLS-scoped payment intents |
| **Payments** | `GET` | `/api/v1/payment-intents/{id}` | Retrieves a single payment intent |
| **Payments** | `POST` | `/api/v1/payment-intents/{id}/confirm` | Confirms payment (supports 3DS completion and publishable `checkout:confirm` scope) |
| **Payments** | `POST` | `/api/v1/payment-intents/{id}/cancel` | Cancels an uncaptured payment intent |
| **Simulator** | `GET` / `POST` | `/api/v1/payment-intents/simulator/circuit-breaker` | Inspects or resets (`/reset`) the Redis card-network circuit breaker |
| **Refunds** | `POST` / `GET` | `/api/v1/refunds` | Issues partial/full idempotent refunds with row-locked over-refund guard, or lists refunds |
| **Splits** | `POST` | `/api/v1/transfers` | Executes idempotent multi-party split settlements across merchant sub-ledgers |
| **Ledger** | `GET` / `POST` | `/api/v1/ledger/accounts` | Lists accounts with live computed INR paise balances, or creates sub-entity accounts |
| **Ledger** | `GET` | `/api/v1/ledger/journal-entries` | Lists immutable journal entries with full debit/credit legs for the Ledger Explorer |
| **Ledger** | `GET` | `/api/v1/ledger/trial-balance` | Returns live merchant-wide `SUM(DEBIT)` vs `SUM(CREDIT)` reconciliation status |

---

## Quick Start (Docker Compose)

```bash
# 1. Start PostgreSQL 16 (:5435), Redis 7 (:6381), and FastAPI (:8100)
docker compose up --build -d

# 2. Apply Alembic migrations (15 tables, non-superuser RLS policies, immutability, zero-sum trigger)
docker compose exec backend uv run --no-sync alembic upgrade head

# 3. Seed demo tenants (Logeon Live Events & Dromikos Logistics)
docker compose exec backend uv run --no-sync python -m app.scripts.seed

# 4. Run static checks and automated pytest verification suite
docker compose exec backend uv run --no-sync ruff check app tests
docker compose exec backend uv run --no-sync mypy app tests
docker compose exec backend uv run --no-sync pytest -v
```

### Local Endpoints & Seeded Demo Tenants
- **Swagger UI:** `http://localhost:8100/docs`
- **Health Check:** `http://localhost:8100/health`
- **Logeon Live Events (`logeon-events`):** `owner@logeon.dev` / `dev@logeon.dev` / `finance@logeon.dev` (`Trapeza123!`)
  - Local Dev Secret Key: `sk_test_logeon_dev_000000000000000000000000000001`
- **Dromikos Logistics (`dromikos-logistics`):** `owner@dromikos.dev` / `dev@dromikos.dev` / `finance@dromikos.dev` (`Trapeza123!`)
  - Local Dev Secret Key: `sk_test_dromikos_dev_0000000000000000000000000001`

---

## Verified Milestone 1 & 2 Quality Gates (December 24, 2026)

| Check | Coverage & Verified Result | Verdict |
| :--- | :--- | :---: |
| **Non-Superuser Role & RLS** | `trapeza_app` (`rolsuper=f`, `rolbypassrls=f`); 12 tables with `FORCE ROW LEVEL SECURITY` | **PASS** |
| **Deferred Zero-Sum Trigger** | `trg_enforce_journal_zero_sum` commits balanced multi-leg splits and aborts unbalanced entries at `COMMIT` | **PASS** |
| **Milestone 1 `pytest` Suite** | **5/5 passed** (health role, JWT replay revocation, RLS cross-tenant isolation, RBAC/API keys/audit immutability, zero-sum trigger) | **PASS** |
| **Milestone 2 `pytest` Suite** | **6/6 passed** (5-way concurrent idempotency storm + `409` mismatch, card decline & 3DS completion, partial refund + over-refund guard, Dromikos ₹1,000 -> ₹980 split + trial balance + outbox check, 5-RPM Lua rate limiter `429`, circuit breaker `502 -> 503 -> reset`) | **PASS** |
| **Ruff & Mypy Strict** | `All checks passed!` · `Success: no issues found` (`strict = true`) | **PASS** |

---

## Milestone Roadmap

- [x] **Milestone 1: Foundation, Multi-Tenant RLS, Auth/RBAC & Ledger Schema** — Conflict-free Docker stack (`:5435` / `:6381` / `:8100`), 15-table PostgreSQL 16 schema, non-superuser `trapeza_app` RLS across 12 tables, append-only ledger/audit grants, deferred zero-sum trigger, Argon2id/JWT rotation, scoped API keys, Logeon + Dromikos seed script, and 5/5 `pytest` + Ruff + Mypy strict pass.
- [x] **Milestone 2: Double-Entry Ledger Engine, Idempotency Layer, Rate Limiter & Card Simulator** — Deterministic ascending row locks, exact INR paise accounting with 2.00% platform fee split, canonical SHA-256 `Idempotency-Key` guard with Redis `SET NX` in-flight lock, atomic Redis Lua per-merchant rate limiter, circuit-breaker card simulator, PaymentIntents, Refunds, Multi-Party Split Settlements, Ledger Explorer APIs, and 11/11 `pytest` + Ruff + Mypy strict pass.
- [ ] **Milestone 3: Transactional Outbox Webhooks, Fraud Velocity, Reconciliation & `trapeza-python` SDK** — Dedicated `trapeza-worker` (`SELECT ... FOR UPDATE SKIP LOCKED`), HMAC-SHA256 + timestamp signing, exponential backoff + jitter, DLQ & 1-click manual replay, Redis Lua fraud velocity scoring (`ALLOW` / `REVIEW` / `BLOCK`), automated global ledger reconciliation job, and installable `trapeza-python` SDK for Logeon & Dromikos.
- [ ] **Milestone 4: Fintech Frontend (Next.js 16)** — Merchant Developer Dashboard (live INR volume charts, transactions, API keys, test/live toggle), Double-Entry Ledger Explorer, Interactive Webhook Inspector with 1-click Replay, and Hosted Checkout with test card presets.
- [ ] **Milestone 5: Production Observability, Load Benchmarks & Ecosystem Proof** — OpenTelemetry + Prometheus + Grafana + Jaeger, Locust concurrency/idempotency/rate-limit stress tests, GitHub Actions CI, and end-to-end Logeon/Dromikos integration proof.