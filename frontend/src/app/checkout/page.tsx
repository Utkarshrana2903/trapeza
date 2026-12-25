"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AnimatePresence, motion } from "framer-motion";
import {
  AlertTriangle,
  KeyRound,
  Lock,
  RefreshCw,
  ShieldCheck,
  Unlock,
  Zap,
} from "lucide-react";
import { useSearchParams } from "next/navigation";
import { FormEvent, Suspense, useMemo, useState } from "react";

import { CheckoutCardPreview } from "@/components/CheckoutCardPreview";
import {
  CheckoutErrorState,
  CheckoutReceiptPanel,
} from "@/components/CheckoutReceiptPanel";
import {
  AnimatedINR,
  EASE_VAULT,
  SpotlightCard,
} from "@/components/OverviewPrimitives";
import { SectionInfoButton } from "@/components/SectionInfoButton";
import { ApiError, apiFetch } from "@/lib/api";
import { formatINR, makeIdempotencyKey } from "@/lib/format";
import type { CircuitBreakerState, PaymentIntentItem } from "@/lib/types";
import { useAuthStore } from "@/store/authStore";

const ECOSYSTEM_PRESETS = [
  {
    id: "logeon",
    label: "Logeon VIP Seats",
    amountRupees: "2499.00",
    refPrefix: "lgn_bk_",
    note: "Ticketing checkout",
    accent: "text-emerald-300",
  },
  {
    id: "dromikos",
    label: "Dromikos Order",
    amountRupees: "1000.00",
    refPrefix: "drm_ord_",
    note: "Ready for ₹980 split",
    accent: "text-sky-300",
  },
  {
    id: "review",
    label: "High-Value Review",
    amountRupees: "60000.00",
    refPrefix: "hv_inv_",
    note: "Triggers REVIEW score",
    accent: "text-amber-300",
  },
];

function computePreviewFeeMinor(amountMinor: number): number {
  if (amountMinor <= 1) return 0;
  return Math.min(Math.floor((amountMinor * 200) / 10000), amountMinor - 1);
}

