"use client";

import { AnimatePresence, motion } from "framer-motion";
import {
  AlertTriangle,
  Check,
  ChevronDown,
  Clock,
  Copy,
  RotateCcw,
  ShieldCheck,
  Webhook,
} from "lucide-react";
import { useState } from "react";

import { EASE_VAULT, SpotlightCard } from "@/components/OverviewPrimitives";
import { SectionInfoButton } from "@/components/SectionInfoButton";
import { formatDateTime } from "@/lib/format";
import type {
  WebhookDeliveryItem,
  WebhookEndpointItem,
  WebhookEventItem,
  WebhookEventStatus,
} from "@/lib/types";

const STATUS_BADGE: Record<WebhookEventStatus, string> = {
  DELIVERED: "border-emerald-500/35 bg-emerald-500/15 text-emerald-200",
  PENDING: "border-amber-500/35 bg-amber-500/15 text-amber-200",
  DEAD_LETTERED: "border-rose-500/40 bg-rose-500/15 text-rose-200",
};

function parseSignatureParts(sig: string): { ts: string | null; v1: string | null } {
  let ts: string | null = null;
  let v1: string | null = null;
  for (const part of sig.split(",")) {
    const [k, v] = part.trim().split("=", 2);
    if (k === "t" && v) ts = v;
    if (k === "v1" && v) v1 = v;
  }
  return { ts, v1 };
}

function HttpStatusBadge({
  code,
  succeeded,
}: {
  code: number | null;
  succeeded: boolean;
}) {
  if (code === null) {
    return (
      <span className="inline-flex items-center rounded border border-rose-500/35 bg-rose-500/15 px-2 py-0.5 font-mono-tabular text-[11px] font-semibold text-rose-200">
        NETWORK ERR
      </span>
    );
  }
  const cls = succeeded
    ? "border-emerald-500/35 bg-emerald-500/15 text-emerald-200"
    : code >= 500
      ? "border-rose-500/35 bg-rose-500/15 text-rose-200"
      : "border-amber-500/35 bg-amber-500/15 text-amber-200";
  return (
    <span
      className={`inline-flex items-center rounded border px-2 py-0.5 font-mono-tabular text-[11px] font-semibold ${cls}`}
    >
      HTTP {code}
    </span>
  );
}

