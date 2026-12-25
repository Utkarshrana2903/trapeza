"use client";

import { motion } from "framer-motion";
import {
  AlertTriangle,
  ArrowRightLeft,
  Filter,
  Layers,
  Lock,
  Plus,
  RefreshCw,
  ShieldCheck,
  X,
} from "lucide-react";
import { useMemo } from "react";

import {
  AnimatedINR,
  EASE_VAULT,
  SpotlightCard,
} from "@/components/OverviewPrimitives";
import { SectionInfoButton } from "@/components/SectionInfoButton";
import { formatDateTime, formatINR } from "@/lib/format";
import type {
  AccountType,
  LedgerAccountBalance,
  ReconciliationReport,
  TrialBalance,
} from "@/lib/types";

const POLARITY_META: Record<
  AccountType,
  {
    accent: "sky" | "emerald" | "amber" | "rose";
    badgeClass: string;
    topLine: string;
    formula: string;
  }
> = {
  ASSET: {
    accent: "sky",
    badgeClass: "border-sky-500/35 bg-sky-500/15 text-sky-200",
    topLine: "rgba(56, 189, 248, 0.65)",
    formula: "DR − CR",
  },
  LIABILITY: {
    accent: "emerald",
    badgeClass: "border-emerald-500/35 bg-emerald-500/15 text-emerald-200",
    topLine: "rgba(16, 185, 129, 0.65)",
    formula: "CR − DR",
  },
  REVENUE: {
    accent: "amber",
    badgeClass: "border-amber-500/35 bg-amber-500/15 text-amber-200",
    topLine: "rgba(245, 158, 11, 0.65)",
    formula: "CR − DR",
  },
  EXPENSE: {
    accent: "rose",
    badgeClass: "border-rose-500/35 bg-rose-500/15 text-rose-200",
    topLine: "rgba(244, 63, 94, 0.65)",
    formula: "DR − CR",
  },
};

const ACCOUNT_TYPE_FILTERS: Array<{
  label: string;
  value: "ALL" | AccountType;
}> = [
  { label: "All", value: "ALL" },
  { label: "Asset", value: "ASSET" },
  { label: "Liability", value: "LIABILITY" },
  { label: "Revenue", value: "REVENUE" },
  { label: "Expense", value: "EXPENSE" },
];

interface LedgerTopStageProps {
  merchantName: string;
  accounts: LedgerAccountBalance[];
  loadingAccounts: boolean;
  trialBalance?: TrialBalance;
  reconciliation?: ReconciliationReport;
  checkingRecon: boolean;
  canCreateAccount: boolean;
  canSplitTransfer: boolean;
  accountTypeFilter: "ALL" | AccountType;
  selectedAccountCode: string | null;
  onAccountTypeChange: (val: "ALL" | AccountType) => void;
  onSelectAccountCode: (code: string | null) => void;
  onReconcile: () => void;
  onOpenAccountModal: () => void;
  onOpenSplitModal: () => void;
}

