import { useMemo, useRef, useState } from "react";
import { sampleCurve } from "../../lib/engine/curve";
import { LINEAR, type CurvePoint, type Full } from "../../lib/engine/recipe";
import { cn } from "../ui";

type Chan = "rgb" | "r" | "g" | "b";
const COLORS: Record<Chan, string> = { rgb: "#e9ecf5", r: "#ff5a5a", g: "#4ddc6a", b: "#5a8cff" };

/**
 * Point curve: click adds a point, drag moves it, double-click (or dragging it out sideways) removes it.
 */
export function CurveEditor({
  curve,
  onChange,
  onCommit,
}: {
  curve: Full["curve"];
  onChange: (c: Full["curve"]) => void;
  onCommit: (c: Full["curve"]) => void;
}) {
  const [chan, setChan] = useState<Chan>("rgb");
  const ref = useRef<SVGSVGElement>(null);
  const drag = useRef<{ i: number; pts: CurvePoint[] } | null>(null);
  const pts = curve[chan];
  const S = 220;
  const path = useMemo(() => {
    const s = sampleCurve(pts, 128);
    return Array.from(s, (v, i) => `${i ? "L" : "M"}${((i / 127) * S).toFixed(1)},${((1 - v) * S).toFixed(1)}`).join(" ");
  }, [pts]);

  const pos = (e: React.PointerEvent): CurvePoint => {
    const r = ref.current!.getBoundingClientRect();
    return [Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)), Math.min(1, Math.max(0, 1 - (e.clientY - r.top) / r.height))];
  };
  const set = (p: CurvePoint[], commit = false) => {
    const c = { ...curve, [chan]: p };
    onChange(c);
    if (commit) onCommit(c);
  };

  const down = (e: React.PointerEvent) => {
    const p = pos(e);
    let i = pts.findIndex((q) => Math.hypot(q[0] - p[0], q[1] - p[1]) < 0.045);
    let next = pts;
    if (i < 0) {
      next = [...pts, p].sort((a, b) => a[0] - b[0]);
      i = next.indexOf(p);
      set(next);
    }
    drag.current = { i, pts: next };
    (e.target as Element).setPointerCapture?.(e.pointerId);
  };
  const move = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d) return;
    const p = pos(e);
    const arr = d.pts.map((q) => [...q] as CurvePoint);
    const isEnd = d.i === 0 || d.i === arr.length - 1;
    const lo = d.i > 0 ? arr[d.i - 1][0] + 0.01 : 0;
    const hi = d.i < arr.length - 1 ? arr[d.i + 1][0] - 0.01 : 1;
    arr[d.i] = [isEnd ? (d.i === 0 ? Math.min(p[0], hi) : Math.max(p[0], lo)) : Math.min(hi, Math.max(lo, p[0])), p[1]];
    d.pts = arr;
    set(arr);
  };
  const up = () => {
    if (drag.current) set(drag.current.pts, true);
    drag.current = null;
  };
  const dbl = (e: React.MouseEvent) => {
    const r = ref.current!.getBoundingClientRect();
    const p: CurvePoint = [(e.clientX - r.left) / r.width, 1 - (e.clientY - r.top) / r.height];
    const i = pts.findIndex((q) => Math.hypot(q[0] - p[0], q[1] - p[1]) < 0.045);
    if (i > 0 && i < pts.length - 1) set(pts.filter((_, k) => k !== i), true);
  };

  return (
    <div>
      <div className="mb-2 flex items-center gap-1">
        {(["rgb", "r", "g", "b"] as Chan[]).map((c) => (
          <button
            key={c}
            onClick={() => setChan(c)}
            className={cn("h-6 rounded-md px-2 text-[11px] font-bold", chan === c ? "bg-surface-3" : "text-subtle hover:text-fg")}
            style={{ color: chan === c ? COLORS[c] : undefined }}
          >
            {c === "rgb" ? "RGB" : c.toUpperCase()}
          </button>
        ))}
        <span className="flex-1" />
        <button className="text-[11px] text-subtle hover:text-fg" onClick={() => set(LINEAR, true)}>
          Zurücksetzen
        </button>
      </div>
      <svg
        ref={ref}
        viewBox={`0 0 ${S} ${S}`}
        className="aspect-square w-full touch-none rounded-lg bg-black/35"
        onPointerDown={down}
        onPointerMove={move}
        onPointerUp={up}
        onDoubleClick={dbl}
      >
        {[1, 2, 3].map((k) => (
          <g key={k} stroke="rgba(255,255,255,0.07)">
            <line x1={(k * S) / 4} y1={0} x2={(k * S) / 4} y2={S} />
            <line y1={(k * S) / 4} x1={0} y2={(k * S) / 4} x2={S} />
          </g>
        ))}
        <line x1={0} y1={S} x2={S} y2={0} stroke="rgba(255,255,255,0.12)" strokeDasharray="3 3" />
        <path d={path} fill="none" stroke={COLORS[chan]} strokeWidth={1.6} />
        {pts.map((p, i) => (
          <circle key={i} cx={p[0] * S} cy={(1 - p[1]) * S} r={4} fill="#14161b" stroke={COLORS[chan]} strokeWidth={1.5} />
        ))}
      </svg>
      <p className="mt-1 text-[11px] text-subtle">Klicken: Punkt setzen · Ziehen: verschieben · Doppelklick: Punkt entfernen</p>
    </div>
  );
}
