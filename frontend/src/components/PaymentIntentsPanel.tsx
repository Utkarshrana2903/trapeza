"use client";

import { AnimatePresence, motion } from "framer-motion";
import {
  AlertTriangle,
  ArrowUpRight,
  BookOpenCheck,
  Check,
  ChevronDown,
  Copy,
  CreditCard,
  RotateCcw,
  Search,
  ShieldAlert,
  Webhook,
  Zap,
} from "lucide-react";
import Link from "next/link";
import { useMemo, useState } from "react";

import { EASE_VAULT, SpotlightCard } from "@/components/OverviewPrimitives";
import { SectionInfoButton } from "@/components/SectionInfoButton";
import { formatDateTime, formatINR, formatShortId } from "@/lib/format";
import type {
  FraudDecision,
  PaymentIntentItem,
  PaymentIntentStatus,
  TeamRole,
} from "@/lib/types";

type StatusFilterValue = "ALL" | PaymentIntentStatus;

const STATUS_META: Record<
  PaymentIntentStatus,
  {
    label: string;
    pillClass: string;
    dotClass: string;
    railColor: string;
    pulse: boolean;
  }
> = {
  SUCCEEDED: {
    label: "Succeeded",
    pillClass: "border-emerald-500/35 bg-emerald-500/15 text-emerald-200",
    dotClass: "bg-emerald-400",
    railColor: "#10b981",
    pulse: false,
  },
  FAILED: {
    label: "Failed",
    pillClass: "border-rose-500/40 bg-rose-500/15 text-rose-200",
    dotClass: "bg-rose-400",
    railColor: "#f43f5e",
    pulse: false,
  },
  REQUIRES_ACTION: {
    label: "3DS Action",
    pillClass: "border-amber-500/40 bg-amber-500/15 text-amber-200",
    dotClass: "bg-amber-400",
    railColor: "#f59e0b",
    pulse: true,
  },
  PROCESSING: {
    label: "Processing",
    pillClass: "border-sky-500/40 bg-sky-500/15 text-sky-200",
    dotClass: "bg-sky-400",
    railColor: "#38bdf8",
    pulse: true,
  },
  REQUIRES_PAYMENT_METHOD: {
    label: "Pending",
    pillClass: "border-slate-600/50 bg-slate-700/35 text-slate-200",
    dotClass: "bg-slate-400",
    railColor: "#64748b",
    pulse: false,
  },
  CANCELED: {
    label: "Canceled",
    pillClass: "border-slate-700/70 bg-slate-800/75 text-slate-400",
    dotClass: "bg-slate-500",
    railColor: "#475569",
    pulse: false,
  },
};

function RiskMeter({
  score,
  decision,
}: {
  score: number;
  decision: FraudDecision;
}) {
  const clamped = Math.max(0, Math.min(100, score));
  const tone =
    decision === "BLOCK"
      ? {
          text: "text-rose-300",
          bar: "bg-rose-400",
          chip: "border-rose-500/35 bg-rose-500/15 text-rose-200",
        }
      : decision === "REVIEW"
        ? {
            text: "text-amber-300",
            bar: "bg-amber-400",
            chip: "border-amber-500/35 bg-amber-500/15 text-amber-200",
          }
        : {
            text: "text-emerald-300",
            bar: "bg-emerald-400",
            chip: "border-emerald-500/25 bg-emerald-500/10 text-emerald-300",
          };

  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-center gap-2">
        <span
          className={`inline-flex items-center rounded border px-1.5 py-0.5 font-mono-tabular text-[10px] font-semibold ${tone.chip}`}
        >
          {decision}
        </span>
        <span className={`font-mono-tabular text-[11px] font-medium ${tone.text}`}>
          {clamped}
          <span className="text-slate-500">/100</span>
        </span>
      </div>
      <div className="h-1.5 w-24 overflow-hidden rounded-full bg-slate-800/90">
        <motion.div
          initial={{ width: 0 }}
          animate={{ width: `${Math.max(clamped > 0 ? 8 : 3, clamped)}%` }}
          transition={{ duration: 0.5, ease: EASE_VAULT }}
          className={`h-full rounded-full ${tone.bar}`}
        />
      </div>
    </div>
  );
}

interface PaymentIntentsPanelProps {
  payments: PaymentIntentItem[];
  loading: boolean;
  role: TeamRole;
  onRefund: (pi: PaymentIntentItem) => void;
}

