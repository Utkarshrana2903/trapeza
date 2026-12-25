"use client";

import {
  AnimatePresence,
  motion,
  useMotionValue,
  useSpring,
  useTransform,
} from "framer-motion";
import {
  AlertTriangle,
  CreditCard,
  ShieldAlert,
  ShieldCheck,
  Wifi,
  Zap,
} from "lucide-react";
import { MouseEvent } from "react";

import { AnimatedINR, EASE_VAULT } from "@/components/OverviewPrimitives";
import { SectionInfoButton } from "@/components/SectionInfoButton";

export interface CardPreset {
  id: string;
  label: string;
  holder: string;
  maskedNumber: string;
  expiry: string;
  network: string;
  badge: string;
  badgeClass: string;
  accentHex: string;
  surfaceTint: string;
  borderTint: string;
  behaviorLine: string;
  description: string;
}

export const CARD_PRESETS: CardPreset[] = [
  {
    id: "pm_card_visa",
    label: "Visa Success",
    holder: "LOGEON / DROMIKOS TEST",
    maskedNumber: "4242  ••••  ••••  4242",
    expiry: "12 / 29",
    network: "VISA",
    badge: "CAPTURE",
    badgeClass: "border-emerald-500/35 bg-emerald-500/15 text-emerald-200",
    accentHex: "#10b981",
    surfaceTint:
      "linear-gradient(135deg, rgba(16,185,129,0.16) 0%, rgba(18,23,34,0.96) 52%, rgba(11,14,20,0.98) 100%)",
    borderTint: "rgba(16, 185, 129, 0.35)",
    behaviorLine: "Instant 201 capture · posts balanced 3-leg journal entry",
    description: "Settles immediately and posts balanced double-entry lines.",
  },
  {
    id: "pm_card_insufficient_funds",
    label: "Insufficient Funds",
    holder: "DECLINE VELOCITY TEST",
    maskedNumber: "4000  ••••  ••••  0002",
    expiry: "08 / 28",
    network: "VISA",
    badge: "DECLINE",
    badgeClass: "border-amber-500/35 bg-amber-500/15 text-amber-200",
    accentHex: "#f59e0b",
    surfaceTint:
      "linear-gradient(135deg, rgba(245,158,11,0.15) 0%, rgba(18,23,34,0.96) 52%, rgba(11,14,20,0.98) 100%)",
    borderTint: "rgba(245, 158, 11, 0.35)",
    behaviorLine: "Declines cleanly · 3 rapid failures trigger Redis BLOCK",
    description: "Declines cleanly and increments Redis fraud velocity counters.",
  },
  {
    id: "pm_card_3ds",
    label: "3DS Challenge",
    holder: "ACS 2.2 CHALLENGE",
    maskedNumber: "4000  ••••  ••••  3000",
    expiry: "05 / 30",
    network: "RUPAY",
    badge: "3DS OTP",
    badgeClass: "border-sky-500/35 bg-sky-500/15 text-sky-200",
    accentHex: "#38bdf8",
    surfaceTint:
      "linear-gradient(135deg, rgba(56,189,248,0.16) 0%, rgba(18,23,34,0.96) 52%, rgba(11,14,20,0.98) 100%)",
    borderTint: "rgba(56, 189, 248, 0.35)",
    behaviorLine: "Pauses in REQUIRES_ACTION · opens interactive OTP modal",
    description:
      "Pauses in REQUIRES_ACTION until 3D Secure verification completes.",
  },
  {
    id: "pm_card_timeout",
    label: "Bank Timeout",
    holder: "ACQUIRER OUTAGE SIM",
    maskedNumber: "4000  ••••  ••••  9999",
    expiry: "01 / 27",
    network: "MC",
    badge: "502 / CB",
    badgeClass: "border-rose-500/40 bg-rose-500/15 text-rose-200",
    accentHex: "#f43f5e",
    surfaceTint:
      "linear-gradient(135deg, rgba(244,63,94,0.17) 0%, rgba(18,23,34,0.96) 52%, rgba(11,14,20,0.98) 100%)",
    borderTint: "rgba(244, 63, 94, 0.38)",
    behaviorLine: "Returns HTTP 502 · 3 timeouts trip Redis Circuit Breaker",
    description:
      "Simulates upstream bank outage; 3 timeouts trip Circuit Breaker.",
  },
];

