"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AnimatePresence, motion } from "framer-motion";
import { Globe, Search, Send, X } from "lucide-react";
import { FormEvent, useMemo, useState } from "react";

import { EASE_VAULT, SpotlightCard } from "@/components/OverviewPrimitives";
import { SectionInfoButton } from "@/components/SectionInfoButton";
import { WebhookEventInspector } from "@/components/WebhookEventInspector";
import { WebhookTopStage } from "@/components/WebhookTopStage";
import { apiFetch } from "@/lib/api";
import { formatDateTime, formatShortId } from "@/lib/format";
import type {
  WebhookEndpointItem,
  WebhookEndpointSecret,
  WebhookEventItem,
  WebhookEventStatus,
} from "@/lib/types";
import { useAuthStore } from "@/store/authStore";

const EVENT_TYPE_OPTIONS = [
  "payment.succeeded",
  "payment.failed",
  "refund.created",
  "transfer.settled",
  "*",
] as const;

const STATUS_FILTERS: Array<{
  label: string;
  value: "ALL" | WebhookEventStatus;
}> = [
  { label: "All", value: "ALL" },
  { label: "Delivered", value: "DELIVERED" },
  { label: "Pending", value: "PENDING" },
  { label: "DLQ", value: "DEAD_LETTERED" },
];

const EVENT_STATUS_META: Record<
  WebhookEventStatus,
  { badge: string; rail: string }
> = {
  DELIVERED: {
    badge: "border-emerald-500/35 bg-emerald-500/15 text-emerald-200",
    rail: "#10b981",
  },
  PENDING: {
    badge: "border-amber-500/35 bg-amber-500/15 text-amber-200",
    rail: "#f59e0b",
  },
  DEAD_LETTERED: {
    badge: "border-rose-500/40 bg-rose-500/15 text-rose-200",
    rail: "#f43f5e",
  },
};

