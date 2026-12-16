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
  /** automatic mask selections (subject, sky, people) */
  masks?: boolean;
  /** Fill models the server offers ("lama", "mat"). */
  models?: string[];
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
export function cropImage(data: Float32Array, w: number, x0: number, y0: number, cw: number, ch: number) {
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

export function canvasOf(img: ImageData) {
  const c = document.createElement("canvas");
  c.width = img.width;
  c.height = img.height;
  c.getContext("2d")!.putImageData(img, 0, 0);
  return c;
}

export const toB64 = (c: HTMLCanvasElement, type = "image/png", q?: number) => c.toDataURL(type, q).split(",")[1];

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
export async function removeArea(
  data: Float32Array,
  w: number,
  h: number,
  mask: Uint8Array,
  opt: { mat?: boolean; external?: { prompt?: string; kind?: string }; feather?: number } = {},
): Promise<Spot | null> {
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
  const samSlack = Math.round((Math.max(w, h) / SEG_EDGE) * 2);
  const grow = Math.max(3, Math.round(thick * 0.08)) + samSlack;
  // Soft edge: the model fills a wider area (`band` more), and the patch fades from the original into the fill
  // across the outer `ramp` pixels of it, so no brush or mask outline shows. The object itself (plus the SAM
  // slack) always stays fully replaced. feather 0..1, 0.5 = default.
  const f = Math.min(1, Math.max(0, opt.feather ?? 0.5));
  const band = Math.round(2 * f * grow);
  const G = grow + band;
  const ramp = Math.max(1, band + (grow - samSlack - 1) * Math.min(1, 2 * f));
  const margin = (t: number) => Math.round(Math.max(96, t * 2));
  // working region: object + grown fringe + the widest context any cell can ask for
  const pad = G + margin(thick + 2 * G);
  const rx0 = Math.max(0, bb[0] - pad);
  const ry0 = Math.max(0, bb[1] - pad);
  const rw = Math.min(w, bb[2] + pad + 1) - rx0;
  const rh = Math.min(h, bb[3] + pad + 1) - ry0;

  const hard = new Uint8Array(rw * rh);
  for (let y = 0; y < rh; y++) for (let x = 0; x < rw; x++) hard[y * rw + x] = mask[(ry0 + y) * w + rx0 + x];
  const grown = dilate(hard, rw, rh, G);
  const dist = distance(grown, rw, rh);
  const orig = cropImage(data, w, rx0, ry0, rw, rh);
  const work = new ImageData(new Uint8ClampedArray(orig.data), rw, rh);
  const todo = new Uint8Array(grown);

  /** Fills `todo` inside crop c (region coordinates) at scale s and keeps the result inside `keep`. */
  const fill = async (c: number[], keep: number[], s: number, mat = false) => {
    const [cx0, cy0, cx1, cy1] = c;
    const cw = cx1 - cx0;
    const ch = cy1 - cy0;
    const img = new ImageData(cw, ch);
    const hole = new Uint8Array(cw * ch);
    const maskImg = new ImageData(cw, ch);
    for (let y = 0; y < ch; y++) {
      for (let x = 0; x < cw; x++) {
        const i = (cy0 + y) * rw + cx0 + x;
        const o = y * cw + x;
        img.data.set(work.data.subarray(i * 4, i * 4 + 4), o * 4);
        hole[o] = todo[i];
        const v = todo[i] ? 255 : 0;
        maskImg.data[o * 4] = maskImg.data[o * 4 + 1] = maskImg.data[o * 4 + 2] = v;
        maskImg.data[o * 4 + 3] = 255;
      }
    }
    // Large holes: MAT gives far more natural texture than LaMa, but only up to 512 px (beyond that it invents
    // objects and needs several GB). Its output overflows near white/black (coloured specks), so the input range is
    // compressed, the result expanded again, and stray pixels are replaced by their median.
    if (mat) s = Math.min(1, MAT_EDGE / Math.max(cw, ch));
    const sw = Math.max(8, Math.round(cw * s));
    const sh = Math.max(8, Math.round(ch * s));
    if (mat) for (let i = 0; i < img.data.length; i += 4) for (let k = 0; k < 3; k++) img.data[i + k] = img.data[i + k] * RANGE_K + RANGE_OFF;
    const smallImg = scaled(canvasOf(img), sw, sh);
    if (mat) for (let i = 0; i < img.data.length; i += 4) for (let k = 0; k < 3; k++) img.data[i + k] = (img.data[i + k] - RANGE_OFF) / RANGE_K;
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
      body: JSON.stringify({ image: toB64(smallImg), mask: toB64(smallMask), model: mat ? "mat" : "lama" }),
    });
    if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error ?? `Entfernen fehlgeschlagen (${res.status})`);
    let out: ImageData;
    if (mat) {
      const small = await pixelsOf(await res.blob());
      despeckle(small);
      for (let i = 0; i < small.data.length; i += 4) for (let k = 0; k < 3; k++) small.data[i + k] = (small.data[i + k] - RANGE_OFF) / RANGE_K;
      out = await pixelsOf(await new Promise<Blob>((ok) => canvasOf(small).toBlob((b) => ok(b!), "image/png")), cw, ch);
      matchTone(img, out, hole);
      if (s < 0.6) soften(out, hole, cw, ch, Math.round(0.4 / s));
      addGrain(img, out, hole, cw, ch, Math.max(4, grow * 3));
    } else {
      out = await pixelsOf(await res.blob(), cw, ch);
      if (s < 0.9) {
        // scaled up, LaMa's own blocky texture would show as large "pixels": soften it, then add grain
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
  /** External AI: one crop with generous context, sized to one of the provider's aspect ratios. */
  const fillExt = async (prompt: string | undefined, kind: string | undefined) => {
    const flux = kind === "fal";
    const long = Math.max(whole[2] - whole[0], whole[3] - whole[1]);
    const m = Math.max(128, Math.round(long * 0.6));
    let c = [Math.max(0, whole[0] - m), Math.max(0, whole[1] - m), Math.min(rw, whole[2] + m), Math.min(rh, whole[3] + m)];
    const ratios = EXT_RATIOS.map((r) => {
      const [a, b] = r.split(":").map(Number);
      return { r, v: a / b };
    });
    const want = (c[2] - c[0]) / (c[3] - c[1]);
    const pick = ratios.reduce((best, x) => (Math.abs(Math.log(x.v / want)) < Math.abs(Math.log(best.v / want)) ? x : best));
    // grow the shorter side towards the ratio inside the region, pad the rest (Flux takes any size)
    if (flux) {
      /* keep the crop */
    } else if (want < pick.v) {
      const add = Math.round((c[3] - c[1]) * pick.v) - (c[2] - c[0]);
      const l = Math.min(c[0], Math.floor(add / 2));
      const r = Math.min(rw - c[2], add - l);
      c = [c[0] - l - Math.min(c[0] - l, add - l - r), c[1], c[2] + r, c[3]];
    } else if (want > pick.v) {
      const add = Math.round((c[2] - c[0]) / pick.v) - (c[3] - c[1]);
      const t = Math.min(c[1], Math.floor(add / 2));
      const b = Math.min(rh - c[3], add - t);
      c = [c[0], c[1] - t - Math.min(c[1] - t, add - t - b), c[2], c[3] + b];
    }
    const cw = c[2] - c[0];
    const ch = c[3] - c[1];
    const pw = flux ? cw : Math.max(cw, Math.round(ch * pick.v));
    const ph = flux ? ch : Math.max(ch, Math.round(cw / pick.v));
    const img = new ImageData(pw, ph);
    const msk = new ImageData(pw, ph);
    const hole = new Uint8Array(cw * ch);
    const known = new ImageData(cw, ch);
    // ElevenLabs: transparent = may change; Flux: white on black
    for (let i = 0; i < pw * ph; i++) msk.data[i * 4 + 3] = 255;
    for (let y = 0; y < ch; y++) {
      for (let x = 0; x < cw; x++) {
        const i = (c[1] + y) * rw + c[0] + x;
        img.data.set(work.data.subarray(i * 4, i * 4 + 4), (y * pw + x) * 4);
        known.data.set(work.data.subarray(i * 4, i * 4 + 4), (y * cw + x) * 4);
        hole[y * cw + x] = todo[i];
        if (todo[i]) {
          if (flux) msk.data.fill(255, (y * pw + x) * 4, (y * pw + x) * 4 + 3);
          else msk.data[(y * pw + x) * 4 + 3] = 0;
        }
      }
    }
    const res2k = Math.max(pw, ph) > 1400;
    // fal.ai bills per started megapixel: erasing up to 4 MP (~4 cents), painting a wish up to 2 MP (sizes in steps of 16)
    const s = flux ? Math.min(1, Math.sqrt((prompt?.trim() ? 1.98e6 : 3.98e6) / (pw * ph))) : Math.min(1, (res2k ? 2048 : 1024) / Math.max(pw, ph));
    const sw = flux ? Math.max(64, Math.floor((pw * s) / 16) * 16) : Math.max(16, Math.round(pw * s));
    const sh = flux ? Math.max(64, Math.floor((ph * s) / 16) * 16) : Math.max(16, Math.round(ph * s));
    const res = await fetch("/api/ext/inpaint", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        image: toB64(scaled(canvasOf(img), sw, sh)),
        mask: toB64(scaled(canvasOf(msk), sw, sh)),
        ratio: pick.r,
        resolution: res2k ? "2K" : "1K",
        prompt,
      }),
    });
    if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error ?? `Externe KI fehlgeschlagen (${res.status})`);
    lastExternal = { cost: res.headers.get("x-cost") || null, left: res.headers.get("x-left") || null };
    const full = await pixelsOf(await res.blob(), pw, ph);
    const out = new ImageData(cw, ch);
    for (let y = 0; y < ch; y++) out.data.set(full.data.subarray(y * pw * 4, (y * pw + cw) * 4), y * cw * 4);
    // removal: no colours the surroundings do not have; with a wish ("a red balloon") the new colours are wanted
    if (!prompt?.trim()) matchTone(known, out, hole);
    if (s < 0.9) addGrain(known, out, hole, cw, ch, Math.max(4, grow * 3));
    for (let y = 0; y < ch; y++) {
      for (let x = 0; x < cw; x++) {
        const i = (c[1] + y) * rw + c[0] + x;
        if (!todo[i]) continue;
        work.data.set(out.data.subarray((y * cw + x) * 4, (y * cw + x) * 4 + 3), i * 4);
        todo[i] = 0;
      }
    }
  };

  const tMax = Math.max(2, 2 * maxOf(dist));
  /** Thickness of the part of the object inside cell b. */
  const cellThick = (b: number[]) => {
    let t = 0;
    for (let yy = b[1]; yy < b[3]; yy++) for (let xx = b[0]; xx < b[2]; xx++) if (grown[yy * rw + xx]) t = Math.max(t, dist[yy * rw + xx]);
    return t ? Math.max(2, 2 * t) : 0;
  };
  const cells: number[][] = [];
  for (let y = whole[1]; y < whole[3]; y += CELL)
    for (let x = whole[0]; x < whole[2]; x += CELL) cells.push([x, y, Math.min(whole[2], x + CELL), Math.min(whole[3], y + CELL)]);
  if (opt.external) {
    await fillExt(opt.external.prompt, opt.external.kind);
  } else if (opt.mat && scaleFor(tMax) < MAT_BELOW) {
    // thick object: MAT over the whole object, then thin parts (poles, edges) again with LaMa at full detail,
    // because MAT tends to invent objects in narrow, structured areas
    await fill(cropAround(whole, tMax).c, whole, 1, true);
    for (const b of cells) {
      const t = cellThick(b);
      if (!t || scaleFor(t) < MAT_BELOW) continue;
      for (let yy = b[1]; yy < b[3]; yy++) for (let xx = b[0]; xx < b[2]; xx++) todo[yy * rw + xx] = grown[yy * rw + xx];
      const { c, s } = cropAround(b, t);
      await fill(c, b, s);
    }
  } else {
    const one = cropAround(whole, tMax);
    if (Math.max(one.c[2] - one.c[0], one.c[3] - one.c[1]) * one.s <= TILE_MAX) {
      await fill(one.c, whole, one.s);
    } else {
      // long objects: cells of CELL source px, each with the thickness of its own part
      for (const b of cells) {
        const t = cellThick(b);
        if (!t) continue;
        const { c, s } = cropAround(b, t);
        await fill(c, b, s);
      }
    }
  }

  // patch = result where the soft mask is set: smooth ramp from the edge of the filled area inwards
  const soft = new Float32Array(rw * rh);
  for (let i = 0; i < soft.length; i++) {
    if (!grown[i]) continue;
    const t = Math.min(1, Math.max(0, (dist[i] - 0.5) / ramp));
    soft[i] = hard[i] ? 1 : t * t * (3 - 2 * t);
  }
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