function CheckoutSimulatorContent() {
  const searchParams = useSearchParams();
  const queryClient = useQueryClient();

  const activeMerchantId = useAuthStore((s) => s.activeMerchantId);
  const mode = useAuthStore((s) => s.mode);
  const user = useAuthStore((s) => s.user);
  const activeMembership = user?.memberships.find(
    (m) => m.merchant_id === activeMerchantId
  );
  const role = activeMembership?.role ?? "DEVELOPER";
  const merchantName = activeMembership?.merchant_name ?? "Merchant workspace";
  const canSubmitPayments = role === "OWNER" || role === "DEVELOPER";

  const initialAmountParam = searchParams.get("amount");
  const initialRefParam = searchParams.get("ref");
  const initialAmountRupees = useMemo(() => {
    if (!initialAmountParam) return "1000.00";
    const parsedMinor = Number.parseInt(initialAmountParam, 10);
    if (!Number.isFinite(parsedMinor) || parsedMinor <= 0) return "1000.00";
    return (parsedMinor / 100).toFixed(2);
  }, [initialAmountParam]);

  const [amountRupees, setAmountRupees] = useState(initialAmountRupees);
  const [externalRef, setExternalRef] = useState(
    () => initialRefParam || `ord_${Math.random().toString(16).slice(2, 10)}`
  );
  const [activePresetId, setActivePresetId] = useState<string | null>(
    "dromikos"
  );
  const [selectedCard, setSelectedCard] = useState<string>("pm_card_visa");
  const [idempotencyKey, setIdempotencyKey] = useState<string>(() =>
    makeIdempotencyKey("chk")
  );
  const [lockIdempotencyKey, setLockIdempotencyKey] = useState(false);

  // Live Gateway Result, Idempotency Replay Detection & 3DS Modal
  const [lastPayment, setLastPayment] = useState<PaymentIntentItem | null>(null);
  const [wasReplayed, setWasReplayed] = useState(false);
  const [lastError, setLastError] = useState<CheckoutErrorState | null>(null);
  const [threeDsIntent, setThreeDsIntent] = useState<PaymentIntentItem | null>(
    null
  );
  const [threeDsOtp, setThreeDsOtp] = useState("123456");
  const [fraudNotice, setFraudNotice] = useState<string | null>(null);

  const { data: circuitBreaker } = useQuery({
    queryKey: ["circuit-breaker", activeMerchantId],
    queryFn: () =>
      apiFetch<CircuitBreakerState>(
        "/payment-intents/simulator/circuit-breaker"
      ),
    enabled: Boolean(activeMerchantId),
    refetchInterval: 8_000,
  });

  const invalidateFinancialViews = () => {
    void queryClient.invalidateQueries({ queryKey: ["payment-intents"] });
    void queryClient.invalidateQueries({ queryKey: ["ledger-accounts"] });
    void queryClient.invalidateQueries({ queryKey: ["journal-entries"] });
    void queryClient.invalidateQueries({ queryKey: ["trial-balance"] });
    void queryClient.invalidateQueries({ queryKey: ["ledger-reconciliation"] });
    void queryClient.invalidateQueries({ queryKey: ["webhook-events"] });
    void queryClient.invalidateQueries({ queryKey: ["circuit-breaker"] });
  };

  const payMutation = useMutation({
    mutationFn: async (vars: {
      amount_minor: number;
      external_ref: string;
      payment_method: string;
      idemKey: string;
    }) =>
      apiFetch<PaymentIntentItem>("/payment-intents", {
        method: "POST",
        idempotencyKey: vars.idemKey,
        body: JSON.stringify({
          amount_minor: vars.amount_minor,
          currency: "INR",
          external_ref: vars.external_ref || null,
          confirm: true,
          payment_method: vars.payment_method,
          three_ds_authenticated: false,
          metadata: {
            source: "trapeza_hosted_checkout",
            card_preset: vars.payment_method,
          },
        }),
      }),
    onSuccess: (pi) => {
      setLastError(null);
      setWasReplayed(Boolean(lockIdempotencyKey && lastPayment?.id === pi.id));
      setLastPayment(pi);
      if (pi.status === "REQUIRES_ACTION") {
        setThreeDsIntent(pi);
      }
      if (!lockIdempotencyKey) {
        setIdempotencyKey(makeIdempotencyKey("chk"));
      }
      invalidateFinancialViews();
    },
    onError: (err) => {
      setWasReplayed(false);
      if (err instanceof ApiError) {
        setLastError({
          status: err.status,
          detail: err.detail,
          circuitState: err.headers.get("X-Circuit-Breaker"),
        });
      } else {
        setLastError({
          status: 500,
          detail: err instanceof Error ? err.message : "Payment request failed",
          circuitState: null,
        });
      }
      if (!lockIdempotencyKey) {
        setIdempotencyKey(makeIdempotencyKey("chk"));
      }
      invalidateFinancialViews();
    },
  });

  const confirm3dsMutation = useMutation({
    mutationFn: async (piId: string) =>
      apiFetch<PaymentIntentItem>(`/payment-intents/${piId}/confirm`, {
        method: "POST",
        idempotencyKey: makeIdempotencyKey("3ds_ok"),
        body: JSON.stringify({
          payment_method: "pm_card_3ds",
          three_ds_authenticated: true,
        }),
      }),
    onSuccess: (pi) => {
      setThreeDsIntent(null);
      setLastError(null);
      setWasReplayed(false);
      setLastPayment(pi);
      invalidateFinancialViews();
    },
    onError: (err) => {
      setThreeDsIntent(null);
      setLastError({
        status: err instanceof ApiError ? err.status : 500,
        detail: err instanceof Error ? err.message : "3DS confirmation failed",
        circuitState: null,
      });
      invalidateFinancialViews();
    },
  });

  const cancel3dsMutation = useMutation({
    mutationFn: async (piId: string) =>
      apiFetch<PaymentIntentItem>(`/payment-intents/${piId}/cancel`, {
        method: "POST",
        idempotencyKey: makeIdempotencyKey("3ds_cancel"),
      }),
    onSuccess: (pi) => {
      setThreeDsIntent(null);
      setLastError(null);
      setWasReplayed(false);
      setLastPayment(pi);
      invalidateFinancialViews();
    },
  });

  const resetCbMutation = useMutation({
    mutationFn: async () =>
      apiFetch<CircuitBreakerState>(
        "/payment-intents/simulator/circuit-breaker/reset",
        { method: "POST" }
      ),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["circuit-breaker"] });
    },
  });

  const resetFraudMutation = useMutation({
    mutationFn: async () =>
      apiFetch<{ cleared_keys: number }>("/payment-intents/fraud/reset", {
        method: "POST",
      }),
    onSuccess: (res) => {
      setFraudNotice(`Cleared ${res.cleared_keys} Redis velocity key(s)`);
      setTimeout(() => setFraudNotice(null), 3500);
    },
  });

  const parsedAmountMinor = useMemo(() => {
    const val = Number.parseFloat(amountRupees);
    if (!Number.isFinite(val) || val <= 0) return 0;
    return Math.round(val * 100);
  }, [amountRupees]);

  const previewFeeMinor = computePreviewFeeMinor(parsedAmountMinor);
  const previewMerchantNetMinor = Math.max(
    0,
    parsedAmountMinor - previewFeeMinor
  );
  const netPct =
    parsedAmountMinor > 0
      ? Math.round((previewMerchantNetMinor / parsedAmountMinor) * 1000) / 10
      : 98;
  const feePct = Math.max(0, Math.round((100 - netPct) * 10) / 10);

  function applyEcosystemPreset(preset: (typeof ECOSYSTEM_PRESETS)[number]) {
    setActivePresetId(preset.id);
    setAmountRupees(preset.amountRupees);
    setExternalRef(
      `${preset.refPrefix}${Math.random().toString(16).slice(2, 8)}`
    );
    if (!lockIdempotencyKey) {
      setIdempotencyKey(makeIdempotencyKey("chk"));
    }
  }

  function handleCheckoutSubmit(e: FormEvent) {
    e.preventDefault();
    if (parsedAmountMinor <= 0) {
      setLastError({
        status: 400,
        detail: "Enter a valid positive INR amount.",
        circuitState: null,
      });
      return;
    }
    payMutation.mutate({
      amount_minor: parsedAmountMinor,
      external_ref: externalRef.trim(),
      payment_method: selectedCard,
      idemKey: idempotencyKey.trim() || makeIdempotencyKey("chk"),
    });
  }

  return (
    <div className="space-y-6">
      {/* Sculpted Checkout Command Header */}
      <motion.div
        initial={{ opacity: 0, y: 8 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.3, ease: EASE_VAULT }}
        className="vault-dot-grid relative rounded-xl border px-5 py-4"
        style={{
          backgroundColor: "var(--bg-surface)",
          borderColor: "var(--border-hairline)",
        }}
      >
        <div
          className="pointer-events-none absolute inset-x-0 top-0 h-px rounded-t-xl"
          style={{
            background:
              "linear-gradient(90deg, transparent, rgba(16,185,129,0.6), rgba(245,158,11,0.45), transparent)",
          }}
        />
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-0.5 font-mono-tabular text-[11px] font-medium text-emerald-300">
                <span className="relative flex h-1.5 w-1.5">
                  <span className="live-ping-ring absolute inline-flex h-full w-full rounded-full bg-emerald-400" />
                  <span className="relative inline-flex h-1.5 w-1.5 rounded-full bg-emerald-400" />
                </span>
                {merchantName}
              </span>
              <span className="inline-flex items-center gap-1 rounded-full border border-white/10 bg-[#0b0e14]/80 px-2.5 py-0.5 font-mono-tabular text-[11px] text-slate-400">
                <Lock className="h-3 w-3 text-slate-500" />
                Hosted checkout · {mode}
              </span>
              <SectionInfoButton
                title="Hosted checkout simulator"
                align="left"
                summary="Interactive payment sandbox usable standalone or via redirect (?amount=100000&ref=...) from Logeon and Dromikos. Exercise real captures, 3DS challenges, idempotency locks, fraud blocking, and circuit breaker trips."
                mechanism="Posts directly to POST /api/v1/payment-intents with Idempotency-Key headers and live Redis + PostgreSQL double-entry settlement."
              />
            </div>

            <h1 className="font-display mt-2 text-2xl font-semibold text-slate-100">
              Hosted checkout simulator
            </h1>
            <p className="mt-0.5 text-xs text-slate-400">
              Live card captures, 3DS OTP authentication, idempotency replay
              locking, and real-time velocity & breaker testing.
            </p>
          </div>

          <div
            className="rounded-lg border px-3.5 py-2 text-right"
            style={{
              backgroundColor: "var(--bg-canvas)",
              borderColor: "var(--border-hairline)",
            }}
          >
            <p className="font-mono-tabular text-[10px] uppercase tracking-wider text-slate-500">
              Checkout Total
            </p>
            <AnimatedINR
              valueMinor={parsedAmountMinor}
              className="mt-0.5 block text-lg font-semibold text-emerald-300"
            />
          </div>
        </div>
      </motion.div>

      {/* RBAC Guard Banner for FINANCE role */}
      {!canSubmitPayments && (
        <div className="flex items-center gap-2.5 rounded-xl border border-amber-500/35 bg-amber-500/10 px-4 py-3 text-xs text-amber-200">
          <AlertTriangle className="h-4 w-4 shrink-0 text-amber-400" />
          <span>
            Signed in with role{" "}
            <strong className="font-mono-tabular">{role}</strong>. Creating or
            confirming payments requires{" "}
            <strong className="font-mono-tabular">OWNER</strong> or{" "}
            <strong className="font-mono-tabular">DEVELOPER</strong>. Switch to
            Logeon Owner or Dromikos Owner in the left rail to run live charges.
          </span>
        </div>
      )}

      <div className="grid gap-6 lg:grid-cols-12">
        {/* Left: Hosted Checkout Interactive Form */}
        <SpotlightCard
          accent="emerald"
          delay={0.06}
          className="p-6 lg:col-span-7"
        >
          <form onSubmit={handleCheckoutSubmit} className="space-y-5">
            {/* Ecosystem Order Presets */}
            <div>
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <p className="text-xs font-semibold text-slate-200">
                    Ecosystem order scenarios
                  </p>
                  <SectionInfoButton
                    title="Ecosystem scenarios"
                    align="left"
                    summary="One-click presets mirroring real Logeon ticket bookings, Dromikos food orders (ready for ₹980 multi-party splits), and ₹60,000 high-value invoices that trigger fraud REVIEW flags."
                    mechanism="Pre-fills amount_minor (INR paise) and external_ref forwarded inside the signed HMAC webhook payload."
                  />
                </div>
                <span className="font-mono-tabular text-[10px] text-slate-500">
                  1-click fill
                </span>
              </div>

              <div className="mt-2.5 grid gap-2.5 sm:grid-cols-3">
                {ECOSYSTEM_PRESETS.map((p) => {
                  const selected = activePresetId === p.id;
                  return (
                    <motion.button
                      key={p.id}
                      type="button"
                      whileTap={{ scale: 0.98 }}
                      onClick={() => applyEcosystemPreset(p)}
                      className={`rounded-xl border px-3.5 py-2.5 text-left transition-all ${
                        selected
                          ? "border-emerald-500/45 bg-[#171f2e]"
                          : "hover:border-white/20"
                      }`}
                      style={
                        selected
                          ? undefined
                          : {
                              backgroundColor: "var(--bg-canvas)",
                              borderColor: "var(--border-hairline)",
                            }
                      }
                    >
                      <p className="text-xs font-semibold text-slate-100">
                        {p.label}
                      </p>
                      <p
                        className={`mt-0.5 font-mono-tabular text-xs font-semibold ${p.accent}`}
                      >
                        ₹{Number(p.amountRupees).toLocaleString("en-IN")}
                      </p>
                      <p className="mt-0.5 text-[10px] text-slate-500">
                        {p.note}
                      </p>
                    </motion.button>
                  );
                })}
              </div>
            </div>

            {/* Amount & External Reference Inputs */}
            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <label className="mb-1.5 block text-xs font-medium text-slate-300">
                  Checkout amount (INR)
                </label>
                <div className="relative">
                  <span className="pointer-events-none absolute left-3 top-2 font-mono-tabular text-sm text-slate-400">
                    ₹
                  </span>
                  <input
                    type="number"
                    step="0.01"
                    min="1.00"
                    required
                    value={amountRupees}
                    onChange={(e) => {
                      setAmountRupees(e.target.value);
                      setActivePresetId(null);
                    }}
                    className="w-full rounded-lg border py-2 pl-7 pr-3 font-mono-tabular text-sm font-semibold text-slate-100 outline-none transition focus:border-emerald-500/60"
                    style={{
                      backgroundColor: "var(--bg-canvas)",
                      borderColor: "var(--border-strong)",
                    }}
                  />
                </div>
                <p className="mt-1 font-mono-tabular text-[11px] text-slate-500">
                  Minor units: {parsedAmountMinor.toLocaleString("en-IN")} paise
                </p>
              </div>

              <div>
                <label className="mb-1.5 block text-xs font-medium text-slate-300">
                  External order / booking ref
                </label>
                <input
                  type="text"
                  value={externalRef}
                  onChange={(e) => setExternalRef(e.target.value)}
                  placeholder="e.g. lgn_bk_9042 or drm_ord_712"
                  className="w-full rounded-lg border px-3 py-2 font-mono-tabular text-xs text-slate-100 outline-none transition focus:border-emerald-500/60"
                  style={{
                    backgroundColor: "var(--bg-canvas)",
                    borderColor: "var(--border-strong)",
                  }}
                />
                <p className="mt-1 text-[11px] text-slate-500">
                  Attached to the ledger entry & webhook event
                </p>
              </div>
            </div>

            {/* Live Double-Entry Settlement Split Preview */}
            <div
              className="rounded-xl border p-3.5 text-xs"
              style={{
                backgroundColor: "var(--bg-canvas)",
                borderColor: "var(--border-hairline)",
              }}
            >
              <div className="mb-2.5 flex items-center justify-between">
                <span className="font-medium text-slate-300">
                  Atomic double-entry preview
                </span>
                <span className="font-mono-tabular text-[10px] text-emerald-400">
                  DR = CR · 0Δ
                </span>
              </div>

              <div className="flex h-2 w-full overflow-hidden rounded-full bg-slate-800/90">
                <motion.div
                  initial={false}
                  animate={{ width: `${netPct}%` }}
                  transition={{ duration: 0.45, ease: EASE_VAULT }}
                  className="h-full bg-emerald-500"
                />
                <motion.div
                  initial={false}
                  animate={{ width: `${feePct}%` }}
                  transition={{ duration: 0.45, ease: EASE_VAULT }}
                  className="h-full bg-amber-400"
                />
              </div>

              <div className="mt-3 grid gap-2 sm:grid-cols-3">
                <div>
                  <p className="text-[10px] text-slate-500">
                    DEBIT Card Clearing
                  </p>
                  <AnimatedINR
                    valueMinor={parsedAmountMinor}
                    className="mt-0.5 block text-xs font-semibold text-sky-300"
                  />
                </div>
                <div>
                  <p className="text-[10px] text-slate-500">
                    CREDIT Merchant ({netPct}%)
                  </p>
                  <AnimatedINR
                    valueMinor={previewMerchantNetMinor}
                    className="mt-0.5 block text-xs font-semibold text-emerald-300"
                  />
                </div>
                <div>
                  <p className="text-[10px] text-slate-500">
                    CREDIT Fee ({feePct}%)
                  </p>
                  <AnimatedINR
                    valueMinor={previewFeeMinor}
                    className="mt-0.5 block text-xs font-semibold text-amber-300"
                  />
                </div>
              </div>
            </div>

            {/* Tactile 3D Metallic Card Preview + Test Card Presets */}
            <CheckoutCardPreview
              selectedCardId={selectedCard}
              amountMinor={parsedAmountMinor}
              merchantName={merchantName}
              onSelectCard={setSelectedCard}
            />

            {/* Idempotency-Key Control */}
            <div
              className="rounded-xl border p-3.5"
              style={{
                backgroundColor: "var(--bg-canvas)",
                borderColor: lockIdempotencyKey
                  ? "rgba(245, 158, 11, 0.35)"
                  : "var(--border-hairline)",
              }}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <KeyRound className="h-3.5 w-3.5 text-slate-400" />
                  <span className="text-xs font-medium text-slate-200">
                    Idempotency-Key header
                  </span>
                  <SectionInfoButton
                    title="Idempotency-Key guard"
                    align="left"
                    summary="Lock this key and submit twice with the same amount to see Trapeza safely replay the original response without double-charging—or change the amount with the same locked key to trigger HTTP 409 Conflict."
                    mechanism="SHA-256 request body fingerprinting paired with atomic Redis SET NX in-flight locking and PostgreSQL idempotency_records persistence."
                  />
                </div>

                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => setLockIdempotencyKey((v) => !v)}
                    className={`inline-flex items-center gap-1 rounded-md border px-2.5 py-1 text-[11px] font-medium transition ${
                      lockIdempotencyKey
                        ? "border-amber-500/45 bg-amber-500/15 text-amber-200"
                        : "border-white/10 text-slate-300 hover:bg-white/5"
                    }`}
                  >
                    {lockIdempotencyKey ? (
                      <Lock className="h-3 w-3" />
                    ) : (
                      <Unlock className="h-3 w-3" />
                    )}
                    {lockIdempotencyKey ? "Locked (retry test)" : "Auto-rotate"}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setIdempotencyKey(makeIdempotencyKey("chk"));
                      setWasReplayed(false);
                    }}
                    className="inline-flex items-center gap-1 rounded-md border border-white/10 px-2.5 py-1 text-[11px] text-slate-300 transition hover:bg-white/5"
                  >
                    <RefreshCw className="h-3 w-3" />
                    Rotate
                  </button>
                </div>
              </div>

              <input
                type="text"
                required
                minLength={4}
                value={idempotencyKey}
                onChange={(e) => setIdempotencyKey(e.target.value)}
                className="mt-2.5 w-full rounded-lg border px-3 py-1.5 font-mono-tabular text-[11px] text-slate-200 outline-none focus:border-emerald-500/50"
                style={{
                  backgroundColor: "var(--bg-surface)",
                  borderColor: "var(--border-hairline)",
                }}
              />
            </div>

            <motion.button
              type="submit"
              whileHover={{ y: -1 }}
              whileTap={{ scale: 0.985 }}
              disabled={!canSubmitPayments || payMutation.isPending}
              className="flex w-full items-center justify-center gap-2 rounded-xl bg-emerald-500 px-4 py-3 text-sm font-semibold text-slate-950 shadow-[0_10px_28px_-8px_rgba(16,185,129,0.65)] transition hover:bg-emerald-400 disabled:opacity-50"
            >
              <Zap className="h-4 w-4 fill-current" />
              {payMutation.isPending
                ? "Authorizing & posting double-entry..."
                : `Pay ${formatINR(parsedAmountMinor)}`}
            </motion.button>
          </form>
        </SpotlightCard>

        {/* Right: 4-Stage Execution Trace, Receipt & Redis Resilience Controls */}
        <div className="lg:col-span-5">
          <CheckoutReceiptPanel
            lastPayment={lastPayment}
            lastError={lastError}
            isSubmitting={payMutation.isPending}
            wasReplayed={wasReplayed}
            circuitBreaker={circuitBreaker}
            canSubmitPayments={canSubmitPayments}
            resettingCb={resetCbMutation.isPending}
            resettingFraud={resetFraudMutation.isPending}
            fraudNotice={fraudNotice}
            onOpen3ds={(pi) => setThreeDsIntent(pi)}
            onResetCb={() => resetCbMutation.mutate()}
            onResetFraud={() => resetFraudMutation.mutate()}
          />
        </div>
      </div>

      {/* Spring-Animated 3D Secure (3DS) ACS Modal */}
      <AnimatePresence>
        {threeDsIntent && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.16 }}
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-xs"
          >
            <motion.div
              initial={{ opacity: 0, scale: 0.94, y: 14 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.95, y: 10 }}
              transition={{ duration: 0.22, ease: EASE_VAULT }}
              className="w-full max-w-md rounded-2xl border p-6 shadow-2xl"
              style={{
                backgroundColor: "var(--bg-elevated)",
                borderColor: "rgba(56, 189, 248, 0.35)",
              }}
            >
              <div className="flex items-start justify-between gap-2">
                <div className="flex items-center gap-3">
                  <div className="flex h-10 w-10 items-center justify-center rounded-xl border border-sky-500/40 bg-sky-500/15 text-sky-300">
                    <ShieldCheck className="h-5 w-5" />
                  </div>
                  <div>
                    <h3 className="font-display text-base font-semibold text-slate-100">
                      3D Secure authentication
                    </h3>
                    <p className="text-xs text-slate-400">
                      Simulated issuing bank ACS v2.2 challenge
                    </p>
                  </div>
                </div>
                <SectionInfoButton
                  title="3DS step-up challenge"
                  summary="Approving sends POST /confirm with three_ds_authenticated=true to capture funds and write the ledger entry; canceling marks the intent CANCELED with zero money moved."
                />
              </div>

              <div
                className="mt-4 space-y-2 rounded-xl border p-4 font-mono-tabular text-xs"
                style={{
                  backgroundColor: "var(--bg-canvas)",
                  borderColor: "var(--border-hairline)",
                }}
              >
                <div className="flex justify-between">
                  <span className="text-slate-500">Merchant</span>
                  <span className="text-slate-200">{merchantName}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-500">Charge amount</span>
                  <span className="font-semibold text-slate-50">
                    {formatINR(threeDsIntent.amount_minor)}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-500">Card</span>
                  <span className="text-sky-300">
                    {threeDsIntent.payment_method_hint ?? "card_****_3000"}
                  </span>
                </div>
              </div>

              <div className="mt-4">
                <label className="mb-1.5 block text-xs font-medium text-slate-300">
                  Bank one-time passcode (demo pre-filled)
                </label>
                <input
                  type="text"
                  maxLength={6}
                  value={threeDsOtp}
                  onChange={(e) => setThreeDsOtp(e.target.value)}
                  className="w-full rounded-xl border px-3 py-2.5 text-center font-mono-tabular text-lg font-semibold tracking-[0.45em] text-sky-200 outline-none focus:border-sky-500/70"
                  style={{
                    backgroundColor: "var(--bg-canvas)",
                    borderColor: "var(--border-strong)",
                  }}
                />
              </div>

              <div className="mt-5 flex justify-end gap-2">
                <button
                  type="button"
                  disabled={cancel3dsMutation.isPending}
                  onClick={() => cancel3dsMutation.mutate(threeDsIntent.id)}
                  className="rounded-lg border px-3.5 py-2 text-xs text-slate-300 transition hover:bg-white/5 disabled:opacity-50"
                  style={{ borderColor: "var(--border-hairline)" }}
                >
                  {cancel3dsMutation.isPending ? "Canceling..." : "Cancel"}
                </button>
                <motion.button
                  type="button"
                  whileTap={{ scale: 0.97 }}
                  disabled={confirm3dsMutation.isPending}
                  onClick={() => confirm3dsMutation.mutate(threeDsIntent.id)}
                  className="rounded-lg bg-emerald-500 px-4 py-2 text-xs font-semibold text-slate-950 shadow-[0_8px_22px_-8px_rgba(16,185,129,0.65)] transition hover:bg-emerald-400 disabled:opacity-50"
                >
                  {confirm3dsMutation.isPending
                    ? "Verifying..."
                    : "Approve & capture"}
                </motion.button>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

export default function HostedCheckoutPage() {
  return (
    <Suspense
      fallback={
        <div className="space-y-4">
          <div className="skeleton-pulse h-20 w-full rounded-xl" />
          <div className="skeleton-pulse h-96 w-full rounded-xl" />
        </div>
      }
    >
      <CheckoutSimulatorContent />
    </Suspense>
  );
}