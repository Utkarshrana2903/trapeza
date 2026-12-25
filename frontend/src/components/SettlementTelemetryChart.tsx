"use client";

import { motion } from "framer-motion";
import { BarChart3, TrendingUp } from "lucide-react";
import { useMemo, useState } from "react";
import {
  Area,
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  ComposedChart,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";

import { SpotlightCard } from "@/components/OverviewPrimitives";
import { SectionInfoButton } from "@/components/SectionInfoButton";
import { formatDateTime, formatINR } from "@/lib/format";
import type { MerchantMode, PaymentIntentItem } from "@/lib/types";

interface TelemetryPoint {
  seq: string;
  timeTick: string;
  createdAt: string;
  refFull: string;
  amountMinor: number;
  amountInr: number;
  cumulativeMinor: number;
  cumulativeInr: number;
  status: PaymentIntentItem["status"];
  fraudScore: number;
  failureCode: string | null;
}

interface ChartTooltipProps {
  active?: boolean;
  payload?: Array<{ payload: TelemetryPoint }>;
}

function TelemetryTooltip({ active, payload }: ChartTooltipProps) {
  if (!active || !payload || payload.length === 0) return null;
  const pt = payload[0].payload;
  const isOk = pt.status === "SUCCEEDED";
  const isAction = pt.status === "REQUIRES_ACTION";

  return (
    <div
      className="min-w-[205px] rounded-xl border px-3.5 py-2.5 text-xs shadow-2xl backdrop-blur-md"
      style={{
        backgroundColor: "rgba(15, 20, 30, 0.96)",
        borderColor: isOk
          ? "rgba(16, 185, 129, 0.35)"
          : isAction
            ? "rgba(245, 158, 11, 0.4)"
            : "rgba(244, 63, 94, 0.4)",
      }}
    >
      <div className="flex items-center justify-between gap-3">
        <span className="font-mono-tabular font-semibold text-slate-100">
          {pt.refFull}
        </span>
        <span
          className={`rounded px-1.5 py-0.5 font-mono-tabular text-[10px] font-semibold ${
            isOk
              ? "bg-emerald-500/15 text-emerald-300"
              : isAction
                ? "bg-amber-500/15 text-amber-300"
                : "bg-rose-500/15 text-rose-300"
          }`}
        >
          {pt.status}
        </span>
      </div>

      <div className="mt-2 space-y-1 font-mono-tabular text-[11px]">
        <div className="flex items-center justify-between">
          <span className="text-slate-400">Ticket</span>
          <span
            className={`font-semibold ${
              isOk ? "text-emerald-300" : "text-rose-300"
            }`}
          >
            {isOk ? "+" : ""}
            {formatINR(pt.amountMinor)}
          </span>
        </div>
        <div className="flex items-center justify-between">
          <span className="text-slate-400">Cumulative</span>
          <span className="font-semibold text-slate-100">
            {formatINR(pt.cumulativeMinor)}
          </span>
        </div>
      </div>

      <div className="mt-2 flex items-center justify-between border-t border-white/10 pt-1.5 font-mono-tabular text-[10px] text-slate-400">
        <span>Risk {pt.fraudScore}/100</span>
        <span>{pt.createdAt}</span>
      </div>
      {pt.failureCode && (
        <p className="mt-1 font-mono-tabular text-[10px] text-rose-300">
          {pt.failureCode}
        </p>
      )}
    </div>
  );
}

function formatCompactTick(iso: string, fallbackIndex: number): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return `#${fallbackIndex}`;
  return new Intl.DateTimeFormat("en-IN", {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(d);
}

interface SettlementTelemetryChartProps {
  payments: PaymentIntentItem[];
  mode: MerchantMode;
  grossMinor: number;
  failedMinor: number;
  avgTicketMinor: number;
  succeededCount: number;
  failedCount: number;
}

export function SettlementTelemetryChart({
  payments,
  mode,
  grossMinor,
  failedMinor,
  avgTicketMinor,
  succeededCount,
  failedCount,
}: SettlementTelemetryChartProps) {
  const [chartMode, setChartMode] = useState<"overview" | "tickets">("overview");
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);

  const series = useMemo<TelemetryPoint[]>(() => {
    const chronological = [...payments].reverse();
    let runningMinor = 0;

    return chronological.map((p, idx) => {
      if (p.status === "SUCCEEDED") {
        runningMinor += p.amount_minor;
      }
      return {
        seq: String(idx + 1).padStart(2, "0"),
        timeTick: formatCompactTick(p.created_at, idx + 1),
        createdAt: formatDateTime(p.created_at),
        refFull: p.external_ref || `pi_${p.id.slice(0, 8)}`,
        amountMinor: p.amount_minor,
        amountInr: Number((p.amount_minor / 100).toFixed(2)),
        cumulativeMinor: runningMinor,
        cumulativeInr: Number((runningMinor / 100).toFixed(2)),
        status: p.status,
        fraudScore: p.fraud_score,
        failureCode: p.failure_code,
      };
    });
  }, [payments]);

  const maxTicketInr = useMemo(() => {
    const peak = series.reduce((m, pt) => (pt.amountInr > m ? pt.amountInr : m), 100);
    return peak;
  }, [series]);

  const maxCumInr = useMemo(() => {
    const top = series.length > 0 ? series[series.length - 1].cumulativeInr : 1000;
    const step = top >= 10000 ? 2500 : top >= 2000 ? 1000 : 250;
    return Math.max(step, Math.ceil((top * 1.14) / step) * step);
  }, [series]);

  const avgTicketInr = Number((avgTicketMinor / 100).toFixed(2));
  const activePoint =
    hoveredIdx !== null && hoveredIdx >= 0 && hoveredIdx < series.length
      ? series[hoveredIdx]
      : null;

  function handleChartHover(state: { activeTooltipIndex?: number | string | null }) {
    const raw = state?.activeTooltipIndex;
    if (typeof raw === "number" && Number.isFinite(raw)) {
      setHoveredIdx(raw);
    } else if (typeof raw === "string") {
      const parsed = Number.parseInt(raw, 10);
      setHoveredIdx(Number.isFinite(parsed) ? parsed : null);
    } else {
      setHoveredIdx(null);
    }
  }

  return (
    <SpotlightCard
      accent="emerald"
      delay={0.18}
      className="flex h-full flex-col justify-between p-5"
    >
      <div>
        {/* Title Row + Segmented Mode Switcher */}
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <h2 className="font-display text-base font-semibold text-slate-100">
                Settlement telemetry
              </h2>
              <SectionInfoButton
                title="Settlement telemetry"
                align="left"
                summary="Hover anywhere on the chart to scrub through live INR clearing activity. The glowing emerald curve tracks cumulative settled volume while the bottom bars mark each individual capture or decline."
                mechanism="Rendered chronologically across all RLS-scoped payment_intents so the final point always reconciles to your Gross Settled Volume KPI."
              />
            </div>

            {/* Interactive Scrubbing Readout */}
            <div className="mt-2 flex flex-wrap items-baseline gap-2.5">
              <span className="font-mono-tabular text-2xl font-semibold tracking-tight text-slate-50">
                {activePoint
                  ? formatINR(
                      chartMode === "overview"
                        ? activePoint.cumulativeMinor
                        : activePoint.amountMinor
                    )
                  : formatINR(grossMinor)}
              </span>

              {activePoint ? (
                <span
                  className={`inline-flex items-center gap-1.5 rounded-md border px-2 py-0.5 font-mono-tabular text-[11px] font-medium ${
                    activePoint.status === "SUCCEEDED"
                      ? "border-emerald-500/30 bg-emerald-500/12 text-emerald-300"
                      : "border-rose-500/30 bg-rose-500/12 text-rose-300"
                  }`}
                >
                  {activePoint.status === "SUCCEEDED"
                    ? `+${formatINR(activePoint.amountMinor)}`
                    : `Declined ${formatINR(activePoint.amountMinor)}`}
                  <span className="opacity-65">· {activePoint.refFull}</span>
                </span>
              ) : (
                <span className="font-mono-tabular text-xs text-slate-400">
                  {succeededCount} settled · {failedCount} declined (
                  {formatINR(failedMinor)})
                </span>
              )}
            </div>
          </div>

          <div
            className="flex items-center rounded-lg border p-0.5 text-[11px]"
            style={{
              backgroundColor: "var(--bg-canvas)",
              borderColor: "var(--border-hairline)",
            }}
          >
            {(
              [
                { id: "overview", label: "Trajectory", icon: TrendingUp },
                { id: "tickets", label: "Tickets", icon: BarChart3 },
              ] as const
            ).map((tab) => {
              const Icon = tab.icon;
              const active = chartMode === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => {
                    setChartMode(tab.id);
                    setHoveredIdx(null);
                  }}
                  className={`relative flex items-center gap-1 rounded-md px-2.5 py-1 font-medium transition-colors ${
                    active
                      ? "text-slate-100"
                      : "text-slate-400 hover:text-slate-200"
                  }`}
                >
                  {active && (
                    <motion.span
                      layoutId="telemetry-chart-mode"
                      transition={{
                        type: "spring",
                        stiffness: 420,
                        damping: 32,
                      }}
                      className="absolute inset-0 rounded-md bg-slate-800"
                    />
                  )}
                  <Icon className="relative z-10 h-3 w-3" />
                  <span className="relative z-10">{tab.label}</span>
                </button>
              );
            })}
          </div>
        </div>

        {/* Clean Minimal Legend */}
        <div className="mt-3 mb-3 flex flex-wrap items-center justify-between gap-2 border-y border-white/[0.06] py-1.5 font-mono-tabular text-[11px] text-slate-400">
          <div className="flex flex-wrap items-center gap-4">
            {chartMode === "overview" && (
              <span className="flex items-center gap-1.5 text-slate-200">
                <span className="h-0.5 w-3.5 rounded-full bg-emerald-400" />
                Cumulative settled
              </span>
            )}
            <span className="flex items-center gap-1.5">
              <span className="h-2 w-2 rounded-xs bg-emerald-400/75" />
              Capture
            </span>
            <span className="flex items-center gap-1.5">
              <span className="h-2 w-2 rounded-xs bg-rose-400/80" />
              Declined
            </span>
            {chartMode === "tickets" && (
              <span className="flex items-center gap-1.5">
                <span className="h-0.5 w-3 border-t border-dashed border-amber-400" />
                Avg {formatINR(avgTicketMinor)}
              </span>
            )}
          </div>
          <span className="text-[10px] text-slate-500">
            {activePoint ? activePoint.createdAt : `${series.length} intents · INR`}
          </span>
        </div>
      </div>

      {/* Main Plot Canvas */}
      <div className="h-64 w-full">
        {series.length === 0 ? (
          <div className="flex h-full items-center justify-center rounded-lg border border-dashed border-slate-800 text-sm text-slate-500">
            No payment intents in {mode} mode yet. Run a test charge in Hosted
            checkout.
          </div>
        ) : chartMode === "overview" ? (
          <ResponsiveContainer width="100%" height="100%">
            <ComposedChart
              data={series}
              margin={{ top: 10, right: 8, left: -6, bottom: 0 }}
              onMouseMove={handleChartHover}
              onMouseLeave={() => setHoveredIdx(null)}
            >
              <defs>
                <linearGradient id="trapezaVaultArea" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor="#10b981" stopOpacity={0.28} />
                  <stop offset="68%" stopColor="#10b981" stopOpacity={0.05} />
                  <stop offset="100%" stopColor="#10b981" stopOpacity={0.0} />
                </linearGradient>
                <filter id="trapezaLineGlow" x="-10%" y="-20%" width="120%" height="140%">
                  <feGaussianBlur stdDeviation="2.5" result="blur" />
                  <feMerge>
                    <feMergeNode in="blur" />
                    <feMergeNode in="SourceGraphic" />
                  </feMerge>
                </filter>
              </defs>

              <CartesianGrid
                stroke="rgba(255,255,255,0.045)"
                strokeDasharray="3 4"
                vertical={false}
              />

              <XAxis
                dataKey="seq"
                stroke="#475569"
                fontSize={10}
                tickLine={false}
                axisLine={false}
                minTickGap={28}
                tickFormatter={(v: string) => `#${v}`}
              />

              <YAxis
                yAxisId="cum"
                domain={[0, maxCumInr]}
                stroke="#475569"
                fontSize={10}
                tickLine={false}
                axisLine={false}
                width={52}
                tickFormatter={(v: number) =>
                  v === 0
                    ? "₹0"
                    : v >= 1000
                      ? `₹${(v / 1000).toFixed(v % 1000 === 0 ? 0 : 1)}k`
                      : `₹${v}`
                }
              />

              {/* Secondary hidden axis anchors ticket bars cleanly to bottom 28% */}
              <YAxis
                yAxisId="vol"
                orientation="right"
                hide
                domain={[0, maxTicketInr * 3.6]}
              />

              <Tooltip
                cursor={{
                  stroke: "rgba(148, 163, 184, 0.25)",
                  strokeWidth: 1,
                  strokeDasharray: "3 3",
                }}
                content={<TelemetryTooltip />}
              />

              {/* Subtle Base Volume Histogram */}
              <Bar
                yAxisId="vol"
                dataKey="amountInr"
                radius={[3, 3, 0, 0]}
                maxBarSize={16}
                isAnimationActive={true}
                animationDuration={550}
              >
                {series.map((entry, idx) => (
                  <Cell
                    key={`vol-${idx}`}
                    fill={
                      entry.status === "SUCCEEDED"
                        ? "#10b981"
                        : entry.status === "REQUIRES_ACTION"
                          ? "#f59e0b"
                          : "#f43f5e"
                    }
                    fillOpacity={
                      hoveredIdx === idx
                        ? 0.85
                        : entry.status === "SUCCEEDED"
                          ? 0.22
                          : 0.55
                    }
                  />
                ))}
              </Bar>

              {/* Single Crisp Glowing Cumulative Settlement Curve */}
              <Area
                yAxisId="cum"
                type="monotone"
                dataKey="cumulativeInr"
                stroke="#10b981"
                strokeWidth={2.4}
                fill="url(#trapezaVaultArea)"
                filter="url(#trapezaLineGlow)"
                dot={false}
                activeDot={{
                  r: 5,
                  fill: "#34d399",
                  stroke: "#0b0e14",
                  strokeWidth: 2.5,
                }}
                isAnimationActive={true}
                animationDuration={700}
              />
            </ComposedChart>
          </ResponsiveContainer>
        ) : (
          <ResponsiveContainer width="100%" height="100%">
            <BarChart
              data={series}
              margin={{ top: 10, right: 8, left: -6, bottom: 0 }}
              onMouseMove={handleChartHover}
              onMouseLeave={() => setHoveredIdx(null)}
            >
              <CartesianGrid
                stroke="rgba(255,255,255,0.045)"
                strokeDasharray="3 4"
                vertical={false}
              />
              <XAxis
                dataKey="seq"
                stroke="#475569"
                fontSize={10}
                tickLine={false}
                axisLine={false}
                minTickGap={28}
                tickFormatter={(v: string) => `#${v}`}
              />
              <YAxis
                stroke="#475569"
                fontSize={10}
                tickLine={false}
                axisLine={false}
                width={52}
                tickFormatter={(v: number) => `₹${v}`}
              />
              <Tooltip
                cursor={{ fill: "rgba(255,255,255,0.04)" }}
                content={<TelemetryTooltip />}
              />
              {avgTicketInr > 0 && (
                <ReferenceLine
                  y={avgTicketInr}
                  stroke="#f59e0b"
                  strokeDasharray="4 4"
                  strokeOpacity={0.75}
                />
              )}
              <Bar
                dataKey="amountInr"
                radius={[5, 5, 0, 0]}
                maxBarSize={24}
                isAnimationActive={true}
                animationDuration={500}
              >
                {series.map((entry, idx) => (
                  <Cell
                    key={`ticket-${idx}`}
                    fill={
                      entry.status === "SUCCEEDED"
                        ? "#10b981"
                        : entry.status === "REQUIRES_ACTION"
                          ? "#f59e0b"
                          : "#f43f5e"
                    }
                    fillOpacity={hoveredIdx === idx ? 1 : 0.82}
                  />
                ))}
              </Bar>
            </BarChart>
          </ResponsiveContainer>
        )}
      </div>
    </SpotlightCard>
  );
}