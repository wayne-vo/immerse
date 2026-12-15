import { useRef } from "react";
import { cropInside, effectiveCrop, frameSize, type Rect } from "../../lib/engine/geo";
import type { Geo } from "../../lib/engine/recipe";

type Mode = "move" | "n" | "s" | "e" | "w" | "ne" | "nw" | "se" | "sw";

/** Crop frame over the whole (straightened) picture. Rect in frame-normalised coordinates. */
export function CropOverlay({ geo, W, H, onChange, onCommit }: { geo: Geo; W: number; H: number; onChange: (g: Geo) => void; onCommit: (g: Geo) => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const drag = useRef<{ mode: Mode; x: number; y: number; start: Rect; last: Geo } | null>(null);
  const rect = effectiveCrop(geo, W, H);
  const { FW, FH } = frameSize(W, H, geo.rot);

  const constrain = (r: Rect, mode: Mode): Rect => {
    const min = 0.04;
    let { x, y, w, h } = r;
    w = Math.max(min, w);
    h = Math.max(min, h);
    if (geo.aspect && mode !== "move") {
      // aspect in pixels → in normalised units
      const k = (geo.aspect * FH) / FW; // w_n / h_n
      if (mode === "n" || mode === "s") {
        const nw = h * k;
        x += (w - nw) / 2;
        w = nw;
      } else {
        const nh = w / k;
        if (mode.includes("n")) y += h - nh;
        else if (mode === "e" || mode === "w") y += (h - nh) / 2;
        h = nh;
      }
    }
    if (mode === "move") {
      x = Math.min(1 - w, Math.max(0, x));
      y = Math.min(1 - h, Math.max(0, y));
    }
    return { x, y, w, h };
  };

  const down = (mode: Mode) => (e: React.PointerEvent) => {
    e.stopPropagation();
    e.preventDefault();
    drag.current = { mode, x: e.clientX, y: e.clientY, start: rect, last: geo };
    (e.currentTarget as Element).setPointerCapture(e.pointerId);
  };
  const move = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d) return;
    const b = ref.current!.getBoundingClientRect();
    const dx = (e.clientX - d.x) / b.width;
    const dy = (e.clientY - d.y) / b.height;
    let { x, y, w, h } = d.start;
    if (d.mode === "move") {
      x += dx;
      y += dy;
    } else {
      if (d.mode.includes("w")) {
        x += dx;
        w -= dx;
      }
      if (d.mode.includes("e")) w += dx;
      if (d.mode.includes("n")) {
        y += dy;
        h -= dy;
      }
      if (d.mode.includes("s")) h += dy;
    }
    const r = constrain({ x, y, w, h }, d.mode);
    if (!cropInside(geo, W, H, r)) return;
    const g = { ...geo, crop: r };
    d.last = g;
    onChange(g);
  };
  const up = () => {
    if (drag.current) onCommit(drag.current.last);
    drag.current = null;
  };

  const pct = (v: number) => `${v * 100}%`;
  const handle = (mode: Mode, style: React.CSSProperties, cls: string) => (
    <div onPointerDown={down(mode)} onPointerMove={move} onPointerUp={up} style={style} className={`absolute z-10 ${cls}`} />
  );
  return (
    <div ref={ref} className="absolute inset-0 touch-none select-none">
      {/* darken outside */}
      <div className="pointer-events-none absolute inset-0" style={{ boxShadow: "none" }}>
        <div
          className="absolute"
          style={{ left: pct(rect.x), top: pct(rect.y), width: pct(rect.w), height: pct(rect.h), boxShadow: "0 0 0 9999px rgba(10,12,18,0.62)" }}
        />
      </div>
      <div
        className="absolute cursor-move border border-white/85"
        style={{ left: pct(rect.x), top: pct(rect.y), width: pct(rect.w), height: pct(rect.h) }}
        onPointerDown={down("move")}
        onPointerMove={move}
        onPointerUp={up}
      >
        {/* rule of thirds */}
        <div className="pointer-events-none absolute inset-0">
          {[1, 2].map((k) => (
            <div key={k}>
              <div className="absolute top-0 bottom-0 w-px bg-white/30" style={{ left: `${(k * 100) / 3}%` }} />
              <div className="absolute right-0 left-0 h-px bg-white/30" style={{ top: `${(k * 100) / 3}%` }} />
            </div>
          ))}
        </div>
        {handle("nw", { left: -6, top: -6, width: 16, height: 16 }, "cursor-nwse-resize border-t-[3px] border-l-[3px] border-white")}
        {handle("ne", { right: -6, top: -6, width: 16, height: 16 }, "cursor-nesw-resize border-t-[3px] border-r-[3px] border-white")}
        {handle("sw", { left: -6, bottom: -6, width: 16, height: 16 }, "cursor-nesw-resize border-b-[3px] border-l-[3px] border-white")}
        {handle("se", { right: -6, bottom: -6, width: 16, height: 16 }, "cursor-nwse-resize border-r-[3px] border-b-[3px] border-white")}
        {handle("n", { left: "50%", top: -5, width: 24, height: 10, marginLeft: -12 }, "cursor-ns-resize border-t-[3px] border-white")}
        {handle("s", { left: "50%", bottom: -5, width: 24, height: 10, marginLeft: -12 }, "cursor-ns-resize border-b-[3px] border-white")}
        {handle("w", { top: "50%", left: -5, height: 24, width: 10, marginTop: -12 }, "cursor-ew-resize border-l-[3px] border-white")}
        {handle("e", { top: "50%", right: -5, height: 24, width: 10, marginTop: -12 }, "cursor-ew-resize border-r-[3px] border-white")}
      </div>
    </div>
  );
}

/** Shrinks the crop around its centre until it fits inside the straightened picture. */
export function fitCrop(geo: Geo, W: number, H: number): Geo {
  if (!geo.crop) return geo;
  if (cropInside(geo, W, H, geo.crop)) return geo;
  const c = geo.crop;
  const cx = c.x + c.w / 2;
  const cy = c.y + c.h / 2;
  let lo = 0;
  let hi = 1;
  for (let i = 0; i < 24; i++) {
    const m = (lo + hi) / 2;
    const r = { x: cx - (c.w * m) / 2, y: cy - (c.h * m) / 2, w: c.w * m, h: c.h * m };
    if (cropInside(geo, W, H, r)) lo = m;
    else hi = m;
  }
  return { ...geo, crop: { x: cx - (c.w * lo) / 2, y: cy - (c.h * lo) / 2, w: c.w * lo, h: c.h * lo } };
}

/** Largest crop of the given aspect (w/h in pixels, 0 = keep) centred in the frame. */
export function cropForAspect(geo: Geo, W: number, H: number, aspect: number): Geo {
  const { FW, FH } = frameSize(W, H, geo.rot);
  if (!aspect) return { ...geo, aspect: 0 };
  const k = (aspect * FH) / FW; // w_n/h_n
  let w = 1;
  let h = 1 / k;
  if (h > 1) {
    h = 1;
    w = k;
  }
  const g = { ...geo, aspect, crop: { x: (1 - w) / 2, y: (1 - h) / 2, w, h } };
  return fitCrop(g, W, H);
}
