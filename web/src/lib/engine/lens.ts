/**
 * Lens corrections: distortion, lateral chromatic aberration (colour fringes) and vignetting of the lens,
 * from a Lensfun profile (server: lens.ts) and/or manual sliders.
 *
 * Coordinates: the corrected image has the size of the source. The geometry chain (crop, rotation)
 * works on the corrected image; the shader then maps a corrected position to the original pixels.
 * Spots stay in original pixel coordinates, so they stick to the content whatever the correction.
 *
 * Radius unit r: distance from the image centre / half the image diagonal (1 = corner).
 */
import { apply, invert, type Affine } from "./geo";
import type { Full } from "./recipe";

export interface LensProfile {
  name: string;
  /** f(r) = p0 + p1 r + p2 r² + p3 r³ + p4 r⁴: a corrected pixel at radius r is read at r·f(r) */
  dist: number[] | null;
  /** red / blue: radius factor on top of the distorted radius, p0 + p1 r + p2 r² */
  tcaR: number[] | null;
  tcaB: number[] | null;
  /** the lens darkens by 1 + k1 r² + k2 r⁴ + k3 r⁶ */
  vig: number[] | null;
}

/** Everything the shader needs (null parts = off). */
export interface LensParams {
  /** distortion polynomial and zoom factor (< 1 zooms in so no empty edges show) */
  dist: number[] | null;
  zoom: number;
  ca: { r: number[]; b: number[] } | null;
  /** vignetting: profile polynomial with its amount (exponent) and the manual amount (stops at the corner) */
  vig: { k: number[]; amt: number; manual: number } | null;
}

const ID = [1, 0, 0, 0, 0];

/** f(r) of the distortion polynomial */
export const poly = (p: number[], r: number) => p[0] + r * (p[1] + r * (p[2] + r * (p[3] + r * p[4])));

/** Shader parameters for a recipe; `before` keeps the geometry but leaves out vignetting and fringes. */
export function lensParams(l: Full["lens"], prof: LensProfile | null, W: number, H: number, before = false): LensParams | null {
  const p = l.profile ? prof : null;
  let dist: number[] | null = null;
  if ((p?.dist && l.dist) || l.mDist) {
    const d = p?.dist ? ID.map((x, i) => x + (p.dist![i] - x) * (l.dist / 100)) : [...ID];
    // manual: + removes barrel distortion (bulging), − removes pincushion
    const m = l.mDist / 100;
    d[2] -= m * 0.14;
    dist = d;
  }
  let ca: LensParams["ca"] = null;
  if (!before && ((p?.tcaR && l.ca) || l.caR || l.caB)) {
    const r = p?.tcaR && l.ca ? [...p.tcaR] : [1, 0, 0];
    const b = p?.tcaB && l.ca ? [...p.tcaB] : [1, 0, 0];
    r[0] += (l.caR / 100) * 0.003;
    b[0] += (l.caB / 100) * 0.003;
    ca = { r, b };
  }
  let vig: LensParams["vig"] = null;
  if (!before && ((p?.vig && l.vig) || l.mVig)) vig = { k: p?.vig && l.vig ? p.vig : [0, 0, 0], amt: l.vig / 100, manual: l.mVig / 100 };
  if (!dist && !ca && !vig) return null;
  return { dist, zoom: dist ? autoZoom(dist, W, H) : 1, ca, vig };
}

/** Largest zoom factor that keeps every corrected edge pixel inside the original (no empty edges). */
function autoZoom(d: number[], W: number, H: number) {
  const hd = Math.hypot(W, H) / 2;
  const inside = (x: number, y: number) => {
    const f = poly(d, Math.hypot(x, y) / hd);
    return Math.abs(x * f) <= W / 2 + 1e-6 && Math.abs(y * f) <= H / 2 + 1e-6;
  };
  let k = 4;
  const N = 48;
  for (let i = 0; i <= N; i++) {
    const t = i / N;
    for (const [x, y] of [
      [(t - 0.5) * W, H / 2],
      [W / 2, (t - 0.5) * H],
    ]) {
      // bisection: the largest s with the point s·(x, y) still mapping inside
      let lo = 0.2;
      let hi = Math.min(k, 4);
      if (inside(x * hi, y * hi)) continue;
      for (let j = 0; j < 30; j++) {
        const s = (lo + hi) / 2;
        if (inside(x * s, y * s)) lo = s;
        else hi = s;
      }
      k = Math.min(k, lo);
    }
  }
  return k;
}

/** Corrected (normalised) → original (normalised). */
export function toOriginal(lp: LensParams | null, W: number, H: number, x: number, y: number): [number, number] {
  if (!lp?.dist) return [x, y];
  const hd = Math.hypot(W, H) / 2;
  const qx = (x - 0.5) * W * lp.zoom;
  const qy = (y - 0.5) * H * lp.zoom;
  const f = poly(lp.dist, Math.hypot(qx, qy) / hd);
  return [0.5 + (qx * f) / W, 0.5 + (qy * f) / H];
}

/** Original (normalised) → corrected (normalised), by fixed-point iteration. */
export function toCorrected(lp: LensParams | null, W: number, H: number, x: number, y: number): [number, number] {
  if (!lp?.dist) return [x, y];
  const hd = Math.hypot(W, H) / 2;
  const dx = (x - 0.5) * W;
  const dy = (y - 0.5) * H;
  let qx = dx;
  let qy = dy;
  for (let i = 0; i < 12; i++) {
    const f = poly(lp.dist, Math.hypot(qx, qy) / hd) || 1;
    qx = dx / f;
    qy = dy / f;
  }
  return [0.5 + qx / lp.zoom / W, 0.5 + qy / lp.zoom / H];
}

/**
 * Output position ↔ original source position, for overlays (spots, AI selection).
 * `affine` is set when no distortion is involved, so overlays can use one SVG transform.
 */
export interface Mapper {
  affine: Affine | null;
  /** output normalised → source normalised */
  toSrc: (u: number, v: number) => [number, number];
  /** source normalised → output normalised */
  toOut: (x: number, y: number) => [number, number];
}

export function makeMapper(m: Affine, lp: LensParams | null, W: number, H: number): Mapper {
  const inv = invert(m);
  if (!lp?.dist) return { affine: m, toSrc: (u, v) => apply(m, u, v), toOut: (x, y) => apply(inv, x, y) };
  return {
    affine: null,
    toSrc: (u, v) => {
      const [x, y] = apply(m, u, v);
      return toOriginal(lp, W, H, x, y);
    },
    toOut: (x, y) => {
      const [cx, cy] = toCorrected(lp, W, H, x, y);
      return apply(inv, cx, cy);
    },
  };
}
