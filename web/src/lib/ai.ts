/**
 * AI retouching (IOPaint on the server): select with SAM, remove with LaMa.
 * The result of a removal is stored as a patch PNG (RGB = filled pixels in sRGB, alpha = soft mask) and
 * referenced by a spot with mode "ai"; heal.ts composites it in preview and export alike.
 */
import { api } from "./api";
import type { Spot } from "./engine/recipe";

export interface AiStatus {
  available: boolean;
  model?: string | null;
  segment?: boolean;
  reason?: string;
}

/** Decoded patch: linear RGB + alpha, 4 floats per pixel. */
export interface Patch {
  w: number;
  h: number;
  px: Float32Array;
}

const toSrgb = (v: number) => {
  v = Math.min(1, Math.max(0, v));
  return v <= 0.0031308 ? 12.92 * v : 1.055 * Math.pow(v, 1 / 2.4) - 0.055;
};
const LIN = new Float32Array(256).map((_, i) => {
  const v = i / 255;
  return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
});
const ENC = new Uint8Array(4096).map((_, i) => Math.round(toSrgb(i / 4095) * 255));
const enc = (v: number) => ENC[Math.min(4095, Math.max(0, Math.round(v * 4095)))];

/** Crop of linear RGB data as sRGB ImageData. */
function cropImage(data: Float32Array, w: number, x0: number, y0: number, cw: number, ch: number) {
  const img = new ImageData(cw, ch);
  for (let y = 0; y < ch; y++) {
    for (let x = 0; x < cw; x++) {
      const i = ((y0 + y) * w + x0 + x) * 3;
      const o = (y * cw + x) * 4;
      img.data[o] = enc(data[i]);
      img.data[o + 1] = enc(data[i + 1]);
      img.data[o + 2] = enc(data[i + 2]);
      img.data[o + 3] = 255;
    }
  }
  return img;
}

function canvasOf(img: ImageData) {
  const c = document.createElement("canvas");
  c.width = img.width;
  c.height = img.height;
  c.getContext("2d")!.putImageData(img, 0, 0);
  return c;
}

const toB64 = (c: HTMLCanvasElement, type = "image/png", q?: number) => c.toDataURL(type, q).split(",")[1];

async function pixelsOf(blob: Blob, w?: number, h?: number) {
  const bmp = await createImageBitmap(blob, { premultiplyAlpha: "none", colorSpaceConversion: "none" });
  const c = document.createElement("canvas");
  c.width = w ?? bmp.width;
  c.height = h ?? bmp.height;
  const g = c.getContext("2d", { willReadFrequently: true })!;
  g.drawImage(bmp, 0, 0, c.width, c.height);
  bmp.close();
  return g.getImageData(0, 0, c.width, c.height);
}

// ---- selection with SAM -------------------------------------------------------------------

const SEG_EDGE = 1024;
let segCache: { key: string; b64: string; w: number; h: number } | null = null;

/**
 * Selects the object under the clicks (normalised source coordinates, label 1 = add, 0 = exclude).
 * Returns a mask at full source size (1 = selected). The downscaled image is cached, so IOPaint keeps
 * its image embedding and further clicks on the same photo are fast.
 */
export async function segment(getData: () => Float32Array, w: number, h: number, key: string, clicks: [number, number, number][]): Promise<Uint8Array> {
  if (segCache?.key !== key) {
    const data = getData();
    const s = Math.min(1, SEG_EDGE / Math.max(w, h));
    const sw = Math.round(w * s);
    const sh = Math.round(h * s);
    const big = canvasOf(cropImage(data, w, 0, 0, w, h));
    const small = document.createElement("canvas");
    small.width = sw;
    small.height = sh;
    const g = small.getContext("2d")!;
    g.imageSmoothingQuality = "high";
    g.drawImage(big, 0, 0, sw, sh);
    segCache = { key, b64: toB64(small, "image/jpeg", 0.92), w: sw, h: sh };
  }
  const seg = segCache;
  const res = await fetch("/api/ai/segment", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ image: seg.b64, clicks: clicks.map(([x, y, l]) => [x * seg.w, y * seg.h, l]) }),
  });
  if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error ?? `Auswahl fehlgeschlagen (${res.status})`);
  const img = await pixelsOf(await res.blob(), w, h);
  const m = new Uint8Array(w * h);
  for (let i = 0; i < m.length; i++) m[i] = img.data[i * 4 + 3] > 40 ? 1 : 0;
  // the mask comes back blocky (coarse model output, square dilation): round its edges
  const r = Math.max(1, Math.round((Math.max(w, h) / SEG_EDGE) * 3));
  const soft = blur(m, w, h, r, false);
  for (let i = 0; i < m.length; i++) m[i] = soft[i] > 0.5 ? 1 : 0;
  return m;
}

