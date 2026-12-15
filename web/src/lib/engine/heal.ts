/**
 * Spot removal (Lightroom's "Bereichsreparatur") on the linear source pixels, on the CPU.
 *  clone: copies a patch from the source position, soft edge.
 *  remove: fills the spot smoothly from the ring around it (inverse-distance interpolation, like a
 *         membrane) and adds only the fine texture of an automatically chosen source patch. The
 *         blemish itself never shows through, which makes it the best choice for pimples.
 *  heal:  like clone, but the patch is shifted in colour/brightness so its edge matches the
 *         surroundings of the spot (difference measured in 16 sectors around the ring and blended
 *         towards the centre). Works well for pimples, dust spots and sensor dirt.
 * Spots are stored normalised, so the preview and the full-size export use the same data.
 */
import type { Patch } from "../ai";
import type { Spot } from "./recipe";

const SECTORS = 16;
const RING = 48;
const RING_R = [1.06, 1.14, 1.24];

function sample(d: Float32Array, w: number, h: number, x: number, y: number, out: number[]) {
  x = Math.min(w - 1.001, Math.max(0, x));
  y = Math.min(h - 1.001, Math.max(0, y));
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const fx = x - x0;
  const fy = y - y0;
  const i00 = (y0 * w + x0) * 3;
  const i10 = i00 + 3;
  const i01 = i00 + w * 3;
  const i11 = i01 + 3;
  for (let c = 0; c < 3; c++) {
    const a = d[i00 + c] * (1 - fx) + d[i10 + c] * fx;
    const b = d[i01 + c] * (1 - fx) + d[i11 + c] * fx;
    out[c] = a * (1 - fy) + b * fy;
  }
}

/** Composites an AI patch (linear RGBA, scaled to its rect) over the data. */
function applyPatch(data: Float32Array, w: number, h: number, s: Spot, p: Patch) {
  const [rx0, ry0, rx1, ry1] = s.rect!;
  const X0 = rx0 * w;
  const Y0 = ry0 * h;
  const sx = p.w / ((rx1 - rx0) * w);
  const sy = p.h / ((ry1 - ry0) * h);
  const x0 = Math.max(0, Math.floor(X0));
  const y0 = Math.max(0, Math.floor(Y0));
  const x1 = Math.min(w - 1, Math.ceil(rx1 * w));
  const y1 = Math.min(h - 1, Math.ceil(ry1 * h));
  for (let y = y0; y <= y1; y++) {
    const v = Math.min(p.h - 1.001, Math.max(0, (y + 0.5 - Y0) * sy - 0.5));
    const vy = Math.floor(v);
    const fy = v - vy;
    for (let x = x0; x <= x1; x++) {
      const u = Math.min(p.w - 1.001, Math.max(0, (x + 0.5 - X0) * sx - 0.5));
      const ux = Math.floor(u);
      const fx = u - ux;
      const i00 = (vy * p.w + ux) * 4;
      const i10 = i00 + 4;
      const i01 = i00 + p.w * 4;
      const i11 = i01 + 4;
      const k00 = (1 - fx) * (1 - fy);
      const k10 = fx * (1 - fy);
      const k01 = (1 - fx) * fy;
      const k11 = fx * fy;
      // alpha-weighted, so the undefined colour of transparent patch pixels never bleeds into the edge
      const a00 = p.px[i00 + 3] * k00;
      const a10 = p.px[i10 + 3] * k10;
      const a01 = p.px[i01 + 3] * k01;
      const a11 = p.px[i11 + 3] * k11;
      const sum = a00 + a10 + a01 + a11;
      const a = sum * s.opacity;
      if (a <= 0) continue;
      const i = (y * w + x) * 3;
      for (let c = 0; c < 3; c++) {
        const v2 = (p.px[i00 + c] * a00 + p.px[i10 + c] * a10 + p.px[i01 + c] * a01 + p.px[i11 + c] * a11) / sum;
        data[i + c] = data[i + c] * (1 - a) + v2 * a;
      }
    }
  }
}

