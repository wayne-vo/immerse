/**
 * Finalizing in the browser: full-size develop → render with the recipe → JPEG → server.
 * The server then copies the metadata, uploads to Immich and moves the original to the Immich trash.
 */
import { loadPatches } from "./ai";
import { api, lensFor, type AssetInfo, type Job } from "./api";
import { outputSize } from "./engine/geo";
import { applySpots } from "./engine/heal";
import { activeMasks, maskLayer, maskSize } from "./engine/mask";
import { loadMaskRasters } from "./masks";
import { full, type Recipe } from "./engine/recipe";
import { Renderer } from "./engine/renderer";
import { loadSource } from "./engine/source";

export interface RenderOptions {
  /** Longest edge of the result in pixels; 0 = full size. */
  longEdge?: number;
  type?: "image/jpeg" | "image/png";
  /** JPEG quality 1–100. */
  quality?: number;
  /** Largest source edge to develop (memory limit of phones/tablets); default: no limit. */
  maxSource?: number;
  onStep?: (s: string) => void;
}

/** Renders a photo with its recipe into an image file, in full size or scaled down. */
export async function renderImage(id: string, recipe: Recipe | null, opt: RenderOptions = {}): Promise<Blob> {
  const { onStep, longEdge = 0, type = "image/jpeg", quality = 92, maxSource = 100000 } = opt;
  const r = full(recipe);
  // A smaller result often fits into the editing copy (RAW: half size) – much faster than developing in full.
  let src = longEdge ? await loadSource(id, "half", maxSource) : null;
  let origLong = 0;
  if (src?.reduced) {
    const info = await api<AssetInfo>(`/api/assets/${id}/info`).catch(() => null);
    origLong = Math.max(info?.width ?? 0, info?.height ?? 0) || (src.kind === "raw" ? 2 * Math.max(src.w, src.h) : 0);
    const o = outputSize(r.geo, src.w, src.h, true);
    if (Math.max(o.w, o.h) < longEdge) src = null;
  }
  if (!src) {
    onStep?.("Entwickle in voller Größe");
    const s = await loadSource(id, "full", maxSource);
    if (s.reduced) {
      const info = await api<AssetInfo>(`/api/assets/${id}/info`).catch(() => null);
      origLong = Math.max(info?.width ?? 0, info?.height ?? 0, s.w, s.h);
    } else origLong = 0;
    src = s;
  }
  let data = src.data;
  if (r.spots.length) {
    onStep?.("Retusche");
    data = new Float32Array(src.data);
    applySpots(data, src.w, src.h, r.spots, await loadPatches(r.spots));
  }
  onStep?.("Rendere");
  const canvas = new OffscreenCanvas(1, 1);
  const ren = new Renderer(canvas);
  try {
    ren.setSource(src, data);
    const ms = activeMasks(r);
    if (ms.length) {
      onStep?.("Masken");
      const rasters = await loadMaskRasters(r, src.w, src.h);
      const { mw, mh } = maskSize(src.w, src.h);
      ren.setMasks(mw, mh, ms.map((m, i) => ({ key: String(i), data: () => maskLayer(m, mw, mh, rasters) })));
    }
    if (r.lens.profile) ren.setLens((await lensFor(id, r.lens.name)).profile);
    const { w, h } = ren.outputSize(r);
    ren.render(r, { width: w, height: h, fullLong: Math.max(origLong, src.w, src.h) });
    const scale = longEdge ? Math.min(1, longEdge / Math.max(w, h)) : 1;
    onStep?.(type === "image/png" ? "Speichere PNG" : "Speichere JPEG");
    // WebGL draws bottom-up; convertToBlob of a WebGL OffscreenCanvas already returns it upright.
    if (scale >= 1) return await canvas.convertToBlob({ type, quality: quality / 100 });
    onStep?.("Verkleinere");
    return await downscale(canvas, Math.max(1, Math.round(w * scale)), Math.max(1, Math.round(h * scale))).convertToBlob({ type, quality: quality / 100 });
  } finally {
    ren.dispose();
  }
}

/** Halves step by step (box-like, no aliasing), then the last step to the exact size. */
function downscale(from: OffscreenCanvas, tw: number, th: number): OffscreenCanvas {
  let cur: OffscreenCanvas = from;
  for (;;) {
    const w = cur.width / 2 >= tw ? Math.round(cur.width / 2) : tw;
    const h = cur.height / 2 >= th ? Math.round(cur.height / 2) : th;
    const next = new OffscreenCanvas(w, h);
    const ctx = next.getContext("2d")!;
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(cur, 0, 0, w, h);
    cur = next;
    if (w === tw && h === th) return cur;
  }
}

export function renderJpeg(id: string, recipe: Recipe | null, quality: number, onStep?: (s: string) => void): Promise<Blob> {
  return renderImage(id, recipe, { quality, onStep });
}

export async function finalizeOne(id: string, name: string, recipe: Recipe | null, quality: number, onStep?: (s: string) => void): Promise<Job> {
  const blob = await renderJpeg(id, recipe, quality, onStep);
  onStep?.("Übergebe an den Server");
  return api<Job>(`/api/finalize/${id}?name=${encodeURIComponent(name)}`, {
    method: "POST",
    headers: { "content-type": "image/jpeg" },
    body: blob,
  });
}