// ---- removal with LaMa --------------------------------------------------------------------

/**
 * Fills the masked area (mask at source size, 1 = remove) and stores the result as a patch.
 * Returns the spot that references it.
 *
 * LaMa was trained on ~512 px images: a hole that is much thicker than ~100 px comes out smeared and streaky.
 * What matters is the thickness of the hole, not its length. So the scale for the model comes from the
 * thickness (twice the largest distance to the mask edge): thin objects such as poles or wires are filled at
 * full resolution, only thick parts are scaled down. Long objects are filled cell by cell, each cell with its
 * own scale and with the already filled cells as context, so no model input gets larger than TILE_MAX.
 */
export async function removeArea(data: Float32Array, w: number, h: number, mask: Uint8Array): Promise<Spot | null> {
  const bb = bounds(mask, w, 0, 0, w, h);
  if (!bb) return null;
  // thickness of the raw selection (distance transform over its bounding box)
  let thick: number;
  {
    const [x0, y0, x1, y1] = bb;
    const bw = x1 - x0 + 3;
    const bh = y1 - y0 + 3;
    const m = new Uint8Array(bw * bh);
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) m[(y - y0 + 1) * bw + x - x0 + 1] = mask[y * w + x];
    thick = Math.max(2, 2 * maxOf(distance(m, bw, bh)));
  }
  // SAM masks come from a 1024 px image: their edge is a couple of those pixels off, so grow at least that much
  const grow = Math.max(3, Math.round(thick * 0.08)) + Math.round((Math.max(w, h) / SEG_EDGE) * 2);
  const margin = (t: number) => Math.round(Math.max(96, t * 2));
  // working region: object + grown fringe + the widest context any cell can ask for
  const pad = grow + margin(thick + 2 * grow);
  const rx0 = Math.max(0, bb[0] - pad);
  const ry0 = Math.max(0, bb[1] - pad);
  const rw = Math.min(w, bb[2] + pad + 1) - rx0;
  const rh = Math.min(h, bb[3] + pad + 1) - ry0;

  const hard = new Uint8Array(rw * rh);
  for (let y = 0; y < rh; y++) for (let x = 0; x < rw; x++) hard[y * rw + x] = mask[(ry0 + y) * w + rx0 + x];
  const grown = dilate(hard, rw, rh, grow);
  const dist = distance(grown, rw, rh);
  const orig = cropImage(data, w, rx0, ry0, rw, rh);
  const work = new ImageData(new Uint8ClampedArray(orig.data), rw, rh);
  const todo = new Uint8Array(grown);

  /** Fills `todo` inside crop c (region coordinates) at scale s and keeps the result inside `keep`. */
  const fill = async (c: number[], keep: number[], s: number) => {
    const [cx0, cy0, cx1, cy1] = c;
    const cw = cx1 - cx0;
    const ch = cy1 - cy0;
    const img = new ImageData(cw, ch);
    const hole = new Uint8Array(cw * ch);
    const known = new Uint8Array(cw * ch);
    const maskImg = new ImageData(cw, ch);
    for (let y = 0; y < ch; y++) {
      for (let x = 0; x < cw; x++) {
        const i = (cy0 + y) * rw + cx0 + x;
        const o = y * cw + x;
        img.data.set(work.data.subarray(i * 4, i * 4 + 4), o * 4);
        hole[o] = todo[i];
        known[o] = grown[i] ? 0 : 1;
        const v = todo[i] ? 255 : 0;
        maskImg.data[o * 4] = maskImg.data[o * 4 + 1] = maskImg.data[o * 4 + 2] = v;
        maskImg.data[o * 4 + 3] = 255;
      }
    }
    const sw = Math.max(8, Math.round(cw * s));
    const sh = Math.max(8, Math.round(ch * s));
    const smallImg = scaled(canvasOf(img), sw, sh);
    const smallMask = scaled(canvasOf(maskImg), sw, sh);
    if (s < 1) {
      // keep the scaled mask binary and rather a bit larger
      const g = smallMask.getContext("2d", { willReadFrequently: true })!;
      const d = g.getImageData(0, 0, sw, sh);
      for (let i = 0; i < d.data.length; i += 4) d.data[i] = d.data[i + 1] = d.data[i + 2] = d.data[i] > 20 ? 255 : 0;
      g.putImageData(d, 0, 0);
    }
    const res = await fetch("/api/ai/inpaint", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ image: toB64(smallImg), mask: toB64(smallMask) }),
    });
    if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error ?? `Entfernen fehlgeschlagen (${res.status})`);
    const out = await pixelsOf(await res.blob(), cw, ch);
    if (s < 0.9) {
      // Scaled up, the fill only has coarse structure (and LaMa's blocky texture). Keep its low frequencies and
      // take the fine detail (leaves, grain) from matching places around the hole; grain only where none fits.
      const r = Math.max(2, Math.round(1 / s));
      if (!transferDetail(img, out, hole, known, cw, ch, r)) {
        if (s < 0.6) soften(out, hole, cw, ch, Math.round(0.6 / s));
        addGrain(img, out, hole, cw, ch, Math.max(4, grow * 3));
      }
    }
    for (let y = Math.max(keep[1], cy0); y < Math.min(keep[3], cy1); y++) {
      for (let x = Math.max(keep[0], cx0); x < Math.min(keep[2], cx1); x++) {
        const i = y * rw + x;
        if (!todo[i]) continue;
        const o = (y - cy0) * cw + x - cx0;
        work.data.set(out.data.subarray(o * 4, o * 4 + 3), i * 4);
        todo[i] = 0;
      }
    }
  };
  const scaleFor = (t: number) => Math.min(1, HOLE_EDGE / t);
  const cropAround = (b: number[], t: number) => {
    const s = scaleFor(t);
    // context of twice the thickness, but the model input stays below TILE_MAX
    let m = margin(t);
    const long = Math.max(b[2] - b[0], b[3] - b[1]);
    m = Math.max(16, Math.min(m, Math.floor((TILE_MAX / s - long) / 2)));
    return { c: [Math.max(0, b[0] - m), Math.max(0, b[1] - m), Math.min(rw, b[2] + m), Math.min(rh, b[3] + m)], s };
  };

  const all = bounds(grown, rw, 0, 0, rw, rh)!;
  const whole = [all[0], all[1], all[2] + 1, all[3] + 1];
  const one = cropAround(whole, 2 * maxOf(dist));
  if (Math.max(one.c[2] - one.c[0], one.c[3] - one.c[1]) * one.s <= TILE_MAX) {
    await fill(one.c, whole, one.s);
  } else {
    // long objects: cells of CELL source px, each with the thickness of its own part
    for (let y = whole[1]; y < whole[3]; y += CELL) {
      for (let x = whole[0]; x < whole[2]; x += CELL) {
        const b = [x, y, Math.min(whole[2], x + CELL), Math.min(whole[3], y + CELL)];
        let t = 0;
        for (let yy = b[1]; yy < b[3]; yy++)
          for (let xx = b[0]; xx < b[2]; xx++) if (todo[yy * rw + xx] || grown[yy * rw + xx]) t = Math.max(t, dist[yy * rw + xx]);
        if (!t) continue;
        const { c, s } = cropAround(b, Math.max(2, 2 * t));
        await fill(c, b, s);
      }
    }
  }

  // patch = result where the soft mask is set
  const soft = blur(grown, rw, rh, Math.max(1, Math.round(grow / 2)));
  let px0 = rw;
  let py0 = rh;
  let px1 = -1;
  let py1 = -1;
  for (let y = 0; y < rh; y++) {
    for (let x = 0; x < rw; x++) {
      if (soft[y * rw + x] < 1 / 255) continue;
      if (x < px0) px0 = x;
      if (x > px1) px1 = x;
      if (y < py0) py0 = y;
      if (y > py1) py1 = y;
    }
  }
  const pw = px1 - px0 + 1;
  const ph = py1 - py0 + 1;
  const patch = new ImageData(pw, ph);
  for (let y = 0; y < ph; y++) {
    for (let x = 0; x < pw; x++) {
      const i = (py0 + y) * rw + px0 + x;
      const o = (y * pw + x) * 4;
      patch.data[o] = work.data[i * 4];
      patch.data[o + 1] = work.data[i * 4 + 1];
      patch.data[o + 2] = work.data[i * 4 + 2];
      patch.data[o + 3] = Math.round(soft[i] * 255);
    }
  }
  const blob = await new Promise<Blob>((ok, fail) => canvasOf(patch).toBlob((b) => (b ? ok(b) : fail(new Error("PNG fehlgeschlagen"))), "image/png"));
  const { id } = await api<{ id: string }>("/api/patches", { method: "POST", headers: { "content-type": "image/png" }, body: blob });

  const nx0 = (rx0 + px0) / w;
  const ny0 = (ry0 + py0) / h;
  const nx1 = (rx0 + px0 + pw) / w;
  const ny1 = (ry0 + py0 + ph) / h;
  const cx = (nx0 + nx1) / 2;
  const cy = (ny0 + ny1) / 2;
  return {
    x: cx,
    y: cy,
    r: Math.max((nx1 - nx0) * w, (ny1 - ny0) * h) / 2 / Math.max(w, h),
    sx: cx,
    sy: cy,
    mode: "ai",
    feather: 0,
    opacity: 1,
    patch: id,
    rect: [nx0, ny0, nx1, ny1],
  };
}

