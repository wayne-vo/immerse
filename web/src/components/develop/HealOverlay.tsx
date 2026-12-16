import { useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { apply, invert, type Affine } from "../../lib/engine/geo";
import type { Spot } from "../../lib/engine/recipe";

/**
 * Spot removal tool. Click places a spot (source chosen automatically), dragging the dashed source
 * circle moves the source, click selects, Delete/Backspace removes the selected spot.
 * The overlay lives inside the zoomed (CSS-transformed) photo box: drawing uses untransformed units,
 * pointer positions are converted back with the box's current scale.
 * On touch a spot is placed when the finger lifts, so a second finger (pinch) can still cancel it.
 * The circles are drawn in screen coordinates into `layer` (outside the transformed box): inside it the
 * browser rasterises them at "fit" size and scales the bitmap, so they would turn pixelated when zoomed.
 */
export function HealOverlay({
  spots,
  selected,
  matrix,
  srcW,
  srcH,
  outW,
  brush,
  zoom = 1,
  pan = { x: 0, y: 0 },
  blocked,
  layer,
  marked,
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
  /** CSS zoom of the photo box; strokes are divided by it to stay thin on screen */
  zoom?: number;
  /** pan of the photo box in screen pixels (the size preview stays in the middle of the view) */
  pan?: { x: number; y: number };
  /** true if a multi-touch gesture happened at or after `since` (ms timestamp) */
  blocked?: (since: number) => boolean;
  /** untransformed element over the photo area that receives the drawing */
  layer?: HTMLElement | null;
  /** circles waiting for "Alle entfernen" (source normalised centre, radius relative to the long edge) */
  marked?: { x: number; y: number; r: number }[];
  onAdd: (x: number, y: number) => void;
  onSelect: (i: number) => void;
  onMove: (i: number, sx: number, sy: number, which: "src" | "dst") => void;
  onMoveCommit: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [hover, setHover] = useState<{ x: number; y: number } | null>(null);
  // the box transform is applied in the same render: measure again once it is in the DOM
  const [, remeasure] = useState(0);
  useLayoutEffect(() => remeasure((n) => n + 1), [zoom, pan.x, pan.y, layer, srcW, srcH]);
  const drag = useRef<{ i: number; which: "src" | "dst"; moved: boolean; wasSel: boolean } | null>(null);
  const pending = useRef<{ id: number; cx: number; cy: number; t: number; u: number; v: number } | null>(null);
  const inv = invert(matrix);
  const box = () => ref.current!.getBoundingClientRect();
  const long = Math.max(srcW, srcH);
  const el = ref.current;
  const W = el?.offsetWidth ?? 1;

  const toSource = (e: React.PointerEvent) => {
    const b = box();
    return apply(matrix, (e.clientX - b.left) / b.width, (e.clientY - b.top) / b.height);
  };
  /** pointer position in client pixels */
  const local = (e: React.PointerEvent) => ({ x: e.clientX, y: e.clientY });
  const toScreen = (x: number, y: number) => {
    const [u, v] = apply(inv, x, y);
    return { u: u * 100, v: v * 100 };
  };
  // screen geometry: overlay box and drawing layer as they are on screen now
  const bb = el?.getBoundingClientRect();
  const lb = layer?.getBoundingClientRect();
  const ox = bb && lb ? bb.left - lb.left : 0;
  const oy = bb && lb ? bb.top - lb.top : 0;
  const k = bb ? bb.width / W : 1;
  /** source normalised → layer pixels */
  const onLayer = (x: number, y: number) => {
    const [u, v] = apply(inv, x, y);
    return { x: ox + u * (bb?.width ?? 0), y: oy + v * (bb?.height ?? 0) };
  };
  const pxPerSrc = W / outW;
  const brushPx = brush * long * pxPerSrc * k;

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
        // tapping the selected spot again deselects it
        else if (drag.current?.wasSel) onSelect(-1);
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
      {el &&
        bb &&
        layer &&
        createPortal(
          <svg className="pointer-events-none absolute inset-0 z-10 h-full w-full overflow-visible">
            {spots.map((s, i) => {
              const d = onLayer(s.x, s.y);
              const src = onLayer(s.sx, s.sy);
              const r = s.r * long * pxPerSrc * k;
              const sel = i === selected;
              return (
                // unselected spots only get a small marker (tap it to select); full rings made the photo hard to read
                !sel ? (
                  <g key={i} opacity={0.75}>
                    <circle cx={d.x} cy={d.y} r={5} fill="none" stroke="black" strokeOpacity={0.45} strokeWidth={3} />
                    <circle cx={d.x} cy={d.y} r={5} fill="none" stroke="white" strokeWidth={1.2} />
                  </g>
                ) : (
                  <g key={i}>
                    {s.mode !== "remove" && s.mode !== "ai" && (
                      <>
                        <line x1={d.x} y1={d.y} x2={src.x} y2={src.y} stroke="white" strokeOpacity={0.5} strokeWidth={1} />
                        <circle cx={src.x} cy={src.y} r={r} fill="none" stroke="white" strokeWidth={sel ? 1.6 : 1} strokeDasharray="4 3" />
                      </>
                    )}
                    <circle cx={d.x} cy={d.y} r={r} fill="none" stroke="black" strokeOpacity={0.35} strokeWidth={sel ? 3.5 : 2.5} />
                    <circle cx={d.x} cy={d.y} r={r} fill="none" stroke={sel ? "#ffd60a" : "white"} strokeWidth={sel ? 1.8 : 1.1} />
                  </g>
                )
              );
            })}
            {marked?.map((c, i) => {
              const d = onLayer(c.x, c.y);
              const rr = c.r * long * pxPerSrc * k;
              return (
                <g key={`m${i}`}>
                  <circle cx={d.x} cy={d.y} r={rr} fill="rgba(255,255,255,0.10)" stroke="black" strokeOpacity={0.45} strokeWidth={3} />
                  <circle cx={d.x} cy={d.y} r={rr} fill="none" stroke="white" strokeWidth={1.4} strokeDasharray="5 4" />
                </g>
              );
            })}
            {hover && lb && !drag.current && (
              <g>
                <circle cx={hover.x - lb.left} cy={hover.y - lb.top} r={brushPx} fill="none" stroke="black" strokeOpacity={0.4} strokeWidth={3} />
                <circle cx={hover.x - lb.left} cy={hover.y - lb.top} r={brushPx} fill="rgba(255,255,255,0.06)" stroke="white" strokeWidth={1.3} />
              </g>
            )}
          </svg>,
          layer,
        )}
      {/* grab areas for existing spots (centre = select/move spot, dashed = move source); kept at screen size via --iz.
          The centre handle is invisible so the result inside the circle stays visible. */}
      {el &&
        spots.map((s, i) => {
          const d = toScreen(s.x, s.y);
          const src = toScreen(s.sx, s.sy);
          const grab = (which: "src" | "dst") => (e: React.PointerEvent) => {
            e.stopPropagation();
            drag.current = { i, which, moved: false, wasSel: i === selected };
            onSelect(i);
            ref.current!.setPointerCapture(e.pointerId);
          };
          return (
            <div key={i}>
              <div
                onPointerDown={grab("dst")}
                className="absolute size-5 -translate-x-1/2 -translate-y-1/2 cursor-move rounded-full touch:size-8"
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
