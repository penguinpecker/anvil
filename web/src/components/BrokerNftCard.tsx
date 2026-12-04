import React from "react";
import { motion, useMotionValue, useSpring, useTransform } from "motion/react";

interface BrokerNftCardProps {
  id: bigint;
  clockedIn: boolean;
  pendingYieldFormatted: string;
  hasYield: boolean;
  busy: boolean;
  onToggleClock: () => void;
  onClaim: () => void;
}

export const BrokerNftCard: React.FC<BrokerNftCardProps> = ({
  id,
  clockedIn,
  pendingYieldFormatted,
  hasYield,
  busy,
  onToggleClock,
  onClaim,
}) => {
  const mx = useMotionValue(0);
  const my = useMotionValue(0);
  const rotateX = useSpring(useTransform(my, [-0.5, 0.5], [7, -7]), { stiffness: 180, damping: 20 });
  const rotateY = useSpring(useTransform(mx, [-0.5, 0.5], [-7, 7]), { stiffness: 180, damping: 20 });

  const accent = clockedIn ? "#28D18C" : "#6B7280";
  const seed = Number(id % 3n);

  const onMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    mx.set((e.clientX - r.left) / r.width - 0.5);
    my.set((e.clientY - r.top) / r.height - 0.5);
  };

  const onLeave = () => {
    mx.set(0);
    my.set(0);
  };

  return (
    <motion.div
      onPointerMove={onMove}
      onPointerLeave={onLeave}
      style={{ rotateX, rotateY, transformPerspective: 900 }}
      className="group relative rounded-[20px] border border-white/10 bg-gradient-to-b from-[#171A22] to-[#0C0E13] p-3.5 shadow-[inset_0_1px_0_rgba(255,255,255,0.08)]"
    >
      {/* Bespoke geometric machined NFT medallion artwork */}
      <div className="relative overflow-hidden rounded-[14px] border border-white/8 bg-[#07080B] p-3">
        <div
          className="pointer-events-none absolute -right-10 -top-10 h-28 w-28 rounded-full blur-2xl"
          style={{ backgroundColor: clockedIn ? "rgba(40,209,140,0.22)" : "rgba(255,107,43,0.12)" }}
        />

        <div className="flex items-center justify-between">
          <span className="font-mono text-xs font-bold text-[#F2F4F8]">#{id.toString()}</span>
          <span
            className="inline-flex items-center gap-1 rounded-full border px-2 py-0.5 font-mono text-[10px] font-semibold"
            style={{
              borderColor: clockedIn ? "rgba(40,209,140,0.4)" : "rgba(255,255,255,0.12)",
              backgroundColor: clockedIn ? "rgba(40,209,140,0.12)" : "rgba(255,255,255,0.04)",
              color: accent,
            }}
          >
            <span className="h-1.5 w-1.5 rounded-full" style={{ backgroundColor: accent }} />
            {clockedIn ? "ACTIVE" : "PAUSED"}
          </span>
        </div>

        <svg viewBox="0 0 180 100" className="my-2 h-[84px] w-full" aria-hidden="true">
          {/* Concentric CNC rings */}
          <circle cx="90" cy="50" r="42" fill="none" stroke="rgba(255,255,255,0.07)" strokeWidth="1" />
          <circle
            cx="90"
            cy="50"
            r="32"
            fill="none"
            stroke={clockedIn ? "#28D18C" : "#FF6B2B"}
            strokeOpacity="0.32"
            strokeDasharray={seed === 0 ? "5 4" : seed === 1 ? "12 6" : "3 3"}
            strokeWidth="1.2"
          />
          {/* Machined hexagonal frame */}
          <polygon
            points="90,14 121,32 121,68 90,86 59,68 59,32"
            fill="#111319"
            stroke="rgba(255,255,255,0.16)"
            strokeWidth="1.2"
          />
          {/* Forged Anvil Core Crest */}
          <polygon
            points="66,38 114,38 106,50 98,55 98,64 106,68 74,68 82,64 82,55 74,50"
            fill={clockedIn ? "#FF6B2B" : "#4B5563"}
          />
          <line x1="72" y1="38" x2="108" y2="38" stroke="#FFF2EB" strokeOpacity="0.6" strokeWidth="1.2" />
        </svg>

        <div className="flex items-baseline justify-between font-mono text-[11px] tabular">
          <span className="text-[#8E97A8]">Yield</span>
          <span className="font-semibold text-[#F2F4F8]">{pendingYieldFormatted} aUSD</span>
        </div>
      </div>

      {/* Tactile Card Actions */}
      <div className="mt-3 grid grid-cols-2 gap-2">
        <button
          type="button"
          onClick={onToggleClock}
          disabled={busy}
          className="btn-magnetic h-8 rounded-full border border-white/12 bg-white/5 text-[11px] font-semibold text-[#F2F4F8] hover:border-white/25 hover:bg-white/10 disabled:opacity-45"
        >
          {clockedIn ? "Pause" : "Activate"}
        </button>
        <button
          type="button"
          onClick={onClaim}
          disabled={busy || !hasYield}
          className="btn-magnetic h-8 rounded-full bg-[#28D18C] text-[11px] font-semibold text-[#050507] hover:bg-[#3CE09D] disabled:bg-white/8 disabled:text-[#8E97A8]"
        >
          Claim
        </button>
      </div>
    </motion.div>
  );
};