interface CheckoutCardPreviewProps {
  selectedCardId: string;
  amountMinor: number;
  merchantName: string;
  onSelectCard: (cardId: string) => void;
}

export function CheckoutCardPreview({
  selectedCardId,
  amountMinor,
  merchantName,
  onSelectCard,
}: CheckoutCardPreviewProps) {
  const activeCard =
    CARD_PRESETS.find((c) => c.id === selectedCardId) ?? CARD_PRESETS[0];

  // Subtle tactile 3D tilt on pointer hover
  const rawX = useMotionValue(0);
  const rawY = useMotionValue(0);
  const rotateX = useSpring(useTransform(rawY, [-0.5, 0.5], [5, -5]), {
    stiffness: 260,
    damping: 24,
  });
  const rotateY = useSpring(useTransform(rawX, [-0.5, 0.5], [-6, 6]), {
    stiffness: 260,
    damping: 24,
  });

  function handleMove(e: MouseEvent<HTMLDivElement>) {
    const rect = e.currentTarget.getBoundingClientRect();
    rawX.set((e.clientX - rect.left) / rect.width - 0.5);
    rawY.set((e.clientY - rect.top) / rect.height - 0.5);
  }

  function handleLeave() {
    rawX.set(0);
    rawY.set(0);
  }

  function PresetIcon({ id }: { id: string }) {
    if (id === "pm_card_visa") {
      return <Zap className="h-3.5 w-3.5 text-emerald-400" />;
    }
    if (id === "pm_card_insufficient_funds") {
      return <AlertTriangle className="h-3.5 w-3.5 text-amber-400" />;
    }
    if (id === "pm_card_3ds") {
      return <ShieldCheck className="h-3.5 w-3.5 text-sky-400" />;
    }
    return <ShieldAlert className="h-3.5 w-3.5 text-rose-400" />;
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <CreditCard className="h-4 w-4 text-emerald-400" />
          <span className="text-xs font-semibold text-slate-200">
            Test card simulator
          </span>
          <SectionInfoButton
            title="Test card presets"
            align="left"
            summary="Deterministic acquiring-bank test cards that trigger real gateway code paths—successful captures, bank declines that build Redis fraud velocity, 3DS OTP challenges, and bank timeouts that trip the circuit breaker."
            mechanism="Handled by card_simulator.py behind Redis CLOSED -> OPEN -> HALF_OPEN circuit state and fraud_velocity.lua."
          />
        </div>
        <span className="font-mono-tabular text-[11px] text-slate-400">
          {activeCard.id}
        </span>
      </div>

      {/* Tactile 3D Metallic Vault Card */}
      <div
        className="[perspective:900px]"
        onMouseMove={handleMove}
        onMouseLeave={handleLeave}
      >
        <motion.div
          style={{
            rotateX,
            rotateY,
            background: activeCard.surfaceTint,
            borderColor: activeCard.borderTint,
          }}
          className="relative overflow-hidden rounded-2xl border p-5 shadow-[0_20px_45px_-20px_rgba(0,0,0,0.85)] transition-colors duration-300"
        >
          {/* Subtle Top Edge Highlight */}
          <div
            className="pointer-events-none absolute inset-x-0 top-0 h-px"
            style={{
              background: `linear-gradient(90deg, transparent, ${activeCard.accentHex}, transparent)`,
            }}
          />

          {/* Top Row: EMV Chip + Contactless + Network Badge */}
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-center gap-3">
              {/* Metallic EMV Chip SVG */}
              <svg
                viewBox="0 0 42 32"
                className="h-7 w-9"
                aria-hidden="true"
              >
                <rect
                  x="1"
                  y="1"
                  width="40"
                  height="30"
                  rx="5"
                  fill="rgba(226,232,240,0.12)"
                  stroke="rgba(226,232,240,0.35)"
                  strokeWidth="1.2"
                />
                <line
                  x1="14"
                  y1="1"
                  x2="14"
                  y2="31"
                  stroke="rgba(226,232,240,0.28)"
                  strokeWidth="1"
                />
                <line
                  x1="28"
                  y1="1"
                  x2="28"
                  y2="31"
                  stroke="rgba(226,232,240,0.28)"
                  strokeWidth="1"
                />
                <line
                  x1="1"
                  y1="11"
                  x2="14"
                  y2="11"
                  stroke="rgba(226,232,240,0.28)"
                  strokeWidth="1"
                />
                <line
                  x1="28"
                  y1="11"
                  x2="41"
                  y2="11"
                  stroke="rgba(226,232,240,0.28)"
                  strokeWidth="1"
                />
                <line
                  x1="1"
                  y1="21"
                  x2="14"
                  y2="21"
                  stroke="rgba(226,232,240,0.28)"
                  strokeWidth="1"
                />
                <line
                  x1="28"
                  y1="21"
                  x2="41"
                  y2="21"
                  stroke="rgba(226,232,240,0.28)"
                  strokeWidth="1"
                />
              </svg>
              <Wifi className="h-4 w-4 rotate-90 text-slate-400" />
            </div>

            <div className="flex items-center gap-2">
              <span
                className={`rounded-md border px-2 py-0.5 font-mono-tabular text-[10px] font-semibold ${activeCard.badgeClass}`}
              >
                {activeCard.badge}
              </span>
              <span className="font-display text-sm font-bold tracking-wider text-slate-200">
                {activeCard.network}
              </span>
            </div>
          </div>

          {/* Animated Card Number & Charge Amount */}
          <AnimatePresence mode="wait">
            <motion.div
              key={activeCard.id}
              initial={{ opacity: 0, y: 6 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -6 }}
              transition={{ duration: 0.18, ease: EASE_VAULT }}
              className="mt-5"
            >
              <p className="font-mono-tabular text-lg font-semibold tracking-[0.14em] text-slate-50 sm:text-xl">
                {activeCard.maskedNumber}
              </p>

              <div className="mt-4 flex flex-wrap items-end justify-between gap-3">
                <div>
                  <p className="font-mono-tabular text-[9px] uppercase tracking-widest text-slate-500">
                    Cardholder / Scenario
                  </p>
                  <p className="mt-0.5 font-mono-tabular text-xs font-medium text-slate-200">
                    {activeCard.holder}
                  </p>
                </div>

                <div className="text-right">
                  <p className="font-mono-tabular text-[9px] uppercase tracking-widest text-slate-500">
                    Authorizing for {merchantName.split(" ")[0]}
                  </p>
                  <AnimatedINR
                    valueMinor={amountMinor}
                    className="mt-0.5 block text-lg font-semibold text-slate-50"
                  />
                </div>
              </div>

              <div className="mt-3.5 flex items-center justify-between border-t border-white/[0.08] pt-2.5 font-mono-tabular text-[10px]">
                <span className="text-slate-300">{activeCard.behaviorLine}</span>
                <span className="shrink-0 text-slate-500">
                  EXP {activeCard.expiry}
                </span>
              </div>
            </motion.div>
          </AnimatePresence>
        </motion.div>
      </div>

      {/* 4 Interactive Preset Selector Cards */}
      <div className="grid gap-2.5 sm:grid-cols-2">
        {CARD_PRESETS.map((card) => {
          const active = selectedCardId === card.id;
          return (
            <motion.button
              key={card.id}
              type="button"
              whileTap={{ scale: 0.985 }}
              onClick={() => onSelectCard(card.id)}
              className={`relative rounded-xl border p-3.5 text-left transition-all ${
                active
                  ? "bg-[#171f2e]"
                  : "hover:border-white/20 hover:bg-white/[0.02]"
              }`}
              style={{
                backgroundColor: active ? undefined : "var(--bg-canvas)",
                borderColor: active
                  ? card.borderTint
                  : "var(--border-hairline)",
              }}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="flex items-center gap-1.5 text-xs font-semibold text-slate-100">
                  <PresetIcon id={card.id} />
                  {card.label}
                </span>
                <span
                  className={`rounded border px-1.5 py-0.5 font-mono-tabular text-[10px] font-semibold ${card.badgeClass}`}
                >
                  {card.badge}
                </span>
              </div>
              <p className="mt-1.5 font-mono-tabular text-[11px] text-slate-300">
                {card.maskedNumber}
              </p>
              <p className="mt-1 text-[11px] leading-snug text-slate-400">
                {card.description}
              </p>
            </motion.button>
          );
        })}
      </div>
    </div>
  );
}