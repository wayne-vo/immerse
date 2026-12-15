import { useRef, useState } from "react";
import { apply, invert, type Affine } from "../../lib/engine/geo";

export interface AiStroke {
  /** radius in source pixels */
  r: number;
  /** points in source pixels */
  pts: [number, number][];
}

/**
 * Marks what the AI should remove: tap an object (SAM selects it) or paint over it.
 * Everything is drawn in source pixels through one SVG transform, so it follows crop/rotation and zoom.
 * On touch a tap counts when the finger lifts (a pinch cancels it), painting starts once the finger moves.
 */
export function AiOverlay({
  matrix,
  srcW,
  srcH,
  outW,
  brush,
  zoom = 1,
  mode,
  strokes,
  maskUrl,
  clicks,
  blocked,
  onStroke,
  onTap,
}: {
  /** output normalised → source normalised */
  matrix: Affine;
  srcW: number;
  srcH: number;
  /** output width in source pixels */
  outW: number;
  /** brush radius relative to the long edge */
  brush: number;
  zoom?: number;
  mode: "tap" | "brush";
  strokes: AiStroke[];
  /** selection from SAM as an image at source size (white, transparent elsewhere) */
  maskUrl: string | null;
  clicks: [number, number, number][];
  blocked?: (since: number) => boolean;
  onStroke: (s: AiStroke) => void;
  onTap: (x: number, y: number, add: boolean) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [hover, setHover] = useState<{ x: number; y: number } | null>(null);
  const [live, setLive] = useState<AiStroke | null>(null);
  const down = useRef<{ id: number; cx: number; cy: number; t: number; painting: boolean; alt: boolean } | null>(null);
  const el = ref.current;
  const W = el?.offsetWidth ?? 1;
  const H = el?.offsetHeight ?? 1;
  const long = Math.max(srcW, srcH);
  const pxPerSrc = W / outW;

  // source pixels → overlay pixels: (x/srcW, y/srcH) through inv, then × (W, H)
  const inv = invert(matrix);
  const t: Affine = [(inv[0] * W) / srcW, (inv[1] * W) / srcH, inv[2] * W, (inv[3] * H) / srcW, (inv[4] * H) / srcH, inv[5] * H];
  const svgT = `matrix(${t[0]} ${t[3]} ${t[1]} ${t[4]} ${t[2]} ${t[5]})`;

  const toSource = (e: React.PointerEvent): [number, number] => {
    const b = ref.current!.getBoundingClientRect();
    const [u, v] = apply(matrix, (e.clientX - b.left) / b.width, (e.clientY - b.top) / b.height);
    return [u * srcW, v * srcH];
  };
  const local = (e: React.PointerEvent) => {
    const b = ref.current!.getBoundingClientRect();
    return { x: ((e.clientX - b.left) / b.width) * W, y: ((e.clientY - b.top) / b.height) * H };
  };
  const R = brush * long;

  const finish = (e: React.PointerEvent, cancel: boolean) => {
    const d = down.current;
    down.current = null;
    if (e.pointerType !== "mouse") setHover(null);
    if (!d || d.id !== e.pointerId) return;
    if (cancel || blocked?.(d.t)) return setLive(null);
    if (live && d.painting) onStroke(live);
    else if (!d.painting) {
      const [x, y] = toSource(e);
      if (x >= 0 && y >= 0 && x <= srcW && y <= srcH) {
        if (mode === "tap") onTap(x / srcW, y / srcH, !d.alt);
        else onStroke({ r: R, pts: [[x, y]] });
      }
    }
    setLive(null);
  };

  const sw = 1.5 / zoom / pxPerSrc; // screen-thin line in source pixels
  return (
    <div
      ref={ref}
      className="absolute inset-0 touch-none"
      style={{ cursor: mode === "tap" ? "crosshair" : "none" }}
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        down.current = { id: e.pointerId, cx: e.clientX, cy: e.clientY, t: performance.now(), painting: false, alt: e.altKey };
        if (mode === "brush") {
          (e.currentTarget as Element).setPointerCapture(e.pointerId);
          if (e.pointerType === "mouse") {
            down.current.painting = true;
            setLive({ r: R, pts: [toSource(e)] });
          }
        }
        if (e.pointerType !== "mouse" && mode === "brush") setHover(local(e));
      }}
      onPointerMove={(e) => {
        if (mode === "brush" && (e.pointerType === "mouse" || down.current?.id === e.pointerId)) setHover(local(e));
        const d = down.current;
        if (!d || d.id !== e.pointerId || mode !== "brush") return;
        if (!d.painting && Math.hypot(e.clientX - d.cx, e.clientY - d.cy) > 6) {
          if (blocked?.(d.t)) return;
          d.painting = true;
          setLive({ r: R, pts: [toSource(e)] });
          return;
        }
        if (d.painting) setLive((l) => (l ? { ...l, pts: [...l.pts, toSource(e)] } : l));
      }}
      onPointerUp={(e) => finish(e, false)}
      onPointerCancel={(e) => finish(e, true)}
      onPointerLeave={(e) => e.pointerType === "mouse" && setHover(null)}
    >
      <svg className="pointer-events-none absolute inset-0 h-full w-full overflow-visible">
        <defs>
          <filter id="ai-sel">
            <feFlood floodColor="#ff3b30" floodOpacity="0.5" />
            <feComposite in2="SourceAlpha" operator="in" />
          </filter>
        </defs>
        <g transform={svgT}>
          {maskUrl && <image href={maskUrl} x={0} y={0} width={srcW} height={srcH} preserveAspectRatio="none" filter="url(#ai-sel)" />}
          {[...strokes, ...(live ? [live] : [])].map((s, i) =>
            s.pts.length === 1 ? (
              <circle key={i} cx={s.pts[0][0]} cy={s.pts[0][1]} r={s.r} fill="#ff3b30" fillOpacity={0.5} />
            ) : (
              <polyline
                key={i}
                points={s.pts.map((p) => p.join(",")).join(" ")}
                fill="none"
                stroke="#ff3b30"
                strokeOpacity={0.5}
                strokeWidth={s.r * 2}
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            ),
          )}
          {clicks.map(([x, y, l], i) => (
            <circle key={`c${i}`} cx={x * srcW} cy={y * srcH} r={6 * sw} fill={l ? "#ffffff" : "#ff3b30"} stroke="black" strokeWidth={sw} />
          ))}
        </g>
        {hover && mode === "brush" && <circle cx={hover.x} cy={hover.y} r={R * pxPerSrc} fill="rgba(255,59,48,0.15)" stroke="white" strokeWidth={1.2 / zoom} />}
      </svg>
    </div>
  );
}