/** Largest hole thickness LaMa gets to see (model pixels). */
const HOLE_EDGE = 160;
/** Longest model input (model pixels) and the cell size (source pixels) for long objects. */
const TILE_MAX = 1024;
const CELL = 512;

/** Bounding box [x0, y0, x1, y1] (inclusive) of the set pixels inside [bx0, bx1) × [by0, by1), or null. */
function bounds(m: Uint8Array, w: number, bx0: number, by0: number, bx1: number, by1: number) {
  let x0 = bx1;
  let y0 = by1;
  let x1 = -1;
  let y1 = -1;
  for (let y = by0; y < by1; y++) {
    for (let x = bx0; x < bx1; x++) {
      if (!m[y * w + x]) continue;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
    }
  }
  return x1 < 0 ? null : [x0, y0, x1, y1];
}

/** Chamfer distance (3-4) of every set pixel to the nearest unset one, in pixels. */
function distance(m: Uint8Array, w: number, h: number) {
  const d = new Float32Array(m.length);
  const big = 1e9;
  for (let i = 0; i < m.length; i++) d[i] = m[i] ? big : 0;
  const at = (x: number, y: number) => (x < 0 || y < 0 || x >= w || y >= h ? 0 : d[y * w + x]);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (!d[i]) continue;
      d[i] = Math.min(d[i], at(x - 1, y) + 3, at(x, y - 1) + 3, at(x - 1, y - 1) + 4, at(x + 1, y - 1) + 4);
    }
  for (let y = h - 1; y >= 0; y--)
    for (let x = w - 1; x >= 0; x--) {
      const i = y * w + x;
      if (!d[i]) continue;
      d[i] = Math.min(d[i], at(x + 1, y) + 3, at(x, y + 1) + 3, at(x + 1, y + 1) + 4, at(x - 1, y + 1) + 4);
    }
  for (let i = 0; i < d.length; i++) d[i] /= 3;
  return d;
}

