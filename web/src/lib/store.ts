import { useSyncExternalStore } from "react";
import type { LibAsset, Scope } from "./api";
import type { Group, Recipe } from "./engine/recipe";
import { applyFilters, DEFAULT_FILTERS, type Filters } from "./filters";

export interface AppState {
  module: "library" | "develop";
  scope: Scope;
  /** Assets of the current scope, in grid/filmstrip order. */
  assets: LibAsset[];
  selection: string[];
  current: string | null;
  /** Selection anchor for shift-click. */
  anchor: string | null;
  clipboard: { recipe: Recipe; groups: Group[] } | null;
  rawOnly: boolean;
  settingsOpen: boolean;
  /** Touch: taps select instead of opening the photo. */
  selectMode: boolean;
  /** Library filter bar (flags, stars, edited, camera, series, focus). */
  filters: Filters;
  /** Culling: jump to the next photo after a rating or flag (Caps Lock toggles it). */
  autoAdvance: boolean;
  /** Full-screen culling views over the library: one photo (loupe) or 2–4 side by side (compare). */
  view: "grid" | "loupe" | "compare" | "series";
  /** Where the loupe and compare go back to (the series overview opens them too). */
  back: "grid" | "series";
  compareIds: string[];
  /** Photo info card (shooting data), key I. */
  infoOpen: boolean;
  /** Photo shown in the info card; null = follows `current`. */
  infoId: string | null;
}

function loadScope(): Scope {
  try {
    const s = JSON.parse(localStorage.getItem("immerse.scope") ?? "null") as Scope | null;
    if (s && s.kind) return s;
  } catch {
    /* ignore */
  }
  return { kind: "all" };
}

let state: AppState = {
  module: "library",
  scope: loadScope(),
  assets: [],
  selection: [],
  current: null,
  anchor: null,
  clipboard: (() => {
    try {
      return JSON.parse(localStorage.getItem("immerse.clipboard") ?? "null");
    } catch {
      return null;
    }
  })(),
  rawOnly: localStorage.getItem("immerse.rawOnly") === "1",
  settingsOpen: false,
  selectMode: false,
  filters: (() => {
    try {
      return { ...DEFAULT_FILTERS, ...JSON.parse(localStorage.getItem("immerse.filters") ?? "{}") } as Filters;
    } catch {
      return DEFAULT_FILTERS;
    }
  })(),
  autoAdvance: localStorage.getItem("immerse.autoAdvance") === "1",
  view: "grid",
  back: "grid",
  compareIds: [],
  infoOpen: false,
  infoId: null,
};

const subs = new Set<() => void>();

export function setState(patch: Partial<AppState> | ((s: AppState) => Partial<AppState>)) {
  const p = typeof patch === "function" ? patch(state) : patch;
  state = { ...state, ...p };
  if ("scope" in p) localStorage.setItem("immerse.scope", JSON.stringify(state.scope));
  if ("clipboard" in p) localStorage.setItem("immerse.clipboard", JSON.stringify(state.clipboard));
  if ("rawOnly" in p) localStorage.setItem("immerse.rawOnly", state.rawOnly ? "1" : "0");
  if ("filters" in p) localStorage.setItem("immerse.filters", JSON.stringify(state.filters));
  if ("autoAdvance" in p) localStorage.setItem("immerse.autoAdvance", state.autoAdvance ? "1" : "0");
  subs.forEach((f) => f());
}

export const getState = () => state;

export function useApp<T>(sel: (s: AppState) => T): T {
  return useSyncExternalStore(
    (f) => {
      subs.add(f);
      return () => subs.delete(f);
    },
    () => sel(state),
  );
}

let visMemo: { assets: LibAsset[]; rawOnly: boolean; filters: Filters; scope: Scope; out: LibAsset[] } | null = null;

/** Visible assets: RAW switch, the "Bearbeitet" scope and the filter bar. Cached (stable for React). */
export function visibleAssets(s: AppState) {
  const m = visMemo;
  if (m && m.assets === s.assets && m.rawOnly === s.rawOnly && m.filters === s.filters && m.scope === s.scope) return m.out;
  // "Bearbeitet" drops a photo as soon as it is reset (the list itself only reloads with the scope)
  const base = s.assets.filter((a) => (!s.rawOnly || a.raw) && (s.scope.kind !== "edited" || a.edited));
  const out = applyFilters(base, s.filters, s.assets);
  visMemo = { assets: s.assets, rawOnly: s.rawOnly, filters: s.filters, scope: s.scope, out };
  return out;
}

/** Selection handling: click = only this, ⌘/Ctrl = toggle, Shift = range. */
export function selectClick(id: string, e: { metaKey: boolean; ctrlKey: boolean; shiftKey: boolean }) {
  const s = state;
  const list = visibleAssets(s).map((a) => a.id);
  if (e.shiftKey && s.anchor) {
    const a = list.indexOf(s.anchor);
    const b = list.indexOf(id);
    if (a >= 0 && b >= 0) {
      const range = list.slice(Math.min(a, b), Math.max(a, b) + 1);
      setState({ selection: Array.from(new Set([...(e.metaKey || e.ctrlKey ? s.selection : []), ...range])), current: id });
      return;
    }
  }
  if (e.metaKey || e.ctrlKey) {
    const has = s.selection.includes(id);
    const sel = has ? s.selection.filter((x) => x !== id) : [...s.selection, id];
    setState({ selection: sel, current: has ? (sel[sel.length - 1] ?? s.current) : id, anchor: id });
    return;
  }
  setState({ selection: [id], current: id, anchor: id });
}

/** Targets for bulk actions: the selection, or the current photo. */
export function targets(): string[] {
  const s = state;
  if (s.selection.length) return s.selection;
  return s.current ? [s.current] : [];
}

/** Drops photos a filter hides from the selection (bulk actions only touch what is shown). */
export function pruneSelection() {
  const shown = new Set(visibleAssets(state).map((a) => a.id));
  if (state.selection.every((id) => shown.has(id))) return;
  const selection = state.selection.filter((id) => shown.has(id));
  setState({ selection, current: state.current && shown.has(state.current) ? state.current : (selection[0] ?? visibleAssets(state)[0]?.id ?? null) });
}
