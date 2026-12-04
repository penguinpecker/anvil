import React, { useState } from "react";
import { motion } from "motion/react";
import { ArrowRight, Flame, ShieldCheck, Swap } from "@phosphor-icons/react";

interface MechanismStageProps {
  liveTokenPrice: string;
  liveFeePct: string;
  liveNftFloor: string;
  liveSpreadPct: string;
  liveDefenseMode: boolean;
  onJumpToForge: () => void;
}

type SceneId = "flywheel" | "defense" | "reset";

interface SceneConfig {
  id: SceneId;
  step: string;
  label: string;
  latency: string;
  feePct: number;
  spreadPct: number;
  floorUsd: number;
  anvlUsd: number;
  direction: "uni-to-base" | "base-to-uni";
  accent: string;
  badge: string;
  eventLeft: string;
  eventRight: string;
}

const SCENES: SceneConfig[] = [
  {
    id: "flywheel",
    step: "01",
    label: "Swap → NFT Yield",
    latency: "1s",
    feePct: 0.3,
    spreadPct: 0.44,
    floorUsd: 100.0,
    anvlUsd: 1.0045,
    direction: "uni-to-base",
    accent: "#28D18C",
    badge: "+0.675 aUSD / NFT",
    eventLeft: "AnvilSwap",
    eventRight: "executeFlywheel()",
  },
  {
    id: "defense",
    step: "02",
    label: "Floor Dump → 3% Shield",
    latency: "2s",
    feePct: 3.0,
    spreadPct: 17.36,
    floorUsd: 82.64,
    anvlUsd: 1.0045,
    direction: "base-to-uni",
    accent: "#FF6B2B",
    badge: "FEE 0.30% → 3.00%",
    eventLeft: "setDefenseMode(true)",
    eventRight: "NftFloorUpdated",
  },
  {
    id: "reset",
    step: "03",
    label: "Buyback → Auto-Reset",
    latency: "3s",
    feePct: 0.3,
    spreadPct: 0.44,
    floorUsd: 100.0,
    anvlUsd: 1.0045,
    direction: "base-to-uni",
    accent: "#28D18C",
    badge: "FEE 3.00% → 0.30%",
    eventLeft: "setDefenseMode(false)",
    eventRight: "NftFloorUpdated",
  },
];

