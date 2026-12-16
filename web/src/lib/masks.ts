/**
 * AI selections for masks: the server (segment.py next to IOPaint) finds the subject, the sky or every
 * person in a 1024 px copy of the photo. The coarse result is fitted to the edges of the photo with a
 * guided filter at mask resolution and stored as a grey PNG (content-addressed, like AI patches), which the
 * recipe references. Preview and export decode the same PNG into the same layer.
 */
import { api } from "./api";
import { canvasOf, cropImage, toB64 } from "./ai";
import { maskSize, type MaskRasters } from "./engine/mask";
import type { Full } from "./engine/recipe";

const AI_EDGE = 1024;

export interface FoundMask {
  label: string;
  score: number;
  /** box in normalised source coordinates */
  box: [number, number, number, number];
  /** share of the photo */
  area: number;
  /** coverage at mask resolution */
  data: Float32Array;
}

let imgCache: { key: string; b64: string; w: number; h: number } | null = null;

/** Asks the server for the subject, the sky or the people (largest first). */
export async function findMasks(
  kind: "subject" | "sky" | "people",
  getData: () => Float32Array,
  w: number,
  h: number,
  key: string,
  /** sky and people also through fal.ai (SAM 3) */
  external = false,
): Promise<FoundMask[]> {
  if (imgCache?.key !== key) {
    const s = Math.min(1, AI_EDGE / Math.max(w, h));
    const big = canvasOf(cropImage(getData(), w, 0, 0, w, h));
    const small = document.createElement("canvas");
    small.width = Math.max(1, Math.round(w * s));
    small.height = Math.max(1, Math.round(h * s));
    const g = small.getContext("2d")!;
    g.imageSmoothingQuality = "high";
    g.drawImage(big, 0, 0, small.width, small.height);
    imgCache = { key, b64: toB64(small, "image/jpeg", 0.92), w: small.width, h: small.height };
  }
  const ext = external && kind !== "subject";
  const res = await api<{ w: number; h: number; masks: { label: string; score: number; box: number[]; area: number; png: string }[] }>(
    ext ? "/api/ext/masks" : "/api/ai/masks",
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ image: imgCache.b64, kind, w: imgCache.w, h: imgCache.h }),
    },
  );
  const { mw, mh } = maskSize(w, h);
  const guide = guideOf(getData(), w, h, mw, mh);
  const out: FoundMask[] = [];
  for (const m of res.masks) {
    const blob = await (await fetch(`data:image/png;base64,${m.png}`)).blob();
    let data = await greyOf(blob, mw, mh);
    // the panoptic model's masks are coarse (¼ of 640 px): fit them to the photo's edges; the subject model is finer
    data = refine(data, guide, mw, mh, kind === "subject" || ext ? 3 : 8, kind === "subject" || ext ? 2e-3 : 1e-3);
    // area and box from the fitted coverage, the same for both providers
    let n = 0;
    let x0 = mw;
    let y0 = mh;
    let x1 = 0;
    let y1 = 0;
    for (let y = 0; y < mh; y++)
      for (let x = 0; x < mw; x++)
        if (data[y * mw + x] > 0.5) {
          n++;
          if (x < x0) x0 = x;
          if (x > x1) x1 = x;
          if (y < y0) y0 = y;
          if (y > y1) y1 = y;
        }
    if (!n) continue;
    out.push({ label: m.label, score: m.score, area: n / (mw * mh), box: [x0 / mw, y0 / mh, (x1 + 1) / mw, (y1 + 1) / mh], data });
  }
  return out.sort((a, b) => b.area - a.area);
}

/** SAM selection (0/1 at source size, see ai.ts segment) → coverage at mask resolution, softened at the edge. */
export function fromSourceMask(m: Uint8Array, getData: () => Float32Array, w: number, h: number): Float32Array {
  const { mw, mh } = maskSize(w, h);
  const out = new Float32Array(mw * mh);
  for (let y = 0; y < mh; y++) {
    const sy = Math.min(h - 1, Math.floor(((y + 0.5) * h) / mh));
    for (let x = 0; x < mw; x++) out[y * mw + x] = m[sy * w + Math.min(w - 1, Math.floor(((x + 0.5) * w) / mw))];
  }
  return refine(out, guideOf(getData(), w, h, mw, mh), mw, mh, 3, 2e-3);
}

/** Union of coverages. */
export function union(list: Float32Array[]): Float32Array {
  const out = new Float32Array(list[0]?.length ?? 0);
  for (const a of list) for (let i = 0; i < out.length; i++) if (a[i] > out[i]) out[i] = a[i];
  return out;
}

/** Stores a coverage as a grey PNG; returns its id. */
export async function storeMask(data: Float32Array, mw: number, mh: number, rasters?: MaskRasters): Promise<string> {
  const img = new ImageData(mw, mh);
  for (let i = 0; i < data.length; i++) {
    const v = Math.round(Math.min(1, Math.max(0, data[i])) * 255);
    img.data[i * 4] = img.data[i * 4 + 1] = img.data[i * 4 + 2] = v;
    img.data[i * 4 + 3] = 255;
  }
  const blob = await new Promise<Blob | null>((ok) => canvasOf(img).toBlob(ok, "image/png"));
  if (!blob) throw new Error("Maske konnte nicht gespeichert werden");
  const { id } = await api<{ id: string }>("/api/patches", { method: "POST", headers: { "content-type": "image/png" }, body: blob });
  // the stored PNG is 8 bit: keep exactly what preview and export will decode
  const q = new Float32Array(data.length);
  for (let i = 0; i < q.length; i++) q[i] = Math.round(Math.min(1, Math.max(0, data[i])) * 255) / 255;
  rasterCache.set(`${id}|${mw}x${mh}`, Promise.resolve(q));
  rasters?.set(id, q);
  return id;
}

