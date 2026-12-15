import { useRef, useState } from "react";
import { apply, invert, type Affine } from "../../lib/engine/geo";
import type { Spot } from "../../lib/engine/recipe";

/**
 * Spot removal tool. Click places a spot (source chosen automatically), dragging the dashed source
 * circle moves the source, click selects, Delete/Backspace removes the selected spot.
 */
export function HealOverlay({
  spots,
  selected,
  matrix,
  srcW,
  srcH,
  outW,
  brush,
  onAdd,
  onSelect,
  onMove,
  onMoveCommit,
}: {
  spots: Spot[];
  selected: number;
  /** output normalised → source normalised */
  matrix: Affine;
  srcW: number;
  srcH: number;
  /** output width in source pixels */
  outW: number;
  /** brush radius relative to the long edge */
  brush: number;
  onAdd: (x: number, y: number) => void;
  onSelect: (i: number) => void;
  onMove: (i: number, sx: number, sy: number, which: "src" | "dst") => void;
  onMoveCommit: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [hover, setHover] = useState<{ x: number; y: number } | null>(null);
  const drag = useRef<{ i: number; which: "src" | "dst"; moved: boolean } | null>(null);
  const inv = invert(matrix);
  const box = () => ref.current!.getBoundingClientRect();
  const long = Math.max(srcW, srcH);

  const toSource = (e: React.PointerEvent) => {
    const b = box();
    const u = (e.clientX - b.left) / b.width;
    const v = (e.clientY - b.top) / b.height;
    return apply(matrix, u, v);
  };
  const toScreen = (x: number, y: number) => {
    const [u, v] = apply(inv, x, y);
    return { u: u * 100, v: v * 100 };
  };
  const pxPerSrc = () => box().width / outW;

  return (
    <div
      ref={ref}
      className="absolute inset-0 cursor-none touch-none"
      onPointerMove={(e) => {
        const b = box();
        setHover({ x: e.clientX - b.left, y: e.clientY - b.top });
        const d = drag.current;
        if (d) {
          const [x, y] = toSource(e);
          d.moved = true;
          onMove(d.i, Math.min(1, Math.max(0, x)), Math.min(1, Math.max(0, y)), d.which);
        }
      }}
      onPointerLeave={() => setHover(null)}
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        const [x, y] = toSource(e);
        if (x < 0 || y < 0 || x > 1 || y > 1) return;
        onAdd(x, y);
      }}
      onPointerUp={() => {
        if (drag.current?.moved) onMoveCommit();
        drag.current = null;
      }}
    >
      <svg className="pointer-events-none absolute inset-0 h-full w-full overflow-visible">
        {ref.current &&
          spots.map((s, i) => {
            const d = toScreen(s.x, s.y);
            const src = toScreen(s.sx, s.sy);
            const r = s.r * long * pxPerSrc();
            const sel = i === selected;
            return (
              <g key={i} opacity={sel ? 1 : 0.75}>
                <line x1={`${d.u}%`} y1={`${d.v}%`} x2={`${src.u}%`} y2={`${src.v}%`} stroke="white" strokeOpacity={0.5} strokeWidth={1} />
                <circle cx={`${src.u}%`} cy={`${src.v}%`} r={r} fill="none" stroke="white" strokeWidth={sel ? 1.6 : 1} strokeDasharray="4 3" />
                <circle cx={`${d.u}%`} cy={`${d.v}%`} r={r} fill="none" stroke={sel ? "#8b7bff" : "white"} strokeWidth={sel ? 2 : 1.2} />
              </g>
            );
          })}
        {hover && ref.current && !drag.current && (
          <circle cx={hover.x} cy={hover.y} r={brush * long * pxPerSrc()} fill="rgba(255,255,255,0.06)" stroke="white" strokeWidth={1.2} />
        )}
      </svg>
      {/* grab areas for existing spots (centre = select/move spot, dashed = move source) */}
      {ref.current &&
        spots.map((s, i) => {
          const d = toScreen(s.x, s.y);
          const src = toScreen(s.sx, s.sy);
          const grab = (which: "src" | "dst") => (e: React.PointerEvent) => {
            e.stopPropagation();
            onSelect(i);
            drag.current = { i, which, moved: false };
            ref.current!.setPointerCapture(e.pointerId);
          };
          return (
            <div key={i}>
              <div onPointerDown={grab("dst")} className="absolute size-4 -translate-x-1/2 -translate-y-1/2 cursor-move rounded-full bg-white/80 shadow" style={{ left: `${d.u}%`, top: `${d.v}%` }} />
              <div onPointerDown={grab("src")} className="absolute size-3 -translate-x-1/2 -translate-y-1/2 cursor-move rounded-full border border-white bg-black/50" style={{ left: `${src.u}%`, top: `${src.v}%` }} />
            </div>
          );
        })}
    </div>
  );
}
