import React, { useEffect, useRef } from "react";

interface AnvilForgeCanvasProps {
  defenseMode: boolean;
  tokenPrice: string;
  feePct: string;
  nftFloor: string;
  spreadPct: string;
}

interface Vec3 {
  x: number;
  y: number;
  z: number;
}

interface Face {
  indices: number[];
  tint: "obsidian" | "ember" | "jade";
}

// Sculpted faceted 3D Anvil monolith geometry (horn, flat striking face, tapered waist, wide base)
const VERTS: Vec3[] = [
  // Top striking deck (y = -0.68)
  { x: -1.35, y: -0.68, z: -0.42 }, // 0 horn tip-back
  { x: -1.35, y: -0.68, z: 0.42 },  // 1 horn tip-front
  { x: 1.05, y: -0.68, z: 0.48 },   // 2 heel-front
  { x: 1.05, y: -0.68, z: -0.48 },  // 3 heel-back
  // Upper bevel / shoulder (y = -0.22)
  { x: -0.65, y: -0.22, z: -0.36 }, // 4
  { x: -0.65, y: -0.22, z: 0.36 },  // 5
  { x: 0.78, y: -0.22, z: 0.40 },   // 6
  { x: 0.78, y: -0.22, z: -0.40 },  // 7
  // Forged waist (y = 0.24)
  { x: -0.48, y: 0.24, z: -0.28 },  // 8
  { x: -0.48, y: 0.24, z: 0.28 },   // 9
  { x: 0.56, y: 0.24, z: 0.30 },    // 10
  { x: 0.56, y: 0.24, z: -0.30 },   // 11
  // Pedestal base (y = 0.72)
  { x: -0.95, y: 0.72, z: -0.52 },  // 12
  { x: -0.95, y: 0.72, z: 0.52 },   // 13
  { x: 0.98, y: 0.72, z: 0.52 },    // 14
  { x: 0.98, y: 0.72, z: -0.52 },   // 15
];

const FACES: Face[] = [
  // Top face
  { indices: [0, 1, 2, 3], tint: "obsidian" },
  // Upper body
  { indices: [1, 5, 6, 2], tint: "obsidian" },
  { indices: [3, 7, 4, 0], tint: "obsidian" },
  { indices: [0, 4, 5, 1], tint: "ember" },
  { indices: [2, 6, 7, 3], tint: "obsidian" },
  // Waist
  { indices: [5, 9, 10, 6], tint: "obsidian" },
  { indices: [7, 11, 8, 4], tint: "obsidian" },
  { indices: [4, 8, 9, 5], tint: "jade" },
  { indices: [6, 10, 11, 7], tint: "ember" },
  // Base flare
  { indices: [9, 13, 14, 10], tint: "obsidian" },
  { indices: [11, 15, 12, 8], tint: "obsidian" },
  { indices: [8, 12, 13, 9], tint: "obsidian" },
  { indices: [10, 14, 15, 11], tint: "obsidian" },
  { indices: [12, 15, 14, 13], tint: "obsidian" },
];

