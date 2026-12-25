"use client";

import { AnimatePresence, motion } from "framer-motion";
import {
  ArrowRight,
  Check,
  CheckCircle2,
  Copy,
  KeyRound,
  Scale,
  ShieldCheck,
} from "lucide-react";
import { useState } from "react";

import { EASE_VAULT, SpotlightCard } from "@/components/OverviewPrimitives";
import { SectionInfoButton } from "@/components/SectionInfoButton";
import { formatDateTime, formatINR, formatShortId } from "@/lib/format";
import type { JournalEntryDetail } from "@/lib/types";

const REF_BADGE_STYLES: Record<JournalEntryDetail["reference_type"], string> = {
  PAYMENT: "border-emerald-500/35 bg-emerald-500/15 text-emerald-200",
  REFUND: "border-amber-500/35 bg-amber-500/15 text-amber-200",
  SPLIT_TRANSFER: "border-sky-500/35 bg-sky-500/15 text-sky-200",
  PAYOUT: "border-slate-500/40 bg-slate-700/40 text-slate-200",
  ADJUSTMENT: "border-rose-500/35 bg-rose-500/15 text-rose-200",
};

interface JournalEntryVisualizerProps {
  entry: JournalEntryDetail | null;
}

export function JournalEntryVisualizer({ entry }: JournalEntryVisualizerProps) {
  const [copiedField, setCopiedField] = useState<string | null>(null);

  async function copyText(field: string, value: string) {
    await navigator.clipboard.writeText(value);
    setCopiedField(field);
    setTimeout(
      () => setCopiedField((prev) => (prev === field ? null : prev)),
      1600
    );
  }

  return (
    <SpotlightCard accent="emerald" delay={0.22} className="h-full p-5">
      <div className="mb-4 flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <h2 className="font-display text-base font-semibold text-slate-100">
            Balanced leg visualizer
          </h2>
          <SectionInfoButton
            title="Balanced leg visualizer"
            align="left"
            summary="Visualizes how every rupee flows from DEBIT accounts on the left through Trapeza's zero-sum verifier into CREDIT accounts on the right. Every journal entry must contain at least 2 legs and sum to exact zero variance."
            mechanism="Protected by PostgreSQL's DEFERRABLE INITIALLY DEFERRED trigger (trg_enforce_journal_zero_sum) and revoked UPDATE/DELETE privileges on journal_entries and ledger_lines."
          />
        </div>
        {entry && (
          <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-0.5 font-mono-tabular text-[11px] font-medium text-emerald-300">
            <ShieldCheck className="h-3.5 w-3.5" />
            Immutable · 0Δ
          </span>
        )}
      </div>

      <AnimatePresence mode="wait">
        {!entry ? (
          <motion.div
            key="empty-entry"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="flex min-h-[420px] flex-col items-center justify-center rounded-xl border border-dashed text-center"
            style={{
              backgroundColor: "var(--bg-canvas)",
              borderColor: "var(--border-hairline)",
            }}
          >
            <Scale className="h-9 w-9 text-slate-600" />
            <p className="mt-3 text-sm font-medium text-slate-300">
              Select a journal entry
            </p>
            <p className="mt-1 max-w-xs text-xs text-slate-500">
              Inspect every balanced DEBIT and CREDIT line posted inside an ACID
              PostgreSQL transaction.
            </p>
          </motion.div>
        ) : (
          <motion.div
            key={entry.id}
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -6 }}
            transition={{ duration: 0.2, ease: EASE_VAULT }}
            className="space-y-5"
          >
            {/* Entry Headline & Posted Volume */}
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span
                    className={`inline-flex items-center rounded border px-2 py-0.5 font-mono-tabular text-[10px] font-semibold ${REF_BADGE_STYLES[entry.reference_type]}`}
                  >
                    {entry.reference_type}
                  </span>
                  <span className="rounded border border-white/10 bg-[#0b0e14] px-1.5 py-0.5 font-mono-tabular text-[10px] text-slate-300">
                    {entry.mode}
                  </span>
                  <span className="inline-flex items-center gap-1 font-mono-tabular text-[11px] text-emerald-400">
                    <CheckCircle2 className="h-3.5 w-3.5" />
                    {entry.lines.length} legs verified
                  </span>
                </div>

                <h3 className="mt-2 break-words font-display text-lg font-semibold text-slate-50">
                  {entry.description}
                </h3>

                <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 font-mono-tabular text-[11px] text-slate-400">
                  <button
                    type="button"
                    onClick={() => void copyText("entry-id", entry.id)}
                    className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 transition hover:bg-white/10 hover:text-slate-100"
                    title="Copy full Journal Entry UUID"
                  >
                    <span>Entry {formatShortId(entry.id)}</span>
                    {copiedField === "entry-id" ? (
                      <Check className="h-3 w-3 text-emerald-400" />
                    ) : (
                      <Copy className="h-3 w-3 opacity-60" />
                    )}
                  </button>
                  <span className="text-slate-700">·</span>
                  <span>{formatDateTime(entry.posted_at)}</span>
                </div>
              </div>

              <div className="text-right">
                <p className="text-[11px] text-slate-400">Posted volume</p>
                <p className="font-mono-tabular text-2xl font-semibold text-slate-50">
                  {formatINR(entry.total_debits_minor)}
                </p>
                <p className="font-mono-tabular text-[10px] text-slate-500">
                  {entry.total_debits_minor.toLocaleString("en-IN")} paise
                </p>
              </div>
            </div>

            {/* Interactive Double-Entry Money-Flow Schematic (DEBIT -> 0Δ Hub -> CREDIT) */}
            {(() => {
              const debitLines = entry.lines.filter(
                (l) => l.direction === "DEBIT"
              );
              const creditLines = entry.lines.filter(
                (l) => l.direction === "CREDIT"
              );
              const totalMinor = Math.max(1, entry.total_debits_minor);
              const netVariance =
                entry.total_debits_minor - entry.total_credits_minor;

              return (
                <div
                  className="vault-dot-grid rounded-xl border p-4"
                  style={{
                    backgroundColor: "var(--bg-canvas)",
                    borderColor: "var(--border-hairline)",
                  }}
                >
                  <div className="mb-3 flex items-center justify-between text-[11px]">
                    <span className="font-mono-tabular font-medium text-sky-300">
                      DEBIT LEGS ({debitLines.length})
                    </span>
                    <span className="font-mono-tabular text-slate-500">
                      DOUBLE-ENTRY FLOW
                    </span>
                    <span className="font-mono-tabular font-medium text-emerald-300">
                      CREDIT LEGS ({creditLines.length})
                    </span>
                  </div>

                  <div className="grid items-center gap-3 md:grid-cols-11">
                    {/* Left Column: Debit Source Nodes */}
                    <div className="space-y-2 md:col-span-4">
                      {debitLines.map((line, i) => {
                        const pct = Math.round(
                          (line.amount_minor / totalMinor) * 1000
                        ) / 10;
                        return (
                          <motion.div
                            key={line.id}
                            initial={{ opacity: 0, x: -10 }}
                            animate={{ opacity: 1, x: 0 }}
                            transition={{
                              duration: 0.24,
                              delay: i * 0.05,
                              ease: EASE_VAULT,
                            }}
                            className="rounded-lg border border-sky-500/30 bg-[#121722]/95 p-2.5"
                          >
                            <div className="flex items-center justify-between gap-2">
                              <span className="truncate font-mono-tabular text-[10px] font-semibold text-sky-300">
                                {line.account_code}
                              </span>
                              <span className="font-mono-tabular text-[10px] text-slate-400">
                                {pct}%
                              </span>
                            </div>
                            <p className="mt-0.5 truncate text-[11px] text-slate-300">
                              {line.account_name}
                            </p>
                            <p className="mt-1 font-mono-tabular text-xs font-semibold text-slate-50">
                              {formatINR(line.amount_minor)}
                            </p>
                          </motion.div>
                        );
                      })}
                    </div>

                    {/* Center Column: Animated Flow Bridge & Zero-Sum Lock Hub */}
                    <div className="flex flex-col items-center justify-center py-1 md:col-span-3">
                      <div className="flex w-full items-center justify-center gap-1.5">
                        <div className="hidden h-px flex-1 bg-gradient-to-r from-sky-500/60 to-emerald-400/70 md:block" />
                        <ArrowRight className="h-3.5 w-3.5 shrink-0 text-sky-400 md:hidden" />

                        <motion.div
                          initial={{ scale: 0.85, opacity: 0 }}
                          animate={{ scale: 1, opacity: 1 }}
                          transition={{
                            type: "spring",
                            stiffness: 340,
                            damping: 22,
                          }}
                          className="relative flex flex-col items-center rounded-xl border border-emerald-500/45 bg-emerald-500/10 px-3 py-2 text-center shadow-[0_0_24px_rgba(16,185,129,0.18)]"
                        >
                          <span className="font-mono-tabular text-[10px] font-semibold text-emerald-300">
                            DR = CR
                          </span>
                          <span className="mt-0.5 font-mono-tabular text-xs font-bold text-slate-50">
                            Δ {formatINR(netVariance)}
                          </span>
                        </motion.div>

                        <div className="hidden h-px flex-1 bg-gradient-to-r from-emerald-400/70 to-emerald-500/60 md:block" />
                        <ArrowRight className="h-3.5 w-3.5 shrink-0 text-emerald-400 md:hidden" />
                      </div>
                      <p className="mt-1.5 font-mono-tabular text-[10px] text-slate-500">
                        PG Trigger Verified
                      </p>
                    </div>

                    {/* Right Column: Credit Destination Nodes */}
                    <div className="space-y-2 md:col-span-4">
                      {creditLines.map((line, i) => {
                        const pct = Math.round(
                          (line.amount_minor / totalMinor) * 1000
                        ) / 10;
                        return (
                          <motion.div
                            key={line.id}
                            initial={{ opacity: 0, x: 10 }}
                            animate={{ opacity: 1, x: 0 }}
                            transition={{
                              duration: 0.24,
                              delay: i * 0.05,
                              ease: EASE_VAULT,
                            }}
                            className="rounded-lg border border-emerald-500/30 bg-[#121722]/95 p-2.5"
                          >
                            <div className="flex items-center justify-between gap-2">
                              <span className="truncate font-mono-tabular text-[10px] font-semibold text-emerald-300">
                                {line.account_code}
                              </span>
                              <span className="font-mono-tabular text-[10px] text-slate-400">
                                {pct}%
                              </span>
                            </div>
                            <p className="mt-0.5 truncate text-[11px] text-slate-300">
                              {line.account_name}
                            </p>
                            <p className="mt-1 font-mono-tabular text-xs font-semibold text-slate-50">
                              {formatINR(line.amount_minor)}
                            </p>
                          </motion.div>
                        );
                      })}
                    </div>
                  </div>
                </div>
              );
            })()}

            {/* Idempotency Key Metadata Pill */}
            <div
              className="flex flex-wrap items-center justify-between gap-2 rounded-lg border px-3.5 py-2.5 text-xs"
              style={{
                backgroundColor: "var(--bg-canvas)",
                borderColor: "var(--border-hairline)",
              }}
            >
              <div className="flex min-w-0 items-center gap-2">
                <KeyRound className="h-3.5 w-3.5 shrink-0 text-slate-400" />
                <span className="text-slate-400">Idempotency key:</span>
                <code className="truncate font-mono-tabular text-[11px] text-slate-200">
                  {entry.idempotency_key}
                </code>
              </div>
              <button
                type="button"
                onClick={() => void copyText("idem-key", entry.idempotency_key)}
                className="inline-flex shrink-0 items-center gap-1 rounded border border-white/10 px-2 py-0.5 text-[10px] text-slate-300 transition hover:bg-white/10"
              >
                {copiedField === "idem-key" ? (
                  <Check className="h-3 w-3 text-emerald-400" />
                ) : (
                  <Copy className="h-3 w-3" />
                )}
                {copiedField === "idem-key" ? "Copied" : "Copy"}
              </button>
            </div>

            {/* Detailed Balanced Ledger Lines Table with Proportional Share Bars */}
            <div
              className="overflow-x-auto rounded-xl border"
              style={{ borderColor: "var(--border-hairline)" }}
            >
              <table className="w-full text-left text-xs">
                <thead>
                  <tr
                    className="border-b text-slate-400"
                    style={{
                      backgroundColor: "var(--bg-canvas)",
                      borderColor: "var(--border-hairline)",
                    }}
                  >
                    <th className="px-4 py-2.5 font-medium">Account & share</th>
                    <th className="px-3 py-2.5 font-medium">Leg</th>
                    <th className="px-3 py-2.5 text-right font-medium">
                      Debit (INR)
                    </th>
                    <th className="px-4 py-2.5 text-right font-medium">
                      Credit (INR)
                    </th>
                  </tr>
                </thead>
                <tbody
                  className="divide-y"
                  style={{ borderColor: "var(--border-hairline)" }}
                >
                  {entry.lines.map((line) => {
                    const isDebit = line.direction === "DEBIT";
                    const pct = Math.max(
                      2,
                      Math.round(
                        (line.amount_minor /
                          Math.max(1, entry.total_debits_minor)) *
                          100
                      )
                    );
                    return (
                      <tr
                        key={line.id}
                        className="transition hover:bg-white/[0.025]"
                      >
                        <td className="px-4 py-3">
                          <p className="font-medium text-slate-100">
                            {line.account_name}
                          </p>
                          <p className="mt-0.5 font-mono-tabular text-[11px] text-slate-500">
                            {line.account_code} · {line.account_type}
                          </p>
                          <div className="mt-1.5 h-1 w-28 overflow-hidden rounded-full bg-slate-800">
                            <motion.div
                              initial={{ width: 0 }}
                              animate={{ width: `${pct}%` }}
                              transition={{ duration: 0.45, ease: EASE_VAULT }}
                              className={
                                isDebit ? "h-full bg-sky-400" : "h-full bg-emerald-400"
                              }
                            />
                          </div>
                        </td>
                        <td className="px-3 py-3">
                          <span
                            className={`inline-flex rounded border px-2 py-0.5 font-mono-tabular text-[10px] font-semibold ${
                              isDebit
                                ? "border-sky-500/35 bg-sky-500/15 text-sky-200"
                                : "border-emerald-500/35 bg-emerald-500/15 text-emerald-200"
                            }`}
                          >
                            {line.direction}
                          </span>
                        </td>
                        <td className="px-3 py-3 text-right font-mono-tabular">
                          {isDebit ? (
                            <div>
                              <p className="font-semibold text-sky-200">
                                {formatINR(line.amount_minor)}
                              </p>
                              <p className="text-[10px] text-slate-500">
                                {line.amount_minor.toLocaleString("en-IN")} p
                              </p>
                            </div>
                          ) : (
                            <span className="text-slate-600">—</span>
                          )}
                        </td>
                        <td className="px-4 py-3 text-right font-mono-tabular">
                          {!isDebit ? (
                            <div>
                              <p className="font-semibold text-emerald-200">
                                {formatINR(line.amount_minor)}
                              </p>
                              <p className="text-[10px] text-slate-500">
                                {line.amount_minor.toLocaleString("en-IN")} p
                              </p>
                            </div>
                          ) : (
                            <span className="text-slate-600">—</span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
                <tfoot>
                  <tr
                    className="border-t font-mono-tabular font-semibold text-slate-100"
                    style={{
                      backgroundColor: "var(--bg-canvas)",
                      borderColor: "var(--border-strong)",
                    }}
                  >
                    <td colSpan={2} className="px-4 py-2.5 text-slate-300">
                      Entry total ({entry.lines.length} legs)
                    </td>
                    <td className="px-3 py-2.5 text-right text-sky-300">
                      {formatINR(entry.total_debits_minor)}
                    </td>
                    <td className="px-4 py-2.5 text-right text-emerald-300">
                      {formatINR(entry.total_credits_minor)}
                    </td>
                  </tr>
                </tfoot>
              </table>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </SpotlightCard>
  );
}