function maxOf(a: Float32Array) {
  let m = 0;
  for (let i = 0; i < a.length; i++) if (a[i] > m) m = a[i];
  return m;
}

function scaled(src: HTMLCanvasElement, w: number, h: number) {
  if (src.width === w && src.height === h) return src;
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  const g = c.getContext("2d")!;
  g.imageSmoothingQuality = "high";
  g.drawImage(src, 0, 0, w, h);
  return c;
}

/**
 * The fill is smoother than the photo (scaled up, and LaMa itself smooths). Adds noise inside the mask so
 * its fine detail matches the ring around it: per channel, std of the 3×3 high-pass outside vs. inside.
 * Seeded, so the same fill always gets the same grain.
 */
function addGrain(orig: ImageData, out: ImageData, mask: Uint8Array, w: number, h: number, ring: number) {
  const around = dilate(mask, w, h, ring);
  const hp = (img: ImageData, x: number, y: number, c: number) => {
    let s = 0;
    for (let dy = -1; dy <= 1; dy++)
      for (let dx = -1; dx <= 1; dx++) s += img.data[(Math.min(h - 1, Math.max(0, y + dy)) * w + Math.min(w - 1, Math.max(0, x + dx))) * 4 + c];
    return img.data[(y * w + x) * 4 + c] - s / 9;
  };
  const acc = { ring: [0, 0, 0], fill: [0, 0, 0], nr: 0, nf: 0 };
  for (let y = 0; y < h; y += 2) {
    for (let x = 0; x < w; x += 2) {
      const i = y * w + x;
      if (mask[i]) {
        for (let c = 0; c < 3; c++) acc.fill[c] += hp(out, x, y, c) ** 2;
        acc.nf++;
      } else if (around[i]) {
        for (let c = 0; c < 3; c++) acc.ring[c] += hp(orig, x, y, c) ** 2;
        acc.nr++;
      }
    }
  }
  if (!acc.nr || !acc.nf) return;
  // high-pass of white noise keeps 8/9 of its variance
  const add = [0, 1, 2].map((c) => Math.min(12, Math.sqrt(Math.max(0, acc.ring[c] / acc.nr - acc.fill[c] / acc.nf) * (9 / 8))));
  if (add.every((v) => v < 0.5)) return;
  let seed = (w * 73856093) ^ (h * 19349663);
  const rnd = () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const gauss = () => Math.sqrt(-2 * Math.log(rnd() + 1e-12)) * Math.cos(2 * Math.PI * rnd());
  for (let i = 0; i < w * h; i++) {
    if (!mask[i]) continue;
    const shared = gauss();
    for (let c = 0; c < 3; c++) {
      const n = (shared * 0.8 + gauss() * 0.6) * add[c];
      out.data[i * 4 + c] = Math.min(255, Math.max(0, Math.round(out.data[i * 4 + c] + n)));
    }
  }
}

