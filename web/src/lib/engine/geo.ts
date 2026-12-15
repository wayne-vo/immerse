/**
 * Geometry: quarter turns, mirror, straighten and crop.
 *
 * Coordinates:
 *  - source: the decoded image (already upright from the camera orientation), normalised 0…1
 *  - frame: the source turned by `rot` quarter turns and mirrored, in pixels (FW × FH)
 *  - output: the visible picture (crop of the straightened frame), normalised 0…1
 *
 * The whole chain is affine, so it is handed to the shader as one 2×3 matrix (output → source).
 */
import type { Geo } from "./recipe";

export type Rect = { x: number; y: number; w: number; h: number };
export type Affine = [number, number, number, number, number, number]; // x' = a*x + b*y + c ; y' = d*x + e*y + f

export function frameSize(W: number, H: number, rot: number) {
  return ((rot % 4) + 4) % 2 ? { FW: H, FH: W } : { FW: W, FH: H };
}

/** Zoom needed so a straightened picture still fills its frame (no empty corners). */
export function coverScale(W: number, H: number, deg: number) {
  const a = Math.abs((deg * Math.PI) / 180);
  const c = Math.cos(a);
  const s = Math.sin(a);
  return Math.max((W * c + H * s) / W, (W * s + H * c) / H);
}

/** The largest centred rect of the frame's aspect that stays inside the straightened image. */
export function autoCrop(FW: number, FH: number, deg: number): Rect {
  const k = 1 / coverScale(FW, FH, deg);
  return { x: (1 - k) / 2, y: (1 - k) / 2, w: k, h: k };
}

export function effectiveCrop(geo: Geo, W: number, H: number): Rect {
  if (geo.crop) return geo.crop;
  const { FW, FH } = frameSize(W, H, geo.rot);
  return geo.angle ? autoCrop(FW, FH, geo.angle) : { x: 0, y: 0, w: 1, h: 1 };
}

/** Frame pixel (after straighten) → source normalised. */
function frameToSource(qx: number, qy: number, geo: Geo, W: number, H: number): [number, number] {
  const { FW, FH } = frameSize(W, H, geo.rot);
  // undo straighten (rotation about the frame centre)
  const t = (-geo.angle * Math.PI) / 180;
  const cx = FW / 2;
  const cy = FH / 2;
  const dx = qx - cx;
  const dy = qy - cy;
  let fx = cx + dx * Math.cos(t) - dy * Math.sin(t);
  const fy = cy + dx * Math.sin(t) + dy * Math.cos(t);
  // undo mirror
  if (geo.flip) fx = FW - fx;
  // undo quarter turns (clockwise)
  const k = ((geo.rot % 4) + 4) % 4;
  let x: number;
  let y: number;
  if (k === 0) [x, y] = [fx, fy];
  else if (k === 1) [x, y] = [fy, H - fx];
  else if (k === 2) [x, y] = [W - fx, H - fy];
  else [x, y] = [W - fy, fx];
  return [x / W, y / H];
}

/** Output normalised → source normalised, as an affine matrix. withCrop=false maps the whole frame. */
export function outputToSource(geo: Geo, W: number, H: number, withCrop = true): Affine {
  const { FW, FH } = frameSize(W, H, geo.rot);
  const c = withCrop ? effectiveCrop(geo, W, H) : { x: 0, y: 0, w: 1, h: 1 };
  const map = (u: number, v: number) => frameToSource((c.x + u * c.w) * FW, (c.y + v * c.h) * FH, geo, W, H);
  const [x0, y0] = map(0, 0);
  const [x1, y1] = map(1, 0);
  const [x2, y2] = map(0, 1);
  return [x1 - x0, x2 - x0, x0, y1 - y0, y2 - y0, y0];
}

export function apply(m: Affine, x: number, y: number): [number, number] {
  return [m[0] * x + m[1] * y + m[2], m[3] * x + m[4] * y + m[5]];
}

export function invert(m: Affine): Affine {
  const [a, b, c, d, e, f] = m;
  const det = a * e - b * d;
  const ia = e / det;
  const ib = -b / det;
  const id = -d / det;
  const ie = a / det;
  return [ia, ib, -(ia * c + ib * f), id, ie, -(id * c + ie * f)];
}

/** Size of the output in pixels for a source of W × H pixels. */
export function outputSize(geo: Geo, W: number, H: number, withCrop = true) {
  const { FW, FH } = frameSize(W, H, geo.rot);
  const c = withCrop ? effectiveCrop(geo, W, H) : { x: 0, y: 0, w: 1, h: 1 };
  return { w: Math.max(1, Math.round(c.w * FW)), h: Math.max(1, Math.round(c.h * FH)) };
}

/** True if every corner of the crop (frame-normalised) shows picture, not the empty area of a straightened image. */
export function cropInside(geo: Geo, W: number, H: number, r: Rect) {
  const { FW, FH } = frameSize(W, H, geo.rot);
  const eps = 1e-4;
  for (const [u, v] of [
    [r.x, r.y],
    [r.x + r.w, r.y],
    [r.x, r.y + r.h],
    [r.x + r.w, r.y + r.h],
  ]) {
    const [sx, sy] = frameToSource(u * FW, v * FH, geo, W, H);
    if (sx < -eps || sy < -eps || sx > 1 + eps || sy > 1 + eps) return false;
  }
  return r.x >= -eps && r.y >= -eps && r.x + r.w <= 1 + eps && r.y + r.h <= 1 + eps;
}
