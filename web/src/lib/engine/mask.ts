/**
 * Masks for local adjustments, rasterised on the CPU into one 8-bit layer per mask at a fixed resolution
 * (MASK_EDGE on the long side, whatever the source size), so preview and export use the same pixels.
 * Layers live in source space (like spots): crop and rotation do not move them, the renderer samples
 * them in pass 1 (tone/colour) and pass 2 (sharpening, noise) at the source position.
 *
 * A mask is a list of parts (linear and radial gradients, brush strokes, AI selections), each combined
 * with the ones before it: add (union), sub (subtract), int (intersect), optionally inverted.
 */
import { MAX_MASKS, type Full, type Mask, type MaskComp, type MaskStroke } from "./recipe";

export const MASK_EDGE = 2048;

export function maskSize(w: number, h: number) {
  const s = MASK_EDGE / Math.max(w, h);
  return { mw: Math.max(1, Math.round(w * s)), mh: Math.max(1, Math.round(h * s)) };
}

/** Masks the renderer draws, in layer order. */
export const activeMasks = (r: Full): Mask[] => r.masks.filter((m) => !m.hidden && m.comps.length > 0).slice(0, MAX_MASKS);

const smooth = (t: number) => (t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t));

function linear(c: MaskComp, mw: number, mh: number, out: Float32Array) {
  const ax = (c.x0 ?? 0.5) * mw;
  const ay = (c.y0 ?? 0.3) * mh;
  const dx = (c.x1 ?? 0.5) * mw - ax;
  const dy = (c.y1 ?? 0.7) * mh - ay;
  const L2 = Math.max(1e-6, dx * dx + dy * dy);
  const kx = dx / L2;
  const ky = dy / L2;
  for (let y = 0; y < mh; y++) {
    let t = (0.5 - ax) * kx + (y + 0.5 - ay) * ky;
    const o = y * mw;
    for (let x = 0; x < mw; x++, t += kx) out[o + x] = 1 - smooth(t);
  }
}

function radial(c: MaskComp, mw: number, mh: number, out: Float32Array) {
  const long = Math.max(mw, mh);
  const cx = (c.cx ?? 0.5) * mw;
  const cy = (c.cy ?? 0.5) * mh;
  const rx = Math.max(0.5, (c.rx ?? 0.2) * long);
  const ry = Math.max(0.5, (c.ry ?? 0.15) * long);
  const a = ((c.angle ?? 0) * Math.PI) / 180;
  const ca = Math.cos(a);
  const sa = Math.sin(a);
  const inner = 1 - Math.min(1, Math.max(0, c.feather ?? 0.5));
  const span = Math.max(1e-4, 1 - inner);
  // only the ellipse's bounding box can be non-zero
  const R = Math.max(rx, ry);
  const x0 = Math.max(0, Math.floor(cx - R));
  const x1 = Math.min(mw - 1, Math.ceil(cx + R));
  const y0 = Math.max(0, Math.floor(cy - R));
  const y1 = Math.min(mh - 1, Math.ceil(cy + R));
  out.fill(0);
  for (let y = y0; y <= y1; y++) {
    const py = y + 0.5 - cy;
    for (let x = x0; x <= x1; x++) {
      const px = x + 0.5 - cx;
      const u = (px * ca + py * sa) / rx;
      const v = (-px * sa + py * ca) / ry;
      const d = Math.sqrt(u * u + v * v);
      if (d < 1) out[y * mw + x] = 1 - smooth((d - inner) / span);
    }
  }
}

