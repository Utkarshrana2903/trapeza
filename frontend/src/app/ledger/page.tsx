"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AnimatePresence, motion } from "framer-motion";
import {
  ArrowRightLeft,
  Filter,
  Plus,
  Search,
  Trash2,
  X,
} from "lucide-react";
import { FormEvent, useMemo, useState } from "react";

import { JournalEntryVisualizer } from "@/components/JournalEntryVisualizer";
import { LedgerTopStage } from "@/components/LedgerTopStage";
import { EASE_VAULT, SpotlightCard } from "@/components/OverviewPrimitives";
import { SectionInfoButton } from "@/components/SectionInfoButton";
import { apiFetch } from "@/lib/api";
import { formatDateTime, formatINR, makeIdempotencyKey } from "@/lib/format";
import type {
  AccountType,
  JournalEntryDetail,
  LedgerAccountBalance,
  ReconciliationReport,
  TrialBalance,
} from "@/lib/types";
import { useAuthStore } from "@/store/authStore";

type RefTypeFilter =
  | "ALL"
  | "PAYMENT"
  | "REFUND"
  | "SPLIT_TRANSFER"
  | "PAYOUT"
  | "ADJUSTMENT";

interface SplitDraftRow {
  id: string;
  destination_account_code: string;
  amount_rupees: string;
}

interface SplitTransferResponse {
  journal_entry_id: string;
  reference_id: string;
  source_account_code: string;
  total_amount_minor: number;
  currency: string;
}

const REF_TYPE_FILTERS: Array<{ label: string; value: RefTypeFilter }> = [
  { label: "All", value: "ALL" },
  { label: "Payments", value: "PAYMENT" },
  { label: "Refunds", value: "REFUND" },
  { label: "Splits", value: "SPLIT_TRANSFER" },
];

const REF_META: Record<
  JournalEntryDetail["reference_type"],
  { badge: string; rail: string }
> = {
  PAYMENT: {
    badge: "border-emerald-500/35 bg-emerald-500/15 text-emerald-200",
    rail: "#10b981",
  },
  REFUND: {
    badge: "border-amber-500/35 bg-amber-500/15 text-amber-200",
    rail: "#f59e0b",
  },
  SPLIT_TRANSFER: {
    badge: "border-sky-500/35 bg-sky-500/15 text-sky-200",
    rail: "#38bdf8",
  },
  PAYOUT: {
    badge: "border-slate-500/40 bg-slate-700/40 text-slate-200",
    rail: "#94a3b8",
  },
  ADJUSTMENT: {
    badge: "border-rose-500/35 bg-rose-500/15 text-rose-200",
    rail: "#f43f5e",
  },
};

