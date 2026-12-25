"use client";

import { AnimatePresence, motion } from "framer-motion";
import {
  Check,
  Clock,
  Copy,
  KeyRound,
  Lock,
  Plus,
  Trash2,
  X,
} from "lucide-react";
import { FormEvent, useMemo, useState } from "react";

import { EASE_VAULT, SpotlightCard } from "@/components/OverviewPrimitives";
import { SectionInfoButton } from "@/components/SectionInfoButton";
import { formatDateTime } from "@/lib/format";
import type {
  ApiKeyCreated,
  ApiKeyItem,
  ApiKeyType,
  MerchantMode,
  TeamRole,
} from "@/lib/types";

const SECRET_SCOPES = [
  "payments:read",
  "payments:write",
  "refunds:write",
  "transfers:write",
  "webhooks:read",
  "webhooks:write",
  "ledger:read",
] as const;

const PUBLISHABLE_SCOPES = ["checkout:confirm"] as const;

function scopeBadgeClass(scope: string): string {
  if (scope.startsWith("payments:") || scope.startsWith("checkout:")) {
    return "border-emerald-500/25 bg-emerald-500/10 text-emerald-200";
  }
  if (scope.startsWith("refunds:") || scope.startsWith("transfers:")) {
    return "border-amber-500/25 bg-amber-500/10 text-amber-200";
  }
  if (scope.startsWith("webhooks:")) {
    return "border-sky-500/25 bg-sky-500/10 text-sky-200";
  }
  return "border-slate-600/50 bg-slate-800/80 text-slate-200";
}

interface ScopedApiKeysPanelProps {
  apiKeys: ApiKeyItem[];
  mode: MerchantMode;
  role: TeamRole;
  createdKeyOnce: ApiKeyCreated | null;
  creating: boolean;
  revoking: boolean;
  onDismissCreated: () => void;
  onCreateKey: (vars: {
    name: string;
    key_type: ApiKeyType;
    scopes: string[];
  }) => void;
  onRevokeKey: (id: string) => void;
}