export function PaymentIntentsPanel({
  payments,
  loading,
  role,
  onRefund,
}: PaymentIntentsPanelProps) {
  const [statusFilter, setStatusFilter] = useState<StatusFilterValue>("ALL");
  const [searchQuery, setSearchQuery] = useState("");
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [showAll, setShowAll] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const canRefund = role === "OWNER" || role === "FINANCE";

  const statusCounts = useMemo(() => {
    const counts: Record<StatusFilterValue, number> = {
      ALL: payments.length,
      SUCCEEDED: 0,
      FAILED: 0,
      REQUIRES_ACTION: 0,
      PROCESSING: 0,
      REQUIRES_PAYMENT_METHOD: 0,
      CANCELED: 0,
    };
    for (const p of payments) {
      counts[p.status] = (counts[p.status] ?? 0) + 1;
    }
    return counts;
  }, [payments]);

  const filterTabs: Array<{ label: string; value: StatusFilterValue }> = [
    { label: "All", value: "ALL" },
    { label: "Succeeded", value: "SUCCEEDED" },
    { label: "Failed", value: "FAILED" },
    { label: "3DS action", value: "REQUIRES_ACTION" },
    { label: "Canceled", value: "CANCELED" },
  ];

  const filtered = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return payments.filter((p) => {
      if (statusFilter !== "ALL" && p.status !== statusFilter) return false;
      if (!q) return true;
      return (
        p.id.toLowerCase().includes(q) ||
        (p.external_ref ?? "").toLowerCase().includes(q) ||
        (p.failure_code ?? "").toLowerCase().includes(q) ||
        (p.payment_method_hint ?? "").toLowerCase().includes(q)
      );
    });
  }, [payments, statusFilter, searchQuery]);

  const visibleRows = showAll ? filtered : filtered.slice(0, 12);

  async function copyValue(key: string, text: string) {
    await navigator.clipboard.writeText(text);
    setCopiedId(key);
    setTimeout(() => setCopiedId((prev) => (prev === key ? null : prev)), 1600);
  }

  return (
    <SpotlightCard accent="emerald" delay={0.24}>
      {/* Header & Controls (kept outside horizontal scroll so info popovers never clip) */}
      <div
        className="space-y-4 border-b px-5 py-4"
        style={{ borderColor: "var(--border-hairline)" }}
      >
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <h2 className="font-display text-base font-semibold text-slate-100">
                Payment intents
              </h2>
              <span className="rounded-full border border-white/10 bg-[#0b0e14] px-2 py-0.5 font-mono-tabular text-[11px] font-medium text-slate-300">
                {payments.length} total
              </span>
              <SectionInfoButton
                title="Payment intents"
                align="left"
                summary="Every customer payment attempt across its full lifecycle. Click any row to inspect its UUID, exact paise amount, velocity risk reasons, and linked journal entry or webhook."
                mechanism="Protected by Idempotency-Key SHA-256 request fingerprinting, Redis SET NX in-flight locks, and row-locked over-refund guards inside PostgreSQL."
              />
            </div>
            <p className="mt-1 text-xs text-slate-400">
              Click any transaction row to expand cryptographic references, risk
              signals, and ledger shortcuts.
            </p>
          </div>

          <div className="relative w-full sm:w-64">
            <Search className="pointer-events-none absolute left-3 top-2.5 h-3.5 w-3.5 text-slate-400" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search ID, ref, card, or code..."
              className="w-full rounded-lg border py-2 pl-9 pr-3 text-xs text-slate-100 placeholder:text-slate-500 outline-none transition focus:border-emerald-500/60"
              style={{
                backgroundColor: "var(--bg-canvas)",
                borderColor: "var(--border-strong)",
              }}
            />
          </div>
        </div>

        {/* Spring-animated Filter Pills with Live Counts */}
        <div
          className="flex flex-wrap items-center gap-1 rounded-lg border p-1"
          style={{
            backgroundColor: "var(--bg-canvas)",
            borderColor: "var(--border-hairline)",
          }}
        >
          {filterTabs.map((tab) => {
            const active = statusFilter === tab.value;
            const count = statusCounts[tab.value] ?? 0;
            return (
              <button
                key={tab.value}
                type="button"
                onClick={() => {
                  setStatusFilter(tab.value);
                  setExpandedId(null);
                }}
                className={`relative flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
                  active
                    ? "text-slate-50"
                    : "text-slate-400 hover:text-slate-200"
                }`}
              >
                {active && (
                  <motion.span
                    layoutId="pi-status-filter-pill"
                    transition={{ type: "spring", stiffness: 420, damping: 32 }}
                    className="absolute inset-0 rounded-md border border-white/10 bg-[#1a2130]"
                  />
                )}
                <span className="relative z-10">{tab.label}</span>
                <span
                  className={`relative z-10 rounded px-1.5 py-0.5 font-mono-tabular text-[10px] ${
                    active
                      ? "bg-white/10 text-emerald-300"
                      : "bg-slate-800/80 text-slate-500"
                  }`}
                >
                  {count}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Desktop Column Headers */}
      <div
        className="hidden grid-cols-12 items-center gap-3 border-b px-5 py-2.5 text-[11px] font-medium text-slate-400 md:grid"
        style={{
          backgroundColor: "rgba(11, 14, 20, 0.5)",
          borderColor: "var(--border-hairline)",
        }}
      >
        <div className="col-span-2">Amount</div>
        <div className="col-span-2">Status</div>
        <div className="col-span-2">Risk meter</div>
        <div className="col-span-3">Reference & card</div>
        <div className="col-span-2">Timestamp</div>
        <div className="col-span-1 text-right">Inspect</div>
      </div>

      {/* Animated Ledger Rows */}
      <div className="divide-y divide-white/[0.06]">
        {loading ? (
          <div className="space-y-2.5 p-5">
            {Array.from({ length: 5 }).map((_, i) => (
              <div key={i} className="skeleton-pulse h-14 w-full rounded-lg" />
            ))}
          </div>
        ) : visibleRows.length === 0 ? (
          <div className="flex flex-col items-center justify-center px-5 py-12 text-center">
            <div
              className="flex h-11 w-11 items-center justify-center rounded-xl border"
              style={{
                backgroundColor: "var(--bg-canvas)",
                borderColor: "var(--border-strong)",
              }}
            >
              <CreditCard className="h-5 w-5 text-slate-400" />
            </div>
            <p className="mt-3 text-sm font-medium text-slate-200">
              No payment intents match this view
            </p>
            <p className="mt-1 text-xs text-slate-400">
              Try clearing your filter or run a live card charge in Hosted
              checkout.
            </p>
            <Link
              href="/checkout"
              className="mt-4 inline-flex items-center gap-1.5 rounded-lg bg-emerald-500 px-3.5 py-1.5 text-xs font-semibold text-slate-950 transition hover:bg-emerald-400"
            >
              <Zap className="h-3.5 w-3.5 fill-current" />
              Open checkout simulator
            </Link>
          </div>
        ) : (
          <AnimatePresence initial={false}>
            {visibleRows.map((pi, idx) => {
              const meta = STATUS_META[pi.status];
              const isExpanded = expandedId === pi.id;
              const fraudReasons = Array.isArray(pi.metadata?.fraud_reasons)
                ? pi.metadata.fraud_reasons.map(String)
                : [];

              return (
                <motion.div
                  key={pi.id}
                  layout
                  initial={{ opacity: 0, y: 8 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -6 }}
                  transition={{
                    duration: 0.22,
                    delay: Math.min(idx * 0.025, 0.2),
                    ease: EASE_VAULT,
                  }}
                  className="relative"
                >
                  {/* Semantic Left Status Accent Rail */}
                  <span
                    className="pointer-events-none absolute inset-y-0 left-0 w-[3px] transition-opacity duration-200"
                    style={{
                      backgroundColor: meta.railColor,
                      opacity: isExpanded ? 1 : 0.72,
                    }}
                  />

                  <button
                    type="button"
                    onClick={() => setExpandedId(isExpanded ? null : pi.id)}
                    aria-expanded={isExpanded}
                    className={`grid w-full grid-cols-1 gap-3 px-5 py-3.5 text-left transition-colors md:grid-cols-12 md:items-center ${
                      isExpanded
                        ? "bg-[#171e2c]"
                        : "hover:bg-white/[0.035]"
                    }`}
                  >
                    {/* Amount */}
                    <div className="md:col-span-2">
                      <p className="font-mono-tabular text-sm font-semibold text-slate-50">
                        {formatINR(pi.amount_minor)}
                      </p>
                      <p className="font-mono-tabular text-[11px] text-slate-500">
                        {pi.amount_minor.toLocaleString("en-IN")} paise
                      </p>
                    </div>

                    {/* Status Pill */}
                    <div className="md:col-span-2">
                      <span
                        className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 font-mono-tabular text-[11px] font-semibold ${meta.pillClass}`}
                      >
                        <span className="relative flex h-1.5 w-1.5">
                          {meta.pulse && (
                            <span
                              className={`live-ping-ring absolute inline-flex h-full w-full rounded-full ${meta.dotClass}`}
                            />
                          )}
                          <span
                            className={`relative inline-flex h-1.5 w-1.5 rounded-full ${meta.dotClass}`}
                          />
                        </span>
                        {meta.label}
                      </span>
                      {pi.failure_code && (
                        <p className="mt-1 truncate font-mono-tabular text-[11px] text-rose-300">
                          {pi.failure_code}
                        </p>
                      )}
                    </div>

                    {/* Risk Meter */}
                    <div className="md:col-span-2">
                      <RiskMeter
                        score={pi.fraud_score}
                        decision={pi.fraud_decision}
                      />
                    </div>

                    {/* Reference & Card */}
                    <div className="min-w-0 md:col-span-3">
                      <p className="truncate font-mono-tabular text-xs font-medium text-slate-100">
                        {pi.external_ref || formatShortId(pi.id)}
                      </p>
                      <p className="mt-0.5 flex items-center gap-1.5 font-mono-tabular text-[11px] text-slate-400">
                        <CreditCard className="h-3 w-3 shrink-0 text-slate-500" />
                        <span className="truncate">
                          {pi.payment_method_hint || "card_preset"}
                        </span>
                      </p>
                    </div>

                    {/* Timestamp */}
                    <div className="md:col-span-2">
                      <p className="font-mono-tabular text-xs text-slate-300">
                        {formatDateTime(pi.created_at)}
                      </p>
                      <p className="font-mono-tabular text-[10px] text-slate-500">
                        {pi.mode} · {pi.currency}
                      </p>
                    </div>

                    {/* Expand Chevron */}
                    <div className="flex items-center justify-end gap-2 md:col-span-1">
                      <span
                        className={`inline-flex h-7 w-7 items-center justify-center rounded-md border transition ${
                          isExpanded
                            ? "border-emerald-500/40 bg-emerald-500/15 text-emerald-300"
                            : "border-white/10 bg-[#0b0e14]/70 text-slate-300"
                        }`}
                      >
                        <motion.span
                          animate={{ rotate: isExpanded ? 180 : 0 }}
                          transition={{ duration: 0.18, ease: EASE_VAULT }}
                          className="inline-flex"
                        >
                          <ChevronDown className="h-3.5 w-3.5" />
                        </motion.span>
                      </span>
                    </div>
                  </button>

                  {/* Smooth Expandable Details Tray */}
                  <AnimatePresence initial={false}>
                    {isExpanded && (
                      <motion.div
                        initial={{ opacity: 0, height: 0 }}
                        animate={{ opacity: 1, height: "auto" }}
                        exit={{ opacity: 0, height: 0 }}
                        transition={{ duration: 0.22, ease: EASE_VAULT }}
                        className="overflow-hidden border-t border-white/[0.06] bg-[#0d111a]"
                      >
                        <div className="space-y-4 px-5 py-4">
                          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                            <div
                              className="rounded-lg border p-3"
                              style={{
                                backgroundColor: "var(--bg-surface)",
                                borderColor: "var(--border-hairline)",
                              }}
                            >
                              <div className="flex items-center justify-between gap-2">
                                <span className="text-[11px] text-slate-400">
                                  PaymentIntent ID
                                </span>
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    void copyValue(`pi-${pi.id}`, pi.id);
                                  }}
                                  className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] text-slate-300 hover:bg-white/10"
                                >
                                  {copiedId === `pi-${pi.id}` ? (
                                    <Check className="h-3 w-3 text-emerald-400" />
                                  ) : (
                                    <Copy className="h-3 w-3" />
                                  )}
                                  {copiedId === `pi-${pi.id}` ? "Copied" : "Copy"}
                                </button>
                              </div>
                              <p className="mt-1 break-all font-mono-tabular text-[11px] text-slate-100">
                                {pi.id}
                              </p>
                            </div>

                            <div
                              className="rounded-lg border p-3"
                              style={{
                                backgroundColor: "var(--bg-surface)",
                                borderColor: "var(--border-hairline)",
                              }}
                            >
                              <span className="text-[11px] text-slate-400">
                                Journal Entry Link
                              </span>
                              <p className="mt-1 break-all font-mono-tabular text-[11px] text-slate-100">
                                {pi.journal_entry_id ?? "None posted (unsettled)"}
                              </p>
                            </div>

                            <div
                              className="rounded-lg border p-3"
                              style={{
                                backgroundColor: "var(--bg-surface)",
                                borderColor: "var(--border-hairline)",
                              }}
                            >
                              <span className="text-[11px] text-slate-400">
                                Client Secret Preview
                              </span>
                              <p className="mt-1 truncate font-mono-tabular text-[11px] text-slate-300">
                                {pi.client_secret.slice(0, 18)}••••••••
                              </p>
                            </div>

                            <div
                              className="rounded-lg border p-3"
                              style={{
                                backgroundColor: "var(--bg-surface)",
                                borderColor: "var(--border-hairline)",
                              }}
                            >
                              <span className="text-[11px] text-slate-400">
                                Last Updated
                              </span>
                              <p className="mt-1 font-mono-tabular text-[11px] text-slate-200">
                                {formatDateTime(pi.updated_at)}
                              </p>
                            </div>
                          </div>

                          {/* Failure / Fraud Reason Callouts */}
                          {(pi.failure_message || fraudReasons.length > 0) && (
                            <div className="flex flex-wrap gap-3">
                              {pi.failure_message && (
                                <div className="flex flex-1 min-w-[240px] items-start gap-2 rounded-lg border border-rose-500/35 bg-rose-500/10 px-3.5 py-2.5 text-xs text-rose-200">
                                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" />
                                  <div>
                                    <p className="font-mono-tabular font-semibold text-rose-300">
                                      {pi.failure_code ?? "payment_failed"}
                                    </p>
                                    <p className="mt-0.5 text-[11px] leading-relaxed">
                                      {pi.failure_message}
                                    </p>
                                  </div>
                                </div>
                              )}

                              {fraudReasons.length > 0 && (
                                <div className="flex flex-1 min-w-[240px] items-start gap-2 rounded-lg border border-amber-500/35 bg-amber-500/10 px-3.5 py-2.5 text-xs text-amber-200">
                                  <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
                                  <div>
                                    <p className="font-medium text-amber-300">
                                      Triggered velocity signals
                                    </p>
                                    <div className="mt-1.5 flex flex-wrap gap-1.5">
                                      {fraudReasons.map((reason) => (
                                        <span
                                          key={reason}
                                          className="rounded border border-amber-500/30 bg-[#0b0e14] px-2 py-0.5 font-mono-tabular text-[10px] text-amber-200"
                                        >
                                          {reason}
                                        </span>
                                      ))}
                                    </div>
                                  </div>
                                </div>
                              )}
                            </div>
                          )}

                          {/* Quick Action Footer */}
                          <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                            <div className="flex flex-wrap items-center gap-2">
                              {pi.journal_entry_id && (
                                <Link
                                  href="/ledger"
                                  className="inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium text-slate-200 transition hover:border-emerald-500/40 hover:bg-emerald-500/10"
                                  style={{
                                    backgroundColor: "var(--bg-surface)",
                                    borderColor: "var(--border-strong)",
                                  }}
                                >
                                  <BookOpenCheck className="h-3.5 w-3.5 text-emerald-400" />
                                  View journal entry
                                  <ArrowUpRight className="h-3 w-3 opacity-70" />
                                </Link>
                              )}

                              <Link
                                href="/webhooks"
                                className="inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium text-slate-200 transition hover:border-sky-500/40 hover:bg-sky-500/10"
                                style={{
                                  backgroundColor: "var(--bg-surface)",
                                  borderColor: "var(--border-strong)",
                                }}
                              >
                                <Webhook className="h-3.5 w-3.5 text-sky-400" />
                                Inspect webhook outbox
                                <ArrowUpRight className="h-3 w-3 opacity-70" />
                              </Link>
                            </div>

                            {pi.status === "SUCCEEDED" && canRefund && (
                              <motion.button
                                type="button"
                                whileTap={{ scale: 0.97 }}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  onRefund(pi);
                                }}
                                className="inline-flex items-center gap-1.5 rounded-lg border border-amber-500/45 bg-amber-500/15 px-3.5 py-1.5 text-xs font-semibold text-amber-200 transition hover:bg-amber-500/25"
                              >
                                <RotateCcw className="h-3.5 w-3.5" />
                                Issue refund
                              </motion.button>
                            )}
                          </div>
                        </div>
                      </motion.div>
                    )}
                  </AnimatePresence>
                </motion.div>
              );
            })}
          </AnimatePresence>
        )}
      </div>

      {/* Footer Show More / Count Bar */}
      {!loading && filtered.length > 0 && (
        <div
          className="flex flex-wrap items-center justify-between gap-2 border-t px-5 py-3 text-xs text-slate-400"
          style={{ borderColor: "var(--border-hairline)" }}
        >
          <span className="font-mono-tabular">
            Showing {visibleRows.length} of {filtered.length} matching intents
          </span>

          {filtered.length > 12 && (
            <button
              type="button"
              onClick={() => setShowAll((v) => !v)}
              className="rounded-md border px-3 py-1 text-xs font-medium text-slate-200 transition hover:bg-white/10"
              style={{ borderColor: "var(--border-strong)" }}
            >
              {showAll
                ? "Show compact (12)"
                : `Show all ${filtered.length} intents`}
            </button>
          )}
        </div>
      )}
    </SpotlightCard>
  );
}