/**
 * Replaces the fine detail of the fill with detail from the surroundings: the fill is split into overlapping
 * blocks; for each, the known block (fully outside the grown mask) whose low-pass looks most alike, preferring
 * near ones, gives its high-pass (image minus low-pass of radius r). Returns false if there is too little
 * known area to take detail from.
 */
function transferDetail(img: ImageData, out: ImageData, hole: Uint8Array, known: Uint8Array, w: number, h: number, r: number) {
  const n = w * h;
  const B = Math.max(16, r * 6);
  const step = B >> 1;
  const lowOf = (src: ImageData) => {
    const f = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) for (let c = 0; c < 3; c++) f[i * 3 + c] = src.data[i * 4 + c];
    return boxBlur3(f, w, h, r);
  };
  const lowImg = lowOf(img);
  const lowOut = lowOf(out);
  // integral of "unknown" to test blocks quickly
  const S = new Int32Array((w + 1) * (h + 1));
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++)
      S[(y + 1) * (w + 1) + x + 1] = (known[y * w + x] ? 0 : 1) + S[y * (w + 1) + x + 1] + S[(y + 1) * (w + 1) + x] - S[y * (w + 1) + x];
  const unknownIn = (x: number, y: number) => S[(y + B) * (w + 1) + x + B] - S[y * (w + 1) + x + B] - S[(y + B) * (w + 1) + x] + S[y * (w + 1) + x];
  const G = 4; // descriptor: 4×4 low-pass samples × 3 channels
  const desc = (low: Float32Array, x: number, y: number, d: Float32Array) => {
    let k = 0;
    for (let gy = 0; gy < G; gy++)
      for (let gx = 0; gx < G; gx++) {
        const i = ((y + Math.round(((gy + 0.5) * B) / G)) * w + x + Math.round(((gx + 0.5) * B) / G)) * 3;
        d[k++] = low[i];
        d[k++] = low[i + 1];
        d[k++] = low[i + 2];
      }
  };
  const D = G * G * 3;
  // candidates: known blocks; near the hole first, at most MAXC
  const cand: { x: number; y: number }[] = [];
  const cstep = Math.max(4, Math.round(B / 3));
  for (let y = 0; y + B <= h; y += cstep) for (let x = 0; x + B <= w; x += cstep) if (!unknownIn(x, y)) cand.push({ x, y });
  if (cand.length < 8) return false;
  let hx = 0;
  let hy = 0;
  let hn = 0;
  for (let y = 0; y < h; y += 4) for (let x = 0; x < w; x += 4) if (hole[y * w + x]) ((hx += x), (hy += y), hn++);
  if (!hn) return false;
  hx /= hn;
  hy /= hn;
  const MAXC = 2500;
  if (cand.length > MAXC) {
    cand.sort((a, b) => (a.x - hx) ** 2 + (a.y - hy) ** 2 - ((b.x - hx) ** 2 + (b.y - hy) ** 2));
    cand.length = MAXC;
  }
  const cd = new Float32Array(cand.length * D);
  const tmp = new Float32Array(D);
  cand.forEach((c, j) => (desc(lowImg, c.x, c.y, tmp), cd.set(tmp, j * D)));
  // distance penalty: one context-size away costs like ~6 levels difference per sample
  const reach = Math.max(w, h) / 2;
  const lambda = (36 * D) / (reach * reach);

  const used = new Uint16Array(cand.length);
  const reuse = 25 * D;
  const acc = new Float32Array(n * 3);
  const wsum = new Float32Array(n);
  const win = new Float32Array(B);
  for (let i = 0; i < B; i++) win[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * (i + 0.5)) / B);
  // chosen source per block, so neighbours can continue it (larger coherent copies look natural, single
  // blocks from all over look like a repeating pattern)
  const chosen = new Map<number, { x: number; y: number }>();
  const tmp2 = new Float32Array(D);
  const ssd = (a: Float32Array, b: Float32Array) => {
    let c = 0;
    for (let k = 0; k < D; k++) c += (a[k] - b[k]) ** 2;
    return c;
  };
  for (let y = -step, gy = 0; y < h; y += step, gy++) {
    for (let x = -step, gx = 0; x < w; x += step, gx++) {
      const bx = Math.min(w - B, Math.max(0, x));
      const by = Math.min(h - B, Math.max(0, y));
      // only blocks that touch the hole
      let touches = false;
      for (let yy = by; yy < by + B && !touches; yy += 2) for (let xx = bx; xx < bx + B; xx += 2) if (hole[yy * w + xx]) ((touches = true), (xx = bx + B));
      if (!touches) continue;
      desc(lowOut, bx, by, tmp);
      let best = -1;
      let bestCost = Infinity;
      for (let j = 0; j < cand.length; j++) {
        // reused sources would show as a repeating pattern
        let c = lambda * ((cand[j].x - bx) ** 2 + (cand[j].y - by) ** 2) + used[j] * reuse;
        if (c >= bestCost) continue;
        const o = j * D;
        for (let k = 0; k < D && c < bestCost; k++) c += (cd[o + k] - tmp[k]) ** 2;
        if (c < bestCost) ((bestCost = c), (best = j));
      }
      let src = cand[best];
      // continuing the left or upper neighbour's source is preferred
      for (const [nx, ny, ox, oy] of [
        [gx - 1, gy, bx - Math.min(w - B, Math.max(0, x - step)), 0],
        [gx, gy - 1, 0, by - Math.min(h - B, Math.max(0, y - step))],
      ]) {
        const nb = chosen.get(ny * 100000 + nx);
        if (!nb) continue;
        const cx = nb.x + ox;
        const cy = nb.y + oy;
        if (cx < 0 || cy < 0 || cx + B > w || cy + B > h || unknownIn(cx, cy)) continue;
        desc(lowImg, cx, cy, tmp2);
        const c = (ssd(tmp2, tmp) + lambda * ((cx - bx) ** 2 + (cy - by) ** 2)) * 0.6;
        if (c < bestCost) ((bestCost = c), (src = { x: cx, y: cy }), (best = -1));
      }
      if (best >= 0) used[best]++;
      chosen.set(gy * 100000 + gx, src);
      const { x: sx, y: sy } = src;
      for (let yy = 0; yy < B; yy++) {
        for (let xx = 0; xx < B; xx++) {
          const t = (by + yy) * w + bx + xx;
          if (!hole[t]) continue;
          const wt = win[yy] * win[xx] + 1e-4;
          const si = (sy + yy) * w + sx + xx;
          for (let c = 0; c < 3; c++) acc[t * 3 + c] += wt * (img.data[si * 4 + c] - lowImg[si * 3 + c]);
          wsum[t] += wt;
        }
      }
    }
  }
  for (let i = 0; i < n; i++) {
    if (!hole[i] || !wsum[i]) continue;
    for (let c = 0; c < 3; c++) out.data[i * 4 + c] = Math.round(lowOut[i * 3 + c] + acc[i * 3 + c] / wsum[i]);
  }
  return true;
}