/** Applies all spots in order; modifies `data` in place. AI spots need their patches (see lib/ai.ts). */
export function applySpots(data: Float32Array, w: number, h: number, spots: Spot[], patches?: Map<string, Patch>) {
  const long = Math.max(w, h);
  const tmp = [0, 0, 0];
  const tmp2 = [0, 0, 0];
  for (const s of spots) {
    if (s.mode === "ai") {
      const p = s.patch && s.rect ? patches?.get(s.patch) : undefined;
      if (p) applyPatch(data, w, h, s, p);
      continue;
    }
    const cx = s.x * w;
    const cy = s.y * h;
    const R = Math.max(1, s.r * long);
    // remove: whole-pixel offset, so the copied texture is not softened by interpolation
    const ox = s.mode === "remove" ? Math.round((s.sx - s.x) * w) : (s.sx - s.x) * w;
    const oy = s.mode === "remove" ? Math.round((s.sy - s.y) * h) : (s.sy - s.y) * h;
    const inner = R * (1 - Math.min(0.95, Math.max(0, s.feather)));
    const x0 = Math.max(0, Math.floor(cx - R - 1));
    const x1 = Math.min(w - 1, Math.ceil(cx + R + 1));
    const y0 = Math.max(0, Math.floor(cy - R - 1));
    const y1 = Math.min(h - 1, Math.ceil(cy + R + 1));
    if (x1 < x0 || y1 < y0) continue;

    // Snapshot of the source area (source and target may overlap).
    const margin = s.mode === "remove" ? Math.ceil(R * 0.3) + 2 : 1;
    const sx0 = Math.max(0, Math.floor(x0 + ox - margin));
    const sy0 = Math.max(0, Math.floor(y0 + oy - margin));
    const sx1 = Math.min(w - 1, Math.ceil(x1 + ox + margin));
    const sy1 = Math.min(h - 1, Math.ceil(y1 + oy + margin));
    const sw = sx1 - sx0 + 1;
    const sh = sy1 - sy0 + 1;
    if (sw < 2 || sh < 2) continue;
    const snap = new Float32Array(sw * sh * 3);
    for (let y = 0; y < sh; y++) snap.set(data.subarray(((sy0 + y) * w + sx0) * 3, ((sy0 + y) * w + sx0 + sw) * 3), y * sw * 3);
    const srcAt = (x: number, y: number, out: number[]) => sample(snap, sw, sh, x + ox - sx0, y + oy - sy0, out);

    // Colour difference target − source along the ring just outside the spot.
    const diff: number[][] = [];
    const mean = [0, 0, 0];
    if (s.mode === "heal") {
      for (let k = 0; k < SECTORS; k++) {
        const acc = [0, 0, 0];
        let n = 0;
        for (let j = 0; j < 4; j++) {
          const a = ((k + j / 4) / SECTORS) * Math.PI * 2;
          for (const rr of [1.02, 1.12]) {
            const px = cx + Math.cos(a) * R * rr;
            const py = cy + Math.sin(a) * R * rr;
            sample(data, w, h, px, py, tmp);
            srcAt(px, py, tmp2);
            for (let c = 0; c < 3; c++) acc[c] += tmp[c] - tmp2[c];
            n++;
          }
        }
        diff.push(acc.map((v) => v / n));
        for (let c = 0; c < 3; c++) mean[c] += acc[c] / n / SECTORS;
      }
    }

    // remove: ring values around the target and around the source (same relative positions)
    const ringPos: number[] = [];
    const ringT: number[] = [];
    const ringS: number[] = [];
    if (s.mode === "remove") {
      for (let k = 0; k < RING; k++) {
        const a = (k / RING) * Math.PI * 2;
        const t = [0, 0, 0];
        const u = [0, 0, 0];
        for (const rr of RING_R) {
          const px = cx + Math.cos(a) * R * rr;
          const py = cy + Math.sin(a) * R * rr;
          sample(data, w, h, px, py, tmp);
          srcAt(px, py, tmp2);
          for (let c = 0; c < 3; c++) {
            t[c] += tmp[c] / RING_R.length;
            u[c] += tmp2[c] / RING_R.length;
          }
        }
        ringPos.push(Math.cos(a) * R * 1.12, Math.sin(a) * R * 1.12);
        ringT.push(...t);
        ringS.push(...u);
      }
    }
    const eps = (0.05 * R) ** 2;
    const memT = [0, 0, 0];
    const memS = [0, 0, 0];

    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const dx = x + 0.5 - cx;
        const dy = y + 0.5 - cy;
        const dist = Math.hypot(dx, dy);
        if (dist >= R) continue;
        let m = dist <= inner ? 1 : 1 - (dist - inner) / (R - inner);
        m = m * m * (3 - 2 * m) * s.opacity;
        if (s.mode === "remove") srcAt(x, y, tmp);
        else srcAt(x + 0.5, y + 0.5, tmp);
        if (s.mode === "remove") {
          let ws = 0;
          memT.fill(0);
          memS.fill(0);
          for (let k = 0; k < RING; k++) {
            const ex = dx - ringPos[k * 2];
            const ey = dy - ringPos[k * 2 + 1];
            const wk = 1 / (ex * ex + ey * ey + eps);
            ws += wk;
            for (let c = 0; c < 3; c++) {
              memT[c] += ringT[k * 3 + c] * wk;
              memS[c] += ringS[k * 3 + c] * wk;
            }
          }
          for (let c = 0; c < 3; c++) {
            const base = memT[c] / ws;
            const lim = Math.max(0.004, base * 0.5);
            const detail = Math.min(lim, Math.max(-lim, tmp[c] - memS[c] / ws));
            tmp[c] = base + detail;
          }
        } else if (s.mode === "heal") {
          const a = (Math.atan2(dy, dx) / (Math.PI * 2) + 1) % 1;
          const f = a * SECTORS;
          const k0 = Math.floor(f) % SECTORS;
          const k1 = (k0 + 1) % SECTORS;
          const t = f - Math.floor(f);
          const edge = Math.min(1, dist / R);
          for (let c = 0; c < 3; c++) {
            const ring = diff[k0][c] * (1 - t) + diff[k1][c] * t;
            tmp[c] += mean[c] * (1 - edge) + ring * edge;
          }
        }
        const i = (y * w + x) * 3;
        for (let c = 0; c < 3; c++) data[i + c] = data[i + c] * (1 - m) + Math.max(0, tmp[c]) * m;
      }
    }
  }
}

