/**
 * Keeps the editing copies of the photos next to the open one ready, so stepping left/right in Develop
 * shows them at once (no "Übertrage"). One download at a time, the direction of travel first; entries
 * that are no longer neighbours are aborted/dropped. Memory is capped per layout (a 24 MP RAW at half
 * size is ~70 MB as floats).
 */
import { api } from "../api";
import type { Layout } from "../layout";
import { loadSource, type Source } from "./source";

type Recipe = Record<string, unknown> | null;

interface Entry {
  id: string;
  edge: number;
  src: Source | null;
  promise: Promise<Source>;
  ctrl: AbortController;
  progress: number;
  listeners: Set<(p: number) => void>;
}

const entries = new Map<string, Entry>();
/** last known recipe per photo (saved by Develop, fetched by the prefetch) */
const recipes = new Map<string, Recipe>();
let queue: string[] = [];
let busy = false;
let wanted = new Set<string>();
let prefetchEdge = 0;

/** bytes of decoded sources kept besides the open photo */
export const PREFETCH_BUDGET: Record<Layout, number> = {
  desktop: 900 * 2 ** 20,
  tablet: 450 * 2 ** 20,
  phone: 220 * 2 ** 20,
};

const bytes = (e: Entry) => e.src?.data.byteLength ?? 0;

function start(id: string, edge: number): Entry {
  const ctrl = new AbortController();
  const e: Entry = { id, edge, src: null, promise: null!, ctrl, progress: 0, listeners: new Set() };
  e.promise = loadSource(id, "half", edge, ctrl.signal, (p) => {
    e.progress = p;
    e.listeners.forEach((f) => f(p));
  }).then(
    (s) => {
      e.src = s;
      return s;
    },
    (err) => {
      if (entries.get(id) === e) entries.delete(id);
      throw err;
    },
  );
  // nobody may be waiting for a background load
  e.promise.catch(() => {});
  entries.set(id, e);
  return e;
}

/** A decoded editing copy that is ready right now (no waiting). */
export function cachedSource(id: string, edge: number): Source | null {
  const e = entries.get(id);
  return e?.src && e.edge === edge ? e.src : null;
}

/** The editing copy of the open photo: joins a running prefetch instead of downloading twice. */
export function openSource(id: string, edge: number, signal: AbortSignal, onProgress?: (p: number) => void): Promise<Source> {
  let e = entries.get(id);
  if (e && e.edge !== edge) {
    e.ctrl.abort();
    entries.delete(id);
    e = undefined;
  }
  if (!e) e = start(id, edge);
  wanted.add(id);
  queue = queue.filter((q) => q !== id);
  const entry = e;
  if (onProgress) {
    onProgress(entry.progress);
    entry.listeners.add(onProgress);
  }
  return new Promise<Source>((resolve, reject) => {
    const off = () => onProgress && entry.listeners.delete(onProgress);
    signal.addEventListener("abort", () => {
      off();
      reject(new DOMException("aborted", "AbortError"));
    });
    entry.promise.then(
      (s) => {
        off();
        resolve(s);
      },
      (err) => {
        off();
        reject(err);
      },
    );
  });
}

export function cachedRecipe(id: string): Recipe | undefined {
  return recipes.get(id);
}

export function rememberRecipe(id: string, r: Recipe) {
  recipes.set(id, r);
}

// paste/sync/presets change recipes elsewhere: fetch them fresh next time
window.addEventListener("immerse:recipes-changed", (e) => {
  for (const id of (e as CustomEvent<string[]>).detail ?? []) recipes.delete(id);
});

/**
 * The open photo and its neighbours (nearest first, direction of travel first). Everything else is
 * aborted or dropped; neighbours are loaded one after another while the budget allows.
 */
export function prefetchAround(current: string, neighbours: string[], edge: number, budget: number) {
  prefetchEdge = edge;
  wanted = new Set([current, ...neighbours]);
  for (const [id, e] of entries) {
    if (wanted.has(id)) continue;
    e.ctrl.abort();
    entries.delete(id);
  }
  // keep what fits: the open photo always, then neighbours in order
  let used = 0;
  const keep: string[] = [];
  for (const id of neighbours) {
    const e = entries.get(id);
    const size = e?.src ? bytes(e) : (entries.get(current)?.src ? bytes(entries.get(current)!) : 80 * 2 ** 20);
    if (used + size > budget) {
      if (e) {
        e.ctrl.abort();
        entries.delete(id);
      }
      continue;
    }
    used += size;
    keep.push(id);
  }
  queue = keep.filter((id) => !entries.has(id));
  pump();
}

/** Drop everything (leaving Develop): frees the memory. */
export function clearPrefetch() {
  for (const e of entries.values()) e.ctrl.abort();
  entries.clear();
  queue = [];
  wanted = new Set();
}

function pump() {
  if (busy) return;
  const id = queue.shift();
  if (!id) return;
  if (entries.has(id) || !wanted.has(id)) return pump();
  busy = true;
  const e = start(id, prefetchEdge);
  const rec = recipes.has(id)
    ? Promise.resolve()
    : api<{ recipe: Recipe }>(`/api/recipes/${id}`).then(
        (x) => void (!recipes.has(id) && recipes.set(id, x.recipe)),
        () => {},
      );
  void Promise.allSettled([e.promise, rec]).then(() => {
    busy = false;
    // give the open photo's render a moment before decoding the next one on the main thread
    window.setTimeout(pump, 50);
  });
}
