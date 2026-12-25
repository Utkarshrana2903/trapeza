"use client";

import { AnimatePresence, motion } from "framer-motion";
import {
  ArrowRight,
  BookOpenCheck,
  Check,
  CheckCircle2,
  Copy,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
  Webhook,
  XCircle,
} from "lucide-react";
import Link from "next/link";
import { useState } from "react";

import { EASE_VAULT, SpotlightCard } from "@/components/OverviewPrimitives";
import { SectionInfoButton } from "@/components/SectionInfoButton";
import { formatDateTime, formatINR, formatShortId } from "@/lib/format";
import type { CircuitBreakerState, PaymentIntentItem } from "@/lib/types";

export interface CheckoutErrorState {
  status: number;
  detail: string;
  circuitState: string | null;
}

type StageState = "idle" | "ok" | "active" | "warn" | "error";

interface PipelineStage {
  key: string;
  label: string;
  sub: string;
  state: StageState;
}

function computeExecutionStages(
  payment: PaymentIntentItem | null,
  error: CheckoutErrorState | null,
  isPending: boolean,
  wasReplayed: boolean
): PipelineStage[] {
  if (isPending) {
    return [
      { key: "idem", label: "Idempotency", sub: "Locking", state: "ok" },
      { key: "fraud", label: "Fraud Lua", sub: "Scoring", state: "active" },
      { key: "acquirer", label: "Acquirer", sub: "Pending", state: "idle" },
      { key: "ledger", label: "Ledger", sub: "Waiting", state: "idle" },
    ];
  }

  if (error) {
    if (error.status === 409) {
      return [
        { key: "idem", label: "Idempotency", sub: "409 Clash", state: "error" },
        { key: "fraud", label: "Fraud Lua", sub: "Skipped", state: "idle" },
        { key: "acquirer", label: "Acquirer", sub: "Skipped", state: "idle" },
        { key: "ledger", label: "Ledger", sub: "Untouched", state: "idle" },
      ];
    }
    if (error.status === 502 || error.status === 503) {
      return [
        { key: "idem", label: "Idempotency", sub: "Passed", state: "ok" },
        { key: "fraud", label: "Fraud Lua", sub: "Passed", state: "ok" },
        {
          key: "acquirer",
          label: "Acquirer",
          sub: error.status === 503 ? "CB OPEN" : "502 Timeout",
          state: "error",
        },
        { key: "ledger", label: "Ledger", sub: "Aborted", state: "idle" },
      ];
    }
    return [
      { key: "idem", label: "Idempotency", sub: "Checked", state: "warn" },
      { key: "fraud", label: "Fraud Lua", sub: "Halted", state: "error" },
      { key: "acquirer", label: "Acquirer", sub: "Skipped", state: "idle" },
      { key: "ledger", label: "Ledger", sub: "Untouched", state: "idle" },
    ];
  }

  if (!payment) {
    return [
      { key: "idem", label: "Idempotency", sub: "SHA-256", state: "idle" },
      { key: "fraud", label: "Fraud Lua", sub: "0-100", state: "idle" },
      { key: "acquirer", label: "Acquirer", sub: "Card/3DS", state: "idle" },
      { key: "ledger", label: "Ledger", sub: "DR = CR", state: "idle" },
    ];
  }

  const idemSub = wasReplayed ? "Replayed" : "Committed";

  if (payment.failure_code === "fraud_blocked") {
    return [
      { key: "idem", label: "Idempotency", sub: idemSub, state: "ok" },
      {
        key: "fraud",
        label: "Fraud Lua",
        sub: `BLOCK ${payment.fraud_score}`,
        state: "error",
      },
      { key: "acquirer", label: "Acquirer", sub: "Bypassed", state: "idle" },
      { key: "ledger", label: "Ledger", sub: "0 lines", state: "idle" },
    ];
  }

  if (payment.status === "REQUIRES_ACTION") {
    return [
      { key: "idem", label: "Idempotency", sub: idemSub, state: "ok" },
      {
        key: "fraud",
        label: "Fraud Lua",
        sub: `${payment.fraud_decision} ${payment.fraud_score}`,
        state: payment.fraud_decision === "REVIEW" ? "warn" : "ok",
      },
      { key: "acquirer", label: "3DS ACS", sub: "Awaiting OTP", state: "active" },
      { key: "ledger", label: "Ledger", sub: "Pending", state: "idle" },
    ];
  }

  if (payment.status === "FAILED" || payment.status === "CANCELED") {
    return [
      { key: "idem", label: "Idempotency", sub: idemSub, state: "ok" },
      {
        key: "fraud",
        label: "Fraud Lua",
        sub: `${payment.fraud_decision} ${payment.fraud_score}`,
        state: payment.fraud_decision === "REVIEW" ? "warn" : "ok",
      },
      {
        key: "acquirer",
        label: "Acquirer",
        sub: payment.status === "CANCELED" ? "Canceled" : "Declined",
        state: "error",
      },
      { key: "ledger", label: "Ledger", sub: "0 lines", state: "idle" },
    ];
  }

  return [
    { key: "idem", label: "Idempotency", sub: idemSub, state: "ok" },
    {
      key: "fraud",
      label: "Fraud Lua",
      sub: `${payment.fraud_decision} ${payment.fraud_score}`,
      state: payment.fraud_decision === "REVIEW" ? "warn" : "ok",
    },
    { key: "acquirer", label: "Acquirer", sub: "Captured", state: "ok" },
    { key: "ledger", label: "Ledger", sub: "Posted 0Δ", state: "ok" },
  ];
}