/** Picks a source position near (x, y) whose surroundings look most like the spot's surroundings. */
export function autoSource(data: Float32Array, w: number, h: number, x: number, y: number, r: number): { sx: number; sy: number } {
  const long = Math.max(w, h);
  const R = Math.max(1, r * long);
  const cx = x * w;
  const cy = y * h;
  const ring: [number, number][] = [];
  for (let k = 0; k < 32; k++) {
    const a = (k / 32) * Math.PI * 2;
    ring.push([Math.cos(a) * R * 1.1, Math.sin(a) * R * 1.1]);
    ring.push([Math.cos(a) * R * 0.5, Math.sin(a) * R * 0.5]);
  }
  const ref = ring.map(([dx, dy]) => {
    const o = [0, 0, 0];
    sample(data, w, h, cx + dx, cy + dy, o);
    return o;
  });
  let best = { sx: x + (2.4 * R) / w, sy: y, score: Infinity };
  const o = [0, 0, 0];
  for (const dist of [2.2, 3, 4]) {
    for (let k = 0; k < 16; k++) {
      const a = (k / 16) * Math.PI * 2;
      const px = cx + Math.cos(a) * R * dist;
      const py = cy + Math.sin(a) * R * dist;
      if (px - R < 0 || py - R < 0 || px + R > w || py + R > h) continue;
      let score = 0;
      ring.forEach(([dx, dy], i) => {
        sample(data, w, h, px + dx, py + dy, o);
        const wgt = i % 2 ? 0.5 : 1; // inner points matter less (the spot itself is there)
        for (let c = 0; c < 3; c++) {
          const d = Math.sqrt(Math.max(0, o[c])) - Math.sqrt(Math.max(0, ref[i][c]));
          score += d * d * wgt;
        }
      });
      score *= 1 + (dist - 2.2) * 0.08; // prefer closer patches
      if (score < best.score) best = { sx: px / w, sy: py / h, score };
    }
  }
  return { sx: best.sx, sy: best.sy };
}