/** Box blur (3 passes ≈ gaussian) of interleaved RGB floats. */
function boxBlur3(src: Float32Array, w: number, h: number, r: number) {
  let a = new Float32Array(src);
  let b = new Float32Array(src.length);
  const k = 2 * r + 1;
  for (let pass = 0; pass < 3; pass++) {
    for (let y = 0; y < h; y++)
      for (let c = 0; c < 3; c++) {
        let sum = 0;
        for (let x = -r; x <= r; x++) sum += a[(y * w + Math.min(w - 1, Math.max(0, x))) * 3 + c];
        for (let x = 0; x < w; x++) {
          b[(y * w + x) * 3 + c] = sum / k;
          sum += a[(y * w + Math.min(w - 1, x + r + 1)) * 3 + c] - a[(y * w + Math.max(0, x - r)) * 3 + c];
        }
      }
    [a, b] = [b, a];
    for (let x = 0; x < w; x++)
      for (let c = 0; c < 3; c++) {
        let sum = 0;
        for (let y = -r; y <= r; y++) sum += a[(Math.min(h - 1, Math.max(0, y)) * w + x) * 3 + c];
        for (let y = 0; y < h; y++) {
          b[(y * w + x) * 3 + c] = sum / k;
          sum += a[(Math.min(h - 1, y + r + 1) * w + x) * 3 + c] - a[(Math.max(0, y - r) * w + x) * 3 + c];
        }
      }
    [a, b] = [b, a];
  }
  return a;
}