export function LedgerTopStage({
  merchantName,
  accounts,
  loadingAccounts,
  trialBalance,
  reconciliation,
  checkingRecon,
  canCreateAccount,
  canSplitTransfer,
  accountTypeFilter,
  selectedAccountCode,
  onAccountTypeChange,
  onSelectAccountCode,
  onReconcile,
  onOpenAccountModal,
  onOpenSplitModal,
}: LedgerTopStageProps) {
  const isBalanced =
    (reconciliation?.is_balanced ?? trialBalance?.is_balanced ?? true) &&
    (reconciliation?.unbalanced_journal_entries ?? 0) === 0 &&
    (reconciliation?.orphan_journal_entries ?? 0) === 0;

  const typeCounts = useMemo(() => {
    const counts: Record<"ALL" | AccountType, number> = {
      ALL: accounts.length,
      ASSET: 0,
      LIABILITY: 0,
      REVENUE: 0,
      EXPENSE: 0,
    };
    for (const a of accounts) {
      counts[a.account_type] += 1;
    }
    return counts;
  }, [accounts]);

  const filteredAccounts = useMemo(() => {
    if (accountTypeFilter === "ALL") return accounts;
    return accounts.filter((a) => a.account_type === accountTypeFilter);
  }, [accounts, accountTypeFilter]);

  const debitsMinor = trialBalance?.total_debits_minor ?? 0;
  const creditsMinor = trialBalance?.total_credits_minor ?? 0;
  const netDiffMinor = trialBalance?.net_difference_minor ?? 0;

  return (
    <div className="space-y-5">
      {/* Sculpted Vault Ledger Command Header */}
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
              "linear-gradient(90deg, transparent, rgba(16,185,129,0.6), rgba(56,189,248,0.45), transparent)",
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
                Append-only · INR paise
              </span>
              <SectionInfoButton
                title="Double-entry ledger"
                align="left"
                summary="Trapeza's immutable financial book of record. Balances are never overwritten in place—every payment, refund, and split appends balanced debit and credit legs."
                mechanism="Uses deterministic ascending row locks (ORDER BY id ASC FOR UPDATE) to prevent deadlocks and revokes UPDATE/DELETE grants from trapeza_app."
              />
            </div>

            <h1 className="font-display mt-2 text-2xl font-semibold text-slate-100">
              Double-entry ledger
            </h1>
            <p className="mt-0.5 text-xs text-slate-400">
              Live trial balance verification, polarity-aware chart of accounts,
              and interactive multi-leg journal inspection.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <motion.button
              type="button"
              whileTap={{ scale: 0.97 }}
              onClick={onReconcile}
              className="inline-flex items-center gap-1.5 rounded-lg border px-3 py-2 text-xs font-medium text-slate-200 transition hover:bg-slate-800"
              style={{
                backgroundColor: "var(--bg-canvas)",
                borderColor: "var(--border-strong)",
              }}
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${checkingRecon ? "animate-spin" : ""}`}
              />
              Reconcile
            </motion.button>

            {canCreateAccount && (
              <motion.button
                type="button"
                whileTap={{ scale: 0.97 }}
                onClick={onOpenAccountModal}
                className="inline-flex items-center gap-1.5 rounded-lg border px-3 py-2 text-xs font-medium text-slate-200 transition hover:bg-slate-800"
                style={{
                  backgroundColor: "var(--bg-canvas)",
                  borderColor: "var(--border-strong)",
                }}
              >
                <Plus className="h-3.5 w-3.5" />
                New account
              </motion.button>
            )}

            {canSplitTransfer && (
              <motion.button
                type="button"
                whileHover={{ y: -1 }}
                whileTap={{ scale: 0.98 }}
                onClick={onOpenSplitModal}
                className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-500 px-3.5 py-2 text-xs font-semibold text-slate-950 shadow-[0_8px_24px_-6px_rgba(16,185,129,0.55)] transition hover:bg-emerald-400"
              >
                <ArrowRightLeft className="h-3.5 w-3.5" />
                Run split settlement
              </motion.button>
            )}
          </div>
        </div>
      </motion.div>

      {/* Animated Zero-Sum Equilibrium Banner */}
      <SpotlightCard
        accent={isBalanced ? "emerald" : "rose"}
        delay={0.06}
        className="p-5"
      >
        <div className="grid items-center gap-5 lg:grid-cols-12">
          {/* Left: Verification Status + Info */}
          <div className="flex items-start gap-3.5 lg:col-span-5">
            <div
              className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border ${
                isBalanced
                  ? "border-emerald-500/35 bg-emerald-500/15 text-emerald-300"
                  : "border-rose-500/40 bg-rose-500/15 text-rose-300"
              }`}
            >
              {isBalanced ? (
                <ShieldCheck className="h-5 w-5" />
              ) : (
                <AlertTriangle className="h-5 w-5" />
              )}
            </div>

            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="font-display text-sm font-semibold text-slate-100">
                  {isBalanced
                    ? "Trial balance verified"
                    : "Reconciliation mismatch"}
                </h2>
                <span
                  className={`rounded-full border px-2 py-0.5 font-mono-tabular text-[10px] font-semibold ${
                    isBalanced
                      ? "border-emerald-500/35 bg-emerald-500/15 text-emerald-300"
                      : "border-rose-500/35 bg-rose-500/15 text-rose-300"
                  }`}
                >
                  Δ {formatINR(netDiffMinor)}
                </span>
                <SectionInfoButton
                  title="Trial balance & reconciliation"
                  align="left"
                  summary="Continuously audits every ledger line belonging to this merchant to prove that total Debits equal total Credits down to the last paise, with zero orphan or unbalanced journal entries."
                  mechanism="Executed both on-demand via GET /api/v1/ledger/reconciliation and periodically inside trapeza-worker across all tenants."
                />
              </div>

              <div className="mt-1.5 flex flex-wrap items-center gap-2 font-mono-tabular text-[11px] text-slate-400">
                <span className="rounded bg-[#0b0e14] px-2 py-0.5 text-slate-300">
                  Unbalanced: {reconciliation?.unbalanced_journal_entries ?? 0}
                </span>
                <span className="rounded bg-[#0b0e14] px-2 py-0.5 text-slate-300">
                  Orphans: {reconciliation?.orphan_journal_entries ?? 0}
                </span>
                {reconciliation?.checked_at && (
                  <span className="text-slate-500">
                    {formatDateTime(reconciliation.checked_at)}
                  </span>
                )}
              </div>
            </div>
          </div>

          {/* Center: Animated Zero-Sum Equilibrium Beam SVG */}
          <div className="hidden items-center justify-center lg:col-span-2 lg:flex">
            <svg
              viewBox="0 0 130 56"
              className="h-14 w-32"
              aria-label="Zero-sum ledger equilibrium beam"
            >
              {/* Fulcrum base */}
              <polygon
                points="65,30 56,48 74,48"
                fill="#1a2130"
                stroke={isBalanced ? "#10b981" : "#f43f5e"}
                strokeWidth="1.4"
              />
              <line
                x1="44"
                y1="48"
                x2="86"
                y2="48"
                stroke="rgba(255,255,255,0.18)"
                strokeWidth="1.5"
                strokeLinecap="round"
              />

              {/* Animated Balance Beam (tilts if unbalanced, locks level on 0Δ) */}
              <motion.g
                initial={{ rotate: -6 }}
                animate={{ rotate: isBalanced ? 0 : netDiffMinor > 0 ? -9 : 9 }}
                transition={{ type: "spring", stiffness: 220, damping: 18 }}
                style={{ originX: "65px", originY: "28px" }}
              >
                <line
                  x1="18"
                  y1="28"
                  x2="112"
                  y2="28"
                  stroke={isBalanced ? "#10b981" : "#f43f5e"}
                  strokeWidth="2.2"
                  strokeLinecap="round"
                />
                {/* Left Debit Pan */}
                <circle
                  cx="22"
                  cy="22"
                  r="6"
                  fill="rgba(56, 189, 248, 0.2)"
                  stroke="#38bdf8"
                  strokeWidth="1.5"
                />
                <text
                  x="22"
                  y="24.5"
                  textAnchor="middle"
                  fill="#bae6fd"
                  fontSize="6.5"
                  fontWeight="700"
                  fontFamily="var(--font-jetbrains), monospace"
                >
                  DR
                </text>

                {/* Right Credit Pan */}
                <circle
                  cx="108"
                  cy="22"
                  r="6"
                  fill="rgba(16, 185, 129, 0.2)"
                  stroke="#10b981"
                  strokeWidth="1.5"
                />
                <text
                  x="108"
                  y="24.5"
                  textAnchor="middle"
                  fill="#a7f3d0"
                  fontSize="6.5"
                  fontWeight="700"
                  fontFamily="var(--font-jetbrains), monospace"
                >
                  CR
                </text>
              </motion.g>

              <circle
                cx="65"
                cy="28"
                r="3.2"
                fill="#0b0e14"
                stroke={isBalanced ? "#10b981" : "#f43f5e"}
                strokeWidth="1.8"
              />
            </svg>
          </div>

          {/* Right: Rolling Cumulative Totals */}
          <div className="grid grid-cols-3 gap-3 lg:col-span-5">
            <div
              className="rounded-lg border px-3 py-2.5"
              style={{
                backgroundColor: "var(--bg-canvas)",
                borderColor: "var(--border-hairline)",
              }}
            >
              <p className="text-[10px] font-medium text-sky-300/90">
                Cumulative debits
              </p>
              <AnimatedINR
                valueMinor={debitsMinor}
                className="mt-1 block text-sm font-semibold text-slate-50 sm:text-base"
              />
            </div>

            <div
              className="rounded-lg border px-3 py-2.5"
              style={{
                backgroundColor: "var(--bg-canvas)",
                borderColor: "var(--border-hairline)",
              }}
            >
              <p className="text-[10px] font-medium text-emerald-300/90">
                Cumulative credits
              </p>
              <AnimatedINR
                valueMinor={creditsMinor}
                className="mt-1 block text-sm font-semibold text-slate-50 sm:text-base"
              />
            </div>

            <div
              className="rounded-lg border px-3 py-2.5"
              style={{
                backgroundColor: "var(--bg-canvas)",
                borderColor: "var(--border-hairline)",
              }}
            >
              <p className="text-[10px] font-medium text-slate-400">
                Entries / lines
              </p>
              <p className="mt-1 font-mono-tabular text-sm font-semibold text-slate-50 sm:text-base">
                {trialBalance?.journal_entry_count ?? 0}
                <span className="text-slate-500"> / </span>
                {trialBalance?.ledger_line_count ?? 0}
              </p>
            </div>
          </div>
        </div>
      </SpotlightCard>

      {/* Interactive Chart of Accounts (Balanced 4-Column Bento + Click-to-Filter) */}
      <section className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <h2 className="font-display text-base font-semibold text-slate-100">
                Chart of accounts
              </h2>
              <span className="rounded-full border border-white/10 bg-[#0b0e14] px-2 py-0.5 font-mono-tabular text-[11px] text-slate-300">
                {accounts.length} ledgers
              </span>
              <SectionInfoButton
                title="Chart of accounts"
                align="left"
                summary="Each merchant maintains isolated INR sub-ledgers. Click any account card to filter the Journal Entries explorer below to transactions touching that account."
                mechanism="Balances follow standard accounting polarity: ASSET and EXPENSE increase on DEBIT (DR - CR), while LIABILITY and REVENUE increase on CREDIT (CR - DR)."
              />
            </div>
            <p className="mt-0.5 text-xs text-slate-400">
              Click any account card to cross-filter the journal entries stream
              below.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {selectedAccountCode && (
              <button
                type="button"
                onClick={() => onSelectAccountCode(null)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-500/40 bg-emerald-500/15 px-2.5 py-1.5 font-mono-tabular text-[11px] font-medium text-emerald-200 transition hover:bg-emerald-500/25"
              >
                <Filter className="h-3 w-3" />
                {selectedAccountCode}
                <X className="h-3 w-3" />
              </button>
            )}

            {/* Sliding Polarity Filter Pills */}
            <div
              className="flex flex-wrap items-center gap-0.5 rounded-lg border p-0.5"
              style={{
                backgroundColor: "var(--bg-surface)",
                borderColor: "var(--border-hairline)",
              }}
            >
              {ACCOUNT_TYPE_FILTERS.map((f) => {
                const active = accountTypeFilter === f.value;
                return (
                  <button
                    key={f.value}
                    type="button"
                    onClick={() => onAccountTypeChange(f.value)}
                    className={`relative flex items-center gap-1 rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                      active
                        ? "text-slate-100"
                        : "text-slate-400 hover:text-slate-200"
                    }`}
                  >
                    {active && (
                      <motion.span
                        layoutId="ledger-account-type-pill"
                        transition={{
                          type: "spring",
                          stiffness: 420,
                          damping: 32,
                        }}
                        className="absolute inset-0 rounded-md border border-white/10 bg-[#1a2130]"
                      />
                    )}
                    <span className="relative z-10">{f.label}</span>
                    <span className="relative z-10 font-mono-tabular text-[10px] text-slate-500">
                      {typeCounts[f.value]}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        </div>

        {/* 4-Column Responsive Grid Eliminating 3+1 Orphan Void */}
        <div className="grid gap-3.5 sm:grid-cols-2 xl:grid-cols-4">
          {loadingAccounts
            ? Array.from({ length: 4 }).map((_, idx) => (
                <div
                  key={idx}
                  className="skeleton-pulse h-40 rounded-xl border"
                  style={{ borderColor: "var(--border-hairline)" }}
                />
              ))
            : filteredAccounts.map((acc, idx) => {
                const meta = POLARITY_META[acc.account_type];
                const isSelected = selectedAccountCode === acc.code;
                const flowTotal = Math.max(
                  1,
                  acc.total_debits_minor + acc.total_credits_minor
                );
                const drPct =
                  acc.total_debits_minor + acc.total_credits_minor === 0
                    ? 50
                    : Math.round((acc.total_debits_minor / flowTotal) * 100);
                const crPct = 100 - drPct;

                return (
                  <SpotlightCard
                    key={acc.id}
                    accent={meta.accent}
                    delay={0.08 + Math.min(idx * 0.04, 0.2)}
                    className={`cursor-pointer transition-all ${
                      isSelected
                        ? "ring-1 ring-emerald-400/70"
                        : "hover:-translate-y-0.5"
                    }`}
                  >
                    {/* Polarity Top Hairline */}
                    <div
                      className="pointer-events-none absolute inset-x-0 top-0 h-[2px] rounded-t-xl"
                      style={{
                        background: `linear-gradient(90deg, transparent, ${meta.topLine}, transparent)`,
                      }}
                    />

                    <button
                      type="button"
                      onClick={() =>
                        onSelectAccountCode(isSelected ? null : acc.code)
                      }
                      className="flex h-full w-full flex-col justify-between p-4 text-left"
                    >
                      <div>
                        <div className="flex items-start justify-between gap-2">
                          <span className="truncate font-mono-tabular text-[10px] font-medium text-slate-400">
                            {acc.code}
                          </span>
                          <span
                            className={`inline-flex shrink-0 items-center rounded border px-1.5 py-0.5 font-mono-tabular text-[9px] font-semibold ${meta.badgeClass}`}
                          >
                            {acc.account_type}
                          </span>
                        </div>

                        <p className="mt-1.5 line-clamp-1 text-sm font-semibold text-slate-100">
                          {acc.name}
                        </p>

                        <div className="mt-3">
                          <AnimatedINR
                            valueMinor={acc.balance_minor}
                            className="text-2xl font-semibold tracking-tight text-slate-50"
                          />
                        </div>
                      </div>

                      <div className="mt-4 space-y-2">
                        {/* Visual DR vs CR Activity Proportion Bar */}
                        <div className="flex h-1.5 w-full overflow-hidden rounded-full bg-slate-800/90">
                          <motion.div
                            initial={{ width: 0 }}
                            animate={{
                              width:
                                acc.total_debits_minor +
                                  acc.total_credits_minor ===
                                0
                                  ? "0%"
                                  : `${drPct}%`,
                            }}
                            transition={{ duration: 0.55, ease: EASE_VAULT }}
                            className="h-full bg-sky-400/85"
                          />
                          <motion.div
                            initial={{ width: 0 }}
                            animate={{
                              width:
                                acc.total_debits_minor +
                                  acc.total_credits_minor ===
                                0
                                  ? "0%"
                                  : `${crPct}%`,
                            }}
                            transition={{ duration: 0.55, ease: EASE_VAULT }}
                            className="h-full bg-emerald-400/85"
                          />
                        </div>

                        <div className="flex items-center justify-between font-mono-tabular text-[10px] text-slate-400">
                          <span className="text-sky-300/90">
                            DR {formatINR(acc.total_debits_minor, false)}
                          </span>
                          <span className="text-slate-600">{meta.formula}</span>
                          <span className="text-emerald-300/90">
                            CR {formatINR(acc.total_credits_minor, false)}
                          </span>
                        </div>

                        {acc.sub_entity_ref ? (
                          <div
                            className="inline-flex max-w-full items-center gap-1 rounded border px-2 py-0.5 font-mono-tabular text-[10px] text-slate-300"
                            style={{
                              backgroundColor: "var(--bg-canvas)",
                              borderColor: "var(--border-hairline)",
                            }}
                          >
                            <Layers className="h-3 w-3 shrink-0 text-slate-500" />
                            <span className="truncate">{acc.sub_entity_ref}</span>
                          </div>
                        ) : (
                          <div className="flex items-center justify-between font-mono-tabular text-[10px] text-slate-500">
                            <span>
                              {isSelected
                                ? "Filtering journal below"
                                : "Click to filter journal"}
                            </span>
                            <span className="text-emerald-400/80">
                              {isSelected ? "Active" : "→"}
                            </span>
                          </div>
                        )}
                      </div>
                    </button>
                  </SpotlightCard>
                );
              })}
        </div>
      </section>
    </div>
  );
}