import { useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { Mapper } from "../../lib/engine/lens";
import type { MaskComp, MaskStroke } from "../../lib/engine/recipe";

export interface BrushOpts {
  /** radius relative to the long edge */
  r: number;
  feather: number;
  flow: number;
  erase: boolean;
}

export interface PersonBox {
  /** normalised source box x0, y0, x1, y1 */
  box: [number, number, number, number];
  selected: boolean;
}

type Drag =
  | { kind: "a" | "b" | "move" | "new"; id: number; t: number; orig: MaskComp; start: [number, number]; moved: boolean }
  | { kind: "c" | "rx" | "ry" | "rnew"; id: number; t: number; orig: MaskComp; start: [number, number]; moved: boolean }
  | { kind: "paint"; id: number; t: number; pts: [number, number][]; cx: number; cy: number; painting: boolean };

/**
 * Edits the selected part of a mask on the photo: linear gradient (drag the two lines or the middle,
 * drag elsewhere = draw a new one), radial gradient (centre, size/rotation handle, second radius,
 * drag elsewhere = draw a new one), brush (paint; strokes are committed when the finger lifts).
 * With `people` it shows the detected people instead; tapping one toggles it.
 * Like the spot tool it draws in screen coordinates into `layer` (sharp at any zoom) and listens on a
 * box inside the transformed photo. A second finger (pinch) cancels what the first one started.
 */
export function MaskOverlay({
  map,
  srcW,
  srcH,
  outW,
  comp,
  brush,
  zoom = 1,
  pan = { x: 0, y: 0 },
  layer,
  blocked,
  people,
  onPerson,
  onChange,
  onCommit,
  onStroke,
}: {
  map: Mapper;
  srcW: number;
  srcH: number;
  outW: number;
  comp: MaskComp | null;
  brush: BrushOpts;
  zoom?: number;
  pan?: { x: number; y: number };
  layer?: HTMLElement | null;
  blocked?: (since: number) => boolean;
  people?: PersonBox[] | null;
  onPerson?: (i: number) => void;
  onChange: (c: MaskComp) => void;
  onCommit: (label: string, c: MaskComp) => void;
  onStroke: (s: MaskStroke) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [, remeasure] = useState(0);
  useLayoutEffect(() => remeasure((n) => n + 1), [zoom, pan.x, pan.y, layer, srcW, srcH]);
  const [hover, setHover] = useState<{ x: number; y: number } | null>(null);
  const [live, setLive] = useState<[number, number][] | null>(null);
  const drag = useRef<Drag | null>(null);
  const last = useRef<MaskComp | null>(null);
  const long = Math.max(srcW, srcH);
  const el = ref.current;
  const bb = el?.getBoundingClientRect();
  const lb = layer?.getBoundingClientRect();
  const ox = bb && lb ? bb.left - lb.left : 0;
  const oy = bb && lb ? bb.top - lb.top : 0;
  const bw = bb?.width ?? 1;
  const bh = bb?.height ?? 1;
  /** screen px per source px */
  const k = bw / outW;
  const touch = typeof window !== "undefined" && window.matchMedia?.("(pointer: coarse)").matches;
  const HIT = touch ? 26 : 14;

  /** source normalised → layer px */
  const L = (x: number, y: number): [number, number] => {
    const [u, v] = map.toOut(x, y);
    return [ox + u * bw, oy + v * bh];
  };
  const toSource = (e: { clientX: number; clientY: number }): [number, number] => {
    const b = ref.current!.getBoundingClientRect();
    return map.toSrc((e.clientX - b.left) / b.width, (e.clientY - b.top) / b.height);
  };
  const atLayer = (e: { clientX: number; clientY: number }): [number, number] => [e.clientX - (lb?.left ?? 0), e.clientY - (lb?.top ?? 0)];
  const dist = (a: [number, number], b: [number, number]) => Math.hypot(a[0] - b[0], a[1] - b[1]);

  // ---- geometry of the selected part (source px) ----
  const lin = comp?.kind === "linear" ? comp : null;
  const rad = comp?.kind === "radial" ? comp : null;
  const linGeo = (c: MaskComp) => {
    const A: [number, number] = [(c.x0 ?? 0.5) * srcW, (c.y0 ?? 0.3) * srcH];
    const B: [number, number] = [(c.x1 ?? 0.5) * srcW, (c.y1 ?? 0.7) * srcH];
    const dx = B[0] - A[0];
    const dy = B[1] - A[1];
    const len = Math.max(1e-6, Math.hypot(dx, dy));
    const n: [number, number] = [-dy / len, dx / len];
    const M: [number, number] = [(A[0] + B[0]) / 2, (A[1] + B[1]) / 2];
    return { A, B, M, n };
  };
  const radGeo = (c: MaskComp) => {
    const C: [number, number] = [(c.cx ?? 0.5) * srcW, (c.cy ?? 0.5) * srcH];
    const rx = (c.rx ?? 0.2) * long;
    const ry = (c.ry ?? 0.15) * long;
    const a = ((c.angle ?? 0) * Math.PI) / 180;
    const at = (t: number, s = 1): [number, number] => [
      C[0] + s * (rx * Math.cos(t) * Math.cos(a) - ry * Math.sin(t) * Math.sin(a)),
      C[1] + s * (rx * Math.cos(t) * Math.sin(a) + ry * Math.sin(t) * Math.cos(a)),
    ];
    return { C, rx, ry, a, at };
  };
  const Ls = (p: [number, number]) => L(p[0] / srcW, p[1] / srcH);

  const begin = (e: React.PointerEvent) => {
    if (e.button !== 0 || !lb) return;
    const t = performance.now();
    const p = atLayer(e);
    const s = toSource(e);
    if (people) {
      // smallest box under the finger
      let best = -1;
      let area = Infinity;
      people.forEach((q, i) => {
        const [x0, y0, x1, y1] = q.box;
        if (s[0] >= x0 && s[0] <= x1 && s[1] >= y0 && s[1] <= y1 && (x1 - x0) * (y1 - y0) < area) {
          best = i;
          area = (x1 - x0) * (y1 - y0);
        }
      });
      if (best >= 0) onPerson?.(best);
      return;
    }
    if (!comp) return;
    ref.current!.setPointerCapture(e.pointerId);
    if (comp.kind === "brush") {
      drag.current = { kind: "paint", id: e.pointerId, t, pts: [s], cx: e.clientX, cy: e.clientY, painting: e.pointerType === "mouse" };
      if (e.pointerType === "mouse") setLive([s]);
      return;
    }
    if (lin) {
      const g = linGeo(lin);
      const kind = dist(p, Ls(g.A)) < HIT ? "a" : dist(p, Ls(g.B)) < HIT ? "b" : dist(p, Ls(g.M)) < HIT ? "move" : "new";
      drag.current = { kind, id: e.pointerId, t, orig: lin, start: s, moved: false };
      return;
    }
    if (rad) {
      const g = radGeo(rad);
      const kind = dist(p, Ls(g.C)) < HIT ? "c" : dist(p, Ls(g.at(0))) < HIT ? "rx" : dist(p, Ls(g.at(Math.PI / 2))) < HIT ? "ry" : "rnew";
      drag.current = { kind, id: e.pointerId, t, orig: rad, start: s, moved: false };
    }
  };

  const move = (e: React.PointerEvent) => {
    if (e.pointerType === "mouse") setHover({ x: e.clientX, y: e.clientY });
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    if (blocked?.(d.t)) return cancel();
    const s = toSource(e);
    if (d.kind === "paint") {
      if (!d.painting && Math.hypot(e.clientX - d.cx, e.clientY - d.cy) > 6) d.painting = true;
      if (!d.painting) return;
      d.pts.push(s);
      setLive([...d.pts]);
      return;
    }
    d.moved = true;
    const o = d.orig;
    const cl = (v: number) => Math.min(1.5, Math.max(-0.5, v));
    let n: MaskComp = o;
    if (d.kind === "a") n = { ...o, x0: cl(s[0]), y0: cl(s[1]) };
    else if (d.kind === "b") n = { ...o, x1: cl(s[0]), y1: cl(s[1]) };
    else if (d.kind === "move" || d.kind === "c") {
      const dx = s[0] - d.start[0];
      const dy = s[1] - d.start[1];
      n =
        d.kind === "move"
          ? { ...o, x0: (o.x0 ?? 0) + dx, y0: (o.y0 ?? 0) + dy, x1: (o.x1 ?? 0) + dx, y1: (o.y1 ?? 0) + dy }
          : { ...o, cx: cl((o.cx ?? 0.5) + dx), cy: cl((o.cy ?? 0.5) + dy) };
    } else if (d.kind === "new") n = { ...o, x0: cl(d.start[0]), y0: cl(d.start[1]), x1: cl(s[0]), y1: cl(s[1]) };
    else {
      const C = d.kind === "rnew" ? d.start : [o.cx ?? 0.5, o.cy ?? 0.5];
      const px = (s[0] - C[0]) * srcW;
      const py = (s[1] - C[1]) * srcH;
      if (d.kind === "rx") n = { ...o, rx: Math.max(0.005, Math.hypot(px, py) / long), angle: (Math.atan2(py, px) * 180) / Math.PI };
      else if (d.kind === "ry") n = { ...o, ry: Math.max(0.005, Math.hypot(px, py) / long) };
      else n = { ...o, cx: C[0], cy: C[1], rx: Math.max(0.005, Math.abs(px) / long), ry: Math.max(0.005, Math.abs(py) / long), angle: 0 };
    }
    last.current = n;
    onChange(n);
  };

  const cancel = () => {
    const d = drag.current;
    drag.current = null;
    setLive(null);
    if (d && d.kind !== "paint" && d.moved) onChange(d.orig);
  };

  const end = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    drag.current = null;
    if (e.pointerType !== "mouse") setHover(null);
    if (blocked?.(d.t)) {
      setLive(null);
      if (d.kind !== "paint" && d.moved) onChange(d.orig);
      return;
    }
    if (d.kind === "paint") {
      setLive(null);
      // a tap paints one dab
      onStroke({ pts: d.pts, r: brush.r, feather: brush.feather, flow: brush.flow, ...(brush.erase ? { erase: true } : {}) });
      return;
    }
    if (d.moved && last.current) onCommit(d.kind === "new" || d.kind === "rnew" ? "Verlauf gezogen" : "Verlauf verschoben", last.current);
  };

  const brushPx = brush.r * long * k;
  const stroke = (pts: [number, number][], props: React.SVGProps<SVGPolylineElement>) => (
    <polyline points={pts.map((p) => p.join(",")).join(" ")} fill="none" strokeLinecap="round" strokeLinejoin="round" {...props} />
  );
  const shadowed = (pts: [number, number][], dash?: string, w = 1.4) => (
    <>
      {stroke(pts, { stroke: "black", strokeOpacity: 0.45, strokeWidth: w + 2 })}
      {stroke(pts, { stroke: "white", strokeWidth: w, strokeDasharray: dash })}
    </>
  );
  const handle = (p: [number, number], filled = false) => (
    <>
      <circle cx={p[0]} cy={p[1]} r={touch ? 9 : 6} fill={filled ? "white" : "rgba(0,0,0,0.35)"} stroke="black" strokeOpacity={0.5} strokeWidth={3} />
      <circle cx={p[0]} cy={p[1]} r={touch ? 9 : 6} fill={filled ? "white" : "rgba(0,0,0,0.35)"} stroke="white" strokeWidth={1.5} />
    </>
  );

  let drawing: React.ReactNode = null;
  if (people) {
    drawing = people.map((q, i) => {
      const [x0, y0, x1, y1] = q.box;
      const pts = [L(x0, y0), L(x1, y0), L(x1, y1), L(x0, y1), L(x0, y0)];
      // small badge for small people, so a crowd stays readable
      const bwPx = Math.abs(pts[1][0] - pts[0][0]);
      const r = bwPx < 40 ? 7.5 : 11;
      const cx = (pts[0][0] + pts[1][0]) / 2;
      const cy = Math.min(pts[0][1], pts[1][1]) - r - 2;
      return (
        <g key={i}>
          {shadowed(pts, q.selected ? undefined : "5 4", q.selected ? 2 : 1.2)}
          <circle cx={cx} cy={cy} r={r} fill={q.selected ? "white" : "rgba(0,0,0,0.6)"} stroke="white" strokeWidth={1.2} />
          <text x={cx} y={cy + r * 0.36} textAnchor="middle" fontSize={r * 1.0} fontWeight={700} fill={q.selected ? "black" : "white"}>
            {i + 1}
          </text>
        </g>
      );
    });
  } else if (lin) {
    const g = linGeo(lin);
    const ext = long * 2;
    const line = (P: [number, number]) => [Ls([P[0] - g.n[0] * ext, P[1] - g.n[1] * ext]), Ls([P[0] + g.n[0] * ext, P[1] + g.n[1] * ext])];
    drawing = (
      <>
        {shadowed(line(g.A), undefined, 1.4)}
        {shadowed(line(g.M), "6 5", 1)}
        {shadowed(line(g.B), undefined, 1.4)}
        {handle(Ls(g.A), true)}
        {handle(Ls(g.M))}
        {handle(Ls(g.B))}
      </>
    );
  } else if (rad) {
    const g = radGeo(rad);
    const ring = (s: number) => Array.from({ length: 73 }, (_, i) => Ls(g.at((i / 72) * Math.PI * 2, s)));
    const inner = 1 - Math.min(1, Math.max(0, rad.feather ?? 0.5));
    drawing = (
      <>
        {shadowed(ring(1), undefined, 1.4)}
        {inner > 0.02 && inner < 0.98 && shadowed(ring(inner), "5 4", 1)}
        {handle(Ls(g.C), true)}
        {handle(Ls(g.at(0)))}
        {handle(Ls(g.at(Math.PI / 2)))}
      </>
    );
  }

  return (
    <div
      ref={ref}
      className={`absolute inset-0 touch-none ${comp?.kind === "brush" && !people ? "cursor-none" : "cursor-crosshair"}`}
      onPointerDown={begin}
      onPointerMove={move}
      onPointerUp={end}
      onPointerCancel={cancel}
      onPointerLeave={(e) => e.pointerType === "mouse" && setHover(null)}
    >
      {el &&
        bb &&
        layer &&
        createPortal(
          <svg className="pointer-events-none absolute inset-0 z-10 h-full w-full overflow-visible">
            {drawing}
            {live && live.length > 0 && (
              <polyline
                points={live.map((p) => L(p[0], p[1]).join(",")).join(" ")}
                fill="none"
                stroke={brush.erase ? "rgba(0,0,0,0.45)" : "rgba(242,46,31,0.45)"}
                strokeWidth={Math.max(2, brushPx * 2)}
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            )}
            {comp?.kind === "brush" && !people && hover && lb && (
              <g>
                <circle cx={hover.x - lb.left} cy={hover.y - lb.top} r={brushPx} fill="none" stroke="black" strokeOpacity={0.4} strokeWidth={3} />
                <circle cx={hover.x - lb.left} cy={hover.y - lb.top} r={brushPx} fill="none" stroke="white" strokeWidth={1.3} />
                {brush.feather > 0.02 && (
                  <circle cx={hover.x - lb.left} cy={hover.y - lb.top} r={brushPx * (1 - brush.feather)} fill="none" stroke="white" strokeOpacity={0.6} strokeWidth={1} strokeDasharray="3 3" />
                )}
                {brush.erase && <text x={hover.x - lb.left} y={hover.y - lb.top + 4} textAnchor="middle" fontSize={13} fill="white">−</text>}
              </g>
            )}
          </svg>,
          layer,
        )}
    </div>
  );
}