function stageTone(state: StageState): string {
  if (state === "ok") {
    return "border-emerald-500/40 bg-emerald-500/12 text-emerald-200";
  }
  if (state === "active") {
    return "border-sky-500/45 bg-sky-500/15 text-sky-200";
  }
  if (state === "warn") {
    return "border-amber-500/40 bg-amber-500/15 text-amber-200";
  }
  if (state === "error") {
    return "border-rose-500/45 bg-rose-500/15 text-rose-200";
  }
  return "border-white/10 bg-[#0b0e14] text-slate-500";
}

interface CheckoutReceiptPanelProps {
  lastPayment: PaymentIntentItem | null;
  lastError: CheckoutErrorState | null;
  isSubmitting: boolean;
  wasReplayed: boolean;
  circuitBreaker?: CircuitBreakerState;
  canSubmitPayments: boolean;
  resettingCb: boolean;
  resettingFraud: boolean;
  fraudNotice: string | null;
  onOpen3ds: (pi: PaymentIntentItem) => void;
  onResetCb: () => void;
  onResetFraud: () => void;
}

export function CheckoutReceiptPanel({
  lastPayment,
  lastError,
  isSubmitting,
  wasReplayed,
  circuitBreaker,
  canSubmitPayments,
  resettingCb,
  resettingFraud,
  fraudNotice,
  onOpen3ds,
  onResetCb,
  onResetFraud,
}: CheckoutReceiptPanelProps) {
  const [copiedField, setCopiedField] = useState<string | null>(null);

  const stages = computeExecutionStages(
    lastPayment,
    lastError,
    isSubmitting,
    wasReplayed
  );

  const cbState = circuitBreaker?.state ?? "CLOSED";
  const cbFailures = circuitBreaker?.failure_count ?? 0;
  const cbThreshold = circuitBreaker?.failure_threshold ?? 3;
  const cbIsOpen = cbState === "OPEN";
  const cbIsHalf = cbState === "HALF_OPEN";

  const receiptAccent = lastError
    ? "rose"
    : lastPayment?.status === "SUCCEEDED"
      ? "emerald"
      : lastPayment?.status === "REQUIRES_ACTION"
        ? "sky"
        : lastPayment?.status === "FAILED"
          ? "rose"
          : "emerald";

  async function copyValue(key: string, text: string) {
    await navigator.clipboard.writeText(text);
    setCopiedField(key);
    setTimeout(() => setCopiedField((prev) => (prev === key ? null : prev)), 1600);
  }

  return (
    <div className="space-y-4">
      {/* Live Gateway Execution Trace & Receipt */}
      <SpotlightCard accent={receiptAccent} delay={0.12} className="p-5">
        <div className="flex items-start justify-between gap-2">
          <div>
            <div className="flex items-center gap-2">
              <h2 className="font-display text-base font-semibold text-slate-100">
                Gateway response & trace
              </h2>
              <SectionInfoButton
                title="Gateway execution trace"
                summary="Displays the exact 4-stage pipeline every payment passes through: Idempotency Lock, Real-Time Redis Fraud Scoring, Card Network / 3DS, and Atomic Double-Entry Ledger + Webhook Outbox."
                mechanism="If a charge is fraud-blocked, declined, or short-circuited by the breaker, the pipeline stops early so zero ledger lines are ever posted."
              />
            </div>
            <p className="mt-0.5 text-xs text-slate-400">
              Live pipeline verdict, fraud score, and immutable receipt
            </p>
          </div>

          {wasReplayed && lastPayment && !lastError && (
            <span className="rounded-full border border-amber-500/40 bg-amber-500/15 px-2.5 py-0.5 font-mono-tabular text-[10px] font-semibold text-amber-200">
              IDEMPOTENCY REPLAY
            </span>
          )}
        </div>

        {/* 4-Stage Pipeline Stepper */}
        <div className="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-4">
          {stages.map((st, idx) => (
            <motion.div
              key={st.key}
              initial={false}
              animate={{ scale: st.state === "active" ? 1.02 : 1 }}
              transition={{ duration: 0.2, ease: EASE_VAULT }}
              className={`rounded-lg border px-2.5 py-2 text-center transition-colors ${stageTone(st.state)}`}
            >
              <p className="font-mono-tabular text-[9px] uppercase tracking-wider opacity-70">
                0{idx + 1} · {st.label}
              </p>
              <p className="mt-0.5 truncate font-mono-tabular text-[11px] font-semibold">
                {st.sub}
              </p>
            </motion.div>
          ))}
        </div>

        {/* Outcome Card */}
        <AnimatePresence mode="wait">
          {lastError ? (
            <motion.div
              key={`err-${lastError.status}-${lastError.detail}`}
              initial={{ opacity: 0, y: 8 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -6 }}
              transition={{ duration: 0.2, ease: EASE_VAULT }}
              className="mt-4 rounded-xl border border-rose-500/40 bg-rose-500/10 p-4"
            >
              <div className="flex items-start gap-2.5">
                <XCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" />
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono-tabular text-xs font-semibold text-rose-200">
                      HTTP {lastError.status}
                    </span>
                    {lastError.circuitState && (
                      <span className="rounded border border-rose-500/45 bg-rose-500/20 px-1.5 py-0.5 font-mono-tabular text-[10px] font-semibold text-rose-200">
                        Circuit: {lastError.circuitState}
                      </span>
                    )}
                  </div>
                  <p className="mt-1 text-xs leading-relaxed text-rose-100">
                    {lastError.detail}
                  </p>
                </div>
              </div>
            </motion.div>
          ) : lastPayment ? (
            <motion.div
              key={`${lastPayment.id}-${lastPayment.status}-${lastPayment.updated_at}`}
              initial={{ opacity: 0, y: 8 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -6 }}
              transition={{ duration: 0.22, ease: EASE_VAULT }}
              className="mt-4 space-y-4"
            >
              <div
                className="rounded-xl border p-4"
                style={{
                  backgroundColor: "var(--bg-canvas)",
                  borderColor:
                    lastPayment.status === "SUCCEEDED"
                      ? "rgba(16, 185, 129, 0.3)"
                      : lastPayment.status === "REQUIRES_ACTION"
                        ? "rgba(56, 189, 248, 0.35)"
                        : "var(--border-hairline)",
                }}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="flex items-center gap-1.5 font-mono-tabular text-xs font-semibold text-slate-100">
                    {lastPayment.status === "SUCCEEDED" ? (
                      <CheckCircle2 className="h-4 w-4 text-emerald-400" />
                    ) : lastPayment.status === "REQUIRES_ACTION" ? (
                      <ShieldCheck className="h-4 w-4 text-sky-400" />
                    ) : (
                      <XCircle className="h-4 w-4 text-rose-400" />
                    )}
                    {lastPayment.status}
                  </span>
                  <span className="font-mono-tabular text-lg font-semibold text-slate-50">
                    {formatINR(lastPayment.amount_minor)}
                  </span>
                </div>

                {/* Risk Score Bar */}
                <div className="mt-3 rounded-lg border border-white/[0.06] bg-[#121722] p-2.5">
                  <div className="flex items-center justify-between font-mono-tabular text-[11px]">
                    <span className="text-slate-400">Redis fraud verdict</span>
                    <span
                      className={
                        lastPayment.fraud_decision === "BLOCK"
                          ? "font-semibold text-rose-300"
                          : lastPayment.fraud_decision === "REVIEW"
                            ? "font-semibold text-amber-300"
                            : "font-semibold text-emerald-300"
                      }
                    >
                      {lastPayment.fraud_decision} ({lastPayment.fraud_score}/100)
                    </span>
                  </div>
                  <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-slate-800">
                    <motion.div
                      initial={{ width: 0 }}
                      animate={{
                        width: `${Math.max(lastPayment.fraud_score > 0 ? 8 : 4, lastPayment.fraud_score)}%`,
                      }}
                      transition={{ duration: 0.45, ease: EASE_VAULT }}
                      className={
                        lastPayment.fraud_decision === "BLOCK"
                          ? "h-full bg-rose-400"
                          : lastPayment.fraud_decision === "REVIEW"
                            ? "h-full bg-amber-400"
                            : "h-full bg-emerald-400"
                      }
                    />
                  </div>
                </div>

                {/* Key/Value Receipt Lines */}
                <div className="mt-3 space-y-1.5 font-mono-tabular text-[11px]">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-slate-500">PaymentIntent</span>
                    <button
                      type="button"
                      onClick={() => void copyValue("pi", lastPayment.id)}
                      className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-slate-200 transition hover:bg-white/10"
                    >
                      <span>{formatShortId(lastPayment.id)}</span>
                      {copiedField === "pi" ? (
                        <Check className="h-3 w-3 text-emerald-400" />
                      ) : (
                        <Copy className="h-3 w-3 opacity-60" />
                      )}
                    </button>
                  </div>

                  <div className="flex items-center justify-between gap-2">
                    <span className="text-slate-500">External ref</span>
                    <span className="text-slate-200">
                      {lastPayment.external_ref ?? "—"}
                    </span>
                  </div>

                  <div className="flex items-center justify-between gap-2">
                    <span className="text-slate-500">Journal entry</span>
                    {lastPayment.journal_entry_id ? (
                      <button
                        type="button"
                        onClick={() =>
                          void copyValue("je", lastPayment.journal_entry_id!)
                        }
                        className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-emerald-300 transition hover:bg-white/10"
                      >
                        <span>{formatShortId(lastPayment.journal_entry_id)}</span>
                        {copiedField === "je" ? (
                          <Check className="h-3 w-3 text-emerald-400" />
                        ) : (
                          <Copy className="h-3 w-3 opacity-60" />
                        )}
                      </button>
                    ) : (
                      <span className="text-slate-500">None posted</span>
                    )}
                  </div>

                  <div className="flex items-center justify-between gap-2">
                    <span className="text-slate-500">Updated</span>
                    <span className="text-slate-400">
                      {formatDateTime(lastPayment.updated_at)}
                    </span>
                  </div>
                </div>

                {lastPayment.failure_message && (
                  <div className="mt-3 rounded-lg border border-rose-500/35 bg-rose-500/10 px-3 py-2 text-[11px] text-rose-200">
                    <span className="font-mono-tabular font-semibold">
                      {lastPayment.failure_code}:{" "}
                    </span>
                    {lastPayment.failure_message}
                  </div>
                )}
              </div>

              {lastPayment.status === "REQUIRES_ACTION" && (
                <motion.button
                  type="button"
                  whileTap={{ scale: 0.98 }}
                  onClick={() => onOpen3ds(lastPayment)}
                  className="flex w-full items-center justify-center gap-1.5 rounded-lg bg-sky-500 px-3.5 py-2.5 text-xs font-semibold text-slate-950 shadow-[0_8px_22px_-8px_rgba(56,189,248,0.6)] transition hover:bg-sky-400"
                >
                  <ShieldCheck className="h-4 w-4" />
                  Open 3D Secure verification
                </motion.button>
              )}

              <div className="grid grid-cols-2 gap-2.5">
                <Link
                  href="/ledger"
                  className="inline-flex items-center justify-center gap-1.5 rounded-lg border px-3 py-2 text-xs font-medium text-slate-200 transition hover:border-emerald-500/40 hover:bg-emerald-500/10"
                  style={{
                    backgroundColor: "var(--bg-canvas)",
                    borderColor: "var(--border-strong)",
                  }}
                >
                  <BookOpenCheck className="h-3.5 w-3.5 text-emerald-400" />
                  View ledger
                  <ArrowRight className="h-3 w-3 opacity-70" />
                </Link>
                <Link
                  href="/webhooks"
                  className="inline-flex items-center justify-center gap-1.5 rounded-lg border px-3 py-2 text-xs font-medium text-slate-200 transition hover:border-sky-500/40 hover:bg-sky-500/10"
                  style={{
                    backgroundColor: "var(--bg-canvas)",
                    borderColor: "var(--border-strong)",
                  }}
                >
                  <Webhook className="h-3.5 w-3.5 text-sky-400" />
                  Inspect outbox
                  <ArrowRight className="h-3 w-3 opacity-70" />
                </Link>
              </div>
            </motion.div>
          ) : (
            <motion.div
              key="empty-receipt"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              className="mt-4 rounded-xl border border-dashed px-4 py-10 text-center text-xs text-slate-500"
              style={{
                backgroundColor: "var(--bg-canvas)",
                borderColor: "var(--border-hairline)",
              }}
            >
              Pick a test card preset on the left and submit a charge to trace
              it live through idempotency, Redis fraud scoring, and PostgreSQL
              double-entry posting.
            </motion.div>
          )}
        </AnimatePresence>
      </SpotlightCard>

      {/* Redis Resilience Controls + 3-Cell Fuse Meter */}
      <SpotlightCard
        accent={cbIsOpen ? "rose" : cbIsHalf ? "amber" : "sky"}
        delay={0.2}
        className="space-y-4 p-5"
      >
        <div className="flex items-start justify-between gap-2">
          <div className="flex items-center gap-2">
            <ShieldAlert
              className={`h-4 w-4 ${
                cbIsOpen
                  ? "text-rose-400"
                  : cbIsHalf
                    ? "text-amber-400"
                    : "text-emerald-400"
              }`}
            />
            <h2 className="font-display text-sm font-semibold text-slate-100">
              Redis resilience controls
            </h2>
            <SectionInfoButton
              title="Redis resilience controls"
              summary="Inspect or reset the live Redis state used during stress demos—either clear a tripped Bank Circuit Breaker back to CLOSED or wipe IP/card failure windows in the Fraud Velocity engine."
              mechanism="Calls POST /payment-intents/simulator/circuit-breaker/reset and POST /payment-intents/fraud/reset."
            />
          </div>

          <span
            className={`inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 font-mono-tabular text-[10px] font-semibold ${
              cbIsOpen
                ? "border-rose-500/40 bg-rose-500/15 text-rose-200"
                : cbIsHalf
                  ? "border-amber-500/40 bg-amber-500/15 text-amber-200"
                  : "border-emerald-500/35 bg-emerald-500/15 text-emerald-200"
            }`}
          >
            <span
              className={`h-1.5 w-1.5 rounded-full ${
                cbIsOpen
                  ? "bg-rose-400"
                  : cbIsHalf
                    ? "bg-amber-400"
                    : "bg-emerald-400"
              }`}
            />
            {cbState}
          </span>
        </div>

        {/* 3-Cell Timeout Fuse Meter */}
        <div
          className="rounded-xl border p-3.5 text-xs"
          style={{
            backgroundColor: "var(--bg-canvas)",
            borderColor: cbIsOpen
              ? "rgba(244, 63, 94, 0.35)"
              : "var(--border-hairline)",
          }}
        >
          <div className="mb-2 flex items-center justify-between text-[11px]">
            <span className="text-slate-400">Bank timeout fuse cells</span>
            <span className="font-mono-tabular font-semibold text-slate-200">
              {cbFailures} / {cbThreshold}
            </span>
          </div>

          <div className="grid grid-cols-3 gap-1.5">
            {Array.from({ length: cbThreshold }).map((_, idx) => {
              const tripped = idx < cbFailures;
              return (
                <motion.div
                  key={idx}
                  initial={false}
                  animate={{ opacity: tripped ? 1 : 0.4 }}
                  transition={{ duration: 0.2, ease: EASE_VAULT }}
                  className={`h-2 rounded-xs border ${
                    tripped
                      ? cbIsOpen
                        ? "border-rose-400/60 bg-rose-500/80 shadow-[0_0_10px_rgba(244,63,94,0.45)]"
                        : "border-amber-400/60 bg-amber-500/75"
                      : "border-white/10 bg-slate-800/80"
                  }`}
                />
              );
            })}
          </div>

          <p className="mt-2.5 text-[11px] leading-relaxed text-slate-400">
            Fire 3 <span className="font-mono-tabular text-rose-300">Bank Timeout</span>{" "}
            charges to trip the breaker OPEN, then watch the 4th charge fail fast
            with HTTP 503.
          </p>
        </div>

        <div className="grid grid-cols-2 gap-2.5">
          <motion.button
            type="button"
            whileTap={{ scale: 0.97 }}
            disabled={!canSubmitPayments || resettingCb}
            onClick={onResetCb}
            className="inline-flex items-center justify-center gap-1.5 rounded-lg border px-3 py-2 text-xs font-medium text-slate-200 transition hover:bg-white/10 disabled:opacity-45"
            style={{
              backgroundColor: "var(--bg-canvas)",
              borderColor: "var(--border-strong)",
            }}
          >
            <RotateCcw
              className={`h-3.5 w-3.5 ${resettingCb ? "animate-spin" : ""}`}
            />
            Reset breaker
          </motion.button>

          <motion.button
            type="button"
            whileTap={{ scale: 0.97 }}
            disabled={!canSubmitPayments || resettingFraud}
            onClick={onResetFraud}
            className="inline-flex items-center justify-center gap-1.5 rounded-lg border px-3 py-2 text-xs font-medium text-slate-200 transition hover:bg-white/10 disabled:opacity-45"
            style={{
              backgroundColor: "var(--bg-canvas)",
              borderColor: "var(--border-strong)",
            }}
          >
            <RefreshCw
              className={`h-3.5 w-3.5 ${resettingFraud ? "animate-spin" : ""}`}
            />
            Reset velocity
          </motion.button>
        </div>

        <AnimatePresence>
          {fraudNotice && (
            <motion.p
              initial={{ opacity: 0, y: -4 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -4 }}
              className="rounded-lg border border-emerald-500/35 bg-emerald-500/10 px-3 py-2 font-mono-tabular text-[11px] text-emerald-300"
            >
              {fraudNotice}
            </motion.p>
          )}
        </AnimatePresence>
      </SpotlightCard>
    </div>
  );
}