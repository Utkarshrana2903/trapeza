"use client";

import { AnimatePresence, motion } from "framer-motion";
import {
  Check,
  Copy,
  Globe,
  KeyRound,
  Lock,
  Pause,
  Play,
  Plus,
  RefreshCw,
  Trash2,
  X,
} from "lucide-react";
import { useMemo, useState } from "react";

import { EASE_VAULT, SpotlightCard } from "@/components/OverviewPrimitives";
import { SectionInfoButton } from "@/components/SectionInfoButton";
import type {
  MerchantMode,
  WebhookEndpointItem,
  WebhookEndpointSecret,
  WebhookEventItem,
} from "@/lib/types";

function eventBadgeClass(evt: string): string {
  if (evt === "*") {
    return "border-sky-500/35 bg-sky-500/15 text-sky-200";
  }
  if (evt === "payment.succeeded") {
    return "border-emerald-500/30 bg-emerald-500/10 text-emerald-200";
  }
  if (evt === "payment.failed") {
    return "border-rose-500/30 bg-rose-500/10 text-rose-200";
  }
  if (evt === "refund.created") {
    return "border-amber-500/30 bg-amber-500/10 text-amber-200";
  }
  return "border-slate-600/50 bg-slate-800/80 text-slate-200";
}

function LatencySparkline({ values }: { values: number[] }) {
  if (values.length < 2) {
    return (
      <div className="flex h-8 items-center">
        <div className="h-px w-full bg-sky-400/30" />
      </div>
    );
  }

  const width = 160;
  const height = 32;
  const maxVal = Math.max(...values, 10);
  const minVal = Math.min(...values, 0);
  const span = Math.max(1, maxVal - minVal);

  const coords = values.map((v, i) => {
    const x = (i / (values.length - 1)) * width;
    const y = height - 5 - ((v - minVal) / span) * (height - 10);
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
      className="h-8 w-full overflow-visible"
      aria-label="Webhook delivery latency trend"
    >
      <defs>
        <linearGradient id="whLatencyFill" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#38bdf8" stopOpacity="0.32" />
          <stop offset="100%" stopColor="#38bdf8" stopOpacity="0" />
        </linearGradient>
      </defs>
      <path d={areaPath} fill="url(#whLatencyFill)" />
      <motion.path
        d={linePath}
        fill="none"
        stroke="#38bdf8"
        strokeWidth="1.75"
        strokeLinecap="round"
        strokeLinejoin="round"
        initial={{ pathLength: 0, opacity: 0.35 }}
        animate={{ pathLength: 1, opacity: 1 }}
        transition={{ duration: 0.65, ease: EASE_VAULT }}
      />
      <circle
        cx={last.x}
        cy={last.y}
        r="2.8"
        fill="#38bdf8"
        stroke="#0b0e14"
        strokeWidth="1.5"
      />
    </svg>
  );
}

interface WebhookTopStageProps {
  merchantName: string;
  mode: MerchantMode;
  canManageWebhooks: boolean;
  endpoints: WebhookEndpointItem[];
  loadingEndpoints: boolean;
  events: WebhookEventItem[];
  refreshingEvents: boolean;
  revealedSecret: WebhookEndpointSecret | null;
  togglingEndpoint: boolean;
  rotatingSecret: boolean;
  deletingEndpoint: boolean;
  onSync: () => void;
  onOpenAddEndpoint: () => void;
  onDismissSecret: () => void;
  onToggleEndpoint: (id: string, isActive: boolean) => void;
  onRotateSecret: (id: string) => void;
  onDeleteEndpoint: (id: string) => void;
}

export function WebhookTopStage({
  merchantName,
  mode,
  canManageWebhooks,
  endpoints,
  loadingEndpoints,
  events,
  refreshingEvents,
  revealedSecret,
  togglingEndpoint,
  rotatingSecret,
  deletingEndpoint,
  onSync,
  onOpenAddEndpoint,
  onDismissSecret,
  onToggleEndpoint,
  onRotateSecret,
  onDeleteEndpoint,
}: WebhookTopStageProps) {
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  const modeEndpoints = useMemo(
    () => endpoints.filter((ep) => ep.mode === mode),
    [endpoints, mode]
  );

  const metrics = useMemo(() => {
    const delivered = events.filter((e) => e.status === "DELIVERED").length;
    const pending = events.filter((e) => e.status === "PENDING").length;
    const dlq = events.filter((e) => e.status === "DEAD_LETTERED").length;
    const total = events.length;
    const deliveryRate =
      total > 0 ? Math.round((delivered / total) * 100) : 100;

    const latencies: number[] = [];
    for (const ev of [...events].reverse()) {
      for (const d of ev.deliveries) {
        if (d.latency_ms !== null) latencies.push(d.latency_ms);
      }
    }
    const recentLatencies = latencies.slice(-14);
    const avgLatency =
      latencies.length > 0
        ? Math.round(latencies.reduce((a, b) => a + b, 0) / latencies.length)
        : 0;
    const maxLatency =
      latencies.length > 0 ? Math.max(...latencies) : 0;

    const activeEndpoints = modeEndpoints.filter((e) => e.is_active).length;

    return {
      delivered,
      pending,
      dlq,
      total,
      deliveryRate,
      avgLatency,
      maxLatency,
      recentLatencies,
      activeEndpoints,
    };
  }, [events, modeEndpoints]);

  async function copyValue(key: string, text: string) {
    await navigator.clipboard.writeText(text);
    setCopiedId(key);
    setTimeout(() => setCopiedId((prev) => (prev === key ? null : prev)), 1700);
  }

  const ringRadius = 22;
  const ringCircumference = 2 * Math.PI * ringRadius;
  const ringOffset =
    ringCircumference - (metrics.deliveryRate / 100) * ringCircumference;
  const hasDlq = metrics.dlq > 0;
  const totalBarDenom = Math.max(1, metrics.total);

  return (
    <div className="space-y-5">
      {/* Sculpted Webhook Command Header */}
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
              "linear-gradient(90deg, transparent, rgba(56,189,248,0.6), rgba(16,185,129,0.55), transparent)",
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
                HMAC-SHA256 · 5s live poll · {mode}
              </span>
              <SectionInfoButton
                title="Webhook inspector"
                align="left"
                summary="Monitors Trapeza's reliable outbound event bus. Every payment capture, decline, refund, or split writes an outbox event atomically with its ledger entry and dispatches signed HTTP webhooks."
                mechanism="Dedicated trapeza-worker polls pending rows with SELECT ... FOR UPDATE SKIP LOCKED, signs payloads with t=<ts>,v1=<hex>, retries with exponential backoff + jitter, and isolates exhausted events in DLQ."
              />
            </div>

            <h1 className="font-display mt-2 text-2xl font-semibold text-slate-100">
              Webhook inspector
            </h1>
            <p className="mt-0.5 text-xs text-slate-400">
              Transactional outbox dispatch telemetry, cryptographic signing
              endpoints, delivery attempt logs, and 1-click DLQ replay.
            </p>
          </div>

          <div className="flex items-center gap-2.5">
            <motion.button
              type="button"
              whileTap={{ scale: 0.97 }}
              onClick={onSync}
              className="inline-flex items-center gap-1.5 rounded-lg border px-3.5 py-2 text-xs font-medium text-slate-200 transition hover:bg-slate-800"
              style={{
                backgroundColor: "var(--bg-canvas)",
                borderColor: "var(--border-strong)",
              }}
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${refreshingEvents ? "animate-spin" : ""}`}
              />
              Sync outbox
            </motion.button>

            {canManageWebhooks && (
              <motion.button
                type="button"
                whileHover={{ y: -1 }}
                whileTap={{ scale: 0.98 }}
                onClick={onOpenAddEndpoint}
                className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-500 px-4 py-2 text-xs font-semibold text-slate-950 shadow-[0_8px_24px_-6px_rgba(16,185,129,0.55)] transition hover:bg-emerald-400"
              >
                <Plus className="h-3.5 w-3.5" />
                Add endpoint
              </motion.button>
            )}
          </div>
        </div>
      </motion.div>

      {/* Asymmetric Telemetry Stage: Live Outbox Pipeline (7 cols) + Delivery Ring & Latency Cards (5 cols) */}
      <div className="grid gap-4 lg:grid-cols-12">
        {/* Left: Live Transactional Outbox Pipeline Schematic */}
        <SpotlightCard
          accent={hasDlq ? "rose" : "emerald"}
          delay={0.06}
          className="flex flex-col justify-between p-5 lg:col-span-7"
        >
          <div>
            <div className="flex items-start justify-between gap-2">
              <div>
                <div className="flex items-center gap-2">
                  <h2 className="font-display text-base font-semibold text-slate-100">
                    Transactional outbox pipeline
                  </h2>
                  <SectionInfoButton
                    title="Transactional outbox pipeline"
                    align="left"
                    summary="Shows how events move reliably from PostgreSQL into your merchant webhook servers without blocking checkout latency or losing messages on transient network failures."
                    mechanism="Ledger commit & webhook_events INSERT share one ACID transaction. Exhausted retries route to DEAD_LETTERED where 1-click Replay re-arms them immediately."
                  />
                </div>
                <p className="mt-0.5 text-xs text-slate-400">
                  At-least-once delivery via{" "}
                  <span className="font-mono-tabular text-slate-300">
                    trapeza-worker
                  </span>{" "}
                  with exponential backoff and dead-letter isolation.
                </p>
              </div>

              <span
                className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 font-mono-tabular text-[10px] font-semibold ${
                  hasDlq
                    ? "border-rose-500/35 bg-rose-500/15 text-rose-200"
                    : "border-emerald-500/30 bg-emerald-500/10 text-emerald-300"
                }`}
              >
                <span className="relative flex h-1.5 w-1.5">
                  <span
                    className={`live-ping-ring absolute inline-flex h-full w-full rounded-full ${
                      hasDlq ? "bg-rose-400" : "bg-emerald-400"
                    }`}
                  />
                  <span
                    className={`relative inline-flex h-1.5 w-1.5 rounded-full ${
                      hasDlq ? "bg-rose-400" : "bg-emerald-400"
                    }`}
                  />
                </span>
                {hasDlq ? `${metrics.dlq} IN DLQ` : "OUTBOX HEALTHY"}
              </span>
            </div>

            {/* Animated Pipeline SVG */}
            <div
              className="vault-dot-grid mt-4 rounded-xl border px-3 py-3"
              style={{
                backgroundColor: "var(--bg-canvas)",
                borderColor: "var(--border-hairline)",
              }}
            >
              <svg
                viewBox="0 0 460 112"
                className="h-[112px] w-full"
                aria-label="Transactional outbox webhook delivery pipeline"
              >
                {/* Track 1: PG Outbox -> Worker */}
                <line
                  x1="108"
                  y1="38"
                  x2="174"
                  y2="38"
                  stroke="rgba(255,255,255,0.14)"
                  strokeWidth="2"
                />
                <line
                  x1="108"
                  y1="38"
                  x2="174"
                  y2="38"
                  stroke="#38bdf8"
                  strokeWidth="2"
                  className="circuit-flow-line"
                />

                {/* Track 2: Worker -> Merchant Endpoint */}
                <line
                  x1="286"
                  y1="38"
                  x2="350"
                  y2="38"
                  stroke="rgba(255,255,255,0.14)"
                  strokeWidth="2"
                />
                <line
                  x1="286"
                  y1="38"
                  x2="350"
                  y2="38"
                  stroke="#10b981"
                  strokeWidth="2"
                  className="circuit-flow-line"
                />

                {/* Track 3: Worker -> DLQ Branch */}
                <path
                  d="M 230 58 L 230 84 L 350 84"
                  fill="none"
                  stroke={hasDlq ? "#f43f5e" : "rgba(255,255,255,0.12)"}
                  strokeWidth="1.75"
                  strokeDasharray="4 4"
                />

                {/* Gliding Signed Event Packet */}
                <motion.circle
                  cy="38"
                  r="3.4"
                  fill="#10b981"
                  initial={{ cx: 112, opacity: 0 }}
                  animate={{ cx: [112, 346], opacity: [0, 1, 1, 0] }}
                  transition={{
                    duration: 2.3,
                    repeat: Infinity,
                    ease: "linear",
                  }}
                />

                {/* Node 1: PG Outbox */}
                <rect
                  x="8"
                  y="18"
                  width="100"
                  height="40"
                  rx="8"
                  fill="#121722"
                  stroke="rgba(56,189,248,0.4)"
                  strokeWidth="1.1"
                />
                <text
                  x="58"
                  y="35"
                  textAnchor="middle"
                  fill="#f1f5f9"
                  fontSize="9.5"
                  fontWeight="600"
                  fontFamily="var(--font-jetbrains), monospace"
                >
                  PG OUTBOX
                </text>
                <text
                  x="58"
                  y="48"
                  textAnchor="middle"
                  fill="#94a3b8"
                  fontSize="8"
                  fontFamily="var(--font-jetbrains), monospace"
                >
                  {metrics.total} events
                </text>

                {/* Node 2: Worker */}
                <rect
                  x="174"
                  y="18"
                  width="112"
                  height="40"
                  rx="8"
                  fill="#121722"
                  stroke="rgba(16,185,129,0.45)"
                  strokeWidth="1.1"
                />
                <text
                  x="230"
                  y="35"
                  textAnchor="middle"
                  fill="#f1f5f9"
                  fontSize="9.5"
                  fontWeight="600"
                  fontFamily="var(--font-jetbrains), monospace"
                >
                  SKIP LOCKED
                </text>
                <text
                  x="230"
                  y="48"
                  textAnchor="middle"
                  fill="#6ee7b7"
                  fontSize="8"
                  fontFamily="var(--font-jetbrains), monospace"
                >
                  HMAC-SHA256
                </text>

                {/* Node 3: Merchant Endpoint */}
                <rect
                  x="350"
                  y="18"
                  width="102"
                  height="40"
                  rx="8"
                  fill="#121722"
                  stroke="rgba(16,185,129,0.35)"
                  strokeWidth="1.1"
                />
                <text
                  x="401"
                  y="35"
                  textAnchor="middle"
                  fill="#f1f5f9"
                  fontSize="9.5"
                  fontWeight="600"
                  fontFamily="var(--font-jetbrains), monospace"
                >
                  ENDPOINTS
                </text>
                <text
                  x="401"
                  y="48"
                  textAnchor="middle"
                  fill="#34d399"
                  fontSize="8"
                  fontFamily="var(--font-jetbrains), monospace"
                >
                  {metrics.delivered} ok (2xx)
                </text>

                {/* Node 4: Dead-Letter Queue */}
                <rect
                  x="350"
                  y="68"
                  width="102"
                  height="32"
                  rx="7"
                  fill={hasDlq ? "rgba(244,63,94,0.12)" : "#121722"}
                  stroke={hasDlq ? "rgba(244,63,94,0.55)" : "rgba(255,255,255,0.12)"}
                  strokeWidth="1.1"
                />
                <text
                  x="401"
                  y="83"
                  textAnchor="middle"
                  fill={hasDlq ? "#fda4af" : "#94a3b8"}
                  fontSize="8.5"
                  fontWeight="600"
                  fontFamily="var(--font-jetbrains), monospace"
                >
                  DLQ · {metrics.dlq}
                </text>
                <text
                  x="401"
                  y="94"
                  textAnchor="middle"
                  fill="#64748b"
                  fontSize="7"
                  fontFamily="var(--font-jetbrains), monospace"
                >
                  1-click replay
                </text>
              </svg>
            </div>
          </div>

          {/* Proportional Outbox Status Distribution Bar */}
          <div className="mt-4 space-y-2">
            <div className="flex h-2 w-full overflow-hidden rounded-full bg-slate-800/90">
              <motion.div
                initial={{ width: 0 }}
                animate={{
                  width: `${(metrics.delivered / totalBarDenom) * 100}%`,
                }}
                transition={{ duration: 0.6, ease: EASE_VAULT }}
                className="h-full bg-emerald-400"
              />
              <motion.div
                initial={{ width: 0 }}
                animate={{
                  width: `${(metrics.pending / totalBarDenom) * 100}%`,
                }}
                transition={{ duration: 0.6, delay: 0.06, ease: EASE_VAULT }}
                className="h-full bg-amber-400"
              />
              <motion.div
                initial={{ width: 0 }}
                animate={{
                  width: `${(metrics.dlq / totalBarDenom) * 100}%`,
                }}
                transition={{ duration: 0.6, delay: 0.12, ease: EASE_VAULT }}
                className="h-full bg-rose-400"
              />
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 font-mono-tabular text-[11px]">
              <span className="flex items-center gap-1.5 text-emerald-300">
                <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
                {metrics.delivered} delivered
              </span>
              <span className="flex items-center gap-1.5 text-amber-300">
                <span className="h-1.5 w-1.5 rounded-full bg-amber-400" />
                {metrics.pending} pending / retrying
              </span>
              <span className="flex items-center gap-1.5 text-rose-300">
                <span className="h-1.5 w-1.5 rounded-full bg-rose-400" />
                {metrics.dlq} dead-lettered
              </span>
            </div>
          </div>
        </SpotlightCard>

        {/* Right: Delivery Success Ring + Endpoint Latency Telemetry */}
        <div className="grid gap-4 sm:grid-cols-2 lg:col-span-5 lg:grid-cols-1">
          {/* Card 1: Delivery Success Efficiency Ring */}
          <SpotlightCard
            accent={hasDlq ? "amber" : "emerald"}
            delay={0.11}
            className="flex items-center justify-between gap-4 p-5"
          >
            <div>
              <div className="flex items-center gap-2">
                <p className="text-xs font-medium text-slate-400">
                  Delivery reliability
                </p>
                <SectionInfoButton
                  title="Delivery reliability"
                  summary="Percentage of outbox events acknowledged with a 2xx response by registered merchant endpoints."
                  mechanism="Events with non-2xx status or timeouts back off exponentially with ±15% randomized jitter before entering DLQ."
                />
              </div>
              <p className="mt-2 font-mono-tabular text-3xl font-semibold text-slate-50">
                {metrics.deliveryRate}%
              </p>
              <p className="mt-1 font-mono-tabular text-[11px] text-slate-400">
                {metrics.delivered} of {metrics.total} events acknowledged
              </p>
            </div>

            <div className="relative flex h-16 w-16 shrink-0 items-center justify-center">
              <svg className="h-16 w-16 -rotate-90" viewBox="0 0 54 54">
                <circle
                  cx="27"
                  cy="27"
                  r={ringRadius}
                  fill="none"
                  stroke="rgba(255,255,255,0.08)"
                  strokeWidth="4.5"
                />
                <motion.circle
                  cx="27"
                  cy="27"
                  r={ringRadius}
                  fill="none"
                  stroke={hasDlq ? "#f59e0b" : "#10b981"}
                  strokeWidth="4.5"
                  strokeLinecap="round"
                  strokeDasharray={ringCircumference}
                  initial={{ strokeDashoffset: ringCircumference }}
                  animate={{ strokeDashoffset: ringOffset }}
                  transition={{ duration: 0.85, ease: EASE_VAULT }}
                />
              </svg>
              <span className="absolute font-mono-tabular text-xs font-semibold text-slate-100">
                {metrics.deliveryRate}%
              </span>
            </div>
          </SpotlightCard>

          {/* Card 2: Active Endpoints & Round-Trip Latency */}
          <SpotlightCard
            accent="sky"
            delay={0.16}
            className="flex flex-col justify-between p-5"
          >
            <div className="flex items-start justify-between gap-2">
              <div>
                <div className="flex items-center gap-2">
                  <p className="text-xs font-medium text-slate-400">
                    Endpoint latency & targets
                  </p>
                  <SectionInfoButton
                    title="Endpoint latency & targets"
                    summary="Tracks active webhook receivers in this mode and average HTTP round-trip time measured by trapeza-worker."
                    mechanism="Each outbound POST has an 8-second timeout and logs exact latency_ms + response excerpt to webhook_deliveries."
                  />
                </div>
                <div className="mt-1.5 flex items-baseline gap-2.5">
                  <span className="font-mono-tabular text-2xl font-semibold text-slate-50">
                    {metrics.avgLatency > 0 ? `${metrics.avgLatency} ms` : "—"}
                  </span>
                  <span className="font-mono-tabular text-[11px] text-sky-300">
                    {metrics.activeEndpoints} active target
                    {metrics.activeEndpoints === 1 ? "" : "s"}
                  </span>
                </div>
              </div>
              <Globe className="h-4 w-4 shrink-0 text-sky-400" />
            </div>

            <div className="mt-2.5">
              <LatencySparkline values={metrics.recentLatencies} />
              <div className="mt-1 flex items-center justify-between font-mono-tabular text-[10px] text-slate-500">
                <span>Recent attempts ({metrics.recentLatencies.length})</span>
                <span>
                  Peak: {metrics.maxLatency > 0 ? `${metrics.maxLatency} ms` : "—"}
                </span>
              </div>
            </div>
          </SpotlightCard>
        </div>
      </div>

      {/* Animated Revealed Signing Secret Banner */}
      <AnimatePresence>
        {revealedSecret && (
          <motion.div
            initial={{ opacity: 0, y: -8, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -6, scale: 0.98 }}
            transition={{ duration: 0.24, ease: EASE_VAULT }}
            className="rounded-xl border border-emerald-500/45 bg-emerald-500/10 p-4"
          >
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="min-w-0 flex-1">
                <p className="text-xs font-semibold text-emerald-200">
                  Webhook signing secret for {revealedSecret.url} — copy now
                </p>
                <div
                  className="mt-2 rounded-lg border px-3 py-2"
                  style={{
                    backgroundColor: "var(--bg-canvas)",
                    borderColor: "rgba(16, 185, 129, 0.3)",
                  }}
                >
                  <code className="break-all font-mono-tabular text-xs font-medium text-emerald-200">
                    {revealedSecret.signing_secret}
                  </code>
                </div>
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() =>
                    void copyValue("wh-secret", revealedSecret.signing_secret)
                  }
                  className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-500 px-3 py-2 text-xs font-semibold text-slate-950 transition hover:bg-emerald-400"
                >
                  {copiedId === "wh-secret" ? (
                    <Check className="h-3.5 w-3.5" />
                  ) : (
                    <Copy className="h-3.5 w-3.5" />
                  )}
                  {copiedId === "wh-secret" ? "Copied" : "Copy secret"}
                </button>
                <button
                  type="button"
                  onClick={onDismissSecret}
                  aria-label="Dismiss signing secret"
                  className="rounded-lg border border-white/10 p-2 text-slate-300 hover:bg-white/10"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Registered Webhook Endpoints Registry */}
      <SpotlightCard accent="sky" delay={0.18} className="p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <div className="flex items-center gap-2">
              <h2 className="font-display text-base font-semibold text-slate-100">
                Registered endpoints ({mode})
              </h2>
              <span className="rounded-full border border-white/10 bg-[#0b0e14] px-2 py-0.5 font-mono-tabular text-[11px] text-slate-300">
                {modeEndpoints.length} configured
              </span>
              <SectionInfoButton
                title="Registered webhook endpoints"
                align="left"
                summary="HTTPS/HTTP callback URLs subscribed to specific Trapeza event types. Pause an endpoint anytime or rotate its whsec_ secret without losing event history."
                mechanism="Consumers verify X-Trapeza-Signature using constant-time hmac.compare_digest and a 300-second replay window via trapeza_sdk.verify_webhook_signature."
              />
            </div>
            <p className="mt-0.5 text-xs text-slate-400">
              Every delivery carries{" "}
              <span className="font-mono-tabular text-slate-300">
                X-Trapeza-Signature: t=&lt;unix_ts&gt;,v1=&lt;hmac_sha256&gt;
              </span>
            </p>
          </div>
        </div>

        <div className="mt-4 space-y-2.5">
          {loadingEndpoints ? (
            <div className="skeleton-pulse h-16 rounded-xl" />
          ) : modeEndpoints.length === 0 ? (
            <div
              className="flex flex-col items-center justify-center rounded-xl border border-dashed px-4 py-8 text-center"
              style={{ borderColor: "var(--border-hairline)" }}
            >
              <Globe className="h-6 w-6 text-slate-600" />
              <p className="mt-2 text-xs font-medium text-slate-300">
                No webhook endpoints registered in {mode} mode yet
              </p>
              <p className="mt-0.5 text-[11px] text-slate-500">
                Add a Logeon, Dromikos, or test listener URL to start receiving
                signed deliveries.
              </p>
            </div>
          ) : (
            modeEndpoints.map((ep) => {
              const confirmingDelete = confirmDeleteId === ep.id;
              return (
                <div
                  key={ep.id}
                  className="flex flex-wrap items-center justify-between gap-3 rounded-xl border px-4 py-3.5 transition hover:border-white/15"
                  style={{
                    backgroundColor: "var(--bg-canvas)",
                    borderColor: "var(--border-hairline)",
                  }}
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="relative flex h-2 w-2 shrink-0">
                        {ep.is_active && (
                          <span className="live-ping-ring absolute inline-flex h-full w-full rounded-full bg-emerald-400" />
                        )}
                        <span
                          className={`relative inline-flex h-2 w-2 rounded-full ${
                            ep.is_active ? "bg-emerald-400" : "bg-slate-600"
                          }`}
                        />
                      </span>

                      <p className="truncate font-mono-tabular text-xs font-semibold text-slate-100">
                        {ep.url}
                      </p>

                      <button
                        type="button"
                        onClick={() => void copyValue(`url-${ep.id}`, ep.url)}
                        className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] text-slate-400 hover:bg-white/10 hover:text-slate-100"
                        title="Copy endpoint URL"
                      >
                        {copiedId === `url-${ep.id}` ? (
                          <Check className="h-3 w-3 text-emerald-400" />
                        ) : (
                          <Copy className="h-3 w-3" />
                        )}
                      </button>

                      <span className="rounded border border-white/10 bg-[#121722] px-1.5 py-0.5 font-mono-tabular text-[10px] text-slate-400">
                        {ep.signing_secret_preview}
                      </span>
                    </div>

                    <div className="mt-2 flex flex-wrap items-center gap-1.5">
                      {ep.description && (
                        <span className="mr-1 text-[11px] text-slate-400">
                          {ep.description} ·
                        </span>
                      )}
                      {ep.subscribed_events.map((evt) => (
                        <span
                          key={evt}
                          className={`rounded border px-2 py-0.5 font-mono-tabular text-[10px] font-medium ${eventBadgeClass(evt)}`}
                        >
                          {evt}
                        </span>
                      ))}
                    </div>
                  </div>

                  {canManageWebhooks && (
                    <div className="flex flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        disabled={togglingEndpoint}
                        onClick={() => onToggleEndpoint(ep.id, !ep.is_active)}
                        className="inline-flex items-center gap-1 rounded-md border px-2.5 py-1.5 text-[11px] font-medium text-slate-200 transition hover:bg-white/10"
                        style={{ borderColor: "var(--border-hairline)" }}
                      >
                        {ep.is_active ? (
                          <>
                            <Pause className="h-3 w-3 text-amber-300" />
                            Pause
                          </>
                        ) : (
                          <>
                            <Play className="h-3 w-3 text-emerald-400" />
                            Enable
                          </>
                        )}
                      </button>

                      <button
                        type="button"
                        disabled={rotatingSecret}
                        onClick={() => onRotateSecret(ep.id)}
                        className="inline-flex items-center gap-1 rounded-md border px-2.5 py-1.5 text-[11px] font-medium text-slate-200 transition hover:bg-white/10"
                        style={{ borderColor: "var(--border-hairline)" }}
                      >
                        <KeyRound className="h-3 w-3 text-sky-400" />
                        Rotate secret
                      </button>

                      {confirmingDelete ? (
                        <div className="flex items-center gap-1">
                          <button
                            type="button"
                            disabled={deletingEndpoint}
                            onClick={() => {
                              onDeleteEndpoint(ep.id);
                              setConfirmDeleteId(null);
                            }}
                            className="rounded-md bg-rose-500 px-2.5 py-1.5 text-[11px] font-semibold text-white hover:bg-rose-400 disabled:opacity-50"
                          >
                            Confirm
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteId(null)}
                            className="rounded-md border border-white/15 px-2 py-1.5 text-[11px] text-slate-300 hover:bg-white/10"
                          >
                            Cancel
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteId(ep.id)}
                          title="Delete endpoint"
                          className="rounded-md border border-rose-500/30 bg-rose-500/10 p-1.5 text-rose-300 transition hover:bg-rose-500/20"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>
      </SpotlightCard>
    </div>
  );
}