export default function WebhookInspectorPage() {
  const queryClient = useQueryClient();
  const activeMerchantId = useAuthStore((s) => s.activeMerchantId);
  const mode = useAuthStore((s) => s.mode);
  const user = useAuthStore((s) => s.user);
  const activeMembership = user?.memberships.find(
    (m) => m.merchant_id === activeMerchantId
  );
  const role = activeMembership?.role ?? "DEVELOPER";
  const merchantName = activeMembership?.merchant_name ?? "Merchant workspace";
  const canManageWebhooks = role === "OWNER" || role === "DEVELOPER";

  // Inspector Filter State
  const [statusFilter, setStatusFilter] = useState<"ALL" | WebhookEventStatus>(
    "ALL"
  );
  const [eventTypeFilter, setEventTypeFilter] = useState<string>("ALL");
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedEventId, setSelectedEventId] = useState<string | null>(null);

  // Endpoint Modal + Secret Reveal State
  const [showEndpointModal, setShowEndpointModal] = useState(false);
  const [epUrl, setEpUrl] = useState("");
  const [epDesc, setEpDesc] = useState("");
  const [epEvents, setEpEvents] = useState<string[]>([
    "payment.succeeded",
    "payment.failed",
    "refund.created",
    "transfer.settled",
  ]);
  const [epError, setEpError] = useState<string | null>(null);
  const [revealedSecret, setRevealedSecret] =
    useState<WebhookEndpointSecret | null>(null);
  const [replayNotice, setReplayNotice] = useState<string | null>(null);

  const { data: endpoints = [], isLoading: loadingEndpoints } = useQuery({
    queryKey: ["webhook-endpoints", activeMerchantId],
    queryFn: () => apiFetch<WebhookEndpointItem[]>("/webhooks/endpoints"),
    enabled: Boolean(activeMerchantId),
  });

  const {
    data: events = [],
    isLoading: loadingEvents,
    isFetching: refreshingEvents,
  } = useQuery({
    queryKey: ["webhook-events", activeMerchantId, mode],
    queryFn: () =>
      apiFetch<WebhookEventItem[]>(`/webhooks/events?mode=${mode}&limit=100`),
    enabled: Boolean(activeMerchantId),
    refetchInterval: 5_000,
  });

  const createEndpointMutation = useMutation({
    mutationFn: async () =>
      apiFetch<WebhookEndpointSecret>("/webhooks/endpoints", {
        method: "POST",
        body: JSON.stringify({
          url: epUrl.trim(),
          description: epDesc.trim() || null,
          subscribed_events: epEvents,
          mode,
        }),
      }),
    onSuccess: (created) => {
      setShowEndpointModal(false);
      setEpUrl("");
      setEpDesc("");
      setEpError(null);
      setRevealedSecret(created);
      void queryClient.invalidateQueries({ queryKey: ["webhook-endpoints"] });
    },
    onError: (err) => {
      setEpError(
        err instanceof Error ? err.message : "Failed to register endpoint"
      );
    },
  });

  const toggleEndpointMutation = useMutation({
    mutationFn: async (vars: { id: string; is_active: boolean }) =>
      apiFetch<WebhookEndpointItem>(`/webhooks/endpoints/${vars.id}`, {
        method: "PATCH",
        body: JSON.stringify({ is_active: vars.is_active }),
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["webhook-endpoints"] });
    },
  });

  const rotateSecretMutation = useMutation({
    mutationFn: async (id: string) =>
      apiFetch<WebhookEndpointSecret>(
        `/webhooks/endpoints/${id}/rotate-secret`,
        { method: "POST" }
      ),
    onSuccess: (rotated) => {
      setRevealedSecret(rotated);
      void queryClient.invalidateQueries({ queryKey: ["webhook-endpoints"] });
    },
  });

  const deleteEndpointMutation = useMutation({
    mutationFn: async (id: string) =>
      apiFetch<void>(`/webhooks/endpoints/${id}`, { method: "DELETE" }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["webhook-endpoints"] });
    },
  });

  const replayEventMutation = useMutation({
    mutationFn: async (eventId: string) =>
      apiFetch<WebhookEventItem>(`/webhooks/events/${eventId}/replay`, {
        method: "POST",
      }),
    onSuccess: (requeued) => {
      setReplayNotice(
        `Queued ${formatShortId(requeued.id)} for immediate trapeza-worker delivery`
      );
      setTimeout(() => setReplayNotice(null), 4500);
      void queryClient.invalidateQueries({ queryKey: ["webhook-events"] });
    },
  });

  const endpointMap = useMemo(() => {
    const map = new Map<string, WebhookEndpointItem>();
    for (const ep of endpoints) {
      map.set(ep.id, ep);
    }
    return map;
  }, [endpoints]);

  const statusCounts = useMemo(() => {
    const counts: Record<"ALL" | WebhookEventStatus, number> = {
      ALL: events.length,
      DELIVERED: 0,
      PENDING: 0,
      DEAD_LETTERED: 0,
    };
    for (const ev of events) {
      counts[ev.status] += 1;
    }
    return counts;
  }, [events]);

  const filteredEvents = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return events.filter((ev) => {
      if (statusFilter !== "ALL" && ev.status !== statusFilter) return false;
      if (eventTypeFilter !== "ALL" && ev.event_type !== eventTypeFilter) {
        return false;
      }
      if (!q) return true;
      return (
        ev.id.toLowerCase().includes(q) ||
        ev.event_type.toLowerCase().includes(q) ||
        (ev.last_error ?? "").toLowerCase().includes(q) ||
        JSON.stringify(ev.payload).toLowerCase().includes(q)
      );
    });
  }, [events, statusFilter, eventTypeFilter, searchQuery]);

  const activeEvent = useMemo(() => {
    if (filteredEvents.length === 0) return null;
    if (selectedEventId) {
      const match = filteredEvents.find((e) => e.id === selectedEventId);
      if (match) return match;
    }
    return filteredEvents[0];
  }, [filteredEvents, selectedEventId]);

  function toggleEventSubscription(evt: string) {
    setEpEvents((prev) => {
      if (evt === "*") {
        return prev.includes("*") ? ["payment.succeeded"] : ["*"];
      }
      const withoutWildcard = prev.filter((item) => item !== "*");
      if (withoutWildcard.includes(evt)) {
        const next = withoutWildcard.filter((item) => item !== evt);
        return next.length > 0 ? next : [evt];
      }
      return [...withoutWildcard, evt];
    });
  }

  function submitEndpoint(e: FormEvent) {
    e.preventDefault();
    setEpError(null);
    if (
      !epUrl.trim().startsWith("http://") &&
      !epUrl.trim().startsWith("https://")
    ) {
      setEpError("Endpoint URL must start with http:// or https://");
      return;
    }
    createEndpointMutation.mutate();
  }

  return (
    <div className="space-y-6">
      <WebhookTopStage
        merchantName={merchantName}
        mode={mode}
        canManageWebhooks={canManageWebhooks}
        endpoints={endpoints}
        loadingEndpoints={loadingEndpoints}
        events={events}
        refreshingEvents={refreshingEvents}
        revealedSecret={revealedSecret}
        togglingEndpoint={toggleEndpointMutation.isPending}
        rotatingSecret={rotateSecretMutation.isPending}
        deletingEndpoint={deleteEndpointMutation.isPending}
        onSync={() => {
          void queryClient.invalidateQueries({ queryKey: ["webhook-events"] });
          void queryClient.invalidateQueries({
            queryKey: ["webhook-endpoints"],
          });
        }}
        onOpenAddEndpoint={() => {
          setEpError(null);
          setShowEndpointModal(true);
        }}
        onDismissSecret={() => setRevealedSecret(null)}
        onToggleEndpoint={(id, is_active) =>
          toggleEndpointMutation.mutate({ id, is_active })
        }
        onRotateSecret={(id) => rotateSecretMutation.mutate(id)}
        onDeleteEndpoint={(id) => deleteEndpointMutation.mutate(id)}
      />

      {/* Animated Replay Toast Banner */}
      <AnimatePresence>
        {replayNotice && (
          <motion.div
            initial={{ opacity: 0, y: -6 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -6 }}
            transition={{ duration: 0.2, ease: EASE_VAULT }}
            className="flex items-center gap-2 rounded-xl border border-emerald-500/40 bg-emerald-500/12 px-4 py-3 text-xs text-emerald-200"
          >
            <Send className="h-3.5 w-3.5 text-emerald-400" />
            <span>{replayNotice}</span>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Split-Pane Outbox Stream + Animated Payload & Delivery Inspector */}
      <section className="grid gap-4 lg:grid-cols-12">
        {/* Left Pane: Outbox Stream */}
        <SpotlightCard
          accent="sky"
          delay={0.2}
          className="flex flex-col lg:col-span-5"
        >
          <div
            className="space-y-3 border-b p-4"
            style={{ borderColor: "var(--border-hairline)" }}
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <h2 className="font-display text-base font-semibold text-slate-100">
                  Outbox events
                </h2>
                <SectionInfoButton
                  title="Outbox event stream"
                  align="left"
                  summary="Real-time feed of every webhook event queued by this merchant. Filter by delivery state (Delivered, Pending, DLQ) or event type and click any row to inspect."
                  mechanism="Auto-refreshes every 5 seconds while trapeza-worker drains PENDING events."
                />
              </div>
              <span className="rounded-full border border-white/10 bg-[#0b0e14] px-2 py-0.5 font-mono-tabular text-[11px] text-slate-400">
                {filteredEvents.length} shown
              </span>
            </div>

            <div className="relative">
              <Search className="pointer-events-none absolute left-3 top-2.5 h-3.5 w-3.5 text-slate-400" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search event ID, type, or payload..."
                className="w-full rounded-lg border py-2 pl-9 pr-3 text-xs text-slate-100 placeholder:text-slate-500 outline-none transition focus:border-emerald-500/50"
                style={{
                  backgroundColor: "var(--bg-canvas)",
                  borderColor: "var(--border-strong)",
                }}
              />
            </div>

            {/* Spring-Animated Status Pills with Counts */}
            <div
              className="grid grid-cols-4 gap-1 rounded-lg border p-1"
              style={{
                backgroundColor: "var(--bg-canvas)",
                borderColor: "var(--border-hairline)",
              }}
            >
              {STATUS_FILTERS.map((f) => {
                const active = statusFilter === f.value;
                return (
                  <button
                    key={f.value}
                    type="button"
                    onClick={() => setStatusFilter(f.value)}
                    className={`relative flex items-center justify-center gap-1 rounded-md px-1.5 py-1 text-[11px] font-medium transition-colors ${
                      active
                        ? "text-slate-100"
                        : "text-slate-400 hover:text-slate-200"
                    }`}
                  >
                    {active && (
                      <motion.span
                        layoutId="wh-status-filter-pill"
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
                      {statusCounts[f.value]}
                    </span>
                  </button>
                );
              })}
            </div>

            {/* Event Type Filter Chips */}
            <div className="flex flex-wrap gap-1">
              {(
                [
                  "ALL",
                  "payment.succeeded",
                  "payment.failed",
                  "refund.created",
                  "transfer.settled",
                ] as const
              ).map((t) => (
                <button
                  key={t}
                  type="button"
                  onClick={() => setEventTypeFilter(t)}
                  className={`rounded-md border px-2 py-0.5 font-mono-tabular text-[10px] font-medium transition ${
                    eventTypeFilter === t
                      ? "border-emerald-500/45 bg-emerald-500/15 text-emerald-200"
                      : "border-white/10 bg-[#0b0e14] text-slate-400 hover:text-slate-200"
                  }`}
                >
                  {t === "ALL" ? "all types" : t}
                </button>
              ))}
            </div>
          </div>

          <div
            className="vault-scroll max-h-[600px] divide-y overflow-y-auto"
            style={{ borderColor: "var(--border-hairline)" }}
          >
            {loadingEvents ? (
              <div className="space-y-2 p-4">
                {Array.from({ length: 5 }).map((_, i) => (
                  <div key={i} className="skeleton-pulse h-16 rounded-lg" />
                ))}
              </div>
            ) : filteredEvents.length === 0 ? (
              <div className="px-4 py-14 text-center text-xs text-slate-500">
                No webhook events match this filter.
              </div>
            ) : (
              filteredEvents.map((ev) => {
                const selected = activeEvent?.id === ev.id;
                const meta = EVENT_STATUS_META[ev.status];
                return (
                  <button
                    key={ev.id}
                    type="button"
                    onClick={() => setSelectedEventId(ev.id)}
                    className={`relative w-full px-4 py-3.5 text-left transition-colors ${
                      selected ? "bg-[#192132]" : "hover:bg-white/[0.03]"
                    }`}
                  >
                    <span
                      className="pointer-events-none absolute inset-y-0 left-0 w-[3px] transition-opacity"
                      style={{
                        backgroundColor: meta.rail,
                        opacity: selected ? 1 : 0.45,
                      }}
                    />

                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono-tabular text-xs font-semibold text-slate-100">
                        {ev.event_type}
                      </span>
                      <span
                        className={`inline-flex items-center rounded border px-2 py-0.5 font-mono-tabular text-[10px] font-semibold ${meta.badge}`}
                      >
                        {ev.status}
                      </span>
                    </div>

                    <div className="mt-1.5 flex items-center justify-between font-mono-tabular text-[11px] text-slate-500">
                      <span>{formatShortId(ev.id)}</span>
                      <span>
                        {ev.attempt_count}/{ev.max_attempts} tries ·{" "}
                        {formatDateTime(ev.created_at)}
                      </span>
                    </div>

                    {ev.last_error && (
                      <p className="mt-1 truncate font-mono-tabular text-[11px] text-rose-300/90">
                        {ev.last_error}
                      </p>
                    )}
                  </button>
                );
              })
            )}
          </div>
        </SpotlightCard>

        {/* Right Pane: Animated Payload & Delivery Inspector */}
        <div className="lg:col-span-7">
          <WebhookEventInspector
            event={activeEvent}
            endpointMap={endpointMap}
            canManageWebhooks={canManageWebhooks}
            replaying={replayEventMutation.isPending}
            onReplay={(id) => replayEventMutation.mutate(id)}
          />
        </div>
      </section>

      {/* Spring-Animated Register Webhook Endpoint Modal */}
      <AnimatePresence>
        {showEndpointModal && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.16 }}
            onClick={() => setShowEndpointModal(false)}
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-xs"
          >
            <motion.div
              initial={{ opacity: 0, scale: 0.95, y: 12 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.96, y: 8 }}
              transition={{ duration: 0.22, ease: EASE_VAULT }}
              onClick={(e) => e.stopPropagation()}
              className="w-full max-w-lg rounded-xl border p-6 shadow-2xl"
              style={{
                backgroundColor: "var(--bg-elevated)",
                borderColor: "var(--border-strong)",
              }}
            >
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-center gap-2.5">
                  <div className="flex h-9 w-9 items-center justify-center rounded-lg border border-sky-500/35 bg-sky-500/15 text-sky-300">
                    <Globe className="h-4 w-4" />
                  </div>
                  <div>
                    <h3 className="font-display text-lg font-semibold text-slate-100">
                      Register webhook endpoint
                    </h3>
                    <p className="text-xs text-slate-400">
                      Generates a dedicated{" "}
                      <span className="font-mono-tabular text-slate-200">
                        whsec_
                      </span>{" "}
                      HMAC secret for this {mode} mode listener.
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setShowEndpointModal(false)}
                  className="rounded-md p-1 text-slate-400 hover:bg-white/10 hover:text-slate-100"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              <form onSubmit={submitEndpoint} className="mt-5 space-y-4">
                <div>
                  <label className="mb-1.5 block text-xs font-medium text-slate-300">
                    Receiver URL
                  </label>
                  <input
                    type="url"
                    required
                    placeholder="http://host.docker.internal:8000/api/v1/webhooks/payments"
                    value={epUrl}
                    onChange={(e) => setEpUrl(e.target.value)}
                    className="w-full rounded-lg border px-3 py-2 font-mono-tabular text-xs text-slate-100 outline-none focus:border-emerald-500/60"
                    style={{
                      backgroundColor: "var(--bg-canvas)",
                      borderColor: "var(--border-hairline)",
                    }}
                  />
                </div>

                <div>
                  <label className="mb-1.5 block text-xs font-medium text-slate-300">
                    Description (optional)
                  </label>
                  <input
                    type="text"
                    placeholder="e.g. Logeon local booking confirmation listener"
                    value={epDesc}
                    onChange={(e) => setEpDesc(e.target.value)}
                    className="w-full rounded-lg border px-3 py-2 text-xs text-slate-100 outline-none focus:border-emerald-500/60"
                    style={{
                      backgroundColor: "var(--bg-canvas)",
                      borderColor: "var(--border-hairline)",
                    }}
                  />
                </div>

                <div>
                  <span className="mb-2 block text-xs font-medium text-slate-300">
                    Subscribed events
                  </span>
                  <div className="flex flex-wrap gap-1.5">
                    {EVENT_TYPE_OPTIONS.map((evt) => {
                      const active = epEvents.includes(evt);
                      return (
                        <button
                          key={evt}
                          type="button"
                          onClick={() => toggleEventSubscription(evt)}
                          className={`rounded-md border px-2.5 py-1 font-mono-tabular text-[11px] font-medium transition ${
                            active
                              ? "border-emerald-500/50 bg-emerald-500/15 text-emerald-200"
                              : "border-white/10 bg-[#0b0e14] text-slate-400 hover:text-slate-200"
                          }`}
                        >
                          {active ? "✓ " : ""}
                          {evt === "*" ? "* (all events)" : evt}
                        </button>
                      );
                    })}
                  </div>
                </div>

                {epError && (
                  <p className="rounded-lg border border-rose-500/35 bg-rose-500/15 px-3 py-2 text-xs text-rose-200">
                    {epError}
                  </p>
                )}

                <div className="flex justify-end gap-2 pt-2">
                  <button
                    type="button"
                    onClick={() => setShowEndpointModal(false)}
                    className="rounded-lg border px-3 py-1.5 text-xs text-slate-300 hover:bg-white/5"
                    style={{ borderColor: "var(--border-hairline)" }}
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={createEndpointMutation.isPending}
                    className="rounded-lg bg-emerald-500 px-4 py-1.5 text-xs font-semibold text-slate-950 transition hover:bg-emerald-400 disabled:opacity-50"
                  >
                    {createEndpointMutation.isPending
                      ? "Registering..."
                      : "Register endpoint"}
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