const MAT_EDGE = 512;
/** Aspect ratios the external provider accepts. */
const EXT_RATIOS = ["1:1", "4:5", "5:4", "3:4", "4:3", "2:3", "3:2", "1:2", "2:1", "9:16", "16:9", "21:9", "1:3", "3:1"];
/** Cost of the last external edit and what is left, as display text (null = unknown). */
export let lastExternal: { cost: string | null; left: string | null } | null = null;

export interface ExtStatus {
  configured: boolean;
  hasFal?: boolean;
  hasElevenlabs?: boolean;
  /** active provider: fal.ai is preferred when both keys are set */
  kind?: "fal" | "elevenlabs";
  provider?: string;
  credits?: { used: number; limit: number; reset: number | null; tier: string | null };
  balance?: { amount: number; currency: string } | null;
  lastCost?: string | null;
  error?: string;
}

/** Remaining money/credits as display text. */
export function extLeft(e: ExtStatus | undefined) {
  if (e?.balance)
    return `${e.balance.amount.toLocaleString("de-DE", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${e.balance.currency === "USD" ? "$" : e.balance.currency}`;
  if (e?.credits) return `${(e.credits.limit - e.credits.used).toLocaleString("de-DE")} Credits`;
  return null;
}
export const extStatus = () => api<ExtStatus>("/api/ext/status");
/** MAT only for objects LaMa would have to scale below this (thick holes). */
const MAT_BELOW = 0.4;

