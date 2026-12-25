# Trapeza — Multi-Tenant Payment Gateway, Double-Entry Ledger & Webhook Platform

**Trapeza** *(from ancient Greek **trapeza** — τράπεζα, "the banker's table")* is a Stripe / Razorpay-inspired **multi-tenant B2B payment gateway, immutable double-entry ledger, resilient webhook delivery platform, and interactive merchant developer console** built for strict financial data integrity, database-enforced tenant isolation, real-time velocity risk controls, and production observability.

> **Part of a 3-Project Classical Greek Backend Engineering Ecosystem**
>
> 1. **Logeon** *(The Stage — Event Ticketing)*: Flash-sale concurrency control, atomic Redis Lua seat holds, PostgreSQL `FOR UPDATE` row locking, ZSET virtual waiting rooms, and RabbitMQ/Celery PDF/QR fulfillment.
> 2. **Dromikos** *(Built for Speed — Hyperlocal Delivery)*: Horizontally scalable WebSockets via Redis Pub/Sub behind NGINX, Redis Geospatial dispatch (`GEOADD` / `GEOSEARCH`), distributed Lua claim locks, Redpanda event bus, and live OSRM road-snapped MapLibre tracking.
> 3. **Trapeza** *(The Banker's Table — Payment Gateway & Ledger)*: Non-superuser PostgreSQL Row-Level Security (RLS), immutable double-entry accounting in exact integer INR paise, strict idempotency, atomic Redis Lua per-merchant rate limiting, circuit-breaker acquiring bank simulator, real-time Redis fraud velocity scoring, HMAC-SHA256 transactional-outbox webhooks with exponential backoff + DLQ + replay, automated ledger reconciliation, an installable `trapeza-python` SDK, and a 4-route Next.js 16.5 Merchant Console & Hosted Checkout.

---

## Systems Architecture

```text
           ┌──────────────────────────────────────────────────────────┐
           │   Merchant Console & Hosted Checkout (Next.js 16 :3005)  │
           │ Overview (/) • Ledger (/ledger) • Webhooks • Checkout    │
           └────────────────────────────┬─────────────────────────────┘
                                        │ REST + Scoped API Keys / JWT
                                        ▼
           ┌──────────────────────────────────────────────────────────┐
           │           Trapeza FastAPI Gateway (:8100)                │
           │  • Argon2id + Rotating JWT RBAC (OWNER/DEVELOPER/FINANCE)│
           │  • Scoped HMAC-SHA256 API Keys (pk_/sk_, test/live)      │
           │  • Atomic Redis Lua Sliding-Window Rate Limiter          │
           │  • Strict Idempotency-Key Guard & Card Circuit Breaker   │
           │  • Real-Time Redis Fraud & Velocity Engine (0-100 Score) │
           └───┬──────────────────────────┬───────────────────────┬───┘
               │                          │                       │
               ▼                          ▼                       ▼
        ┌─────────────────────┐  ┌──────────────────┐  ┌─────────────────────┐
        │   PostgreSQL 16     │  │     Redis 7      │  │   Trapeza Worker    │
        │       (:5435)       │  │     (:6381)      │  │  (trapeza-worker)   │
        │ • Non-superuser RLS │  │ • Sliding Window │  │ • SKIP LOCKED       │
        │   role (trapeza_app)│  │   Rate Limiter   │  │   Outbox Poller     │
        │ • 12 RLS Tables     │  │ • Idempotency NX │  │ • HMAC-SHA256 + ts  │
        │ • Deferred Zero-Sum │  │   In-Flight Lock │  │   Webhook Signing   │
        │   Ledger Trigger    │  │ • Circuit Breaker│  │ • Exp Backoff + DLQ │
        │ • Append-Only Audit │  │ • Fraud Velocity │  │ • 1-Click Replay    │
        │ • Outbox Tables     │  └──────────────────┘  │ • Global Recon Job  │
        └─────────────────────┘                        └─────────────────────┘
```

---

## Tech Stack & Conflict-Free Port Plan

Trapeza uses a dedicated local port block so it runs cleanly alongside **Logeon** and **Dromikos** on the same host with zero collisions.

| Layer | Technologies | Host Port |
| :--- | :--- | :---: |
| **Backend API** | Python 3.12, FastAPI (Async ASGI), Uvicorn, Pydantic v2, `uv` (`/opt/venv`), Ruff, Mypy (`strict = true`) | `8100` |
| **Async Outbox & Recon Worker** | Dedicated Python async worker (`trapeza-worker`) with `SELECT ... FOR UPDATE SKIP LOCKED` & `structlog` | *(internal)* |
| **Primary Database** | PostgreSQL 16 + `asyncpg`, SQLAlchemy 2.0 (Async), Alembic, Row-Level Security (RLS), Deferred Zero-Sum Trigger | `5435` |
| **Cache, Rate Limits & Fraud** | Redis 7 (`redis.asyncio`, AOF persistence, atomic Lua scripts, circuit breaker & velocity windows) | `6381` |
| **Client SDK** | Installable `trapeza-python` async `httpx` SDK (`sdk/trapeza-python`) with idempotency & HMAC verification | — |
| **Security & Cryptography** | Argon2id (`argon2-cffi`), PyJWT rotating refresh tokens, keyed HMAC-SHA256 API keys & timestamped webhooks | — |
| **Merchant Console & Checkout** | Next.js 16.5 (App Router), React 19, TypeScript, Tailwind CSS 4, TanStack Query, Zustand, Framer Motion, Recharts | `3005` |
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
7. **Circuit-Breaker Card Network Simulator:** Supports deterministic test presets (`pm_card_visa` Success, `pm_card_insufficient_funds` Declined, `pm_card_3ds` 3DS Challenge `REQUIRES_ACTION`, `pm_card_timeout` Bank Timeout `502`) behind a Redis `CLOSED -> OPEN -> HALF_OPEN` circuit breaker that fails fast with `503 Service Unavailable` after 3 consecutive upstream bank timeouts.
8. **Real-Time Redis Fraud & Velocity Engine:** Atomic Lua sliding-window scoring (`app/lua/fraud_velocity.lua`) evaluates rapid IP attempts (1 min), IP failures (5 min), card fingerprint failures (5 min), and anomalous high-value INR spikes (₹50,000 `REVIEW`, ₹2,00,000 extreme) into `ALLOW`, `REVIEW`, or `BLOCK` (`score >= 70`) prior to card authorization.
9. **Resilient Transactional Outbox Webhooks (HMAC + Backoff + DLQ + Replay):** Ledger commits write `webhook_events` inside the exact same ACID transaction. `trapeza-worker` polls due events with `SELECT ... FOR UPDATE SKIP LOCKED`, signs canonical JSON with **HMAC-SHA256 + Unix timestamp** (`X-Trapeza-Signature: t=<ts>,v1=<hex>`), retries non-2xx/timeouts with **exponential backoff + ±15% jitter**, records every HTTP attempt in `webhook_deliveries`, moves exhausted events to `DEAD_LETTERED` (DLQ), and supports 1-click manual replay.
10. **Automated Global & Per-Merchant Reconciliation + `trapeza-python` SDK:** Periodic background sweeps and `GET /api/v1/ledger/reconciliation` verify zero-sum balances and zero orphan journal entries, while `sdk/trapeza-python` gives **Logeon** and **Dromikos** a typed async client with built-in idempotency keys and constant-time replay-safe HMAC webhook verification.

---

## Merchant Console & Hosted Checkout (`frontend/`, Next.js 16.5 on `:3005`)

Built on a vault-dark fintech design system (`#0B0E14 -> #121722 -> #1A2130`, `Plus Jakarta Sans` + `Inter` + `JetBrains Mono` with `tabular-nums`), single-flight silent JWT refresh on `401`, Logeon / Dromikos workspace switcher, Test / Live mode toggle, and contextual `ⓘ` info popovers on every section:

| Route | Highlights |
| :--- | :--- |
| **`/` — Clearinghouse Overview** | Asymmetric 6+3+3 KPI stage with rolling INR odometers, semicircular Capture Efficiency Gauge, 98%/2% clearing waterfall, smooth SVG fee sparkline, hybrid **Settlement Telemetry** chart (glowing cumulative curve + translucent per-intent volume histogram + live cursor scrubbing + Tickets bar mode), live animated SVG **Bank Circuit Breaker** relay with 3-cell timeout fuse meter, expandable **Payment Intents** inspector with 0–100 risk meters & spring Partial/Full Refund modal, and vault **Scoped API Key** cards with two-step revoke guards. |
| **`/ledger` — Double-Entry Ledger Explorer** | Live animated **DR = CR Equilibrium Beam** and Trial Balance / Reconciliation banner, balanced 4-column polarity-aware **Chart of Accounts** with DR/CR activity proportion bars and click-to-filter cross-filtering, interactive **DEBIT -> `0Δ` Hub -> CREDIT** money-flow visualizer with proportional leg bars, plus spring-animated New Account and Multi-Party Split Settlement modals (including 1-click Dromikos ₹980 split preset). |
| **`/webhooks` — Interactive Webhook Inspector** | Live animated SVG **Transactional Outbox Pipeline** (`PG Outbox -> SKIP LOCKED + HMAC -> Endpoints` + DLQ fault branch), delivery reliability ring, round-trip latency sparkline, endpoint registry with pause/enable, secret rotation, and two-step delete guard, 5-second live-polled outbox stream, horizontal attempt progression rail, parsed `t (unix)` and `v1 (hmac)` signature breakdown, and 1-click **Replay event**. |
| **`/checkout` — Hosted Checkout Simulator** | Standalone and URL-parameterized (`?amount=&ref=`) checkout with Logeon / Dromikos / High-Value presets, 3D-tilting metallic EMV card preview across all 4 test card presets, live **4-stage execution trace** (`Idempotency -> Fraud Lua -> Acquirer/3DS -> Ledger`), Idempotency-Key lock toggle for replay & `409 Conflict` testing, spring-animated **3DS OTP** challenge modal, and live Redis Circuit Breaker + Fraud Velocity reset controls. |

---

## Implemented API Surface (v0.3.0 — Milestones 1, 2 & 3)

| Domain | Method | Endpoint | Purpose |
| :--- | :--- | :--- | :--- |
| **Health** | `GET` | `/health` | Verifies PostgreSQL (`trapeza_app` role) and Redis connectivity |
| **Auth & RBAC** | `POST` | `/api/v1/auth/{register,login,refresh,logout}` | Argon2id auth + single-use rotating JWT refresh tokens with replay revocation |
| **Auth & RBAC** | `GET` | `/api/v1/auth/me` | Returns authenticated user profile and merchant memberships |
| **Governance** | `GET` | `/api/v1/merchants/{me,team,audit-logs}` | RLS-scoped workspace, team RBAC (`OWNER`/`DEVELOPER`/`FINANCE`), append-only audit logs |
| **API Keys** | `GET` / `POST` / `DELETE` | `/api/v1/api-keys` | Lists, mints (raw key shown once), revokes scoped API keys, plus `GET /whoami` |
| **Payments** | `POST` / `GET` | `/api/v1/payment-intents` | Idempotent creation (fraud-scored, optional confirm), retrieval, `/confirm`, `/cancel` |
| **Simulator & Fraud** | `GET` / `POST` | `/api/v1/payment-intents/simulator/circuit-breaker` | Inspects/resets Redis circuit breaker plus `POST /payment-intents/fraud/reset` |
| **Refunds** | `POST` / `GET` | `/api/v1/refunds` | Partial/full idempotent refunds with row-locked over-refund protection |
| **Splits** | `POST` | `/api/v1/transfers` | Idempotent multi-party split settlements across merchant sub-ledgers |
| **Ledger** | `GET` / `POST` | `/api/v1/ledger/accounts` | Lists accounts with live computed INR paise balances, or creates sub-entity accounts |
| **Ledger** | `GET` | `/api/v1/ledger/{journal-entries,trial-balance,reconciliation}` | Immutable journal leg explorer, live trial balance, and integrity reconciliation report |
| **Webhooks** | `GET` / `POST` / `PATCH` / `DELETE` | `/api/v1/webhooks/endpoints` | Manages webhook targets, subscribed event filters, and `POST .../rotate-secret` |
| **Webhooks** | `GET` / `POST` | `/api/v1/webhooks/events` | Lists outbox events + delivery attempt logs, plus `POST .../replay` (1-click DLQ replay) |

---

## Quick Start (Backend + Frontend)

```bash
# 1. Start PostgreSQL 16 (:5435), Redis 7 (:6381), FastAPI (:8100), and trapeza-worker
docker compose up --build -d

# 2. Apply Alembic migrations (15 tables, non-superuser RLS policies, immutability, zero-sum trigger)
docker compose exec backend uv run --no-sync alembic upgrade head

# 3. Seed demo tenants (Logeon Live Events & Dromikos Logistics)
docker compose exec backend uv run --no-sync python -m app.scripts.seed

# 4. Run backend static checks & full automated pytest suite (15 tests across M1, M2 & M3)
docker compose exec backend uv run --no-sync ruff check app tests /sdk/trapeza-python/trapeza_sdk
docker compose exec backend uv run --no-sync mypy app tests /sdk/trapeza-python/trapeza_sdk
docker compose exec backend uv run --no-sync pytest -v

# 5. Start the Next.js 16.5 Merchant Console & Hosted Checkout on port 3005
cd frontend && npm install && npm run dev
```

### Local Endpoints & Seeded Demo Tenants
- **Merchant Console & Checkout:** `http://localhost:3005`
- **Swagger UI:** `http://localhost:8100/docs`
- **Health Check:** `http://localhost:8100/health`
- **Logeon Live Events (`logeon-events`):** `owner@logeon.dev` / `dev@logeon.dev` / `finance@logeon.dev` (`Trapeza123!`)
  - Local Dev Secret Key: `sk_test_logeon_dev_000000000000000000000000000001`
- **Dromikos Logistics (`dromikos-logistics`):** `owner@dromikos.dev` / `dev@dromikos.dev` / `finance@dromikos.dev` (`Trapeza123!`)
  - Local Dev Secret Key: `sk_test_dromikos_dev_0000000000000000000000000001`

---

## Verified Quality Gates (December 25, 2026)

| Check | Coverage & Verified Result | Verdict |
| :--- | :--- | :---: |
| **Non-Superuser Role & RLS** | `trapeza_app` (`rolsuper=f`, `rolbypassrls=f`); 12 tables with `FORCE ROW LEVEL SECURITY` | **PASS** |
| **Deferred Zero-Sum Trigger** | `trg_enforce_journal_zero_sum` commits balanced multi-leg splits and aborts unbalanced entries at `COMMIT` | **PASS** |
| **Milestone 1–3 `pytest` Suite** | **15/15 passed** (5 M1 RLS/Auth/Trigger + 6 M2 Idempotency/RateLimit/CB/Splits + 4 M3 Live Worker/DLQ/Replay/Fraud/Recon) | **PASS** |
| **Backend Ruff & Mypy Strict** | `All checks passed!` · `Success: no issues found in 49 source files` (`strict = true`) | **PASS** |
| **Frontend Production Build** | `npm run build` compiled all 4 App Router routes (`/`, `/ledger`, `/webhooks`, `/checkout`) with 0 TypeScript/ESLint errors | **PASS** |

---

## Milestone Roadmap

- [x] **Milestone 1: Foundation, Multi-Tenant RLS, Auth/RBAC & Ledger Schema**
- [x] **Milestone 2: Double-Entry Ledger Engine, Idempotency Layer, Rate Limiter & Card Simulator**
- [x] **Milestone 3: Transactional Outbox Webhooks, Fraud Velocity, Reconciliation & `trapeza-python` SDK**
- [x] **Milestone 4: Fintech Frontend & Developer Portal (Next.js 16.5 on `:3005`)**
- [ ] **Milestone 5: Production Observability, Load Benchmarks & Ecosystem Proof** — OpenTelemetry + Jaeger (`:16686`), Prometheus (`:9090`) + Grafana (`:3002`), structured correlation logs, Locust concurrency/idempotency/rate-limit stress tests, GitHub Actions CI, and end-to-end Logeon & Dromikos integration proof.