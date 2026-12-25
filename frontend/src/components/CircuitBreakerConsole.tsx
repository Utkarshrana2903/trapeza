"use client";

import { motion } from "framer-motion";
import { ArrowUpRight, RotateCcw } from "lucide-react";
import Link from "next/link";

import { EASE_VAULT, SpotlightCard } from "@/components/OverviewPrimitives";
import { SectionInfoButton } from "@/components/SectionInfoButton";
import type { CircuitBreakerState } from "@/lib/types";

interface CircuitBreakerConsoleProps {
  circuitBreaker?: CircuitBreakerState;
  canReset: boolean;
  resetting: boolean;
  onReset: () => void;
}

export function CircuitBreakerConsole({
  circuitBreaker,
  canReset,
  resetting,
  onReset,
}: CircuitBreakerConsoleProps) {
  const state = circuitBreaker?.state ?? "CLOSED";
  const failures = circuitBreaker?.failure_count ?? 0;
  const threshold = circuitBreaker?.failure_threshold ?? 3;

  const isOpen = state === "OPEN";
  const isHalfOpen = state === "HALF_OPEN";

  const accentColor = isOpen ? "#f43f5e" : isHalfOpen ? "#f59e0b" : "#10b981";
  const accentName = isOpen ? "rose" : isHalfOpen ? "amber" : "emerald";

  return (
    <SpotlightCard
      accent={accentName}
      delay={0.22}
      className="flex h-full flex-col justify-between p-5"
    >
      <div>
        <div className="flex items-start justify-between gap-2">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="font-display text-base font-semibold text-slate-100">
                Bank circuit breaker
              </h2>
              <span
                className={`inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 font-mono-tabular text-[10px] font-semibold ${
                  isOpen
                    ? "border-rose-500/40 bg-rose-500/15 text-rose-300"
                    : isHalfOpen
                      ? "border-amber-500/40 bg-amber-500/15 text-amber-300"
                      : "border-emerald-500/35 bg-emerald-500/15 text-emerald-300"
                }`}
              >
                <span className="relative flex h-1.5 w-1.5">
                  <span
                    className="live-ping-ring absolute inline-flex h-full w-full rounded-full"
                    style={{ backgroundColor: accentColor }}
                  />
                  <span
                    className="relative inline-flex h-1.5 w-1.5 rounded-full"
                    style={{ backgroundColor: accentColor }}
                  />
                </span>
                {state}
              </span>
            </div>
            <p className="mt-1 text-xs text-slate-400">
              Fast-fail protection for downstream card authorization calls.
            </p>
          </div>

          <SectionInfoButton
            title="Bank circuit breaker"
            summary="Protects checkout from hanging when the acquiring bank goes down. Just like an electrical switch, CLOSED means traffic flows normally; OPEN breaks the link and fails fast."
            mechanism="Backed by Redis failure counters (CLOSED -> OPEN -> HALF_OPEN). Three consecutive 502 bank timeouts trip it OPEN so new requests fail immediately with 503."
          />
        </div>

        {/* Live Animated Electrical Relay Schematic */}
        <div
          className="vault-dot-grid mt-4 rounded-lg border px-3 py-4"
          style={{
            backgroundColor: "var(--bg-canvas)",
            borderColor: isOpen
              ? "rgba(244, 63, 94, 0.32)"
              : "var(--border-hairline)",
          }}
        >
          <svg
            viewBox="0 0 280 86"
            className="h-[86px] w-full"
            aria-label="Acquiring bank circuit breaker relay schematic"
          >
            {/* Left Node: Trapeza API */}
            <rect
              x="6"
              y="22"
              width="66"
              height="38"
              rx="8"
              fill="#121722"
              stroke="rgba(255,255,255,0.14)"
              strokeWidth="1"
            />
            <text
              x="39"
              y="38"
              textAnchor="middle"
              fill="#f1f5f9"
              fontSize="9"
              fontWeight="600"
              fontFamily="var(--font-jetbrains), monospace"
            >
              GATEWAY
            </text>
            <text
              x="39"
              y="50"
              textAnchor="middle"
              fill="#64748b"
              fontSize="7.5"
              fontFamily="var(--font-jetbrains), monospace"
            >
              :8100
            </text>

            {/* Right Node: Acquiring Bank */}
            <rect
              x="208"
              y="22"
              width="66"
              height="38"
              rx="8"
              fill="#121722"
              stroke={
                isOpen ? "rgba(244,63,94,0.45)" : "rgba(255,255,255,0.14)"
              }
              strokeWidth="1"
            />
            <text
              x="241"
              y="38"
              textAnchor="middle"
              fill="#f1f5f9"
              fontSize="9"
              fontWeight="600"
              fontFamily="var(--font-jetbrains), monospace"
            >
              ACQUIRER
            </text>
            <text
              x="241"
              y="50"
              textAnchor="middle"
              fill={isOpen ? "#fda4af" : "#64748b"}
              fontSize="7.5"
              fontFamily="var(--font-jetbrains), monospace"
            >
              {isOpen ? "503 FAIL" : "ONLINE"}
            </text>

            {/* Static Track Lines */}
            <line
              x1="72"
              y1="41"
              x2="112"
              y2="41"
              stroke="rgba(255,255,255,0.12)"
              strokeWidth="2"
            />
            <line
              x1="168"
              y1="41"
              x2="208"
              y2="41"
              stroke="rgba(255,255,255,0.12)"
              strokeWidth="2"
            />

            {/* Animated Signal Flow & Gliding Pulse Packet when healthy */}
            {!isOpen && (
              <>
                <line
                  x1="72"
                  y1="41"
                  x2="112"
                  y2="41"
                  stroke={accentColor}
                  strokeWidth="2"
                  className="circuit-flow-line"
                />
                <line
                  x1="168"
                  y1="41"
                  x2="208"
                  y2="41"
                  stroke={accentColor}
                  strokeWidth="2"
                  className="circuit-flow-line"
                />
                <motion.circle
                  cy="41"
                  r="3.2"
                  fill={accentColor}
                  initial={{ cx: 74, opacity: 0 }}
                  animate={{ cx: [74, 206], opacity: [0, 1, 1, 0] }}
                  transition={{
                    duration: 1.9,
                    repeat: Infinity,
                    ease: "linear",
                  }}
                />
              </>
            )}

            {/* Relay Contact Terminals */}
            <circle
              cx="112"
              cy="41"
              r="4"
              fill="#0b0e14"
              stroke={accentColor}
              strokeWidth="2"
            />
            <circle
              cx="168"
              cy="41"
              r="4"
              fill="#0b0e14"
              stroke={isOpen ? "#64748b" : accentColor}
              strokeWidth="2"
            />

            {/* Mechanical Relay Switch Arm */}
            <motion.g
              initial={false}
              animate={{ rotate: isOpen ? -30 : isHalfOpen ? -12 : 0 }}
              transition={{ type: "spring", stiffness: 280, damping: 22 }}
              style={{ originX: "112px", originY: "41px" }}
            >
              <line
                x1="112"
                y1="41"
                x2="166"
                y2="41"
                stroke={accentColor}
                strokeWidth="2.5"
                strokeLinecap="round"
              />
            </motion.g>

            {/* Status Caption Underneath Switch */}
            <text
              x="140"
              y="74"
              textAnchor="middle"
              fill={accentColor}
              fontSize="8"
              fontWeight="600"
              fontFamily="var(--font-jetbrains), monospace"
            >
              {isOpen
                ? "TRIPPED · SHORT-CIRCUITING 503"
                : isHalfOpen
                  ? "HALF-OPEN · PROBING BANK"
                  : "HEALTHY · TRAFFIC FLOWING"}
            </text>
          </svg>

          {/* 3-Cell Timeout Fuse Meter */}
          <div className="mt-2.5 border-t border-white/[0.06] pt-2.5">
            <div className="mb-1.5 flex items-center justify-between text-[11px]">
              <span className="text-slate-400">Timeout fuse cells</span>
              <span className="font-mono-tabular font-semibold text-slate-200">
                {failures} / {threshold}
              </span>
            </div>
            <div className="grid grid-cols-3 gap-1.5">
              {Array.from({ length: threshold }).map((_, idx) => {
                const tripped = idx < failures;
                return (
                  <motion.div
                    key={idx}
                    initial={false}
                    animate={{
                      opacity: tripped ? 1 : 0.45,
                      scale: tripped ? 1 : 0.98,
                    }}
                    transition={{ duration: 0.2, ease: EASE_VAULT }}
                    className={`h-2 rounded-xs border ${
                      tripped
                        ? isOpen
                          ? "border-rose-400/60 bg-rose-500/80 shadow-[0_0_10px_rgba(244,63,94,0.45)]"
                          : "border-amber-400/60 bg-amber-500/75"
                        : "border-white/10 bg-slate-800/80"
                    }`}
                  />
                );
              })}
            </div>
          </div>
        </div>
      </div>

      {/* Footer Actions */}
      <div className="mt-4 flex items-center gap-2">
        <motion.button
          type="button"
          whileTap={{ scale: 0.98 }}
          disabled={resetting || !canReset}
          onClick={onReset}
          className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg border px-3 py-2 text-xs font-medium text-slate-200 transition hover:bg-slate-800 disabled:opacity-45"
          style={{ borderColor: "var(--border-strong)" }}
        >
          <RotateCcw className={`h-3.5 w-3.5 ${resetting ? "animate-spin" : ""}`} />
          Reset to CLOSED
        </motion.button>

        <Link
          href="/checkout"
          title="Test timeout preset in Hosted Checkout"
          className="inline-flex items-center gap-1 rounded-lg border px-2.5 py-2 text-xs text-slate-400 transition hover:border-white/20 hover:text-slate-100"
          style={{ borderColor: "var(--border-hairline)" }}
        >
          Test
          <ArrowUpRight className="h-3.5 w-3.5" />
        </Link>
      </div>
    </SpotlightCard>
  );
}