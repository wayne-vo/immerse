import type { LibAsset } from "./api";
import { sigDistance } from "./sharpness";

/** Library filter bar, attribute/metadata filter. Persisted per browser. */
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

/**
 * Series: photos of the same camera taken one after another of the same subject.
 *  - up to SERIES_BURST_MS apart they belong together unless the pictures clearly differ (SERIES_SPLIT_BURST:
 *    a new subject, b/w against colour);
 *  - up to SERIES_GAP_MS apart only when both pictures are measured and look alike (SERIES_SPLIT), and the
 *    photo also still resembles the first one of the series (SERIES_DRIFT), so a whole session of similar
 *    shots does not become one long series.
 * sigDistance: handheld bursts ~0.1–0.25, a moving person ~0.3, unrelated pictures and b/w vs colour ≥ 1.
 */
const SERIES_BURST_MS = 3000;
const SERIES_GAP_MS = 30_000;
const SERIES_SPLIT_BURST = 0.6;
const SERIES_SPLIT = 0.4;
const SERIES_DRIFT = 0.55;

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
  const belongs = (x: (typeof sorted)[number]) => {
    const prev = run[run.length - 1];
    if (!prev || (x.a.camera ?? "") !== (prev.a.camera ?? "")) return false;
    const dt = x.t - prev.t;
    const d = x.a.sig && prev.a.sig ? sigDistance(x.a.sig, prev.a.sig) : null;
    if (dt <= SERIES_BURST_MS) return d === null || d <= SERIES_SPLIT_BURST;
    if (dt > SERIES_GAP_MS || d === null || d > SERIES_SPLIT) return false;
    const first = run[0].a.sig;
    return !first || sigDistance(x.a.sig!, first) <= SERIES_DRIFT;
  };
  for (const x of sorted) {
    if (run.length && !belongs(x)) close();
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