export const AnvilForgeCanvas: React.FC<AnvilForgeCanvasProps> = ({
  defenseMode,
  tokenPrice,
  feePct,
  nftFloor,
  spreadPct,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const pointerRef = useRef({ tx: 0, ty: 0, cx: 0, cy: 0 });
  const defenseRef = useRef(defenseMode);
  defenseRef.current = defenseMode;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    let raf = 0;
    let t = 0;

    // Sparks orbiting the forge
    const sparks = Array.from({ length: 34 }, (_, i) => ({
      angle: (i / 34) * Math.PI * 2,
      radius: 1.45 + (i % 5) * 0.24,
      speed: (0.004 + (i % 7) * 0.0012) * (i % 2 === 0 ? 1 : -1),
      ring: i % 2, // 0 = Unichain ring, 1 = Base ring
      size: 1.3 + (i % 3) * 0.8,
    }));

    const rotate = (v: Vec3, ax: number, ay: number, az: number): Vec3 => {
      // Rotate Y
      const cosY = Math.cos(ay);
      const sinY = Math.sin(ay);
      const x1 = v.x * cosY - v.z * sinY;
      const z1 = v.x * sinY + v.z * cosY;
      // Rotate X
      const cosX = Math.cos(ax);
      const sinX = Math.sin(ax);
      const y2 = v.y * cosX - z1 * sinX;
      const z2 = v.y * sinX + z1 * cosX;
      // Rotate Z
      const cosZ = Math.cos(az);
      const sinZ = Math.sin(az);
      return {
        x: x1 * cosZ - y2 * sinZ,
        y: x1 * sinZ + y2 * cosZ,
        z: z2,
      };
    };

    const project = (v: Vec3, w: number, h: number) => {
      const fov = Math.min(w, h) * 0.92;
      const camZ = 4.35;
      const scale = fov / (camZ + v.z);
      return { x: w * 0.5 + v.x * scale, y: h * 0.52 + v.y * scale, scale, z: v.z };
    };

    const render = () => {
      const rect = canvas.getBoundingClientRect();
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const w = Math.max(300, Math.floor(rect.width));
      const h = Math.max(300, Math.floor(rect.height));
      if (canvas.width !== w * dpr || canvas.height !== h * dpr) {
        canvas.width = w * dpr;
        canvas.height = h * dpr;
      }

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);

      const isDef = defenseRef.current;
      t += isDef ? 0.014 : 0.008;

      // Smooth cursor damping
      const p = pointerRef.current;
      p.cx += (p.tx - p.cx) * 0.07;
      p.cy += (p.ty - p.cy) * 0.07;

      const rotY = t * 0.55 + p.cx * 0.55;
      const rotX = 0.24 + Math.sin(t * 0.6) * 0.08 + p.cy * 0.35;
      const rotZ = -0.08;

      // Ambient forged core glow behind the monolith
      const glow = ctx.createRadialGradient(w * 0.5, h * 0.52, 12, w * 0.5, h * 0.52, Math.min(w, h) * 0.46);
      if (isDef) {
        glow.addColorStop(0, "rgba(255, 107, 43, 0.28)");
        glow.addColorStop(0.55, "rgba(255, 107, 43, 0.07)");
        glow.addColorStop(1, "rgba(5, 5, 7, 0)");
      } else {
        glow.addColorStop(0, "rgba(255, 107, 43, 0.16)");
        glow.addColorStop(0.45, "rgba(40, 209, 140, 0.09)");
        glow.addColorStop(1, "rgba(5, 5, 7, 0)");
      }
      ctx.fillStyle = glow;
      ctx.fillRect(0, 0, w, h);

      // Draw two 3D orbital rings (back half first, front half after monolith)
      const drawRing = (ringIdx: number, pass: "back" | "front") => {
        const steps = 96;
        const r = ringIdx === 0 ? 1.82 : 1.56;
        const tiltX = ringIdx === 0 ? 1.18 : -1.05;
        const tiltZ = ringIdx === 0 ? 0.44 : -0.52;
        const strokeColor =
          ringIdx === 0
            ? isDef
              ? "rgba(255, 107, 43, 0.82)"
              : "rgba(40, 209, 140, 0.72)"
            : "rgba(255, 107, 43, 0.72)";

        ctx.lineWidth = pass === "front" ? 1.8 : 1.0;
        ctx.strokeStyle = pass === "front" ? strokeColor : strokeColor.replace("0.72", "0.22").replace("0.82", "0.28");
        ctx.beginPath();
        let started = false;
        for (let i = 0; i <= steps; i++) {
          const a = (i / steps) * Math.PI * 2;
          const baseV: Vec3 = { x: Math.cos(a) * r, y: Math.sin(a) * r, z: 0 };
          const tilted = rotate(baseV, tiltX, t * (ringIdx === 0 ? 0.22 : -0.18), tiltZ);
          const world = rotate(tilted, p.cy * 0.25, p.cx * 0.35, 0);
          const isBack = world.z > 0;
          if ((pass === "back" && isBack) || (pass === "front" && !isBack)) {
            const pt = project(world, w, h);
            if (!started) {
              ctx.moveTo(pt.x, pt.y);
              started = true;
            } else {
              ctx.lineTo(pt.x, pt.y);
            }
          } else {
            started = false;
          }
        }
        ctx.stroke();
      };

      drawRing(0, "back");
      drawRing(1, "back");

      // Transform & depth-sort Anvil faces
      const transformed = VERTS.map((v) => rotate(v, rotX, rotY, rotZ));
      const lightDir: Vec3 = { x: -0.45, y: -0.75, z: -0.5 };
      const emberLight: Vec3 = { x: 0.7, y: 0.2, z: -0.6 };

      const sortedFaces = FACES.map((f) => {
        const pts3 = f.indices.map((idx) => transformed[idx]);
        const avgZ = pts3.reduce((s, v) => s + v.z, 0) / pts3.length;
        // Surface normal
        const ux = pts3[1].x - pts3[0].x;
        const uy = pts3[1].y - pts3[0].y;
        const uz = pts3[1].z - pts3[0].z;
        const vx = pts3[2].x - pts3[0].x;
        const vy = pts3[2].y - pts3[0].y;
        const vz = pts3[2].z - pts3[0].z;
        let nx = uy * vz - uz * vy;
        let ny = uz * vx - ux * vz;
        let nz = ux * vy - uy * vx;
        const nLen = Math.hypot(nx, ny, nz) || 1;
        nx /= nLen;
        ny /= nLen;
        nz /= nLen;
        return { f, pts3, avgZ, nx, ny, nz };
      }).sort((a, b) => b.avgZ - a.avgZ);

      for (const { f, pts3, nx, ny, nz } of sortedFaces) {
        const proj = pts3.map((v) => project(v, w, h));
        // Diffuse + rim lighting
        const keyDiff = Math.max(0, -(nx * lightDir.x + ny * lightDir.y + nz * lightDir.z));
        const rimDiff = Math.max(0, -(nx * emberLight.x + ny * emberLight.y + nz * emberLight.z));

        let rCol = 18 + keyDiff * 38 + rimDiff * (isDef ? 105 : 58);
        let gCol = 20 + keyDiff * 40 + rimDiff * (isDef ? 42 : 28);
        let bCol = 26 + keyDiff * 48 + rimDiff * (isDef ? 18 : 22);

        if (f.tint === "ember") {
          rCol += isDef ? 95 : 52;
          gCol += isDef ? 36 : 20;
        } else if (f.tint === "jade" && !isDef) {
          gCol += 44;
          bCol += 28;
        }

        ctx.beginPath();
        proj.forEach((pt, idx) => (idx === 0 ? ctx.moveTo(pt.x, pt.y) : ctx.lineTo(pt.x, pt.y)));
        ctx.closePath();
        ctx.fillStyle = `rgb(${Math.min(255, Math.round(rCol))}, ${Math.min(255, Math.round(gCol))}, ${Math.min(255, Math.round(bCol))})`;
        ctx.fill();

        ctx.lineWidth = 1;
        ctx.strokeStyle = isDef
          ? `rgba(255, 131, 77, ${0.22 + rimDiff * 0.45})`
          : `rgba(255, 255, 255, ${0.09 + keyDiff * 0.25})`;
        ctx.stroke();
      }

      // Front orbital ring arcs
      drawRing(0, "front");
      drawRing(1, "front");

      // Orbiting energy packets along both chains
      for (const sp of sparks) {
        sp.angle += sp.speed * (isDef ? 2.0 : 1.0);
        const r = sp.ring === 0 ? 1.82 : 1.56;
        const tiltX = sp.ring === 0 ? 1.18 : -1.05;
        const tiltZ = sp.ring === 0 ? 0.44 : -0.52;
        const baseV: Vec3 = { x: Math.cos(sp.angle) * r, y: Math.sin(sp.angle) * r, z: 0 };
        const tilted = rotate(baseV, tiltX, t * (sp.ring === 0 ? 0.22 : -0.18), tiltZ);
        const world = rotate(tilted, p.cy * 0.25, p.cx * 0.35, 0);
        const pt = project(world, w, h);
        const alpha = world.z < 0 ? 0.92 : 0.3;
        const col =
          sp.ring === 0
            ? isDef
              ? `rgba(255, 107, 43, ${alpha})`
              : `rgba(40, 209, 140, ${alpha})`
            : `rgba(255, 131, 77, ${alpha})`;

        ctx.beginPath();
        ctx.arc(pt.x, pt.y, sp.size, 0, Math.PI * 2);
        ctx.fillStyle = col;
        ctx.fill();
      }

      raf = requestAnimationFrame(render);
    };

    raf = requestAnimationFrame(render);
    return () => cancelAnimationFrame(raf);
  }, []);

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const nx = ((e.clientX - rect.left) / rect.width - 0.5) * 2;
    const ny = ((e.clientY - rect.top) / rect.height - 0.5) * 2;
    pointerRef.current.tx = nx;
    pointerRef.current.ty = ny;
  };

  const handlePointerLeave = () => {
    pointerRef.current.tx = 0;
    pointerRef.current.ty = 0;
  };

  return (
    <div
      onPointerMove={handlePointerMove}
      onPointerLeave={handlePointerLeave}
      className="relative h-[380px] w-full select-none sm:h-[440px]"
    >
      <canvas ref={canvasRef} className="h-full w-full" aria-label="Interactive 3D Anvil cross-chain sculpture" />

      {/* Floating spatial telemetry callouts anchored cleanly to sculpture corners */}
      <div className="pointer-events-none absolute left-2 top-4 rounded-full border border-white/10 bg-[#0B0C10]/85 px-3.5 py-1.5 backdrop-blur-md">
        <div className="flex items-center gap-2 font-mono text-[11px] tabular">
          <span className="h-2 w-2 rounded-full bg-[#28D18C]" />
          <span className="text-[#8E97A8]">UNICHAIN</span>
          <span className="font-semibold text-[#F2F4F8]">${tokenPrice}</span>
          <span className={defenseMode ? "font-semibold text-[#FF6B2B]" : "text-[#28D18C]"}>{feePct}%</span>
        </div>
      </div>

      <div className="pointer-events-none absolute bottom-4 right-2 rounded-full border border-white/10 bg-[#0B0C10]/85 px-3.5 py-1.5 backdrop-blur-md">
        <div className="flex items-center gap-2 font-mono text-[11px] tabular">
          <span className="h-2 w-2 rounded-full bg-[#FF6B2B]" />
          <span className="text-[#8E97A8]">BASE FLOOR</span>
          <span className="font-semibold text-[#F2F4F8]">${nftFloor}</span>
          <span className="text-[#8E97A8]">Δ {spreadPct}%</span>
        </div>
      </div>
    </div>
  );
};
