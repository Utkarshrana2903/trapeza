"use client";

import { motion } from "framer-motion";
import {
  AlertTriangle,
  ArrowUpRight,
  CheckCircle2,
  Lock,
  RefreshCw,
  ShieldCheck,
  Zap,
} from "lucide-react";
import Link from "next/link";
import { useMemo } from "react";

import { CircuitBreakerConsole } from "@/components/CircuitBreakerConsole";
import {
  AnimatedINR,
  EASE_VAULT,
  SpotlightCard,
} from "@/components/OverviewPrimitives";
import { SectionInfoButton } from "@/components/SectionInfoButton";
import { SettlementTelemetryChart } from "@/components/SettlementTelemetryChart";
import { formatINR } from "@/lib/format";
import type {
  CircuitBreakerState,
  LedgerAccountBalance,
  MerchantMode,
  PaymentIntentItem,
  TeamRole,
  TrialBalance,
} from "@/lib/types";

function FeeSparkline({ points }: { points: number[] }) {
  if (points.length < 2) {
    return (
      <div className="flex h-10 items-center">
        <div className="h-px w-full bg-amber-400/30" />
      </div>
    );
  }

  const width = 180;
  const height = 40;
  const maxVal = Math.max(...points, 1);
  const minVal = Math.min(...points, 0);
  const span = Math.max(1, maxVal - minVal);

  const coords = points.map((v, i) => {
    const x = (i / (points.length - 1)) * width;
    const y = height - 6 - ((v - minVal) / span) * (height - 12);
    return { x, y };
  });

  const linePath = coords
    .map((c, idx) => `${idx === 0 ? "M" : "L"}${c.x.toFixed(1)},${c.y.toFixed(1)}`)
    .join(" ");
  const areaPath = `${linePath} L${width},${height} L0,${height} Z`;
  const last = coords[coords.length - 1];

  return (
    <svg
      viewBox={`0 0 ${width} ${height}`}
      className="h-10 w-full overflow-visible"
      aria-label="Fee accrual trend"
    >
      <defs>
        <linearGradient id="feeSparkFill" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#f59e0b" stopOpacity="0.32" />
          <stop offset="100%" stopColor="#f59e0b" stopOpacity="0" />
        </linearGradient>
      </defs>
      <path d={areaPath} fill="url(#feeSparkFill)" />
      <motion.path
        d={linePath}
        fill="none"
        stroke="#f59e0b"
        strokeWidth="1.75"
        strokeLinecap="round"
        strokeLinejoin="round"
        initial={{ pathLength: 0, opacity: 0.3 }}
        animate={{ pathLength: 1, opacity: 1 }}
        transition={{ duration: 0.75, ease: EASE_VAULT }}
      />
      <circle
        cx={last.x}
        cy={last.y}
        r="3"
        fill="#f59e0b"
        stroke="#0b0e14"
        strokeWidth="1.5"
      />
    </svg>
  );
}

interface OverviewTopStageProps {
  merchantName: string;
  mode: MerchantMode;
  role: TeamRole;
  payments: PaymentIntentItem[];
  accounts: LedgerAccountBalance[];
  trialBalance?: TrialBalance;
  circuitBreaker?: CircuitBreakerState;
  refreshing: boolean;
  onRefresh: () => void;
  resettingCb: boolean;
  onResetCb: () => void;
}