/** Removes a colour cast of the model output: shifts the hole by the mean difference on the known pixels. */
function matchTone(src: ImageData, out: ImageData, hole: Uint8Array) {
  const sum = [0, 0, 0];
  let n = 0;
  for (let i = 0; i < hole.length; i++) {
    if (hole[i]) continue;
    for (let k = 0; k < 3; k++) sum[k] += out.data[i * 4 + k] - src.data[i * 4 + k];
    n++;
  }
  if (!n) return;
  for (let i = 0; i < hole.length; i++) if (hole[i]) for (let k = 0; k < 3; k++) out.data[i * 4 + k] -= sum[k] / n;
  // colours the surroundings do not have at that brightness (MAT likes blue blobs in dark foliage):
  // per brightness band, R-G and B-G may not exceed what the known pixels show
  const BANDS = 12;
  const lum = (d: Uint8ClampedArray, i: number) => (d[i * 4] * 0.3 + d[i * 4 + 1] * 0.59 + d[i * 4 + 2] * 0.11) | 0;
  const rg: number[][] = Array.from({ length: BANDS }, () => []);
  const bg: number[][] = Array.from({ length: BANDS }, () => []);
  for (let i = 0; i < hole.length; i += hole[i] ? 1 : 3) {
    if (hole[i]) continue;
    const b = Math.min(BANDS - 1, (lum(src.data, i) * BANDS) >> 8);
    rg[b].push(src.data[i * 4] - src.data[i * 4 + 1]);
    bg[b].push(src.data[i * 4 + 2] - src.data[i * 4 + 1]);
  }
  const range = (v: number[]) => {
    if (v.length < 40) return null;
    v.sort((a, b) => a - b);
    return [v[Math.floor(v.length * 0.04)], v[Math.ceil(v.length * 0.96) - 1]];
  };
  const rr = rg.map(range);
  const br = bg.map(range);
  // only cap the upper end: raising a channel would turn yellow foliage white next to bright sky
  const clamp = (v: number, r: number[] | null) => (r ? Math.min(r[1], v) : v);
  for (let i = 0; i < hole.length; i++) {
    if (!hole[i]) continue;
    const b = Math.min(BANDS - 1, (lum(out.data, i) * BANDS) >> 8);
    const g = out.data[i * 4 + 1];
    out.data[i * 4] = g + clamp(out.data[i * 4] - g, rr[b]);
    out.data[i * 4 + 2] = g + clamp(out.data[i * 4 + 2] - g, br[b]);
  }
}
const RANGE_K = 0.84;
const RANGE_OFF = 20;

/** Replaces pixels that differ from the 3×3 median of their channel by more than 60 (model specks). */
function despeckle(img: ImageData) {
  const { width: w, height: h, data } = img;
  const src = new Uint8ClampedArray(data);
  const v = new Array<number>(9);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      let off = false;
      const med = [0, 0, 0];
      for (let c = 0; c < 3; c++) {
        let n = 0;
        for (let dy = -1; dy <= 1; dy++)
          for (let dx = -1; dx <= 1; dx++) v[n++] = src[(Math.min(h - 1, Math.max(0, y + dy)) * w + Math.min(w - 1, Math.max(0, x + dx))) * 4 + c];
        v.sort((a, b) => a - b);
        med[c] = v[4];
        if (Math.abs(src[i + c] - v[4]) > 60) off = true;
      }
      if (off) for (let c = 0; c < 3; c++) data[i + c] = med[c];
    }
  }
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

export function dilate(m: Uint8Array, w: number, h: number, r: number) {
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
