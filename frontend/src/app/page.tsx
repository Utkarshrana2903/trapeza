"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AnimatePresence, motion } from "framer-motion";
import { RotateCcw, X } from "lucide-react";
import { FormEvent, useState } from "react";

import { EASE_VAULT } from "@/components/OverviewPrimitives";
import { OverviewTopStage } from "@/components/OverviewTopStage";
import { PaymentIntentsPanel } from "@/components/PaymentIntentsPanel";
import { ScopedApiKeysPanel } from "@/components/ScopedApiKeysPanel";
import { apiFetch } from "@/lib/api";
import { formatINR, formatShortId, makeIdempotencyKey } from "@/lib/format";
import type {
  ApiKeyCreated,
  ApiKeyItem,
  ApiKeyType,
  CircuitBreakerState,
  LedgerAccountBalance,
  PaymentIntentItem,
  RefundItem,
  TrialBalance,
} from "@/lib/types";
import { useAuthStore } from "@/store/authStore";

export default function MerchantDashboardPage() {
  const queryClient = useQueryClient();
  const activeMerchantId = useAuthStore((s) => s.activeMerchantId);
  const mode = useAuthStore((s) => s.mode);
  const user = useAuthStore((s) => s.user);
  const activeMembership = user?.memberships.find(
    (m) => m.merchant_id === activeMerchantId
  );
  const role = activeMembership?.role ?? "DEVELOPER";
  const merchantName = activeMembership?.merchant_name ?? "Merchant workspace";

  const [refundTarget, setRefundTarget] = useState<PaymentIntentItem | null>(
    null
  );
  const [refundAmountRupees, setRefundAmountRupees] = useState("");
  const [refundReason, setRefundReason] = useState("requested_by_customer");
  const [refundError, setRefundError] = useState<string | null>(null);
  const [createdKeyOnce, setCreatedKeyOnce] = useState<ApiKeyCreated | null>(
    null
  );

  const {
    data: payments = [],
    isLoading: loadingPayments,
    isFetching: fetchingPayments,
  } = useQuery({
    queryKey: ["payment-intents", activeMerchantId, mode],
    queryFn: () =>
      apiFetch<PaymentIntentItem[]>(`/payment-intents?mode=${mode}&limit=100`),
    enabled: Boolean(activeMerchantId),
  });

  const { data: accounts = [] } = useQuery({
    queryKey: ["ledger-accounts", activeMerchantId],
    queryFn: () => apiFetch<LedgerAccountBalance[]>("/ledger/accounts"),
    enabled: Boolean(activeMerchantId),
  });

  const { data: trialBalance } = useQuery({
    queryKey: ["trial-balance", activeMerchantId],
    queryFn: () => apiFetch<TrialBalance>("/ledger/trial-balance?currency=INR"),
    enabled: Boolean(activeMerchantId),
  });

  const { data: apiKeys = [] } = useQuery({
    queryKey: ["api-keys", activeMerchantId],
    queryFn: () => apiFetch<ApiKeyItem[]>("/api-keys"),
    enabled: Boolean(activeMerchantId),
  });

  const { data: circuitBreaker } = useQuery({
    queryKey: ["circuit-breaker", activeMerchantId],
    queryFn: () =>
      apiFetch<CircuitBreakerState>(
        "/payment-intents/simulator/circuit-breaker"
      ),
    enabled: Boolean(activeMerchantId),
    refetchInterval: 10_000,
  });

  const refundMutation = useMutation({
    mutationFn: async (vars: {
      payment_intent_id: string;
      amount_minor?: number;
      reason: string;
    }) =>
      apiFetch<RefundItem>("/refunds", {
        method: "POST",
        idempotencyKey: makeIdempotencyKey("ui_refund"),
        body: JSON.stringify(vars),
      }),
    onSuccess: () => {
      setRefundTarget(null);
      setRefundError(null);
      void queryClient.invalidateQueries({ queryKey: ["payment-intents"] });
      void queryClient.invalidateQueries({ queryKey: ["ledger-accounts"] });
      void queryClient.invalidateQueries({ queryKey: ["trial-balance"] });
      void queryClient.invalidateQueries({ queryKey: ["journal-entries"] });
      void queryClient.invalidateQueries({ queryKey: ["webhook-events"] });
    },
    onError: (err) => {
      setRefundError(err instanceof Error ? err.message : "Refund failed");
    },
  });

  const createKeyMutation = useMutation({
    mutationFn: async (vars: {
      name: string;
      key_type: ApiKeyType;
      scopes: string[];
    }) =>
      apiFetch<ApiKeyCreated>("/api-keys", {
        method: "POST",
        body: JSON.stringify({
          name: vars.name,
          key_type: vars.key_type,
          mode,
          scopes: vars.scopes,
        }),
      }),
    onSuccess: (created) => {
      setCreatedKeyOnce(created);
      void queryClient.invalidateQueries({ queryKey: ["api-keys"] });
    },
  });

  const revokeKeyMutation = useMutation({
    mutationFn: async (id: string) =>
      apiFetch<void>(`/api-keys/${id}`, { method: "DELETE" }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["api-keys"] });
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

  function openRefundModal(pi: PaymentIntentItem) {
    setRefundTarget(pi);
    setRefundAmountRupees((pi.amount_minor / 100).toFixed(2));
    setRefundReason("requested_by_customer");
    setRefundError(null);
  }

  function submitRefund(e: FormEvent) {
    e.preventDefault();
    if (!refundTarget) return;
    const parsedRupees = Number.parseFloat(refundAmountRupees);
    if (!Number.isFinite(parsedRupees) || parsedRupees <= 0) {
      setRefundError("Enter a valid positive INR amount");
      return;
    }
    refundMutation.mutate({
      payment_intent_id: refundTarget.id,
      amount_minor: Math.round(parsedRupees * 100),
      reason: refundReason.trim() || "requested_by_customer",
    });
  }

  const parsedRefundMinor = (() => {
    const val = Number.parseFloat(refundAmountRupees);
    if (!Number.isFinite(val) || val <= 0) return 0;
    return Math.round(val * 100);
  })();

  return (
    <div className="space-y-6">
      <OverviewTopStage
        merchantName={merchantName}
        mode={mode}
        role={role}
        payments={payments}
        accounts={accounts}
        trialBalance={trialBalance}
        circuitBreaker={circuitBreaker}
        refreshing={fetchingPayments}
        onRefresh={() => void queryClient.invalidateQueries()}
        resettingCb={resetCbMutation.isPending}
        onResetCb={() => resetCbMutation.mutate()}
      />

      <PaymentIntentsPanel
        payments={payments}
        loading={loadingPayments}
        role={role}
        onRefund={openRefundModal}
      />

      <ScopedApiKeysPanel
        apiKeys={apiKeys}
        mode={mode}
        role={role}
        createdKeyOnce={createdKeyOnce}
        creating={createKeyMutation.isPending}
        revoking={revokeKeyMutation.isPending}
        onDismissCreated={() => setCreatedKeyOnce(null)}
        onCreateKey={(vars) => createKeyMutation.mutate(vars)}
        onRevokeKey={(id) => revokeKeyMutation.mutate(id)}
      />

      {/* Animated Partial / Full Refund Modal */}
      <AnimatePresence>
        {refundTarget && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.16 }}
            onClick={() => setRefundTarget(null)}
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-xs"
          >
            <motion.div
              initial={{ opacity: 0, scale: 0.95, y: 12 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.96, y: 8 }}
              transition={{ duration: 0.22, ease: EASE_VAULT }}
              onClick={(e) => e.stopPropagation()}
              className="w-full max-w-md rounded-xl border p-6 shadow-2xl"
              style={{
                backgroundColor: "var(--bg-elevated)",
                borderColor: "var(--border-strong)",
              }}
            >
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-center gap-2.5">
                  <div className="flex h-9 w-9 items-center justify-center rounded-lg border border-amber-500/35 bg-amber-500/15 text-amber-300">
                    <RotateCcw className="h-4 w-4" />
                  </div>
                  <div>
                    <h3 className="font-display text-base font-semibold text-slate-100">
                      Issue refund
                    </h3>
                    <p className="text-xs text-slate-400">
                      Posts a reversal entry and queues{" "}
                      <span className="font-mono-tabular text-slate-200">
                        refund.created
                      </span>
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setRefundTarget(null)}
                  className="rounded-md p-1 text-slate-400 hover:bg-white/10 hover:text-slate-100"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              <div
                className="mt-4 space-y-1.5 rounded-lg border p-3.5 text-xs"
                style={{
                  backgroundColor: "var(--bg-canvas)",
                  borderColor: "var(--border-hairline)",
                }}
              >
                <div className="flex justify-between">
                  <span className="text-slate-400">Original capture</span>
                  <span className="font-mono-tabular font-semibold text-slate-100">
                    {formatINR(refundTarget.amount_minor)}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-400">PaymentIntent</span>
                  <span className="font-mono-tabular text-slate-300">
                    {formatShortId(refundTarget.id)}
                  </span>
                </div>
                <div className="flex justify-between border-t border-white/[0.06] pt-1.5">
                  <span className="text-slate-400">Remaining after refund</span>
                  <span className="font-mono-tabular font-semibold text-emerald-300">
                    {formatINR(
                      Math.max(0, refundTarget.amount_minor - parsedRefundMinor)
                    )}
                  </span>
                </div>
              </div>

              <form onSubmit={submitRefund} className="mt-4 space-y-3.5">
                <div>
                  <div className="mb-1.5 flex items-center justify-between">
                    <label className="text-xs font-medium text-slate-300">
                      Refund amount (INR)
                    </label>
                    <div className="flex items-center gap-1">
                      {[0.25, 0.5, 1].map((pct) => (
                        <button
                          key={pct}
                          type="button"
                          onClick={() =>
                            setRefundAmountRupees(
                              ((refundTarget.amount_minor * pct) / 100).toFixed(2)
                            )
                          }
                          className="rounded border border-white/10 bg-[#0b0e14] px-2 py-0.5 font-mono-tabular text-[10px] text-slate-300 transition hover:border-amber-400/50 hover:text-amber-200"
                        >
                          {pct * 100}%
                        </button>
                      ))}
                    </div>
                  </div>
                  <input
                    type="number"
                    step="0.01"
                    min="0.01"
                    required
                    value={refundAmountRupees}
                    onChange={(e) => setRefundAmountRupees(e.target.value)}
                    className="w-full rounded-lg border px-3 py-2 font-mono-tabular text-sm font-semibold text-slate-100 outline-none focus:border-amber-500/60"
                    style={{
                      backgroundColor: "var(--bg-canvas)",
                      borderColor: "var(--border-hairline)",
                    }}
                  />
                </div>

                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-300">
                    Reason
                  </label>
                  <input
                    type="text"
                    value={refundReason}
                    onChange={(e) => setRefundReason(e.target.value)}
                    className="w-full rounded-lg border px-3 py-2 text-xs text-slate-100 outline-none focus:border-amber-500/60"
                    style={{
                      backgroundColor: "var(--bg-canvas)",
                      borderColor: "var(--border-hairline)",
                    }}
                  />
                </div>

                {refundError && (
                  <p className="rounded-lg border border-rose-500/35 bg-rose-500/15 px-3 py-2 text-xs text-rose-200">
                    {refundError}
                  </p>
                )}

                <div className="flex justify-end gap-2 pt-2">
                  <button
                    type="button"
                    onClick={() => setRefundTarget(null)}
                    className="rounded-lg border px-3 py-2 text-xs text-slate-300 hover:bg-white/5"
                    style={{ borderColor: "var(--border-hairline)" }}
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={refundMutation.isPending}
                    className="rounded-lg bg-amber-500 px-4 py-2 text-xs font-semibold text-slate-950 transition hover:bg-amber-400 disabled:opacity-50"
                  >
                    {refundMutation.isPending ? "Posting..." : "Post refund"}
                  </button>
                </div>
              </form>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}