export function OverviewTopStage({
  merchantName,
  mode,
  role,
  payments,
  accounts,
  trialBalance,
  circuitBreaker,
  refreshing,
  onRefresh,
  resettingCb,
  onResetCb,
}: OverviewTopStageProps) {
  const stats = useMemo(() => {
    const succeeded = payments.filter((p) => p.status === "SUCCEEDED");
    const failed = payments.filter((p) => p.status === "FAILED");
    const grossMinor = succeeded.reduce((acc, p) => acc + p.amount_minor, 0);
    const failedMinor = failed.reduce((acc, p) => acc + p.amount_minor, 0);
    const avgTicketMinor =
      succeeded.length > 0 ? Math.round(grossMinor / succeeded.length) : 0;
    const peakMinor = succeeded.reduce(
      (max, p) => (p.amount_minor > max ? p.amount_minor : max),
      0
    );

    const allowCount = payments.filter((p) => p.fraud_decision === "ALLOW").length;
    const reviewCount = payments.filter((p) => p.fraud_decision === "REVIEW").length;
    const blockedCount = payments.filter((p) => p.fraud_decision === "BLOCK").length;

    const successRate =
      payments.length > 0
        ? Math.round((succeeded.length / payments.length) * 100)
        : 100;

    const payableAcc = accounts.find((a) => a.code === "2000_MERCHANT_PAYABLE");
    const feesAcc = accounts.find((a) => a.code === "4000_PLATFORM_FEES");

    const payableMinor = payableAcc?.balance_minor ?? 0;
    const feesMinor = feesAcc?.balance_minor ?? 0;
    const totalDistributed = Math.max(1, payableMinor + feesMinor);
    const netSharePct = Math.min(
      100,
      Math.max(0, Math.round((payableMinor / totalDistributed) * 1000) / 10)
    );
    const feeSharePct = Math.max(0, Math.round((100 - netSharePct) * 10) / 10);

    let runningFee = 0;
    const feePoints = [...succeeded]
      .reverse()
      .map((p) => {
        runningFee += Math.floor((p.amount_minor * 200) / 10000);
        return runningFee;
      });

    return {
      grossMinor,
      failedMinor,
      avgTicketMinor,
      peakMinor,
      payableMinor,
      feesMinor,
      netSharePct,
      feeSharePct,
      successRate,
      succeededCount: succeeded.length,
      failedCount: failed.length,
      totalCount: payments.length,
      allowCount,
      reviewCount,
      blockedCount,
      feePoints,
    };
  }, [payments, accounts]);

  const gaugeRadius = 38;
  const gaugeArcLength = Math.PI * gaugeRadius;
  const gaugeDashOffset =
    gaugeArcLength - (stats.successRate / 100) * gaugeArcLength;
  const riskTotal = Math.max(1, stats.totalCount);

  return (
    <div className="space-y-5">
      {/* Sculpted Clearinghouse Command Header */}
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
              "linear-gradient(90deg, transparent, rgba(16,185,129,0.6), transparent)",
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
                RLS isolated · {mode}
              </span>
              <SectionInfoButton
                title="Clearinghouse command"
                align="left"
                summary="Your live merchant control desk. Switch workspaces in the left rail (Logeon vs. Dromikos) or toggle Test/Live mode to watch every ledger balance and metric update."
                mechanism="Every API call binds PostgreSQL Row-Level Security via set_config('app.current_merchant_id', ...) under the non-superuser trapeza_app role."
              />
            </div>

            <h1 className="font-display mt-2 text-2xl font-semibold text-slate-100">
              Clearinghouse command
            </h1>
            <p className="mt-0.5 text-xs text-slate-400">
              Real-time INR settlement vault, double-entry accounting
              invariants, and risk guardrails.
            </p>
          </div>

          <div className="flex items-center gap-2.5">
            <motion.button
              type="button"
              whileTap={{ scale: 0.97 }}
              onClick={onRefresh}
              className="inline-flex items-center gap-1.5 rounded-lg border px-3.5 py-2 text-xs font-medium text-slate-200 transition hover:bg-slate-800"
              style={{
                backgroundColor: "var(--bg-canvas)",
                borderColor: "var(--border-strong)",
              }}
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${refreshing ? "animate-spin" : ""}`}
              />
              Sync
            </motion.button>

            <motion.div whileHover={{ y: -1 }} whileTap={{ scale: 0.98 }}>
              <Link
                href="/checkout"
                className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-500 px-4 py-2 text-xs font-semibold text-slate-950 shadow-[0_8px_24px_-6px_rgba(16,185,129,0.55)] transition hover:bg-emerald-400"
              >
                <Zap className="h-3.5 w-3.5 fill-current" />
                Simulate payment
              </Link>
            </motion.div>
          </div>
        </div>
      </motion.div>

      {/* Balanced 6 + 3 + 3 Vault Bento Stage */}
      <div className="grid gap-4 lg:grid-cols-12">
        <SpotlightCard
          accent="emerald"
          delay={0.05}
          className="flex flex-col justify-between p-5 lg:col-span-6"
        >
          <div className="flex items-start justify-between gap-4">
            <div>
              <div className="flex items-center gap-2">
                <span className="text-xs font-medium text-slate-400">
                  Gross settled volume
                </span>
                <SectionInfoButton
                  title="Gross settled volume"
                  align="left"
                  summary="Total INR successfully captured from customers before deducting Trapeza's 2.00% processing fee or issuing refunds."
                  mechanism="Stored strictly as integer minor units (INR paise) across SUCCEEDED payment_intents and posted to 1000_CARD_CLEARING."
                />
              </div>

              <div className="mt-2">
                <AnimatedINR
                  valueMinor={stats.grossMinor}
                  className="text-3xl font-semibold tracking-tight text-slate-50 sm:text-4xl"
                />
              </div>

              <div className="mt-2.5 flex flex-wrap items-center gap-2 font-mono-tabular text-[11px]">
                <span className="rounded border border-emerald-500/25 bg-emerald-500/10 px-2 py-0.5 text-emerald-300">
                  {stats.succeededCount} settled
                </span>
                <span className="text-slate-400">
                  Avg {formatINR(stats.avgTicketMinor)}
                </span>
                <span className="text-slate-600">·</span>
                <span className="text-slate-400">
                  Peak {formatINR(stats.peakMinor)}
                </span>
              </div>
            </div>

            <div className="flex shrink-0 flex-col items-center">
              <div className="relative h-[58px] w-[104px]">
                <svg viewBox="0 0 100 58" className="h-full w-full">
                  <path
                    d="M 12 50 A 38 38 0 0 1 88 50"
                    fill="none"
                    stroke="rgba(255,255,255,0.08)"
                    strokeWidth="6.5"
                    strokeLinecap="round"
                  />
                  <motion.path
                    d="M 12 50 A 38 38 0 0 1 88 50"
                    fill="none"
                    stroke="#10b981"
                    strokeWidth="6.5"
                    strokeLinecap="round"
                    strokeDasharray={gaugeArcLength}
                    initial={{ strokeDashoffset: gaugeArcLength }}
                    animate={{ strokeDashoffset: gaugeDashOffset }}
                    transition={{ duration: 0.9, ease: EASE_VAULT }}
                  />
                </svg>
                <div className="absolute inset-x-0 bottom-0.5 text-center">
                  <p className="font-mono-tabular text-base font-semibold leading-none text-emerald-300">
                    {stats.successRate}%
                  </p>
                </div>
              </div>
              <p className="mt-1 font-mono-tabular text-[10px] text-slate-500">
                Capture ({stats.succeededCount}/{stats.totalCount})
              </p>
            </div>
          </div>

          <div
            className="mt-5 rounded-lg border p-3.5"
            style={{
              backgroundColor: "var(--bg-canvas)",
              borderColor: "var(--border-hairline)",
            }}
          >
            <div className="mb-2 flex items-center justify-between text-[11px]">
              <span className="text-slate-400">Double-entry clearing split</span>
              <Link
                href="/ledger"
                className="inline-flex items-center gap-1 font-mono-tabular text-emerald-400 transition hover:text-emerald-300"
              >
                Inspect legs
                <ArrowUpRight className="h-3 w-3" />
              </Link>
            </div>

            <div className="flex h-2 w-full overflow-hidden rounded-full bg-slate-800/90">
              <motion.div
                initial={{ width: 0 }}
                animate={{ width: `${stats.netSharePct}%` }}
                transition={{ duration: 0.7, ease: EASE_VAULT }}
                className="h-full bg-emerald-500"
              />
              <motion.div
                initial={{ width: 0 }}
                animate={{ width: `${stats.feeSharePct}%` }}
                transition={{ duration: 0.7, delay: 0.1, ease: EASE_VAULT }}
                className="h-full bg-amber-400"
              />
            </div>

            <div className="mt-2 flex flex-wrap items-center justify-between gap-2 font-mono-tabular text-[10px] text-slate-400">
              <span className="flex items-center gap-1.5">
                <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
                Merchant payable ({stats.netSharePct}%)
              </span>
              <span className="flex items-center gap-1.5">
                <span className="h-1.5 w-1.5 rounded-full bg-amber-400" />
                Platform fees ({stats.feeSharePct}%)
              </span>
            </div>
          </div>
        </SpotlightCard>

        <SpotlightCard
          accent="amber"
          delay={0.11}
          className="flex flex-col justify-between p-5 lg:col-span-3"
        >
          <div>
            <div className="flex items-start justify-between gap-2">
              <div>
                <p className="text-xs text-slate-400">Merchant payable</p>
                <p className="mt-0.5 font-mono-tabular text-[10px] text-slate-500">
                  2000_MERCHANT_PAYABLE
                </p>
              </div>
              <SectionInfoButton
                title="Payable & fee split"
                summary="Live net balance owed to this merchant after Trapeza's 2.00% fee, refunds, and any multi-party split settlements."
                mechanism="Aggregated directly from immutable ledger_lines (CREDIT minus DEBIT for LIABILITY & REVENUE accounts) — never stored as a mutable balance column."
              />
            </div>

            <div className="mt-2">
              <AnimatedINR
                valueMinor={stats.payableMinor}
                className="text-2xl font-semibold text-slate-100"
              />
            </div>
          </div>

          <div
            className="mt-4 border-t pt-3.5"
            style={{ borderColor: "var(--border-hairline)" }}
          >
            <div className="flex items-center justify-between">
              <span className="text-xs text-slate-400">Fees accrued</span>
              <span className="rounded border border-amber-500/30 bg-amber-500/10 px-1.5 py-0.5 font-mono-tabular text-[10px] font-medium text-amber-300">
                2.00%
              </span>
            </div>
            <div className="mt-1">
              <AnimatedINR
                valueMinor={stats.feesMinor}
                className="text-lg font-semibold text-amber-300"
              />
            </div>
            <div className="mt-1.5">
              <FeeSparkline points={stats.feePoints} />
            </div>
          </div>
        </SpotlightCard>

        <SpotlightCard
          accent={trialBalance?.is_balanced === false ? "rose" : "sky"}
          delay={0.16}
          className="flex flex-col justify-between p-5 lg:col-span-3"
        >
          <div>
            <div className="flex items-start justify-between gap-2">
              <div>
                <p className="text-xs text-slate-400">Ledger & risk shield</p>
                <p className="mt-0.5 font-mono-tabular text-[10px] text-slate-500">
                  PG TRIGGER + REDIS LUA
                </p>
              </div>
              <SectionInfoButton
                title="Ledger & risk shield"
                summary="Verifies two core financial guarantees in real time: every debit matches a credit across the entire ledger, and suspicious payment velocity is scored before capture."
                mechanism="PostgreSQL's DEFERRABLE zero-sum trigger aborts unbalanced commits; Redis Lua scores IP/card velocity into ALLOW, REVIEW (>=40), or BLOCK (>=70)."
              />
            </div>

            <div className="mt-4 flex items-center gap-2">
              {trialBalance?.is_balanced === false ? (
                <AlertTriangle className="h-5 w-5 text-rose-400" />
              ) : (
                <ShieldCheck className="h-5 w-5 text-emerald-400" />
              )}
              <span className="font-mono-tabular text-xl font-semibold text-slate-100">
                {trialBalance?.is_balanced === false
                  ? "Imbalance!"
                  : "DR = CR · 0Δ"}
              </span>
            </div>
            <p className="mt-1 font-mono-tabular text-[11px] text-slate-400">
              {trialBalance?.journal_entry_count ?? 0} entries ·{" "}
              {trialBalance?.ledger_line_count ?? 0} lines
            </p>
          </div>

          <div
            className="mt-4 space-y-2.5 border-t pt-3.5"
            style={{ borderColor: "var(--border-hairline)" }}
          >
            <div className="flex items-center justify-between text-[11px]">
              <span className="text-slate-400">Risk verdicts</span>
              <span className="inline-flex items-center gap-1 font-mono-tabular text-emerald-400">
                <CheckCircle2 className="h-3 w-3" />
                Active
              </span>
            </div>

            <div className="flex h-1.5 w-full overflow-hidden rounded-full bg-slate-800">
              <div
                className="bg-emerald-400 transition-all duration-500"
                style={{ width: `${(stats.allowCount / riskTotal) * 100}%` }}
              />
              <div
                className="bg-amber-400 transition-all duration-500"
                style={{ width: `${(stats.reviewCount / riskTotal) * 100}%` }}
              />
              <div
                className="bg-rose-400 transition-all duration-500"
                style={{ width: `${(stats.blockedCount / riskTotal) * 100}%` }}
              />
            </div>

            <div className="grid grid-cols-3 gap-1 text-center font-mono-tabular text-[10px]">
              <div className="rounded bg-emerald-500/10 py-1 text-emerald-300">
                {stats.allowCount} OK
              </div>
              <div className="rounded bg-amber-500/10 py-1 text-amber-300">
                {stats.reviewCount} REV
              </div>
              <div className="rounded bg-rose-500/10 py-1 text-rose-300">
                {stats.blockedCount} BLK
              </div>
            </div>
          </div>
        </SpotlightCard>
      </div>

      {/* Hybrid Settlement Telemetry Chart (8 cols) + Animated Circuit Breaker Console (4 cols) */}
      <div className="grid gap-4 lg:grid-cols-12">
        <div className="lg:col-span-8">
          <SettlementTelemetryChart
            payments={payments}
            mode={mode}
            grossMinor={stats.grossMinor}
            failedMinor={stats.failedMinor}
            avgTicketMinor={stats.avgTicketMinor}
            succeededCount={stats.succeededCount}
            failedCount={stats.failedCount}
          />
        </div>

        <div className="lg:col-span-4">
          <CircuitBreakerConsole
            circuitBreaker={circuitBreaker}
            canReset={role === "OWNER" || role === "DEVELOPER"}
            resetting={resettingCb}
            onReset={onResetCb}
          />
        </div>
      </div>
    </div>
  );
}