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
 */
export async function removeArea(data: Float32Array, w: number, h: number, mask: Uint8Array): Promise<Spot | null> {
  let x0 = w;
  let y0 = h;
  let x1 = -1;
  let y1 = -1;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (!mask[y * w + x]) continue;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
    }
  }
  if (x1 < 0) return null;
  // context around the object for the model; the soft edge of the patch needs a few pixels too
  const size = Math.max(x1 - x0, y1 - y0) + 1;
  const m = Math.round(Math.max(48, size * 1.5));
  const grow = Math.max(3, Math.round(size * 0.04));
  const cx0 = Math.max(0, x0 - m);
  const cy0 = Math.max(0, y0 - m);
  const cw = Math.min(w, x1 + m + 1) - cx0;
  const ch = Math.min(h, y1 + m + 1) - cy0;

  // grown mask (the model needs the whole object incl. its fringe) and a soft version for blending
  const hard = new Uint8Array(cw * ch);
  for (let y = 0; y < ch; y++) for (let x = 0; x < cw; x++) hard[y * cw + x] = mask[(cy0 + y) * w + cx0 + x];
  const grown = dilate(hard, cw, ch, grow);
  const soft = blur(grown, cw, ch, Math.max(1, Math.round(grow / 2)));

  const maskImg = new ImageData(cw, ch);
  for (let i = 0; i < grown.length; i++) {
    const v = grown[i] ? 255 : 0;
    maskImg.data[i * 4] = maskImg.data[i * 4 + 1] = maskImg.data[i * 4 + 2] = v;
    maskImg.data[i * 4 + 3] = 255;
  }
  // LaMa was trained on ~512 px images: at full resolution large holes come out smeared and streaky.
  // So the crop goes to the model at most MODEL_EDGE px long, the result is scaled back and gets grain.
  const orig = cropImage(data, w, cx0, cy0, cw, ch);
  const f = Math.min(1, MODEL_EDGE / Math.max(cw, ch));
  const sw = Math.max(8, Math.round(cw * f));
  const sh = Math.max(8, Math.round(ch * f));
  const smallImg = scaled(canvasOf(orig), sw, sh);
  const smallMask = scaled(canvasOf(maskImg), sw, sh);
  {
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
  addGrain(orig, out, grown, cw, ch, Math.max(4, grow * 3));

  // patch = result where the soft mask is set
  let px0 = cw;
  let py0 = ch;
  let px1 = -1;
  let py1 = -1;
  for (let y = 0; y < ch; y++) {
    for (let x = 0; x < cw; x++) {
      if (soft[y * cw + x] < 1 / 255) continue;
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
      const i = (py0 + y) * cw + px0 + x;
      const o = (y * pw + x) * 4;
      patch.data[o] = out.data[i * 4];
      patch.data[o + 1] = out.data[i * 4 + 1];
      patch.data[o + 2] = out.data[i * 4 + 2];
      patch.data[o + 3] = Math.round(soft[i] * 255);
    }
  }
  const blob = await new Promise<Blob>((ok, fail) => canvasOf(patch).toBlob((b) => (b ? ok(b) : fail(new Error("PNG fehlgeschlagen"))), "image/png"));
  const { id } = await api<{ id: string }>("/api/patches", { method: "POST", headers: { "content-type": "image/png" }, body: blob });

  const rx0 = (cx0 + px0) / w;
  const ry0 = (cy0 + py0) / h;
  const rx1 = (cx0 + px0 + pw) / w;
  const ry1 = (cy0 + py0 + ph) / h;
  const cx = (rx0 + rx1) / 2;
  const cy = (ry0 + ry1) / 2;
  return {
    x: cx,
    y: cy,
    r: Math.max((rx1 - rx0) * w, (ry1 - ry0) * h) / 2 / Math.max(w, h),
    sx: cx,
    sy: cy,
    mode: "ai",
    feather: 0,
    opacity: 1,
    patch: id,
    rect: [rx0, ry0, rx1, ry1],
  };
}

const MODEL_EDGE = 640;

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