const rasterCache = new Map<string, Promise<Float32Array>>();

/** Loads every AI selection the recipe's masks use, at the mask size for a w × h source. */
export async function loadMaskRasters(r: Full, w: number, h: number, into: MaskRasters = new Map()): Promise<MaskRasters> {
  const { mw, mh } = maskSize(w, h);
  const ids = [...new Set(r.masks.flatMap((m) => m.comps.map((c) => c.mask).filter((x): x is string => !!x)))];
  await Promise.all(
    ids
      .filter((id) => into.get(id)?.length !== mw * mh)
      .map(async (id) => {
        const k = `${id}|${mw}x${mh}`;
        let p = rasterCache.get(k);
        if (!p) {
          p = (async () => {
            const res = await fetch(`/api/patches/${id}`);
            if (!res.ok) throw new Error("Maske nicht gefunden");
            return greyOf(await res.blob(), mw, mh);
          })();
          rasterCache.set(k, p);
          p.catch(() => rasterCache.delete(k));
        }
        try {
          into.set(id, await p);
        } catch {
          /* missing: the part stays empty */
        }
      }),
  );
  return into;
}

async function greyOf(blob: Blob, w: number, h: number): Promise<Float32Array> {
  const bmp = await createImageBitmap(blob, { premultiplyAlpha: "none", colorSpaceConversion: "none" });
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  const g = c.getContext("2d", { willReadFrequently: true })!;
  g.imageSmoothingQuality = "high";
  g.drawImage(bmp, 0, 0, w, h);
  bmp.close();
  const d = g.getImageData(0, 0, w, h).data;
  const out = new Float32Array(w * h);
  // grey PNG (opaque) or white on transparent: both read as R × alpha
  for (let i = 0; i < out.length; i++) out[i] = (d[i * 4] * d[i * 4 + 3]) / (255 * 255);
  return out;
}

/** Perceptual luminance of the source at mask size (the guide for the edge fit). */
function guideOf(data: Float32Array, w: number, h: number, mw: number, mh: number) {
  const g = new Float32Array(mw * mh);
  for (let y = 0; y < mh; y++) {
    const y0 = Math.floor((y * h) / mh);
    const y1 = Math.max(y0 + 1, Math.floor(((y + 1) * h) / mh));
    for (let x = 0; x < mw; x++) {
      const x0 = Math.floor((x * w) / mw);
      const x1 = Math.max(x0 + 1, Math.floor(((x + 1) * w) / mw));
      // average of a 2 × 2 sample of the covered block is enough for a guide
      let s = 0;
      let n = 0;
      for (const sy of [y0, Math.min(h - 1, y1 - 1)])
        for (const sx of [x0, Math.min(w - 1, x1 - 1)]) {
          const i = (sy * w + sx) * 3;
          s += 0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2];
          n++;
        }
      g[y * mw + x] = Math.sqrt(Math.max(0, s / n));
    }
  }
  return g;
}

function boxBlur(a: Float32Array, w: number, h: number, r: number): Float32Array {
  const t = new Float32Array(a.length);
  const out = new Float32Array(a.length);
  const k = 1 / (2 * r + 1);
  for (let y = 0; y < h; y++) {
    const o = y * w;
    let s = 0;
    for (let x = -r; x <= r; x++) s += a[o + Math.min(w - 1, Math.max(0, x))];
    for (let x = 0; x < w; x++) {
      t[o + x] = s * k;
      s += a[o + Math.min(w - 1, x + r + 1)] - a[o + Math.max(0, x - r)];
    }
  }
  for (let x = 0; x < w; x++) {
    let s = 0;
    for (let y = -r; y <= r; y++) s += t[Math.min(h - 1, Math.max(0, y)) * w + x];
    for (let y = 0; y < h; y++) {
      out[y * w + x] = s * k;
      s += t[Math.min(h - 1, y + r + 1) * w + x] - t[Math.max(0, y - r) * w + x];
    }
  }
  return out;
}

/** Guided filter: moves the soft edge of `p` onto the edges of the guide image. */
export function refine(p: Float32Array, I: Float32Array, w: number, h: number, r: number, eps: number): Float32Array {
  const n = p.length;
  const II = new Float32Array(n);
  const Ip = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    II[i] = I[i] * I[i];
    Ip[i] = I[i] * p[i];
  }
  const mI = boxBlur(I, w, h, r);
  const mp = boxBlur(p, w, h, r);
  const mII = boxBlur(II, w, h, r);
  const mIp = boxBlur(Ip, w, h, r);
  const a = new Float32Array(n);
  const b = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const v = mII[i] - mI[i] * mI[i];
    a[i] = (mIp[i] - mI[i] * mp[i]) / (v + eps);
    b[i] = mp[i] - a[i] * mI[i];
  }
  const ma = boxBlur(a, w, h, r);
  const mb = boxBlur(b, w, h, r);
  const q = new Float32Array(n);
  for (let i = 0; i < n; i++) q[i] = Math.min(1, Math.max(0, ma[i] * I[i] + mb[i]));
  return q;
}
