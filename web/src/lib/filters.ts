import type { LibAsset } from "./api";
import { sigDistance } from "./sharpness";

/** Library filter bar, like the attribute/metadata filter in Lightroom. Persisted per browser. */
export interface Filters {
  /** all | picked | unflagged | rejected | keep (everything except rejected) */
  flag: "all" | "picked" | "unflagged" | "rejected" | "keep";
  /** "all", "0" (no stars), ">=n" or "=n" */
  rating: string;
  edited: "all" | "yes" | "no";
  /** Camera name, "" = all. */
  camera: string;
  /** Series (bursts) collapsed to their sharpest photo. */
  bestOnly: boolean;
  /** Only photos that look out of focus. */
  blurry: boolean;
}

export const DEFAULT_FILTERS: Filters = { flag: "all", rating: "all", edited: "all", camera: "", bestOnly: false, blurry: false };

export const filtersActive = (f: Filters) =>
  f.flag !== "all" || f.rating !== "all" || f.edited !== "all" || !!f.camera || f.bestOnly || f.blurry;

// ---- Series (bursts) ------------------------------------------------------------------------

/** Photos of the same camera taken at most this far apart belong to one series … */
const SERIES_GAP_MS = 3000;
/**
 * … unless their pictures differ more than this (sigDistance): a new pose or framing, or b/w against colour,
 * starts a new series. Handheld bursts stay below ~0.2, unrelated pictures and b/w vs colour reach 1.
 */
const SERIES_SPLIT = 0.3;

export interface SeriesInfo {
  /** Id of the series (its first photo). */
  key: string;
  ids: string[];
  /** Sharpest photo, once at least two photos of the series are measured. */
  best: string | null;
  /** Highest focus score in the series. */
  max: number | null;
}

let seriesMemo: { assets: LibAsset[]; map: Map<string, SeriesInfo> } | null = null;

/** Series of the loaded assets: id → series (only photos that belong to one with 2+ photos). */
export function seriesMap(assets: LibAsset[]): Map<string, SeriesInfo> {
  if (seriesMemo?.assets === assets) return seriesMemo.map;
  const sorted = assets
    .map((a) => ({ a, t: Date.parse(a.date) }))
    .filter((x) => Number.isFinite(x.t))
    .sort((x, y) => x.t - y.t);
  const map = new Map<string, SeriesInfo>();
  let run: typeof sorted = [];
  const close = () => {
    if (run.length >= 2) {
      const measured = run.filter((x) => x.a.sharp !== null);
      let best: LibAsset | null = null;
      for (const x of measured) if (!best || (x.a.sharp ?? 0) > (best.sharp ?? 0)) best = x.a;
      const info: SeriesInfo = {
        key: run[0].a.id,
        ids: run.map((x) => x.a.id),
        best: measured.length >= 2 ? best!.id : null,
        max: best?.sharp ?? null,
      };
      for (const x of run) map.set(x.a.id, info);
    }
    run = [];
  };
  for (const x of sorted) {
    const prev = run[run.length - 1];
    if (
      prev &&
      (x.t - prev.t > SERIES_GAP_MS ||
        (x.a.camera ?? "") !== (prev.a.camera ?? "") ||
        (x.a.sig && prev.a.sig && sigDistance(x.a.sig, prev.a.sig) > SERIES_SPLIT))
    )
      close();
    run.push(x);
  }
  close();
  seriesMemo = { assets, map };
  return map;
}

// ---- Focus ----------------------------------------------------------------------------------

/**
 * Below this score a single photo counts as possibly out of focus (score: see lib/sharpness.ts). Inside
 * a series the photo is compared with the sharpest one instead, which is far more reliable.
 */
export const BLUR_ABS = 3;
export const BLUR_REL = 0.6;

export function isBlurry(a: LibAsset, series?: SeriesInfo) {
  if (a.sharp === null) return false;
  if (series?.max && series.best) return a.sharp < series.max * BLUR_REL;
  return a.sharp < BLUR_ABS;
}

// ---- Filtering ------------------------------------------------------------------------------

function ratingOk(r: number, f: string) {
  if (f === "all") return true;
  if (f === "0") return r === 0;
  const n = Number(f.replace(/[>=]/g, ""));
  return f.startsWith(">=") ? r >= n : r === n;
}

export function applyFilters(list: LibAsset[], f: Filters, all: LibAsset[]): LibAsset[] {
  if (!filtersActive(f)) return list;
  const series = f.bestOnly || f.blurry ? seriesMap(all) : null;
  return list.filter((a) => {
    if (f.flag === "picked" && a.flag !== 1) return false;
    if (f.flag === "unflagged" && a.flag !== 0) return false;
    if (f.flag === "rejected" && a.flag !== -1) return false;
    if (f.flag === "keep" && a.flag === -1) return false;
    if (!ratingOk(a.rating ?? 0, f.rating)) return false;
    if (f.edited === "yes" && !a.edited) return false;
    if (f.edited === "no" && a.edited) return false;
    if (f.camera && a.camera !== f.camera) return false;
    if (series) {
      const s = series.get(a.id);
      // until a series is measured, its first photo stands in for it
      if (f.bestOnly && s && (s.best ? s.best !== a.id : s.key !== a.id)) return false;
      if (f.blurry && !isBlurry(a, s)) return false;
    }
    return true;
  });
}