export function ScopedApiKeysPanel({
  apiKeys,
  mode,
  role,
  createdKeyOnce,
  creating,
  revoking,
  onDismissCreated,
  onCreateKey,
  onRevokeKey,
}: ScopedApiKeysPanelProps) {
  const canManage = role === "OWNER" || role === "DEVELOPER";

  const [keyFilter, setKeyFilter] = useState<"ACTIVE" | "ALL" | "REVOKED">(
    "ACTIVE"
  );
  const [showMintForm, setShowMintForm] = useState(false);
  const [newKeyName, setNewKeyName] = useState("");
  const [newKeyType, setNewKeyType] = useState<ApiKeyType>("SECRET");
  const [selectedScopes, setSelectedScopes] = useState<string[]>([
    ...SECRET_SCOPES,
  ]);
  const [copiedKeyId, setCopiedKeyId] = useState<string | null>(null);
  const [confirmRevokeId, setConfirmRevokeId] = useState<string | null>(null);

  const counts = useMemo(() => {
    const active = apiKeys.filter((k) => !k.revoked_at).length;
    const revoked = apiKeys.filter((k) => Boolean(k.revoked_at)).length;
    return { active, revoked, all: apiKeys.length };
  }, [apiKeys]);

  const filteredKeys = useMemo(() => {
    return apiKeys.filter((k) => {
      if (keyFilter === "ACTIVE") return !k.revoked_at;
      if (keyFilter === "REVOKED") return Boolean(k.revoked_at);
      return true;
    });
  }, [apiKeys, keyFilter]);

  function handleTypeSwitch(t: ApiKeyType) {
    setNewKeyType(t);
    setSelectedScopes(
      t === "PUBLISHABLE" ? [...PUBLISHABLE_SCOPES] : [...SECRET_SCOPES]
    );
  }

  function toggleScope(scope: string) {
    setSelectedScopes((prev) => {
      if (prev.includes(scope)) {
        return prev.length > 1 ? prev.filter((s) => s !== scope) : prev;
      }
      return [...prev, scope];
    });
  }

  function handleMintSubmit(e: FormEvent) {
    e.preventDefault();
    if (newKeyName.trim().length < 2) return;
    onCreateKey({
      name: newKeyName.trim(),
      key_type: newKeyType,
      scopes: selectedScopes,
    });
    setNewKeyName("");
    setShowMintForm(false);
  }

  async function copyText(id: string, value: string) {
    await navigator.clipboard.writeText(value);
    setCopiedKeyId(id);
    setTimeout(() => setCopiedKeyId((prev) => (prev === id ? null : prev)), 1800);
  }

  const scopePool =
    newKeyType === "PUBLISHABLE" ? PUBLISHABLE_SCOPES : SECRET_SCOPES;

  return (
    <SpotlightCard accent="sky" delay={0.3} className="p-5">
      {/* Header Row */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="flex items-start gap-3">
          <div
            className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border"
            style={{
              backgroundColor: "var(--bg-canvas)",
              borderColor: "rgba(56, 189, 248, 0.3)",
            }}
          >
            <KeyRound className="h-4 w-4 text-sky-400" />
          </div>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="font-display text-base font-semibold text-slate-100">
                Scoped API keys
              </h2>
              <span className="rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 font-mono-tabular text-[11px] font-medium text-emerald-300">
                {counts.active} active
              </span>
              {counts.revoked > 0 && (
                <span className="rounded-full border border-rose-500/30 bg-rose-500/10 px-2 py-0.5 font-mono-tabular text-[11px] font-medium text-rose-300">
                  {counts.revoked} revoked
                </span>
              )}
              <SectionInfoButton
                title="Scoped API keys"
                align="left"
                summary="Machine credentials used by Logeon, Dromikos, or any merchant backend to call Trapeza safely. Choose Secret keys (sk_) for servers and Publishable keys (pk_) for checkout confirmations."
                mechanism="Raw keys display only once upon minting. PostgreSQL stores only peppered HMAC-SHA256 digests resolved via SECURITY DEFINER before binding tenant RLS."
              />
            </div>
            <p className="mt-0.5 text-xs text-slate-400">
              HMAC-SHA256 hashed at rest with granular per-route RBAC scopes.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {/* Active / All / Revoked Sliding Pill Filter */}
          <div
            className="flex items-center gap-0.5 rounded-lg border p-0.5 text-xs"
            style={{
              backgroundColor: "var(--bg-canvas)",
              borderColor: "var(--border-hairline)",
            }}
          >
            {(
              [
                { label: `Active (${counts.active})`, value: "ACTIVE" },
                { label: `All (${counts.all})`, value: "ALL" },
                { label: `Revoked (${counts.revoked})`, value: "REVOKED" },
              ] as const
            ).map((tab) => {
              const active = keyFilter === tab.value;
              return (
                <button
                  key={tab.value}
                  type="button"
                  onClick={() => setKeyFilter(tab.value)}
                  className={`relative rounded-md px-2.5 py-1 font-medium transition-colors ${
                    active
                      ? "text-slate-100"
                      : "text-slate-400 hover:text-slate-200"
                  }`}
                >
                  {active && (
                    <motion.span
                      layoutId="api-keys-filter-pill"
                      transition={{
                        type: "spring",
                        stiffness: 420,
                        damping: 32,
                      }}
                      className="absolute inset-0 rounded-md border border-white/10 bg-[#1a2130]"
                    />
                  )}
                  <span className="relative z-10">{tab.label}</span>
                </button>
              );
            })}
          </div>

          {canManage && (
            <motion.button
              type="button"
              whileTap={{ scale: 0.97 }}
              onClick={() => setShowMintForm((v) => !v)}
              className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-semibold transition ${
                showMintForm
                  ? "border border-white/15 bg-slate-800 text-slate-200"
                  : "bg-emerald-500 text-slate-950 shadow-[0_8px_22px_-8px_rgba(16,185,129,0.65)] hover:bg-emerald-400"
              }`}
            >
              {showMintForm ? (
                <>
                  <X className="h-3.5 w-3.5" />
                  Close
                </>
              ) : (
                <>
                  <Plus className="h-3.5 w-3.5" />
                  Mint API key
                </>
              )}
            </motion.button>
          )}
        </div>
      </div>

      {/* Animated One-Time Raw Secret Reveal Card */}
      <AnimatePresence>
        {createdKeyOnce && (
          <motion.div
            initial={{ opacity: 0, y: -8, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -6, scale: 0.98 }}
            transition={{ duration: 0.24, ease: EASE_VAULT }}
            className="mt-4 rounded-xl border border-emerald-500/45 bg-emerald-500/10 p-4"
          >
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2">
                  <Lock className="h-3.5 w-3.5 text-emerald-300" />
                  <p className="text-xs font-semibold text-emerald-200">
                    Copy your new {createdKeyOnce.key_type} key now — it will
                    never be displayed again
                  </p>
                </div>
                <div
                  className="mt-2.5 flex items-center justify-between gap-2 rounded-lg border px-3 py-2"
                  style={{
                    backgroundColor: "var(--bg-canvas)",
                    borderColor: "rgba(16, 185, 129, 0.3)",
                  }}
                >
                  <code className="break-all font-mono-tabular text-xs font-medium text-emerald-200">
                    {createdKeyOnce.raw_key}
                  </code>
                </div>
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() =>
                    void copyText("created-once", createdKeyOnce.raw_key)
                  }
                  className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-500 px-3 py-2 text-xs font-semibold text-slate-950 transition hover:bg-emerald-400"
                >
                  {copiedKeyId === "created-once" ? (
                    <Check className="h-3.5 w-3.5" />
                  ) : (
                    <Copy className="h-3.5 w-3.5" />
                  )}
                  {copiedKeyId === "created-once" ? "Copied" : "Copy secret"}
                </button>
                <button
                  type="button"
                  onClick={onDismissCreated}
                  aria-label="Dismiss new key"
                  className="rounded-lg border border-white/10 p-2 text-slate-300 hover:bg-white/10"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Animated Inline Mint Key Drawer */}
      <AnimatePresence initial={false}>
        {showMintForm && (
          <motion.div
            initial={{ opacity: 0, height: 0 }}
            animate={{ opacity: 1, height: "auto" }}
            exit={{ opacity: 0, height: 0 }}
            transition={{ duration: 0.24, ease: EASE_VAULT }}
            className="overflow-hidden"
          >
            <form
              onSubmit={handleMintSubmit}
              className="mt-4 space-y-4 rounded-xl border p-4"
              style={{
                backgroundColor: "var(--bg-canvas)",
                borderColor: "var(--border-strong)",
              }}
            >
              <div className="grid gap-4 md:grid-cols-12">
                <div className="md:col-span-7">
                  <label className="mb-1.5 block text-xs font-medium text-slate-300">
                    Key label
                  </label>
                  <input
                    type="text"
                    required
                    minLength={2}
                    placeholder="e.g. Dromikos backend settlement worker"
                    value={newKeyName}
                    onChange={(e) => setNewKeyName(e.target.value)}
                    className="w-full rounded-lg border px-3 py-2 text-xs text-slate-100 placeholder:text-slate-500 outline-none focus:border-emerald-500/60"
                    style={{
                      backgroundColor: "var(--bg-surface)",
                      borderColor: "var(--border-hairline)",
                    }}
                  />
                </div>

                <div className="md:col-span-5">
                  <span className="mb-1.5 block text-xs font-medium text-slate-300">
                    Credential class ({mode} mode)
                  </span>
                  <div
                    className="grid grid-cols-2 gap-1 rounded-lg border p-1"
                    style={{
                      backgroundColor: "var(--bg-surface)",
                      borderColor: "var(--border-hairline)",
                    }}
                  >
                    {(
                      [
                        { id: "SECRET", label: "Secret (sk_)" },
                        { id: "PUBLISHABLE", label: "Publishable (pk_)" },
                      ] as const
                    ).map((cls) => (
                      <button
                        key={cls.id}
                        type="button"
                        onClick={() => handleTypeSwitch(cls.id)}
                        className={`rounded-md px-2.5 py-1.5 text-xs font-medium transition ${
                          newKeyType === cls.id
                            ? "bg-slate-800 text-slate-100"
                            : "text-slate-400 hover:text-slate-200"
                        }`}
                      >
                        {cls.label}
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              <div>
                <span className="mb-2 block text-xs font-medium text-slate-300">
                  Authorized scopes ({selectedScopes.length} selected)
                </span>
                <div className="flex flex-wrap gap-1.5">
                  {scopePool.map((scope) => {
                    const active = selectedScopes.includes(scope);
                    return (
                      <button
                        key={scope}
                        type="button"
                        onClick={() => toggleScope(scope)}
                        className={`rounded-md border px-2.5 py-1 font-mono-tabular text-[11px] font-medium transition ${
                          active
                            ? "border-emerald-500/50 bg-emerald-500/15 text-emerald-200"
                            : "border-white/10 bg-[#121722] text-slate-400 hover:text-slate-200"
                        }`}
                      >
                        {active ? "✓ " : ""}
                        {scope}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="flex justify-end gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => setShowMintForm(false)}
                  className="rounded-lg border px-3 py-1.5 text-xs text-slate-300 hover:bg-white/5"
                  style={{ borderColor: "var(--border-hairline)" }}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={creating}
                  className="rounded-lg bg-emerald-500 px-4 py-1.5 text-xs font-semibold text-slate-950 transition hover:bg-emerald-400 disabled:opacity-50"
                >
                  {creating ? "Minting..." : `Mint ${mode} key`}
                </button>
              </div>
            </form>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Vault Credential Cards */}
      <div className="mt-4 grid gap-3 lg:grid-cols-2">
        {filteredKeys.length === 0 ? (
          <div
            className="col-span-full rounded-xl border border-dashed px-5 py-10 text-center text-xs text-slate-400"
            style={{ borderColor: "var(--border-hairline)" }}
          >
            No {keyFilter.toLowerCase()} API keys found for this tenant.
          </div>
        ) : (
          <AnimatePresence initial={false}>
            {filteredKeys.map((k, idx) => {
              const isSecret = k.key_type === "SECRET";
              const isRevoked = Boolean(k.revoked_at);
              const confirming = confirmRevokeId === k.id;

              return (
                <motion.div
                  key={k.id}
                  layout
                  initial={{ opacity: 0, y: 8 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, scale: 0.98 }}
                  transition={{
                    duration: 0.2,
                    delay: Math.min(idx * 0.03, 0.2),
                    ease: EASE_VAULT,
                  }}
                  className={`flex flex-col justify-between rounded-xl border p-4 transition-colors ${
                    isRevoked ? "opacity-65" : "hover:border-white/20"
                  }`}
                  style={{
                    backgroundColor: "var(--bg-canvas)",
                    borderColor: isRevoked
                      ? "rgba(244, 63, 94, 0.25)"
                      : "var(--border-hairline)",
                  }}
                >
                  <div>
                    <div className="flex items-start justify-between gap-3">
                      <div className="flex min-w-0 items-center gap-2.5">
                        <span
                          className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border font-mono-tabular text-[11px] font-bold ${
                            isSecret
                              ? "border-emerald-500/35 bg-emerald-500/15 text-emerald-300"
                              : "border-sky-500/35 bg-sky-500/15 text-sky-300"
                          }`}
                        >
                          {isSecret ? "SK" : "PK"}
                        </span>
                        <div className="min-w-0">
                          <p className="truncate text-sm font-semibold text-slate-100">
                            {k.name}
                          </p>
                          <div className="mt-0.5 flex flex-wrap items-center gap-1.5">
                            <span
                              className={`rounded border px-1.5 py-0.5 font-mono-tabular text-[10px] font-semibold ${
                                k.mode === "LIVE"
                                  ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-300"
                                  : "border-amber-500/30 bg-amber-500/10 text-amber-300"
                              }`}
                            >
                              {k.mode}
                            </span>
                            {isRevoked ? (
                              <span className="rounded border border-rose-500/30 bg-rose-500/15 px-1.5 py-0.5 font-mono-tabular text-[10px] font-semibold text-rose-300">
                                REVOKED
                              </span>
                            ) : (
                              <span className="inline-flex items-center gap-1 font-mono-tabular text-[10px] text-emerald-300">
                                <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
                                Active
                              </span>
                            )}
                          </div>
                        </div>
                      </div>

                      {/* Safe Two-Step Revoke Control */}
                      {!isRevoked && canManage && (
                        <div className="flex shrink-0 items-center gap-1.5">
                          {confirming ? (
                            <>
                              <button
                                type="button"
                                disabled={revoking}
                                onClick={() => {
                                  onRevokeKey(k.id);
                                  setConfirmRevokeId(null);
                                }}
                                className="rounded-md bg-rose-500 px-2.5 py-1 text-[11px] font-semibold text-white transition hover:bg-rose-400 disabled:opacity-50"
                              >
                                Confirm
                              </button>
                              <button
                                type="button"
                                onClick={() => setConfirmRevokeId(null)}
                                className="rounded-md border border-white/15 px-2 py-1 text-[11px] text-slate-300 hover:bg-white/10"
                              >
                                Cancel
                              </button>
                            </>
                          ) : (
                            <button
                              type="button"
                              onClick={() => setConfirmRevokeId(k.id)}
                              className="inline-flex items-center gap-1 rounded-md border border-rose-500/30 bg-rose-500/10 px-2.5 py-1 text-[11px] font-medium text-rose-200 transition hover:bg-rose-500/20"
                            >
                              <Trash2 className="h-3 w-3" />
                              Revoke
                            </button>
                          )}
                        </div>
                      )}
                    </div>

                    {/* Key Prefix Monospace Chip */}
                    <div
                      className="mt-3 flex items-center justify-between gap-2 rounded-lg border px-3 py-2"
                      style={{
                        backgroundColor: "var(--bg-surface)",
                        borderColor: "var(--border-hairline)",
                      }}
                    >
                      <code className="truncate font-mono-tabular text-xs text-slate-200">
                        {k.key_prefix}
                        <span className="text-slate-500">••••••••••••••••</span>
                      </code>
                      <button
                        type="button"
                        onClick={() => void copyText(k.id, k.key_prefix)}
                        className="inline-flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 text-[10px] text-slate-300 transition hover:bg-white/10"
                        title="Copy key prefix"
                      >
                        {copiedKeyId === k.id ? (
                          <Check className="h-3 w-3 text-emerald-400" />
                        ) : (
                          <Copy className="h-3 w-3" />
                        )}
                        {copiedKeyId === k.id ? "Copied" : "Prefix"}
                      </button>
                    </div>

                    {/* Color-Coded Capability Scope Pills */}
                    <div className="mt-3 flex flex-wrap gap-1.5">
                      {k.scopes.map((scope) => (
                        <span
                          key={scope}
                          className={`rounded border px-2 py-0.5 font-mono-tabular text-[10px] font-medium ${scopeBadgeClass(scope)}`}
                        >
                          {scope}
                        </span>
                      ))}
                    </div>
                  </div>

                  {/* Metadata Footer */}
                  <div className="mt-3.5 flex flex-wrap items-center justify-between gap-2 border-t border-white/[0.06] pt-2.5 font-mono-tabular text-[10px] text-slate-400">
                    <span>Created {formatDateTime(k.created_at)}</span>
                    <span className="inline-flex items-center gap-1">
                      <Clock className="h-3 w-3 text-slate-500" />
                      {k.last_used_at
                        ? `Used ${formatDateTime(k.last_used_at)}`
                        : "Not used yet"}
                    </span>
                  </div>
                </motion.div>
              );
            })}
          </AnimatePresence>
        )}
      </div>
    </SpotlightCard>
  );
}