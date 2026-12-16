import { useEffect, useRef, useState } from "react";
import { invert, type Affine } from "../../lib/engine/geo";
import type { Mapper } from "../../lib/engine/lens";

export interface AiStroke {
  /** radius in source pixels */
  r: number;
  /** points in source pixels */
  pts: [number, number][];
}

/**
 * Marks what the AI should remove: tap an object (SAM selects it) or paint over it.
 * Without lens distortion everything is drawn in source pixels through one SVG transform, so it follows
 * crop/rotation and zoom; with distortion every point is mapped and the selection mask is warped.
 * On touch a tap counts when the finger lifts (a pinch cancels it), painting starts once the finger moves.
 */
export function AiOverlay({
  map,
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
  /** output normalised ↔ source normalised (crop, rotation, lens distortion) */
  map: Mapper;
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
  const m = map.affine;
  let svgT = "";
  if (m) {
    const [a, b, c, d, e, f] = invert(m);
    const t: Affine = [(a * W) / srcW, (b * W) / srcH, c * W, (d * H) / srcW, (e * H) / srcH, f * H];
    svgT = `matrix(${t[0]} ${t[3]} ${t[1]} ${t[4]} ${t[2]} ${t[5]})`;
  }
  /** source pixels → drawing units (source pixels with the SVG transform, else overlay pixels) */
  const P = (x: number, y: number): [number, number] => {
    if (m) return [x, y];
    const [u, v] = map.toOut(x / srcW, y / srcH);
    return [u * W, v * H];
  };
  /** source pixel lengths → drawing units */
  const L = m ? 1 : pxPerSrc;
  const warped = useWarpedMask(m ? null : maskUrl, map, srcW, srcH, W, H);

  const toSource = (e: React.PointerEvent): [number, number] => {
    const b = ref.current!.getBoundingClientRect();
    const [u, v] = map.toSrc((e.clientX - b.left) / b.width, (e.clientY - b.top) / b.height);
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
        <g transform={svgT || undefined}>
          {maskUrl && m && <image href={maskUrl} x={0} y={0} width={srcW} height={srcH} preserveAspectRatio="none" filter="url(#ai-sel)" />}
          {warped && <image href={warped} x={0} y={0} width={W} height={H} preserveAspectRatio="none" filter="url(#ai-sel)" />}
          {[...strokes, ...(live ? [live] : [])].map((s, i) =>
            s.pts.length === 1 ? (
              <circle key={i} cx={P(...s.pts[0])[0]} cy={P(...s.pts[0])[1]} r={s.r * L} fill="#ff3b30" fillOpacity={0.5} />
            ) : (
              <polyline
                key={i}
                points={s.pts.map((p) => P(p[0], p[1]).join(",")).join(" ")}
                fill="none"
                stroke="#ff3b30"
                strokeOpacity={0.5}
                strokeWidth={s.r * 2 * L}
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            ),
          )}
          {clicks.map(([x, y, l], i) => {
            const [cx, cy] = P(x * srcW, y * srcH);
            return <circle key={`c${i}`} cx={cx} cy={cy} r={6 * sw * L} fill={l ? "#ffffff" : "#ff3b30"} stroke="black" strokeWidth={sw * L} />;
          })}
        </g>
        {hover && mode === "brush" && <circle cx={hover.x} cy={hover.y} r={R * pxPerSrc} fill="rgba(255,59,48,0.15)" stroke="white" strokeWidth={1.2 / zoom} />}
      </svg>
    </div>
  );
}

/**
 * The SAM selection (an image at source size) warped into overlay pixels through the mapper, for
 * photos with lens distortion where one SVG transform is not enough.
 */
function useWarpedMask(url: string | null, map: Mapper, srcW: number, srcH: number, W: number, H: number) {
  const [out, setOut] = useState<string | null>(null);
  const mapRef = useRef(map);
  mapRef.current = map;
  const w = Math.round(W);
  const h = Math.round(H);
  useEffect(() => {
    setOut(null);
    if (!url || w < 2 || h < 2) return;
    let dead = false;
    const img = new Image();
    img.onload = () => {
      if (dead) return;
      // read the mask at a moderate size, then look up every overlay pixel in it
      const s = Math.min(1, 1600 / Math.max(srcW, srcH));
      const mw = Math.max(1, Math.round(srcW * s));
      const mh = Math.max(1, Math.round(srcH * s));
      const c1 = document.createElement("canvas");
      c1.width = mw;
      c1.height = mh;
      const x1 = c1.getContext("2d")!;
      x1.drawImage(img, 0, 0, mw, mh);
      const a = x1.getImageData(0, 0, mw, mh).data;
      const c2 = document.createElement("canvas");
      c2.width = w;
      c2.height = h;
      const x2 = c2.getContext("2d")!;
      const o = x2.createImageData(w, h);
      const mp = mapRef.current;
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const [sx, sy] = mp.toSrc((x + 0.5) / w, (y + 0.5) / h);
          const px = Math.floor(sx * mw);
          const py = Math.floor(sy * mh);
          if (px < 0 || py < 0 || px >= mw || py >= mh) continue;
          const al = a[(py * mw + px) * 4 + 3];
          if (!al) continue;
          const i = (y * w + x) * 4;
          o.data[i] = o.data[i + 1] = o.data[i + 2] = 255;
          o.data[i + 3] = al;
        }
      }
      x2.putImageData(o, 0, 0);
      setOut(c2.toDataURL());
    };
    img.src = url;
    return () => {
      dead = true;
    };
  }, [url, srcW, srcH, w, h]);
  return out;
}