/** Box blur (2 passes) of the RGB of `img`, written back only where `mask` is set. */
function soften(img: ImageData, mask: Uint8Array, w: number, h: number, r: number) {
  const n = w * h;
  let a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) for (let c = 0; c < 3; c++) a[i * 3 + c] = img.data[i * 4 + c];
  let b = new Float32Array(n * 3);
  const k = 2 * r + 1;
  for (let pass = 0; pass < 2; pass++) {
    for (let y = 0; y < h; y++)
      for (let c = 0; c < 3; c++) {
        let sum = 0;
        for (let x = -r; x <= r; x++) sum += a[(y * w + Math.min(w - 1, Math.max(0, x))) * 3 + c];
        for (let x = 0; x < w; x++) {
          b[(y * w + x) * 3 + c] = sum / k;
          sum += a[(y * w + Math.min(w - 1, x + r + 1)) * 3 + c] - a[(y * w + Math.max(0, x - r)) * 3 + c];
        }
      }
    [a, b] = [b, a];
    for (let x = 0; x < w; x++)
      for (let c = 0; c < 3; c++) {
        let sum = 0;
        for (let y = -r; y <= r; y++) sum += a[(Math.min(h - 1, Math.max(0, y)) * w + x) * 3 + c];
        for (let y = 0; y < h; y++) {
          b[(y * w + x) * 3 + c] = sum / k;
          sum += a[(Math.min(h - 1, y + r + 1) * w + x) * 3 + c] - a[(Math.max(0, y - r) * w + x) * 3 + c];
        }
      }
    [a, b] = [b, a];
  }
  for (let i = 0; i < n; i++) if (mask[i]) for (let c = 0; c < 3; c++) img.data[i * 4 + c] = Math.round(a[i * 3 + c]);
}

function dilate(m: Uint8Array, w: number, h: number, r: number) {
  // separable square dilation, then the corners are fine for a mask edge
  const a = new Uint8Array(m.length);
  for (let y = 0; y < h; y++) {
    let last = -1e9;
    for (let x = 0; x < w; x++)
      if (m[y * w + x]) last = x;
      else if (x - last <= r) a[y * w + x] = 1;
    last = 1e9;
    for (let x = w - 1; x >= 0; x--) {
      if (m[y * w + x]) {
        last = x;
        a[y * w + x] = 1;
      } else if (last - x <= r) a[y * w + x] = 1;
    }
  }
  const b = new Uint8Array(m.length);
  for (let x = 0; x < w; x++) {
    let last = -1e9;
    for (let y = 0; y < h; y++)
      if (a[y * w + x]) ((last = y), (b[y * w + x] = 1));
      else if (y - last <= r) b[y * w + x] = 1;
    last = 1e9;
    for (let y = h - 1; y >= 0; y--)
      if (a[y * w + x]) last = y;
      else if (last - y <= r) b[y * w + x] = 1;
  }
  return b;
}