/** Soft round dabs along each stroke; painting over the same place builds up with the flow. */
export function paintStrokes(strokes: MaskStroke[], mw: number, mh: number, out: Float32Array) {
  const long = Math.max(mw, mh);
  for (const s of strokes) {
    const R = Math.max(0.75, s.r * long);
    const inner = R * (1 - Math.min(1, Math.max(0, s.feather)));
    const flow = Math.min(1, Math.max(0.01, s.flow));
    const step = Math.max(0.5, R * 0.18);
    // dabs along the polyline, evenly spaced
    const dabs: [number, number][] = [];
    let prev: [number, number] | null = null;
    let carry = 0;
    for (const [nx, ny] of s.pts) {
      const p: [number, number] = [nx * mw, ny * mh];
      if (!prev) {
        dabs.push(p);
        prev = p;
        continue;
      }
      const d = Math.hypot(p[0] - prev[0], p[1] - prev[1]);
      let t = step - carry;
      while (t <= d) {
        dabs.push([prev[0] + ((p[0] - prev[0]) * t) / d, prev[1] + ((p[1] - prev[1]) * t) / d]);
        t += step;
      }
      carry = d - (t - step);
      prev = p;
    }
    // one coverage buffer per stroke, so overlapping dabs of the same stroke do not stack up
    const x0 = Math.max(0, Math.floor(Math.min(...dabs.map((d) => d[0])) - R));
    const x1 = Math.min(mw - 1, Math.ceil(Math.max(...dabs.map((d) => d[0])) + R));
    const y0 = Math.max(0, Math.floor(Math.min(...dabs.map((d) => d[1])) - R));
    const y1 = Math.min(mh - 1, Math.ceil(Math.max(...dabs.map((d) => d[1])) + R));
    if (x1 < x0 || y1 < y0) continue;
    const bw = x1 - x0 + 1;
    const cov = new Float32Array(bw * (y1 - y0 + 1));
    for (const [dx, dy] of dabs) {
      const ax = Math.max(x0, Math.floor(dx - R));
      const bx = Math.min(x1, Math.ceil(dx + R));
      const ay = Math.max(y0, Math.floor(dy - R));
      const by = Math.min(y1, Math.ceil(dy + R));
      for (let y = ay; y <= by; y++) {
        const py = y + 0.5 - dy;
        for (let x = ax; x <= bx; x++) {
          const px = x + 0.5 - dx;
          const d = Math.sqrt(px * px + py * py);
          if (d >= R) continue;
          const v = d <= inner ? 1 : 1 - smooth((d - inner) / (R - inner));
          const i = (y - y0) * bw + x - x0;
          if (v > cov[i]) cov[i] = v;
        }
      }
    }
    for (let y = y0; y <= y1; y++)
      for (let x = x0; x <= x1; x++) {
        const v = cov[(y - y0) * bw + x - x0] * flow;
        if (v <= 0) continue;
        const i = y * mw + x;
        out[i] = s.erase ? out[i] * (1 - v) : out[i] + (1 - out[i]) * v;
      }
  }
}

/** Decoded AI selections (by mask id), already scaled to the mask size. */
export type MaskRasters = Map<string, Float32Array>;

// brush parts are the slow ones: keep the last few
const brushCache = new Map<string, Float32Array>();

function comp(c: MaskComp, mw: number, mh: number, rasters: MaskRasters): Float32Array {
  const n = mw * mh;
  let out: Float32Array;
  if (c.kind === "linear") linear(c, mw, mh, (out = new Float32Array(n)));
  else if (c.kind === "radial") radial(c, mw, mh, (out = new Float32Array(n)));
  else if (c.kind === "brush") {
    const key = `${mw}x${mh}|${JSON.stringify(c.strokes)}`;
    let b = brushCache.get(key);
    if (!b) {
      b = new Float32Array(n);
      paintStrokes(c.strokes ?? [], mw, mh, b);
      brushCache.set(key, b);
      while (brushCache.size > 4) brushCache.delete(brushCache.keys().next().value!);
    }
    out = new Float32Array(b);
  } else {
    const r = c.mask ? rasters.get(c.mask) : undefined;
    out = r && r.length === n ? new Float32Array(r) : new Float32Array(n);
  }
  if (c.invert) for (let i = 0; i < n; i++) out[i] = 1 - out[i];
  return out;
}

/** Coverage 0…1 of one mask (without its amount). */
export function maskCoverage(m: Mask, mw: number, mh: number, rasters: MaskRasters): Float32Array {
  const n = mw * mh;
  let acc: Float32Array | null = null;
  for (const c of m.comps) {
    const v = comp(c, mw, mh, rasters);
    if (!acc) {
      acc = c.op === "add" ? v : new Float32Array(n);
      continue;
    }
    if (c.op === "add") for (let i = 0; i < n; i++) acc[i] = Math.max(acc[i], v[i]);
    else if (c.op === "sub") for (let i = 0; i < n; i++) acc[i] *= 1 - v[i];
    else for (let i = 0; i < n; i++) acc[i] *= v[i];
  }
  return acc ?? new Float32Array(n);
}

/** 8-bit layer of a mask, with its amount applied. */
export function maskLayer(m: Mask, mw: number, mh: number, rasters: MaskRasters): Uint8Array {
  const cov = maskCoverage(m, mw, mh, rasters);
  const k = (255 * Math.min(100, Math.max(0, m.amount))) / 100;
  const out = new Uint8Array(cov.length);
  for (let i = 0; i < cov.length; i++) out[i] = Math.round(Math.min(1, Math.max(0, cov[i])) * k);
  return out;
}

/** Ids of the AI selections a recipe needs. */
export const maskIds = (r: Full) => [...new Set(r.masks.flatMap((m) => m.comps.map((c) => c.mask).filter((x): x is string => !!x)))];
