# Trapeza — Multi-Tenant Payment Gateway, Double-Entry Ledger & Webhook Platform

**Trapeza** _(from ancient Greek **trapeza** — τράπεζα, "the banker's table")_ is a Stripe / Razorpay-inspired **multi-tenant B2B payment gateway, immutable double-entry ledger, and resilient webhook delivery platform** built for strict financial data integrity, database-enforced tenant isolation, and production observability.

> **Part of a 3-Project Classical Greek Backend Engineering Ecosystem**
>
> 1. **Logeon** _(The Stage — Event Ticketing)_: Concurrency control, Redis Lua seat holds, ACID row locking, virtual waiting rooms, and async RabbitMQ/Celery fulfillment.
> 2. **Dromikos** _(Built for Speed — Hyperlocal Delivery)_: Scalable WebSockets via Redis Pub/Sub, Redis Geospatial dispatch (`GEOADD` / `GEOSEARCH`), distributed claim locks, Redpanda event bus, and multi-node NGINX scaling.
> 3. **Trapeza** _(The Banker's Table — Payment Gateway & Ledger)_: Multi-tenant PostgreSQL Row-Level Security (RLS), immutable double-entry accounting in integer INR paise, strict idempotency, atomic Redis Lua rate limiting, HMAC-SHA256 transactional-outbox webhooks with DLQ/replay, real-time fraud velocity checks, and a shared `trapeza-python` SDK.

---

## Systems Architecture

```text
           ┌──────────────────────────────────────────────────────────┐
           │     Merchant Dashboard & Hosted Checkout (Next.js 16)    │
           │  Dev Console • Ledger Explorer • Webhook Inspector (:3005)│
           └────────────────────────────┬─────────────────────────────┘
                                        │ REST + Scoped API Keys / JWT
                                        ▼
           ┌──────────────────────────────────────────────────────────┐
           │            Trapeza FastAPI Gateway (:8100)               │
           │  • Argon2id + Rotating JWT RBAC (OWNER/DEVELOPER/FINANCE)│
           │  • Scoped HMAC-SHA256 API Keys (pk_/sk_, test/live)      │
           │  • Per-Merchant Redis Lua Rate Limiter & Idempotency     │
           └───┬──────────────────────────┬───────────────────────┬───┘
               │                          │                       │
               ▼                          ▼                       ▼
        ┌─────────────────────┐  ┌──────────────────┐  ┌─────────────────────┐
        │   PostgreSQL 16     │  │     Redis 7      │  │   Trapeza Worker    │
        │       (:5435)       │  │     (:6381)      │  │  (Transactional     │
        │ • Non-superuser RLS │  │ • Sliding Window │  │   Outbox + Recon)   │
        │   role (trapeza_app)│  │   Rate Limiter   │  │ • HMAC-SHA256 Sign  │
        │ • 12 RLS Tables     │  │ • Fraud Velocity │  │ • Exp Backoff + DLQ │
        │ • Deferred Zero-Sum │  │ • Circuit Breaker│  │ • Ledger Audit Job  │
        │   Ledger Trigger    │  │ • Idempotency    │  └─────────────────────┘
        │ • Append-Only Audit │  └──────────────────┘
        └─────────────────────┘
```

---

## Tech Stack & Conflict-Free Port Plan

Trapeza runs on its own dedicated local port block so **Logeon**, **Dromikos**, and **Trapeza** can run simultaneously during live end-to-end checkout and webhook demos.

| Layer                             | Technologies                                                                                                    |         Host Port         |
| :-------------------------------- | :-------------------------------------------------------------------------------------------------------------- | :-----------------------: |
| **Backend API**                   | Python 3.12, FastAPI (Async ASGI), Uvicorn, Pydantic v2, `uv` (`/opt/venv`), Ruff, Mypy (`strict = true`)       |          `8100`           |
| **Primary Database**              | PostgreSQL 16 + `asyncpg`, SQLAlchemy 2.0 (Async), Alembic, Row-Level Security (RLS), Deferred Zero-Sum Trigger |          `5435`           |
| **Cache, Rate Limits & Velocity** | Redis 7 (`redis.asyncio`, AOF persistence, atomic Lua scripts)                                                  |          `6381`           |
| **Security & Cryptography**       | Argon2id (`argon2-cffi`), PyJWT rotating refresh tokens, keyed HMAC-SHA256 API keys & webhook signatures        |             —             |
| **Frontend (Milestone 4)**        | Next.js 16 (App Router), TypeScript, Tailwind CSS, TanStack Query, Zustand, Framer Motion, Recharts             |          `3005`           |
| **Observability (Milestone 5)**   | OpenTelemetry, `structlog`, Prometheus (`:9090`), Grafana (`:3002`), Jaeger (`:16686`)                          | `9090` / `3002` / `16686` |

---

## Database Security & Financial Invariants

All monetary values are stored in **exact integer minor units (INR paise, `1 INR = 100 paise`)** paired with an explicit ISO-4217 `currency` column (`INR`).

1. **Physical Multi-Tenant Isolation (PostgreSQL RLS):** Runtime queries execute exclusively under the `trapeza_app` role (`NOSUPERUSER NOBYPASSRLS`), while Alembic migrations and seeding run under `trapeza_admin`. Twelve merchant-scoped tables enforce `FORCE ROW LEVEL SECURITY` bound per transaction via `set_config('app.current_merchant_id', :mid, true)`.
2. **Scoped API Key Authentication Without Tenant Leaks:** Incoming API keys (`pk_test_`, `sk_test_`, `pk_live_`, `sk_live_`) are hashed with a server-side pepper and resolved through a narrow `SECURITY DEFINER` function (`resolve_api_key(p_key_hash)`) before binding the tenant RLS context.
3. **Append-Only Financial & Audit Trail:** `UPDATE` and `DELETE` privileges on `audit_logs`, `journal_entries`, and `ledger_lines` are revoked from `trapeza_app` at the PostgreSQL privilege layer.
4. **Deferred Zero-Sum Double-Entry Trigger:** `trg_enforce_journal_zero_sum` (`DEFERRABLE INITIALLY DEFERRED`) validates on every `COMMIT` that each `journal_entry` contains at least 2 `ledger_lines` and satisfies `SUM(DEBIT) == SUM(CREDIT)`.

---

## Implemented API Surface (v0.1.0 — Milestone 1)

| Method   | Endpoint                       | Purpose                                                                                       |
| :------- | :----------------------------- | :-------------------------------------------------------------------------------------------- |
| `GET`    | `/health`                      | Verifies PostgreSQL (reporting active `trapeza_app` role) and Redis connectivity              |
| `POST`   | `/api/v1/auth/register`        | Registers a user and optionally bootstraps a merchant tenant + baseline INR chart of accounts |
| `POST`   | `/api/v1/auth/login`           | Verifies Argon2id hash and issues JWT access + rotating refresh token pair                    |
| `POST`   | `/api/v1/auth/refresh`         | Single-use refresh-token rotation with automatic full-session revocation on replay            |
| `POST`   | `/api/v1/auth/logout`          | Revokes active refresh token `jti`                                                            |
| `GET`    | `/api/v1/auth/me`              | Returns authenticated user profile and merchant memberships                                   |
| `GET`    | `/api/v1/merchants/me`         | Returns RLS-scoped merchant workspace & INR ledger accounts (`X-Merchant-Id`)                 |
| `GET`    | `/api/v1/merchants/team`       | Lists merchant team members and roles (`OWNER`, `DEVELOPER`, `FINANCE`)                       |
| `GET`    | `/api/v1/merchants/audit-logs` | Lists RLS-scoped append-only security audit logs                                              |
| `GET`    | `/api/v1/api-keys`             | Lists active/revoked API keys for the current merchant (prefix + scopes only)                 |
| `POST`   | `/api/v1/api-keys`             | Mints a scoped API key (`OWNER`/`DEVELOPER` only; returns `raw_key` once, stores HMAC hash)   |
| `DELETE` | `/api/v1/api-keys/{id}`        | Revokes an API key and records an append-only audit event                                     |
| `GET`    | `/api/v1/api-keys/whoami`      | Authenticates an `X-API-Key` / `Bearer sk_...` credential and returns bound tenant metadata   |

---

## Quick Start (Docker Compose)

```bash
# 1. Start PostgreSQL 16 (:5435), Redis 7 (:6381), and FastAPI (:8100)
docker compose up --build -d

# 2. Apply Alembic migrations (tables, non-superuser RLS policies, immutability, zero-sum trigger)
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

## Verified Milestone 1 Results (December 24, 2026)

| Check                         | Result                                                                                                                          | Verdict  |
| :---------------------------- | :------------------------------------------------------------------------------------------------------------------------------ | :------: |
| **Non-Superuser Role & RLS**  | `trapeza_app` (`rolsuper=f`, `rolbypassrls=f`); 12 tables with `FORCE ROW LEVEL SECURITY`                                       | **PASS** |
| **Deferred Zero-Sum Trigger** | `trg_enforce_journal_zero_sum` commits 4-leg ₹1,000 Dromikos split and aborts unbalanced entries at `COMMIT`                    | **PASS** |
| **Automated `pytest` Suite**  | **5/5 passed in 1.82s** (health role, JWT replay revocation, RLS isolation, RBAC/API keys/audit immutability, zero-sum trigger) | **PASS** |
| **Ruff & Mypy Strict**        | `All checks passed!` · `Success: no issues found in 27 source files`                                                            | **PASS** |

---

## Milestone Roadmap

- [x] **Milestone 1: Foundation, Multi-Tenant RLS, Auth/RBAC & Ledger Schema** — Conflict-free Docker stack (`:5435` / `:6381` / `:8100`), 15-table PostgreSQL 16 schema, non-superuser `trapeza_app` RLS across 12 tables, append-only ledger/audit grants, deferred zero-sum trigger, Argon2id/JWT rotation, scoped API keys, Logeon + Dromikos seed script, and 5/5 `pytest` + Ruff + Mypy strict pass.
- [ ] **Milestone 2: Double-Entry Ledger Engine, Idempotency Layer, Rate Limiter & Card Simulator** — Deterministic account locking, `Idempotency-Key` fingerprinting, atomic Redis Lua per-merchant rate limits, circuit-breaker card simulator, PaymentIntents, Refunds, Split Settlements, and Ledger Explorer APIs.
- [ ] **Milestone 3: Transactional Outbox Webhooks, Fraud Velocity & `trapeza-python` SDK** — Async webhook worker (`HMAC-SHA256` + timestamp), exponential backoff + jitter, DLQ & 1-click replay, Redis fraud velocity checks, ledger reconciliation job, and shared Python client SDK.
- [ ] **Milestone 4: Fintech Frontend (Next.js 16)** — Merchant Developer Dashboard, Double-Entry Ledger Explorer, Interactive Webhook Inspector with Replay, and Hosted Checkout with test card presets.
- [ ] **Milestone 5: Production Observability, Load Benchmarks & Ecosystem Proof** — OpenTelemetry + Prometheus + Grafana + Jaeger, Locust concurrency/idempotency/rate-limit stress tests, GitHub Actions CI, and end-to-end Logeon/Dromikos integration proof.