function DeliveryAttemptAccordion({
  delivery,
  endpointUrl,
  defaultOpen,
}: {
  delivery: WebhookDeliveryItem;
  endpointUrl: string | undefined;
  defaultOpen: boolean;
}) {
  const [open, setOpen] = useState(defaultOpen);
  const [copiedSig, setCopiedSig] = useState(false);

  const sigHeader = String(
    delivery.request_headers?.["X-Trapeza-Signature"] ?? ""
  );
  const { ts, v1 } = parseSignatureParts(sigHeader);

  async function copySignature() {
    if (!sigHeader) return;
    await navigator.clipboard.writeText(sigHeader);
    setCopiedSig(true);
    setTimeout(() => setCopiedSig(false), 1600);
  }

  return (
    <div
      className="overflow-hidden rounded-xl border transition-colors"
      style={{
        backgroundColor: "var(--bg-canvas)",
        borderColor: delivery.succeeded
          ? "rgba(16, 185, 129, 0.3)"
          : "rgba(244, 63, 94, 0.28)",
      }}
    >
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="flex w-full flex-wrap items-center justify-between gap-2 px-4 py-3 text-left transition hover:bg-white/[0.03]"
      >
        <div className="flex flex-wrap items-center gap-2.5">
          <motion.span
            animate={{ rotate: open ? 180 : 0 }}
            transition={{ duration: 0.18, ease: EASE_VAULT }}
            className="inline-flex text-slate-400"
          >
            <ChevronDown className="h-3.5 w-3.5" />
          </motion.span>
          <span className="font-mono-tabular text-xs font-semibold text-slate-100">
            Attempt #{delivery.attempt_number}
          </span>
          <HttpStatusBadge
            code={delivery.http_status}
            succeeded={delivery.succeeded}
          />
          {delivery.latency_ms !== null && (
            <span className="inline-flex items-center gap-1 rounded border border-white/10 bg-[#121722] px-2 py-0.5 font-mono-tabular text-[10px] text-slate-300">
              <Clock className="h-2.5 w-2.5 text-sky-400" />
              {delivery.latency_ms} ms
            </span>
          )}
        </div>
        <span className="font-mono-tabular text-[11px] text-slate-500">
          {formatDateTime(delivery.delivered_at)}
        </span>
      </button>

      <AnimatePresence initial={false}>
        {open && (
          <motion.div
            initial={{ opacity: 0, height: 0 }}
            animate={{ opacity: 1, height: "auto" }}
            exit={{ opacity: 0, height: 0 }}
            transition={{ duration: 0.2, ease: EASE_VAULT }}
            className="overflow-hidden border-t"
            style={{ borderColor: "var(--border-hairline)" }}
          >
            <div className="space-y-3 px-4 py-3.5 text-xs">
              {endpointUrl && (
                <div>
                  <p className="text-[11px] text-slate-500">Target URL</p>
                  <p className="mt-0.5 break-all font-mono-tabular text-[11px] text-slate-200">
                    {endpointUrl}
                  </p>
                </div>
              )}

              {sigHeader && (
                <div>
                  <div className="mb-1 flex items-center justify-between gap-2">
                    <p className="text-[11px] text-slate-500">
                      Cryptographic signature (X-Trapeza-Signature)
                    </p>
                    <button
                      type="button"
                      onClick={() => void copySignature()}
                      className="inline-flex items-center gap-1 rounded border border-white/10 px-2 py-0.5 text-[10px] text-slate-300 hover:bg-white/10"
                    >
                      {copiedSig ? (
                        <Check className="h-3 w-3 text-emerald-400" />
                      ) : (
                        <Copy className="h-3 w-3" />
                      )}
                      {copiedSig ? "Copied" : "Copy header"}
                    </button>
                  </div>

                  <div className="space-y-1.5 rounded-lg border border-emerald-500/20 bg-slate-950/75 p-2.5 font-mono-tabular text-[11px]">
                    {ts && (
                      <div className="flex items-center gap-2">
                        <span className="rounded bg-sky-500/15 px-1.5 py-0.5 text-[10px] text-sky-300">
                          t (unix)
                        </span>
                        <span className="text-slate-200">{ts}</span>
                      </div>
                    )}
                    {v1 && (
                      <div className="flex items-start gap-2">
                        <span className="shrink-0 rounded bg-emerald-500/15 px-1.5 py-0.5 text-[10px] text-emerald-300">
                          v1 (hmac)
                        </span>
                        <span className="break-all text-emerald-300/90">
                          {v1}
                        </span>
                      </div>
                    )}
                  </div>
                </div>
              )}

              {delivery.error_message && (
                <div className="rounded-lg border border-rose-500/35 bg-rose-500/10 px-3 py-2 font-mono-tabular text-[11px] text-rose-200">
                  {delivery.error_message}
                </div>
              )}

              <div>
                <p className="text-[11px] text-slate-500">
                  Response body excerpt
                </p>
                <pre className="vault-scroll mt-1 max-h-28 overflow-auto rounded-lg border border-white/10 bg-slate-950/75 p-2.5 font-mono-tabular text-[11px] text-slate-300">
                  {delivery.response_body_excerpt &&
                  delivery.response_body_excerpt.trim()
                    ? delivery.response_body_excerpt
                    : "(empty response body)"}
                </pre>
              </div>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

interface WebhookEventInspectorProps {
  event: WebhookEventItem | null;
  endpointMap: Map<string, WebhookEndpointItem>;
  canManageWebhooks: boolean;
  replaying: boolean;
  onReplay: (eventId: string) => void;
}

export function WebhookEventInspector({
  event,
  endpointMap,
  canManageWebhooks,
  replaying,
  onReplay,
}: WebhookEventInspectorProps) {
  const [copiedPayload, setCopiedPayload] = useState(false);

  async function copyJson(payload: Record<string, unknown>) {
    await navigator.clipboard.writeText(JSON.stringify(payload, null, 2));
    setCopiedPayload(true);
    setTimeout(() => setCopiedPayload(false), 1700);
  }

  return (
    <SpotlightCard accent="emerald" delay={0.22} className="h-full p-5">
      <div className="mb-4 flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <h2 className="font-display text-base font-semibold text-slate-100">
            Payload & delivery timeline
          </h2>
          <SectionInfoButton
            title="Payload & delivery timeline"
            align="left"
            summary="Inspect the exact signed JSON body sent by Trapeza alongside every HTTP attempt, status code, latency, and response excerpt. Use Replay event to re-deliver any succeeded or dead-lettered event."
            mechanism="Replay resets status to PENDING with next_retry_at = now() and bumps max_attempts if exhausted, writing an immutable audit_logs record."
          />
        </div>

        {event && (
          <span className="inline-flex items-center gap-1 rounded-full border border-white/10 bg-[#0b0e14] px-2.5 py-0.5 font-mono-tabular text-[10px] text-slate-300">
            <ShieldCheck className="h-3 w-3 text-emerald-400" />
            {event.deliveries.length} attempt
            {event.deliveries.length === 1 ? "" : "s"} logged
          </span>
        )}
      </div>

      <AnimatePresence mode="wait">
        {!event ? (
          <motion.div
            key="empty-wh"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="flex min-h-[420px] flex-col items-center justify-center rounded-xl border border-dashed text-center"
            style={{
              backgroundColor: "var(--bg-canvas)",
              borderColor: "var(--border-hairline)",
            }}
          >
            <Webhook className="h-9 w-9 text-slate-600" />
            <p className="mt-3 text-sm font-medium text-slate-300">
              Select an outbox event
            </p>
            <p className="mt-1 max-w-xs text-xs text-slate-500">
              Inspect its canonical JSON payload, signed HMAC headers, HTTP
              delivery attempts, and trigger 1-click replays.
            </p>
          </motion.div>
        ) : (
          <motion.div
            key={event.id}
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -6 }}
            transition={{ duration: 0.2, ease: EASE_VAULT }}
            className="space-y-5"
          >
            {/* Event Headline & 1-Click Replay CTA */}
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span
                    className={`inline-flex items-center rounded border px-2 py-0.5 font-mono-tabular text-[10px] font-semibold ${STATUS_BADGE[event.status]}`}
                  >
                    {event.status}
                  </span>
                  <span className="rounded border border-white/10 bg-[#0b0e14] px-1.5 py-0.5 font-mono-tabular text-[10px] text-slate-300">
                    {event.mode}
                  </span>
                  <span className="font-mono-tabular text-[11px] text-slate-400">
                    Attempts: {event.attempt_count}/{event.max_attempts}
                  </span>
                </div>

                <h3 className="mt-2 font-mono-tabular text-lg font-semibold text-slate-50">
                  {event.event_type}
                </h3>
                <p className="mt-0.5 break-all font-mono-tabular text-[11px] text-slate-400">
                  ID {event.id} · Created {formatDateTime(event.created_at)}
                </p>
              </div>

              {canManageWebhooks && (
                <motion.button
                  type="button"
                  whileHover={{ y: -1 }}
                  whileTap={{ scale: 0.97 }}
                  disabled={replaying}
                  onClick={() => onReplay(event.id)}
                  className="inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-emerald-500 px-3.5 py-2 text-xs font-semibold text-slate-950 shadow-[0_8px_22px_-8px_rgba(16,185,129,0.65)] transition hover:bg-emerald-400 disabled:opacity-50"
                >
                  <RotateCcw
                    className={`h-3.5 w-3.5 ${replaying ? "animate-spin" : ""}`}
                  />
                  {replaying ? "Re-queuing..." : "Replay event"}
                </motion.button>
              )}
            </div>

            {/* Visual Attempt Stepper Rail */}
            {event.deliveries.length > 0 && (
              <div
                className="rounded-xl border px-4 py-3"
                style={{
                  backgroundColor: "var(--bg-canvas)",
                  borderColor: "var(--border-hairline)",
                }}
              >
                <p className="mb-2.5 font-mono-tabular text-[10px] font-medium uppercase tracking-wider text-slate-400">
                  Delivery attempt progression
                </p>
                <div className="flex flex-wrap items-center gap-2">
                  {event.deliveries.map((d, idx) => (
                    <div key={d.id} className="flex items-center gap-2">
                      <div
                        className={`flex items-center gap-1.5 rounded-lg border px-2.5 py-1 font-mono-tabular text-[11px] ${
                          d.succeeded
                            ? "border-emerald-500/35 bg-emerald-500/15 text-emerald-200"
                            : "border-rose-500/35 bg-rose-500/15 text-rose-200"
                        }`}
                      >
                        <span className="font-semibold">
                          #{d.attempt_number}
                        </span>
                        <span className="opacity-80">
                          {d.http_status ?? "ERR"}
                        </span>
                        {d.latency_ms !== null && (
                          <span className="text-[10px] opacity-65">
                            {d.latency_ms}ms
                          </span>
                        )}
                      </div>
                      {idx < event.deliveries.length - 1 && (
                        <span className="h-px w-4 bg-white/15" />
                      )}
                    </div>
                  ))}
                  {event.status === "PENDING" && (
                    <div className="flex items-center gap-2">
                      <span className="h-px w-4 bg-amber-400/40" />
                      <span className="inline-flex items-center gap-1.5 rounded-lg border border-amber-500/35 bg-amber-500/10 px-2.5 py-1 font-mono-tabular text-[11px] text-amber-200">
                        <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-amber-400" />
                        Retry queued
                      </span>
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* Next Retry / Last Error Banner */}
            {(event.next_retry_at || event.last_error) && (
              <div
                className="space-y-1.5 rounded-xl border p-3.5 text-xs"
                style={{
                  backgroundColor: "var(--bg-canvas)",
                  borderColor: event.last_error
                    ? "rgba(244, 63, 94, 0.35)"
                    : "rgba(245, 158, 11, 0.35)",
                }}
              >
                {event.next_retry_at && (
                  <p className="font-mono-tabular text-amber-300">
                    Next scheduled backoff retry:{" "}
                    {formatDateTime(event.next_retry_at)}
                  </p>
                )}
                {event.last_error && (
                  <div className="flex items-start gap-2 text-rose-200">
                    <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-rose-400" />
                    <p className="break-all font-mono-tabular text-[11px]">
                      {event.last_error}
                    </p>
                  </div>
                )}
              </div>
            )}

            {/* Canonical JSON Payload */}
            <div>
              <div className="mb-1.5 flex items-center justify-between">
                <p className="text-xs font-medium text-slate-300">
                  Signed event JSON payload
                </p>
                <button
                  type="button"
                  onClick={() => void copyJson(event.payload)}
                  className="inline-flex items-center gap-1 rounded-md border px-2.5 py-1 text-[11px] text-slate-300 transition hover:bg-white/10"
                  style={{ borderColor: "var(--border-hairline)" }}
                >
                  {copiedPayload ? (
                    <Check className="h-3 w-3 text-emerald-400" />
                  ) : (
                    <Copy className="h-3 w-3" />
                  )}
                  {copiedPayload ? "Copied" : "Copy JSON"}
                </button>
              </div>
              <pre
                className="vault-scroll max-h-56 overflow-auto rounded-xl border p-3.5 font-mono-tabular text-[11px] leading-relaxed text-emerald-100/90"
                style={{
                  backgroundColor: "var(--bg-canvas)",
                  borderColor: "var(--border-hairline)",
                }}
              >
                {JSON.stringify(event.payload, null, 2)}
              </pre>
            </div>

            {/* HTTP Delivery Attempts Accordion List */}
            <div>
              <div className="mb-2 flex items-center justify-between">
                <p className="text-xs font-medium text-slate-300">
                  HTTP delivery attempts ({event.deliveries.length})
                </p>
                <span className="font-mono-tabular text-[11px] text-slate-500">
                  Expand an attempt to inspect HMAC & response
                </span>
              </div>

              {event.deliveries.length === 0 ? (
                <div
                  className="rounded-xl border border-dashed px-4 py-7 text-center text-xs text-slate-500"
                  style={{ borderColor: "var(--border-hairline)" }}
                >
                  No HTTP delivery attempts logged yet (waiting for{" "}
                  <span className="font-mono-tabular text-slate-300">
                    trapeza-worker
                  </span>{" "}
                  or no active endpoint subscribed to{" "}
                  <span className="font-mono-tabular text-slate-300">
                    {event.event_type}
                  </span>
                  ).
                </div>
              ) : (
                <div className="space-y-2.5">
                  {[...event.deliveries].reverse().map((d, idx) => (
                    <DeliveryAttemptAccordion
                      key={d.id}
                      delivery={d}
                      endpointUrl={endpointMap.get(d.endpoint_id)?.url}
                      defaultOpen={idx === 0}
                    />
                  ))}
                </div>
              )}
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </SpotlightCard>
  );
}