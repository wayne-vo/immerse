/**
 * Finalizing in the browser: full-size develop → render with the recipe → JPEG → server.
 * The server then copies the metadata, uploads to Immich and moves the original to the Immich trash.
 */
import { loadPatches } from "./ai";
import { api, lensFor, type Job } from "./api";
import { applySpots } from "./engine/heal";
import { activeMasks, maskLayer, maskSize } from "./engine/mask";
import { loadMaskRasters } from "./masks";
import { full, type Recipe } from "./engine/recipe";
import { Renderer } from "./engine/renderer";
import { loadSource } from "./engine/source";

export async function renderJpeg(id: string, recipe: Recipe | null, quality: number, onStep?: (s: string) => void): Promise<Blob> {
  onStep?.("Entwickle in voller Größe");
  const src = await loadSource(id, "full", 100000);
  const r = full(recipe);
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
    ren.render(r, { width: w, height: h, fullLong: Math.max(src.w, src.h) });
    onStep?.("Speichere JPEG");
    // WebGL draws bottom-up; convertToBlob of a WebGL OffscreenCanvas already returns it upright.
    return await canvas.convertToBlob({ type: "image/jpeg", quality: quality / 100 });
  } finally {
    ren.dispose();
  }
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