/** Box blur (3 passes ≈ gaussian) of a 0/1 mask into 0…1 floats. */
function blur(m: Uint8Array, w: number, h: number, r: number, keepInside = true) {
  let a = Float32Array.from(m);
  let b = new Float32Array(a.length);
  for (let pass = 0; pass < 3; pass++) {
    for (let y = 0; y < h; y++) {
      let s = 0;
      for (let x = -r; x <= r; x++) s += a[y * w + Math.min(w - 1, Math.max(0, x))];
      for (let x = 0; x < w; x++) {
        b[y * w + x] = s / (2 * r + 1);
        s += a[y * w + Math.min(w - 1, x + r + 1)] - a[y * w + Math.max(0, x - r)];
      }
    }
    [a, b] = [b, a];
    for (let x = 0; x < w; x++) {
      let s = 0;
      for (let y = -r; y <= r; y++) s += a[Math.min(h - 1, Math.max(0, y)) * w + x];
      for (let y = 0; y < h; y++) {
        b[y * w + x] = s / (2 * r + 1);
        s += a[Math.min(h - 1, y + r + 1) * w + x] - a[Math.max(0, y - r) * w + x];
      }
    }
    [a, b] = [b, a];
  }
  // keep the inside of the object fully replaced
  if (keepInside) for (let i = 0; i < a.length; i++) if (m[i]) a[i] = Math.max(a[i], 1);
  return a;
}

// ---- patches --------------------------------------------------------------------------------

const patchCache = new Map<string, Promise<Patch>>();

export function loadPatch(id: string): Promise<Patch> {
  let p = patchCache.get(id);
  if (!p) {
    p = (async () => {
      const res = await fetch(`/api/patches/${id}`);
      if (!res.ok) throw new Error("KI-Retusche nicht gefunden");
      const img = await pixelsOf(await res.blob());
      const px = new Float32Array(img.width * img.height * 4);
      for (let i = 0; i < img.width * img.height; i++) {
        px[i * 4] = LIN[img.data[i * 4]];
        px[i * 4 + 1] = LIN[img.data[i * 4 + 1]];
        px[i * 4 + 2] = LIN[img.data[i * 4 + 2]];
        px[i * 4 + 3] = img.data[i * 4 + 3] / 255;
      }
      return { w: img.width, h: img.height, px };
    })();
    patchCache.set(id, p);
    p.catch(() => patchCache.delete(id));
  }
  return p;
}

/** Loads every patch the spots reference (missing ones are left out). */
export async function loadPatches(spots: Spot[]): Promise<Map<string, Patch>> {
  const m = new Map<string, Patch>();
  await Promise.all(
    spots
      .filter((s) => s.mode === "ai" && s.patch)
      .map((s) =>
        loadPatch(s.patch!)
          .then((p) => void m.set(s.patch!, p))
          .catch(() => undefined),
      ),
  );
  return m;
}

/** Mask (1 = selected) as an image URL: white where selected, transparent elsewhere. */
export async function maskUrl(m: Uint8Array, w: number, h: number): Promise<string> {
  const img = new ImageData(w, h);
  for (let i = 0; i < m.length; i++) if (m[i]) img.data.set([255, 255, 255, 255], i * 4);
  const blob = await new Promise<Blob | null>((ok) => canvasOf(img).toBlob(ok, "image/png"));
  return blob ? URL.createObjectURL(blob) : "";
}

/** Strokes (source pixels) rasterised into a 0/1 mask, combined with an optional SAM mask. */
export function strokeMask(strokes: { r: number; pts: [number, number][] }[], sam: Uint8Array | null, w: number, h: number): Uint8Array {
  const m = sam ? new Uint8Array(sam) : new Uint8Array(w * h);
  if (!strokes.length) return m;
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  const g = c.getContext("2d", { willReadFrequently: true })!;
  g.fillStyle = g.strokeStyle = "#fff";
  g.lineCap = g.lineJoin = "round";
  for (const s of strokes) {
    g.beginPath();
    if (s.pts.length === 1) (g.arc(s.pts[0][0], s.pts[0][1], s.r, 0, Math.PI * 2), g.fill());
    else {
      g.lineWidth = s.r * 2;
      g.moveTo(s.pts[0][0], s.pts[0][1]);
      for (const p of s.pts.slice(1)) g.lineTo(p[0], p[1]);
      g.stroke();
    }
  }
  const d = g.getImageData(0, 0, w, h).data;
  for (let i = 0; i < m.length; i++) if (d[i * 4 + 3] > 100) m[i] = 1;
  return m;
}

export const aiStatus = () => api<AiStatus>("/api/ai/status");
