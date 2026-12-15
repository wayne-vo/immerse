import { useRef, useState } from "react";
import { apply, invert, type Affine } from "../../lib/engine/geo";
import type { Spot } from "../../lib/engine/recipe";

/**
 * Spot removal tool. Click places a spot (source chosen automatically), dragging the dashed source
 * circle moves the source, click selects, Delete/Backspace removes the selected spot.
 * The overlay lives inside the zoomed (CSS-transformed) photo box: drawing uses untransformed units,
 * pointer positions are converted back with the box's current scale.
 * On touch a spot is placed when the finger lifts, so a second finger (pinch) can still cancel it.
 */
export function HealOverlay({
  spots,
  selected,
  matrix,
  srcW,
  srcH,
  outW,
  brush,
  peek,
  zoom = 1,
  pan = { x: 0, y: 0 },
  blocked,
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
  /** show the brush size in the middle of the photo (while the size slider moves) */
  peek?: boolean;
  /** CSS zoom of the photo box; strokes are divided by it to stay thin on screen */
  zoom?: number;
  /** pan of the photo box in screen pixels (the size preview stays in the middle of the view) */
  pan?: { x: number; y: number };
  /** true if a multi-touch gesture happened at or after `since` (ms timestamp) */
  blocked?: (since: number) => boolean;
  onAdd: (x: number, y: number) => void;
  onSelect: (i: number) => void;
  onMove: (i: number, sx: number, sy: number, which: "src" | "dst") => void;
  onMoveCommit: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [hover, setHover] = useState<{ x: number; y: number } | null>(null);
  const drag = useRef<{ i: number; which: "src" | "dst"; moved: boolean } | null>(null);
  const pending = useRef<{ id: number; cx: number; cy: number; t: number; u: number; v: number } | null>(null);
  const inv = invert(matrix);
  const box = () => ref.current!.getBoundingClientRect();
  const long = Math.max(srcW, srcH);
  const el = ref.current;
  const W = el?.offsetWidth ?? 1;
  const H = el?.offsetHeight ?? 1;

  const toSource = (e: React.PointerEvent) => {
    const b = box();
    return apply(matrix, (e.clientX - b.left) / b.width, (e.clientY - b.top) / b.height);
  };
  /** pointer position in untransformed overlay pixels */
  const local = (e: React.PointerEvent) => {
    const b = box();
    return { x: ((e.clientX - b.left) / b.width) * W, y: ((e.clientY - b.top) / b.height) * H };
  };
  const toScreen = (x: number, y: number) => {
    const [u, v] = apply(inv, x, y);
    return { u: u * 100, v: v * 100 };
  };
  const pxPerSrc = W / outW;
  const brushPx = brush * long * pxPerSrc;

  return (
    <div
      ref={ref}
      className="absolute inset-0 cursor-none touch-none"
      onPointerMove={(e) => {
        if (e.pointerType === "mouse" || pending.current?.id === e.pointerId) setHover(local(e));
        const p = pending.current;
        if (p && p.id === e.pointerId && Math.hypot(e.clientX - p.cx, e.clientY - p.cy) > 12) {
          pending.current = null;
          setHover(null);
        }
        const d = drag.current;
        if (d) {
          const [x, y] = toSource(e);
          d.moved = true;
          onMove(d.i, Math.min(1, Math.max(0, x)), Math.min(1, Math.max(0, y)), d.which);
        }
      }}
      onPointerLeave={(e) => e.pointerType === "mouse" && setHover(null)}
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        const [x, y] = toSource(e);
        if (x < 0 || y < 0 || x > 1 || y > 1) return;
        if (e.pointerType === "mouse") return onAdd(x, y);
        pending.current = { id: e.pointerId, cx: e.clientX, cy: e.clientY, t: performance.now(), u: x, v: y };
        setHover(local(e));
      }}
      onPointerUp={(e) => {
        if (drag.current?.moved) onMoveCommit();
        drag.current = null;
        const p = pending.current;
        pending.current = null;
        if (e.pointerType !== "mouse") setHover(null);
        if (p && p.id === e.pointerId && !blocked?.(p.t)) onAdd(p.u, p.v);
      }}
      onPointerCancel={() => {
        pending.current = null;
        drag.current = null;
        setHover(null);
      }}
    >
      <svg className="pointer-events-none absolute inset-0 h-full w-full overflow-visible">
        {el &&
          spots.map((s, i) => {
            const d = toScreen(s.x, s.y);
            const src = toScreen(s.sx, s.sy);
            const r = s.r * long * pxPerSrc;
            const sel = i === selected;
            return (
              <g key={i} opacity={sel ? 1 : 0.75}>
                {s.mode !== "remove" && s.mode !== "ai" && (
                  <>
                    <line x1={`${d.u}%`} y1={`${d.v}%`} x2={`${src.u}%`} y2={`${src.v}%`} stroke="white" strokeOpacity={0.5} strokeWidth={1 / zoom} />
                    <circle
                      cx={`${src.u}%`}
                      cy={`${src.v}%`}
                      r={r}
                      fill="none"
                      stroke="white"
                      strokeWidth={(sel ? 1.6 : 1) / zoom}
                      strokeDasharray={`${4 / zoom} ${3 / zoom}`}
                    />
                  </>
                )}
                <circle cx={`${d.u}%`} cy={`${d.v}%`} r={r} fill="none" stroke={sel ? "#ffd60a" : "white"} strokeWidth={(sel ? 2 : 1.2) / zoom} />
              </g>
            );
          })}
        {hover && el && !drag.current && <circle cx={hover.x} cy={hover.y} r={brushPx} fill="rgba(255,255,255,0.08)" stroke="white" strokeWidth={1.2 / zoom} />}
        {peek && !hover && el && (
          <g>
            <circle
              cx={W / 2 - pan.x / zoom}
              cy={H / 2 - pan.y / zoom}
              r={brushPx}
              fill="rgba(255,255,255,0.12)"
              stroke="black"
              strokeOpacity={0.5}
              strokeWidth={3 / zoom}
            />
            <circle cx={W / 2 - pan.x / zoom} cy={H / 2 - pan.y / zoom} r={brushPx} fill="none" stroke="white" strokeWidth={1.5 / zoom} />
          </g>
        )}
      </svg>
      {/* grab areas for existing spots (centre = select/move spot, dashed = move source); kept at screen size via --iz */}
      {el &&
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
              <div
                onPointerDown={grab("dst")}
                className="absolute size-4 -translate-x-1/2 -translate-y-1/2 cursor-move rounded-full bg-white/80 shadow touch:size-6"
                style={{ left: `${d.u}%`, top: `${d.v}%`, scale: "var(--iz, 1)" }}
              />
              {s.mode !== "remove" && s.mode !== "ai" && (
                <div
                  onPointerDown={grab("src")}
                  className="absolute size-3 -translate-x-1/2 -translate-y-1/2 cursor-move rounded-full border border-white bg-black/50 touch:size-5"
                  style={{ left: `${src.u}%`, top: `${src.v}%`, scale: "var(--iz, 1)" }}
                />
              )}
            </div>
          );
        })}
    </div>
  );
}
