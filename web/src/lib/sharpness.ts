/**
 * Focus score of a photo, measured in the browser from Immich's preview (about 1440 px) and stored on the
 * server. Score = mean absolute Laplacian in the sharpest tenth of the image tiles (gray 0–255, long edge
 * 1024 px, after a light 1-2-1 blur against noise). Only the sharpest tiles count, so a sharp subject in front of a soft background still scores
 * high; a missed focus or camera shake lowers all of them.
 */
import { api } from "./api";
import { getState, setState } from "./store";

const EDGE = 1024;
const GRID = 16;

export function focusScore(data: Uint8ClampedArray, w: number, h: number): number {
  const g = new Float32Array(w * h);
  for (let i = 0, p = 0; i < g.length; i++, p += 4) g[i] = 0.299 * data[p] + 0.587 * data[p + 1] + 0.114 * data[p + 2];
  smooth(g, w, h);
  const tw = Math.ceil(w / GRID);
  const th = Math.ceil(h / GRID);
  const sum = new Float64Array(GRID * GRID);
  const cnt = new Uint32Array(GRID * GRID);
  for (let y = 1; y < h - 1; y++) {
    const ty = Math.floor(y / th) * GRID;
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      const l = Math.abs(4 * g[i] - g[i - 1] - g[i + 1] - g[i - w] - g[i + w]);
      const t = ty + Math.floor(x / tw);
      sum[t] += l;
      cnt[t]++;
    }
  }
  const tiles: number[] = [];
  for (let t = 0; t < sum.length; t++) if (cnt[t] > 50) tiles.push(sum[t] / cnt[t]);
  tiles.sort((a, b) => b - a);
  const top = tiles.slice(0, Math.max(1, Math.round(tiles.length * 0.1)));
  return top.reduce((a, b) => a + b, 0) / top.length;
}

/** 1-2-1 binomial blur in place: takes most sensor noise out of the Laplacian, keeps real edges. */
function smooth(g: Float32Array, w: number, h: number) {
  const t = new Float32Array(g.length);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      t[i] = (g[x > 0 ? i - 1 : i] + 2 * g[i] + g[x < w - 1 ? i + 1 : i]) / 4;
    }
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      g[i] = (t[y > 0 ? i - w : i] + 2 * t[i] + t[y < h - 1 ? i + w : i]) / 4;
    }
}

async function measureOne(id: string): Promise<number> {
  const res = await fetch(`/api/assets/${id}/thumb?size=preview`, { credentials: "same-origin" });
  if (!res.ok) throw new Error(`Vorschau ${res.status}`);
  const bmp = await createImageBitmap(await res.blob());
  const k = Math.min(1, EDGE / Math.max(bmp.width, bmp.height));
  const w = Math.max(8, Math.round(bmp.width * k));
  const h = Math.max(8, Math.round(bmp.height * k));
  const canvas = new OffscreenCanvas(w, h);
  const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
  ctx.drawImage(bmp, 0, 0, w, h);
  bmp.close();
  return focusScore(ctx.getImageData(0, 0, w, h).data, w, h);
}

// ---- Queue ----------------------------------------------------------------------------------

const queue: string[] = [];
const queued = new Set<string>();
let running = 0;
let done = 0;
let pending: Record<string, number> = {};
let flushTimer: ReturnType<typeof setTimeout> | null = null;
const subs = new Set<() => void>();

let progress = { left: 0, done: 0 };
/** Progress of the measuring queue (for the filter bar); stable object between changes. */
export const sharpProgress = () => progress;
export function onSharpProgress(f: () => void) {
  subs.add(f);
  return () => void subs.delete(f);
}
const notify = () => {
  progress = { left: queue.length + running, done };
  subs.forEach((f) => f());
};

function flush() {
  flushTimer = null;
  const scores = pending;
  pending = {};
  if (!Object.keys(scores).length) return;
  // show the scores right away (badges, series, filters)
  setState((s) => ({ assets: s.assets.map((a) => (a.id in scores ? { ...a, sharp: Math.round(scores[a.id] * 1000) / 1000 } : a)) }));
  void api("/api/assets/sharpness", { method: "PUT", json: { scores } }).catch(() => undefined);
}

function pump() {
  while (running < 2 && queue.length) {
    const id = queue.shift()!;
    running++;
    void measureOne(id)
      .then((v) => {
        pending[id] = v;
        if (!flushTimer) flushTimer = setTimeout(flush, 600);
      })
      .catch(() => undefined)
      .finally(() => {
        running--;
        done++;
        queued.delete(id);
        notify();
        pump();
      });
  }
  notify();
}

/** Measures the photos that have no score yet. `first` jumps the queue (the photo on screen). */
export function measure(ids: string[], first = false) {
  const known = new Map(getState().assets.map((a) => [a.id, a.sharp]));
  const todo = ids.filter((id) => known.get(id) === null && !queued.has(id) && !(id in pending));
  if (!todo.length) return;
  if (!queue.length && !running) done = 0;
  for (const id of todo) queued.add(id);
  if (first) queue.unshift(...todo);
  else queue.push(...todo);
  pump();
}