export const MechanismStage: React.FC<MechanismStageProps> = ({
  liveTokenPrice,
  liveFeePct,
  liveNftFloor,
  liveSpreadPct,
  liveDefenseMode,
  onJumpToForge,
}) => {
  const [activeId, setActiveId] = useState<SceneId>("flywheel");
  const scene = SCENES.find((s) => s.id === activeId) ?? SCENES[0];

  // Dial angle: 0.30% -> -62deg, 3.00% -> +62deg
  const dialAngle = scene.feePct >= 2.0 ? 62 : -62;
  const spreadFill = Math.min(100, (scene.spreadPct / 20) * 100);

  return (
    <section id="mechanism" className="scroll-mt-24">
      <div className="bezel-outer">
        <div className="bezel-inner p-5 sm:p-8">
          {/* Top bar: Interactive Scene Selector Pills */}
          <div className="mb-7 flex flex-col justify-between gap-4 sm:flex-row sm:items-center">
            <h2 className="font-[Space_Grotesk] text-2xl font-bold tracking-[-0.03em] text-[#F2F4F8] sm:text-3xl">
              How Anvil Reacts
            </h2>

            <div className="inline-flex flex-wrap gap-1.5 rounded-2xl border border-white/10 bg-[#07080B] p-1 sm:rounded-full">
              {SCENES.map((s) => {
                const isActive = s.id === activeId;
                return (
                  <button
                    key={s.id}
                    type="button"
                    onClick={() => setActiveId(s.id)}
                    className={`btn-magnetic inline-flex items-center gap-2 rounded-full px-3.5 py-1.5 text-xs font-medium ${
                      isActive
                        ? "bg-[#F2F4F8] text-[#050507]"
                        : "text-[#8E97A8] hover:text-[#F2F4F8]"
                    }`}
                  >
                    <span className="font-mono text-[10px] opacity-65">{s.step}</span>
                    <span>{s.label}</span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* 3-Stage Kinetic Visual Machine */}
          <div className="grid grid-cols-1 items-stretch gap-5 lg:grid-cols-12">
            {/* NODE 1: Unichain v4 Fee Dial */}
            <div className="flex flex-col justify-between rounded-[20px] border border-white/10 bg-[#08090C] p-5 lg:col-span-4">
              <div className="flex items-center justify-between">
                <div className="inline-flex items-center gap-2 font-mono text-[11px] text-[#8E97A8]">
                  <Swap size={15} className="text-[#28D18C]" />
                  UNICHAIN · 1301
                </div>
                <span className="font-mono text-xs font-semibold text-[#F2F4F8] tabular">
                  ${scene.anvlUsd.toFixed(4)}
                </span>
              </div>

              {/* Animated Semicircular v4 Dynamic Fee Gauge */}
              <div className="my-4 flex flex-col items-center">
                <svg viewBox="0 0 220 125" className="w-full max-w-[220px]" aria-label="Uniswap v4 Dynamic Fee Gauge">
                  <path
                    d="M 24 108 A 86 86 0 0 1 196 108"
                    fill="none"
                    stroke="rgba(255,255,255,0.08)"
                    strokeWidth="12"
                    strokeLinecap="round"
                  />
                  {/* Emerald safe zone arc */}
                  <path
                    d="M 24 108 A 86 86 0 0 1 82 28"
                    fill="none"
                    stroke="#28D18C"
                    strokeWidth="12"
                    strokeLinecap="round"
                    opacity={scene.feePct < 1 ? 0.95 : 0.25}
                  />
                  {/* Molten defense zone arc */}
                  <path
                    d="M 138 28 A 86 86 0 0 1 196 108"
                    fill="none"
                    stroke="#FF6B2B"
                    strokeWidth="12"
                    strokeLinecap="round"
                    opacity={scene.feePct >= 2 ? 0.95 : 0.22}
                  />
                  {/* Rotating precision needle (exact SVG viewBox pivot at 110,108) */}
                  <g
                    transform={`rotate(${dialAngle} 110 108)`}
                    style={{ transition: "transform 480ms cubic-bezier(0.23, 1, 0.32, 1)" }}
                  >
                    <line
                      x1="110"
                      y1="108"
                      x2="110"
                      y2="34"
                      stroke={scene.accent}
                      strokeWidth="3.2"
                      strokeLinecap="round"
                    />
                    <circle cx="110" cy="108" r="7" fill="#F2F4F8" />
                    <circle cx="110" cy="108" r="3" fill="#050507" />
                  </g>
                  <text x="20" y="122" fill="#8E97A8" fontSize="10" fontFamily="JetBrains Mono, monospace">
                    0.30%
                  </text>
                  <text x="200" y="122" textAnchor="end" fill="#8E97A8" fontSize="10" fontFamily="JetBrains Mono, monospace">
                    3.00%
                  </text>
                </svg>

                <div
                  className="mt-1 font-mono text-2xl font-bold tabular"
                  style={{ color: scene.feePct >= 2 ? "#FF6B2B" : "#28D18C" }}
                >
                  {scene.feePct.toFixed(2)}%
                </div>
                <div className="font-mono text-[10px] uppercase tracking-[0.14em] text-[#8E97A8]">
                  Uniswap v4 Hook Fee
                </div>
              </div>

              <div className="flex items-center justify-between border-t border-white/8 pt-3 font-mono text-[11px]">
                <span className="text-[#8E97A8]">Live On-Chain</span>
                <span className="text-[#F2F4F8] tabular">
                  ${liveTokenPrice} · {liveFeePct}%
                </span>
              </div>
            </div>

            {/* NODE 2: Reactive Lasna Prism & Animated Cross-Chain Conduit */}
            <div className="flex flex-col justify-between rounded-[20px] border border-[#FF6B2B]/30 bg-[#0A0B0F] p-5 lg:col-span-4">
              <div className="flex items-center justify-between">
                <div className="inline-flex items-center gap-2 font-mono text-[11px] text-[#FF6B2B]">
                  <Flame size={15} weight="fill" />
                  REACTIVE LASNA · 5318007
                </div>
                <span
                  className="rounded-full px-2.5 py-0.5 font-mono text-[10px] font-semibold"
                  style={{
                    backgroundColor: `${scene.accent}1F`,
                    color: scene.accent,
                  }}
                >
                  {scene.latency}
                </span>
              </div>

              {/* Animated Bidirectional Conduit + Hexagonal Core */}
              <div className="my-3 flex flex-col items-center">
                <svg viewBox="0 0 320 120" className="w-full" aria-label="Reactive Omni signal relay">
                  <defs>
                    <marker id="stage-arrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
                      <path d="M 0 1 L 10 5 L 0 9 z" fill={scene.accent} />
                    </marker>
                  </defs>

                  {/* Left conduit */}
                  <path
                    d={scene.direction === "uni-to-base" ? "M 10 62 L 114 62" : "M 114 62 L 10 62"}
                    fill="none"
                    stroke={scene.accent}
                    strokeWidth="2.5"
                    className="conduit-active"
                    markerEnd="url(#stage-arrow)"
                  />
                  {/* Right conduit */}
                  <path
                    d={scene.direction === "uni-to-base" ? "M 206 62 L 310 62" : "M 310 62 L 206 62"}
                    fill="none"
                    stroke={scene.accent}
                    strokeWidth="2.5"
                    className="conduit-active"
                    markerEnd="url(#stage-arrow)"
                  />

                  {/* Hexagonal Reactive Core */}
                  <polygon
                    points="160,18 200,40 200,84 160,106 120,84 120,40"
                    fill="#12141A"
                    stroke={scene.accent}
                    strokeWidth="2"
                  />
                  <polygon
                    points="160,30 188,46 188,78 160,94 132,78 132,46"
                    fill={`${scene.accent}18`}
                    stroke={scene.accent}
                    strokeOpacity="0.4"
                    strokeWidth="1"
                  />
                  <text x="160" y="59" textAnchor="middle" fill="#F2F4F8" fontSize="11" fontWeight="700" fontFamily="JetBrains Mono, monospace">
                    react()
                  </text>
                  <text x="160" y="74" textAnchor="middle" fill={scene.accent} fontSize="9" fontFamily="JetBrains Mono, monospace">
                    OMNI 1s
                  </text>

                  <text x="60" y="42" textAnchor="middle" fill="#8E97A8" fontSize="9" fontFamily="JetBrains Mono, monospace">
                    {scene.eventLeft}
                  </text>
                  <text x="260" y="42" textAnchor="middle" fill="#8E97A8" fontSize="9" fontFamily="JetBrains Mono, monospace">
                    {scene.eventRight}
                  </text>
                </svg>

                {/* Spread Threshold Meter */}
                <div className="mt-2 w-full space-y-1.5">
                  <div className="flex items-center justify-between font-mono text-[11px] tabular">
                    <span className="text-[#8E97A8]">Spread vs 5% Trip</span>
                    <span style={{ color: scene.spreadPct >= 5 ? "#FF6B2B" : "#28D18C" }} className="font-semibold">
                      {scene.spreadPct.toFixed(2)}%
                    </span>
                  </div>
                  <div className="relative h-2.5 w-full overflow-hidden rounded-full bg-white/8">
                    {/* 5% tripwire marker at 25% of 20% scale */}
                    <div className="absolute bottom-0 left-[25%] top-0 z-10 w-[2px] bg-[#FF6B2B]" />
                    <motion.div
                      animate={{ width: `${spreadFill}%` }}
                      transition={{ duration: 0.45, ease: [0.32, 0.72, 0, 1] }}
                      className="h-full rounded-full"
                      style={{ backgroundColor: scene.spreadPct >= 5 ? "#FF6B2B" : "#28D18C" }}
                    />
                  </div>
                </div>
              </div>

              <div className="flex items-center justify-between border-t border-white/8 pt-3 font-mono text-[11px]">
                <span className="text-[#8E97A8]">Live Spread</span>
                <span className={liveDefenseMode ? "text-[#FF6B2B]" : "text-[#28D18C]"}>
                  {liveSpreadPct}% · {liveDefenseMode ? "DEFENSE" : "NORMAL"}
                </span>
              </div>
            </div>

            {/* NODE 3: Base Broker NFT Vault */}
            <div className="flex flex-col justify-between rounded-[20px] border border-white/10 bg-[#08090C] p-5 lg:col-span-4">
              <div className="flex items-center justify-between">
                <div className="inline-flex items-center gap-2 font-mono text-[11px] text-[#8E97A8]">
                  <ShieldCheck size={15} className="text-[#FF6B2B]" />
                  BASE · 84532
                </div>
                <span className="font-mono text-xs font-semibold text-[#F2F4F8] tabular">
                  ${scene.floorUsd.toFixed(2)}
                </span>
              </div>

              {/* Sculpted Broker NFT Mini Visual */}
              <div className="my-4 flex items-center gap-4 rounded-[16px] border border-white/10 bg-[#101218] p-4">
                <svg viewBox="0 0 84 84" className="h-16 w-16 shrink-0" aria-hidden="true">
                  <rect x="2" y="2" width="80" height="80" rx="18" fill="#090A0D" stroke={scene.accent} strokeOpacity="0.55" strokeWidth="1.5" />
                  <circle cx="42" cy="42" r="26" fill="none" stroke="rgba(255,255,255,0.12)" strokeWidth="1" />
                  <polygon points="22,30 62,30 56,42 49,47 49,56 56,60 28,60 35,56 35,47 28,42" fill={scene.accent} fillOpacity="0.9" />
                </svg>

                <div className="min-w-0 space-y-1">
                  <div className="font-[Space_Grotesk] text-sm font-semibold text-[#F2F4F8]">
                    Broker NFT #11
                  </div>
                  <div
                    className="inline-flex rounded-full px-2.5 py-0.5 font-mono text-[10px] font-semibold"
                    style={{
                      backgroundColor: `${scene.accent}1C`,
                      color: scene.accent,
                    }}
                  >
                    {scene.badge}
                  </div>
                </div>
              </div>

              <div className="flex items-center justify-between border-t border-white/8 pt-3">
                <span className="font-mono text-[11px] text-[#8E97A8]">
                  Live Floor <strong className="text-[#F2F4F8]">${liveNftFloor}</strong>
                </span>
                <button
                  type="button"
                  onClick={onJumpToForge}
                  className="btn-magnetic group inline-flex items-center gap-1.5 font-mono text-[11px] font-semibold text-[#FF6B2B] hover:text-[#FF834D]"
                >
                  Try Live
                  <ArrowRight size={13} className="transition-transform duration-200 group-hover:translate-x-0.5" />
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
};