export default function LedgerExplorerPage() {
  const queryClient = useQueryClient();
  const activeMerchantId = useAuthStore((s) => s.activeMerchantId);
  const user = useAuthStore((s) => s.user);
  const activeMembership = user?.memberships.find(
    (m) => m.merchant_id === activeMerchantId
  );
  const role = activeMembership?.role ?? "DEVELOPER";
  const merchantName = activeMembership?.merchant_name ?? "Merchant workspace";
  const canCreateAccount =
    role === "OWNER" || role === "FINANCE" || role === "DEVELOPER";
  const canSplitTransfer = role === "OWNER" || role === "FINANCE";

  // Interactive Filters
  const [accountTypeFilter, setAccountTypeFilter] = useState<
    "ALL" | AccountType
  >("ALL");
  const [selectedAccountCode, setSelectedAccountCode] = useState<string | null>(
    null
  );
  const [refTypeFilter, setRefTypeFilter] = useState<RefTypeFilter>("ALL");
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedEntryId, setSelectedEntryId] = useState<string | null>(null);

  // Create Account Modal State
  const [showAccountModal, setShowAccountModal] = useState(false);
  const [accCode, setAccCode] = useState("");
  const [accName, setAccName] = useState("");
  const [accType, setAccType] = useState<AccountType>("LIABILITY");
  const [accSubRef, setAccSubRef] = useState("");
  const [accError, setAccError] = useState<string | null>(null);

  // Multi-Party Split Settlement Modal State
  const [showSplitModal, setShowSplitModal] = useState(false);
  const [splitRefId, setSplitRefId] = useState("");
  const [splitDescription, setSplitDescription] = useState("");
  const [splitSourceCode, setSplitSourceCode] = useState(
    "2000_MERCHANT_PAYABLE"
  );
  const [enforceSourceBalance, setEnforceSourceBalance] = useState(true);
  const [splitRows, setSplitRows] = useState<SplitDraftRow[]>([]);
  const [splitError, setSplitError] = useState<string | null>(null);

  const { data: accounts = [], isLoading: loadingAccounts } = useQuery({
    queryKey: ["ledger-accounts", activeMerchantId],
    queryFn: () =>
      apiFetch<LedgerAccountBalance[]>("/ledger/accounts?currency=INR"),
    enabled: Boolean(activeMerchantId),
  });

  const { data: journalEntries = [], isLoading: loadingEntries } = useQuery({
    queryKey: ["journal-entries", activeMerchantId],
    queryFn: () =>
      apiFetch<JournalEntryDetail[]>("/ledger/journal-entries?limit=100"),
    enabled: Boolean(activeMerchantId),
  });

  const { data: trialBalance } = useQuery({
    queryKey: ["trial-balance", activeMerchantId],
    queryFn: () => apiFetch<TrialBalance>("/ledger/trial-balance?currency=INR"),
    enabled: Boolean(activeMerchantId),
  });

  const { data: reconciliation, isFetching: checkingRecon } = useQuery({
    queryKey: ["ledger-reconciliation", activeMerchantId],
    queryFn: () =>
      apiFetch<ReconciliationReport>("/ledger/reconciliation?currency=INR"),
    enabled: Boolean(activeMerchantId),
  });

  const createAccountMutation = useMutation({
    mutationFn: async () =>
      apiFetch<LedgerAccountBalance>("/ledger/accounts", {
        method: "POST",
        body: JSON.stringify({
          code: accCode.trim().toUpperCase(),
          name: accName.trim(),
          account_type: accType,
          sub_entity_ref: accSubRef.trim() || null,
          currency: "INR",
        }),
      }),
    onSuccess: () => {
      setShowAccountModal(false);
      setAccCode("");
      setAccName("");
      setAccSubRef("");
      setAccError(null);
      void queryClient.invalidateQueries({ queryKey: ["ledger-accounts"] });
    },
    onError: (err) => {
      setAccError(
        err instanceof Error ? err.message : "Unable to create account"
      );
    },
  });

  const splitTransferMutation = useMutation({
    mutationFn: async (payload: {
      reference_id: string;
      description: string;
      source_account_code: string;
      currency: string;
      enforce_source_balance: boolean;
      allocations: Array<{
        destination_account_code: string;
        amount_minor: number;
      }>;
    }) =>
      apiFetch<SplitTransferResponse>("/transfers", {
        method: "POST",
        idempotencyKey: makeIdempotencyKey("ui_split"),
        body: JSON.stringify(payload),
      }),
    onSuccess: (created) => {
      setShowSplitModal(false);
      setSplitError(null);
      setSelectedAccountCode(null);
      setSelectedEntryId(created.journal_entry_id);
      void queryClient.invalidateQueries({ queryKey: ["ledger-accounts"] });
      void queryClient.invalidateQueries({ queryKey: ["journal-entries"] });
      void queryClient.invalidateQueries({ queryKey: ["trial-balance"] });
      void queryClient.invalidateQueries({
        queryKey: ["ledger-reconciliation"],
      });
      void queryClient.invalidateQueries({ queryKey: ["webhook-events"] });
    },
    onError: (err) => {
      setSplitError(
        err instanceof Error ? err.message : "Split settlement failed"
      );
    },
  });

  const refCounts = useMemo(() => {
    const counts: Record<RefTypeFilter, number> = {
      ALL: 0,
      PAYMENT: 0,
      REFUND: 0,
      SPLIT_TRANSFER: 0,
      PAYOUT: 0,
      ADJUSTMENT: 0,
    };
    for (const je of journalEntries) {
      if (
        selectedAccountCode &&
        !je.lines.some((ln) => ln.account_code === selectedAccountCode)
      ) {
        continue;
      }
      counts.ALL += 1;
      counts[je.reference_type] += 1;
    }
    return counts;
  }, [journalEntries, selectedAccountCode]);

  const filteredEntries = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return journalEntries.filter((je) => {
      if (
        selectedAccountCode &&
        !je.lines.some((ln) => ln.account_code === selectedAccountCode)
      ) {
        return false;
      }
      if (refTypeFilter !== "ALL" && je.reference_type !== refTypeFilter) {
        return false;
      }
      if (!q) return true;
      return (
        je.id.toLowerCase().includes(q) ||
        je.reference_id.toLowerCase().includes(q) ||
        je.description.toLowerCase().includes(q) ||
        je.idempotency_key.toLowerCase().includes(q) ||
        je.lines.some(
          (ln) =>
            ln.account_code.toLowerCase().includes(q) ||
            ln.account_name.toLowerCase().includes(q)
        )
      );
    });
  }, [journalEntries, selectedAccountCode, refTypeFilter, searchQuery]);

  const activeEntry = useMemo(() => {
    if (filteredEntries.length === 0) return null;
    if (selectedEntryId) {
      const matched = filteredEntries.find((e) => e.id === selectedEntryId);
      if (matched) return matched;
    }
    return filteredEntries[0];
  }, [filteredEntries, selectedEntryId]);

  const hasDromikosSubAccounts = useMemo(() => {
    const codes = new Set(accounts.map((a) => a.code));
    return (
      codes.has("2100_RESTAURANT_TRUFFLES") &&
      codes.has("2200_RIDER_VIKRAM") &&
      codes.has("4100_DROMIKOS_COMMISSION")
    );
  }, [accounts]);

  const destinationAccountOptions = useMemo(
    () => accounts.filter((a) => a.code !== splitSourceCode && a.is_active),
    [accounts, splitSourceCode]
  );

  const splitTotalMinor = useMemo(() => {
    return splitRows.reduce((sum, row) => {
      const val = Number.parseFloat(row.amount_rupees);
      if (!Number.isFinite(val) || val <= 0) return sum;
      return sum + Math.round(val * 100);
    }, 0);
  }, [splitRows]);

  const selectedSourceAccount = useMemo(
    () => accounts.find((a) => a.code === splitSourceCode) ?? null,
    [accounts, splitSourceCode]
  );

  function openSplitModal() {
    setSplitError(null);
    const shortRand = Math.random().toString(16).slice(2, 8);
    if (hasDromikosSubAccounts) {
      setSplitSourceCode("2000_MERCHANT_PAYABLE");
      setSplitRefId(`drm_order_${shortRand}`);
      setSplitDescription("Delivered order multi-party split settlement");
      setSplitRows([
        {
          id: "r1",
          destination_account_code: "2100_RESTAURANT_TRUFFLES",
          amount_rupees: "780.00",
        },
        {
          id: "r2",
          destination_account_code: "2200_RIDER_VIKRAM",
          amount_rupees: "100.00",
        },
        {
          id: "r3",
          destination_account_code: "4100_DROMIKOS_COMMISSION",
          amount_rupees: "100.00",
        },
      ]);
    } else {
      const fallbackSrc =
        accounts.find((a) => a.code === "2000_MERCHANT_PAYABLE")?.code ??
        accounts[0]?.code ??
        "2000_MERCHANT_PAYABLE";
      const fallbackDest =
        accounts.find((a) => a.code !== fallbackSrc)?.code ?? "";
      setSplitSourceCode(fallbackSrc);
      setSplitRefId(`trf_${shortRand}`);
      setSplitDescription("Internal settlement allocation");
      setSplitRows(
        fallbackDest
          ? [
              {
                id: "r1",
                destination_account_code: fallbackDest,
                amount_rupees: "100.00",
              },
            ]
          : []
      );
    }
    setShowSplitModal(true);
  }

  function applyDromikosPreset() {
    setSplitSourceCode("2000_MERCHANT_PAYABLE");
    setSplitDescription("Dromikos ₹1,000 capture -> ₹980 net split on DELIVERED");
    setSplitRows([
      {
        id: `rest_${Date.now()}`,
        destination_account_code: "2100_RESTAURANT_TRUFFLES",
        amount_rupees: "780.00",
      },
      {
        id: `rider_${Date.now() + 1}`,
        destination_account_code: "2200_RIDER_VIKRAM",
        amount_rupees: "100.00",
      },
      {
        id: `comm_${Date.now() + 2}`,
        destination_account_code: "4100_DROMIKOS_COMMISSION",
        amount_rupees: "100.00",
      },
    ]);
    setSplitError(null);
  }

  function addSplitRow() {
    const used = new Set(splitRows.map((r) => r.destination_account_code));
    const nextAcc =
      destinationAccountOptions.find((a) => !used.has(a.code)) ??
      destinationAccountOptions[0];
    if (!nextAcc) return;
    setSplitRows((prev) => [
      ...prev,
      {
        id: `row_${Date.now()}_${prev.length}`,
        destination_account_code: nextAcc.code,
        amount_rupees: "50.00",
      },
    ]);
  }

  function submitSplit(e: FormEvent) {
    e.preventDefault();
    setSplitError(null);
    if (splitRows.length === 0) {
      setSplitError("Add at least one destination allocation leg.");
      return;
    }

    const allocations: Array<{
      destination_account_code: string;
      amount_minor: number;
    }> = [];

    for (const row of splitRows) {
      const parsed = Number.parseFloat(row.amount_rupees);
      if (!Number.isFinite(parsed) || parsed <= 0) {
        setSplitError("Every split allocation must be a positive INR amount.");
        return;
      }
      if (
        !row.destination_account_code ||
        row.destination_account_code === splitSourceCode
      ) {
        setSplitError(
          "Destination accounts must differ from the source account."
        );
        return;
      }
      allocations.push({
        destination_account_code: row.destination_account_code,
        amount_minor: Math.round(parsed * 100),
      });
    }

    splitTransferMutation.mutate({
      reference_id: splitRefId.trim(),
      description: splitDescription.trim(),
      source_account_code: splitSourceCode,
      currency: "INR",
      enforce_source_balance: enforceSourceBalance,
      allocations,
    });
  }

  function submitCreateAccount(e: FormEvent) {
    e.preventDefault();
    setAccError(null);
    if (accCode.trim().length < 2 || accName.trim().length < 2) {
      setAccError("Account code and name must be at least 2 characters.");
      return;
    }
    createAccountMutation.mutate();
  }

  return (
    <div className="space-y-6">
      <LedgerTopStage
        merchantName={merchantName}
        accounts={accounts}
        loadingAccounts={loadingAccounts}
        trialBalance={trialBalance}
        reconciliation={reconciliation}
        checkingRecon={checkingRecon}
        canCreateAccount={canCreateAccount}
        canSplitTransfer={canSplitTransfer}
        accountTypeFilter={accountTypeFilter}
        selectedAccountCode={selectedAccountCode}
        onAccountTypeChange={setAccountTypeFilter}
        onSelectAccountCode={(code) => {
          setSelectedAccountCode(code);
          setSelectedEntryId(null);
        }}
        onReconcile={() => {
          void queryClient.invalidateQueries({ queryKey: ["ledger-accounts"] });
          void queryClient.invalidateQueries({ queryKey: ["journal-entries"] });
          void queryClient.invalidateQueries({ queryKey: ["trial-balance"] });
          void queryClient.invalidateQueries({
            queryKey: ["ledger-reconciliation"],
          });
        }}
        onOpenAccountModal={() => {
          setAccError(null);
          setShowAccountModal(true);
        }}
        onOpenSplitModal={openSplitModal}
      />

      {/* Split-Pane Journal Entries Stream + Double-Entry Money-Flow Visualizer */}
      <section className="grid gap-4 lg:grid-cols-12">
        {/* Left Pane: Journal Entries Stream */}
        <SpotlightCard
          accent="sky"
          delay={0.18}
          className="flex flex-col lg:col-span-5"
        >
          <div
            className="space-y-3 border-b p-4"
            style={{ borderColor: "var(--border-hairline)" }}
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <h2 className="font-display text-base font-semibold text-slate-100">
                  Journal entries
                </h2>
                <SectionInfoButton
                  title="Immutable journal stream"
                  align="left"
                  summary="Chronological list of every committed financial event (captures, refunds, and multi-party splits). Click any entry to inspect its debit and credit flow on the right."
                  mechanism="Each entry is bound to a unique idempotency_key per merchant so retries can never double-post money."
                />
              </div>
              <span className="rounded-full border border-white/10 bg-[#0b0e14] px-2 py-0.5 font-mono-tabular text-[11px] text-slate-400">
                {filteredEntries.length} shown
              </span>
            </div>

            {selectedAccountCode && (
              <div className="flex items-center justify-between rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-1.5 text-[11px] text-emerald-200">
                <span className="flex items-center gap-1.5 font-mono-tabular">
                  <Filter className="h-3 w-3 text-emerald-400" />
                  Account: {selectedAccountCode}
                </span>
                <button
                  type="button"
                  onClick={() => setSelectedAccountCode(null)}
                  className="rounded p-0.5 hover:bg-emerald-500/20"
                >
                  <X className="h-3 w-3" />
                </button>
              </div>
            )}

            <div className="relative">
              <Search className="pointer-events-none absolute left-3 top-2.5 h-3.5 w-3.5 text-slate-400" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Filter by reference, account, or key..."
                className="w-full rounded-lg border py-2 pl-9 pr-3 text-xs text-slate-100 placeholder:text-slate-500 outline-none transition focus:border-emerald-500/50"
                style={{
                  backgroundColor: "var(--bg-canvas)",
                  borderColor: "var(--border-strong)",
                }}
              />
            </div>

            {/* Sliding Reference-Type Filter Pills */}
            <div
              className="grid grid-cols-4 gap-1 rounded-lg border p-1"
              style={{
                backgroundColor: "var(--bg-canvas)",
                borderColor: "var(--border-hairline)",
              }}
            >
              {REF_TYPE_FILTERS.map((f) => {
                const active = refTypeFilter === f.value;
                return (
                  <button
                    key={f.value}
                    type="button"
                    onClick={() => setRefTypeFilter(f.value)}
                    className={`relative flex items-center justify-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium transition-colors ${
                      active
                        ? "text-slate-100"
                        : "text-slate-400 hover:text-slate-200"
                    }`}
                  >
                    {active && (
                      <motion.span
                        layoutId="journal-ref-filter-pill"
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
                      {refCounts[f.value]}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          <div
            className="vault-scroll max-h-[580px] divide-y overflow-y-auto"
            style={{ borderColor: "var(--border-hairline)" }}
          >
            {loadingEntries ? (
              <div className="space-y-2 p-4">
                {Array.from({ length: 5 }).map((_, i) => (
                  <div key={i} className="skeleton-pulse h-16 rounded-lg" />
                ))}
              </div>
            ) : filteredEntries.length === 0 ? (
              <div className="px-4 py-14 text-center text-xs text-slate-500">
                No journal entries match the current filter.
              </div>
            ) : (
              filteredEntries.map((je) => {
                const isSelected = activeEntry?.id === je.id;
                const meta = REF_META[je.reference_type];
                return (
                  <button
                    key={je.id}
                    type="button"
                    onClick={() => setSelectedEntryId(je.id)}
                    className={`relative w-full px-4 py-3.5 text-left transition-colors ${
                      isSelected
                        ? "bg-[#192132]"
                        : "hover:bg-white/[0.03]"
                    }`}
                  >
                    <span
                      className="pointer-events-none absolute inset-y-0 left-0 w-[3px] transition-opacity"
                      style={{
                        backgroundColor: meta.rail,
                        opacity: isSelected ? 1 : 0.45,
                      }}
                    />

                    <div className="flex items-center justify-between gap-2">
                      <span
                        className={`inline-flex items-center rounded border px-2 py-0.5 font-mono-tabular text-[10px] font-semibold ${meta.badge}`}
                      >
                        {je.reference_type}
                      </span>
                      <span className="font-mono-tabular text-xs font-semibold text-slate-100">
                        {formatINR(je.total_debits_minor)}
                      </span>
                    </div>

                    <p className="mt-1.5 truncate text-xs font-medium text-slate-200">
                      {je.description}
                    </p>

                    <div className="mt-1 flex items-center justify-between gap-2 font-mono-tabular text-[11px] text-slate-500">
                      <span className="truncate">{je.reference_id}</span>
                      <span className="shrink-0">
                        {je.lines.length} legs · {formatDateTime(je.posted_at)}
                      </span>
                    </div>
                  </button>
                );
              })
            )}
          </div>
        </SpotlightCard>

        {/* Right Pane: Animated Double-Entry Flow Visualizer */}
        <div className="lg:col-span-7">
          <JournalEntryVisualizer entry={activeEntry} />
        </div>
      </section>

      {/* Animated Create Ledger Account Modal */}
      <AnimatePresence>
        {showAccountModal && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.16 }}
            onClick={() => setShowAccountModal(false)}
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
              <div className="flex items-center justify-between">
                <h3 className="font-display text-lg font-semibold text-slate-100">
                  Create ledger account
                </h3>
                <button
                  type="button"
                  onClick={() => setShowAccountModal(false)}
                  className="rounded-md p-1 text-slate-400 hover:bg-white/10 hover:text-slate-100"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
              <p className="mt-1 text-xs text-slate-400">
                Add a sub-entity payable, clearing, or revenue account scoped to
                this merchant&apos;s INR ledger.
              </p>

              <form onSubmit={submitCreateAccount} className="mt-4 space-y-3.5">
                <div>
                  <label className="mb-1 block text-xs text-slate-300">
                    Account code
                  </label>
                  <input
                    type="text"
                    required
                    placeholder="e.g. 2150_RESTAURANT_BIRYANI"
                    value={accCode}
                    onChange={(e) => setAccCode(e.target.value)}
                    className="w-full rounded-lg border px-3 py-2 font-mono-tabular text-xs text-slate-100 outline-none focus:border-emerald-500/60"
                    style={{
                      backgroundColor: "var(--bg-canvas)",
                      borderColor: "var(--border-hairline)",
                    }}
                  />
                </div>

                <div>
                  <label className="mb-1 block text-xs text-slate-300">
                    Account name
                  </label>
                  <input
                    type="text"
                    required
                    placeholder="e.g. Kavi Nagar Biryani Darbar Payable"
                    value={accName}
                    onChange={(e) => setAccName(e.target.value)}
                    className="w-full rounded-lg border px-3 py-2 text-xs text-slate-100 outline-none focus:border-emerald-500/60"
                    style={{
                      backgroundColor: "var(--bg-canvas)",
                      borderColor: "var(--border-hairline)",
                    }}
                  />
                </div>

                <div>
                  <span className="mb-1.5 block text-xs text-slate-300">
                    Account polarity
                  </span>
                  <div className="grid grid-cols-4 gap-1.5">
                    {(["ASSET", "LIABILITY", "REVENUE", "EXPENSE"] as const).map(
                      (t) => (
                        <button
                          key={t}
                          type="button"
                          onClick={() => setAccType(t)}
                          className={`rounded-md border px-2 py-1.5 font-mono-tabular text-[11px] transition ${
                            accType === t
                              ? "border-emerald-500/50 bg-emerald-500/15 font-semibold text-emerald-300"
                              : "border-slate-700/70 text-slate-400 hover:text-slate-200"
                          }`}
                        >
                          {t}
                        </button>
                      )
                    )}
                  </div>
                </div>

                <div>
                  <label className="mb-1 block text-xs text-slate-300">
                    Sub-entity reference (optional)
                  </label>
                  <input
                    type="text"
                    placeholder="e.g. restaurant:biryani-darbar or rider:up14-9042"
                    value={accSubRef}
                    onChange={(e) => setAccSubRef(e.target.value)}
                    className="w-full rounded-lg border px-3 py-2 font-mono-tabular text-xs text-slate-100 outline-none focus:border-emerald-500/60"
                    style={{
                      backgroundColor: "var(--bg-canvas)",
                      borderColor: "var(--border-hairline)",
                    }}
                  />
                </div>

                {accError && (
                  <p className="rounded-lg border border-rose-500/35 bg-rose-500/15 px-3 py-2 text-xs text-rose-200">
                    {accError}
                  </p>
                )}

                <div className="flex justify-end gap-2 pt-2">
                  <button
                    type="button"
                    onClick={() => setShowAccountModal(false)}
                    className="rounded-lg border px-3 py-1.5 text-xs text-slate-300 hover:bg-white/5"
                    style={{ borderColor: "var(--border-hairline)" }}
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={createAccountMutation.isPending}
                    className="rounded-lg bg-emerald-500 px-4 py-1.5 text-xs font-semibold text-slate-950 transition hover:bg-emerald-400 disabled:opacity-50"
                  >
                    {createAccountMutation.isPending
                      ? "Creating..."
                      : "Create account"}
                  </button>
                </div>
              </form>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Animated Multi-Party Split Settlement Modal */}
      <AnimatePresence>
        {showSplitModal && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.16 }}
            onClick={() => setShowSplitModal(false)}
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-xs"
          >
            <motion.div
              initial={{ opacity: 0, scale: 0.95, y: 12 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.96, y: 8 }}
              transition={{ duration: 0.22, ease: EASE_VAULT }}
              onClick={(e) => e.stopPropagation()}
              className="vault-scroll max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-xl border p-6 shadow-2xl"
              style={{
                backgroundColor: "var(--bg-elevated)",
                borderColor: "var(--border-strong)",
              }}
            >
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-center gap-2.5">
                  <div className="flex h-9 w-9 items-center justify-center rounded-lg border border-emerald-500/35 bg-emerald-500/15 text-emerald-300">
                    <ArrowRightLeft className="h-4 w-4" />
                  </div>
                  <div>
                    <h3 className="font-display text-lg font-semibold text-slate-100">
                      Multi-party split settlement
                    </h3>
                    <p className="text-xs text-slate-400">
                      Debits one source pool and credits multiple sub-entity
                      ledgers atomically inside a single balanced journal entry.
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setShowSplitModal(false)}
                  className="rounded-md p-1 text-slate-400 hover:bg-white/10 hover:text-slate-100"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              {hasDromikosSubAccounts && (
                <div
                  className="mt-4 flex flex-wrap items-center justify-between gap-2 rounded-lg border px-3.5 py-2.5"
                  style={{
                    backgroundColor: "var(--bg-canvas)",
                    borderColor: "rgba(16, 185, 129, 0.25)",
                  }}
                >
                  <p className="text-xs text-slate-300">
                    Dromikos demo preset: split{" "}
                    <span className="font-mono-tabular font-semibold text-emerald-300">
                      ₹980.00
                    </span>{" "}
                    (Restaurant ₹780 + Rider ₹100 + Commission ₹100)
                  </p>
                  <button
                    type="button"
                    onClick={applyDromikosPreset}
                    className="rounded-md border border-emerald-500/40 bg-emerald-500/15 px-2.5 py-1 text-[11px] font-medium text-emerald-300 hover:bg-emerald-500/25"
                  >
                    Load preset
                  </button>
                </div>
              )}

              <form onSubmit={submitSplit} className="mt-4 space-y-4">
                <div className="grid gap-3 sm:grid-cols-2">
                  <div>
                    <label className="mb-1 block text-xs text-slate-300">
                      Reference ID
                    </label>
                    <input
                      type="text"
                      required
                      minLength={2}
                      value={splitRefId}
                      onChange={(e) => setSplitRefId(e.target.value)}
                      className="w-full rounded-lg border px-3 py-2 font-mono-tabular text-xs text-slate-100 outline-none focus:border-emerald-500/60"
                      style={{
                        backgroundColor: "var(--bg-canvas)",
                        borderColor: "var(--border-hairline)",
                      }}
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-xs text-slate-300">
                      Description
                    </label>
                    <input
                      type="text"
                      required
                      minLength={3}
                      value={splitDescription}
                      onChange={(e) => setSplitDescription(e.target.value)}
                      className="w-full rounded-lg border px-3 py-2 text-xs text-slate-100 outline-none focus:border-emerald-500/60"
                      style={{
                        backgroundColor: "var(--bg-canvas)",
                        borderColor: "var(--border-hairline)",
                      }}
                    />
                  </div>
                </div>

                <div>
                  <div className="mb-1.5 flex items-center justify-between text-xs">
                    <span className="text-slate-300">Source account (DEBIT)</span>
                    {selectedSourceAccount && (
                      <span className="font-mono-tabular text-slate-400">
                        Available: {formatINR(selectedSourceAccount.balance_minor)}
                      </span>
                    )}
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {accounts.map((acc) => {
                      const active = splitSourceCode === acc.code;
                      return (
                        <button
                          key={acc.id}
                          type="button"
                          onClick={() => setSplitSourceCode(acc.code)}
                          className={`rounded-lg border px-2.5 py-1.5 text-left text-[11px] transition ${
                            active
                              ? "border-sky-500/50 bg-sky-500/15 text-sky-200"
                              : "border-slate-700/70 bg-slate-900/50 text-slate-400 hover:text-slate-200"
                          }`}
                        >
                          <p className="font-mono-tabular font-medium">
                            {acc.code}
                          </p>
                          <p className="font-mono-tabular text-[10px] opacity-75">
                            {formatINR(acc.balance_minor)}
                          </p>
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div className="space-y-2.5">
                  <div className="flex items-center justify-between">
                    <span className="text-xs text-slate-300">
                      Destination legs (CREDIT)
                    </span>
                    <button
                      type="button"
                      onClick={addSplitRow}
                      className="inline-flex items-center gap-1 rounded-md border px-2.5 py-1 text-[11px] text-slate-300 hover:bg-white/5"
                      style={{ borderColor: "var(--border-hairline)" }}
                    >
                      <Plus className="h-3 w-3" />
                      Add leg
                    </button>
                  </div>

                  {splitRows.map((row) => (
                    <div
                      key={row.id}
                      className="rounded-lg border p-3"
                      style={{
                        backgroundColor: "var(--bg-canvas)",
                        borderColor: "var(--border-hairline)",
                      }}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap gap-1">
                          {destinationAccountOptions.map((dest) => {
                            const picked =
                              row.destination_account_code === dest.code;
                            return (
                              <button
                                key={dest.id}
                                type="button"
                                onClick={() =>
                                  setSplitRows((prev) =>
                                    prev.map((r) =>
                                      r.id === row.id
                                        ? {
                                            ...r,
                                            destination_account_code: dest.code,
                                          }
                                        : r
                                    )
                                  )
                                }
                                className={`rounded border px-2 py-1 font-mono-tabular text-[10px] transition ${
                                  picked
                                    ? "border-emerald-500/50 bg-emerald-500/15 font-semibold text-emerald-300"
                                    : "border-slate-800 text-slate-400 hover:text-slate-200"
                                }`}
                              >
                                {dest.code}
                              </button>
                            );
                          })}
                        </div>

                        <div className="flex items-center gap-2">
                          <div className="relative">
                            <span className="pointer-events-none absolute left-2.5 top-1.5 font-mono-tabular text-xs text-slate-500">
                              ₹
                            </span>
                            <input
                              type="number"
                              step="0.01"
                              min="0.01"
                              required
                              value={row.amount_rupees}
                              onChange={(e) =>
                                setSplitRows((prev) =>
                                  prev.map((r) =>
                                    r.id === row.id
                                      ? { ...r, amount_rupees: e.target.value }
                                      : r
                                  )
                                )
                              }
                              className="w-28 rounded-md border py-1 pl-6 pr-2 font-mono-tabular text-xs text-slate-100 outline-none focus:border-emerald-500/60"
                              style={{
                                backgroundColor: "var(--bg-surface)",
                                borderColor: "var(--border-hairline)",
                              }}
                            />
                          </div>
                          {splitRows.length > 1 && (
                            <button
                              type="button"
                              onClick={() =>
                                setSplitRows((prev) =>
                                  prev.filter((r) => r.id !== row.id)
                                )
                              }
                              className="rounded p-1 text-slate-500 hover:bg-rose-500/15 hover:text-rose-300"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          )}
                        </div>
                      </div>
                    </div>
                  ))}
                </div>

                <div
                  className="flex flex-wrap items-center justify-between gap-3 rounded-lg border px-4 py-3 text-xs"
                  style={{
                    backgroundColor: "var(--bg-canvas)",
                    borderColor: "var(--border-hairline)",
                  }}
                >
                  <div className="font-mono-tabular">
                    <span className="text-sky-300">
                      DEBIT {formatINR(splitTotalMinor)}
                    </span>{" "}
                    <span className="text-slate-600">=</span>{" "}
                    <span className="text-emerald-300">
                      CREDIT {formatINR(splitTotalMinor)}
                    </span>
                  </div>

                  <label className="flex cursor-pointer items-center gap-2 text-slate-300">
                    <input
                      type="checkbox"
                      checked={enforceSourceBalance}
                      onChange={(e) =>
                        setEnforceSourceBalance(e.target.checked)
                      }
                      className="h-3.5 w-3.5 accent-emerald-500"
                    />
                    Enforce sufficient source balance
                  </label>
                </div>

                {splitError && (
                  <p className="rounded-lg border border-rose-500/35 bg-rose-500/15 px-3 py-2 text-xs text-rose-200">
                    {splitError}
                  </p>
                )}

                <div className="flex justify-end gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => setShowSplitModal(false)}
                    className="rounded-lg border px-3 py-1.5 text-xs text-slate-300 hover:bg-white/5"
                    style={{ borderColor: "var(--border-hairline)" }}
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={splitTransferMutation.isPending}
                    className="rounded-lg bg-emerald-500 px-4 py-1.5 text-xs font-semibold text-slate-950 transition hover:bg-emerald-400 disabled:opacity-50"
                  >
                    {splitTransferMutation.isPending
                      ? "Posting entry..."
                      : `Post ${splitRows.length + 1}-leg split`}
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