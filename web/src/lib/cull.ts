/**
 * Culling actions like Lightroom: star ratings (0–5, stored in Immich), pick/reject flags (Immerse),
 * auto-advance, series and the Immich trash for rejected photos.
 */
import { api, type LibAsset } from "./api";
import { seriesMap } from "./filters";
import { getState, pruneSelection, setState, targets, visibleAssets } from "./store";
import { qc } from "./query";
import { toast } from "../components/ui";

/** Photos a rating key applies to: the photo on screen in loupe, compare and Develop, else the selection. */
export function cullTargets(): string[] {
  const s = getState();
  if (s.view !== "grid" || s.module === "develop") return s.current ? [s.current] : [];
  return targets();
}

// ---- Undo -----------------------------------------------------------------------------------

type UndoStep = { label: string; field: "flag" | "rating"; old: Map<string, number> };
const undoStack: UndoStep[] = [];

function remember(label: string, field: "flag" | "rating", ids: string[]) {
  const set = new Set(ids);
  const old = new Map(getState().assets.filter((a) => set.has(a.id)).map((a) => [a.id, field === "flag" ? a.flag : (a.rating ?? 0)]));
  undoStack.push({ label, field, old });
  if (undoStack.length > 50) undoStack.shift();
}

/** Takes back the last rating or flag change (also a whole "Serien vorsortieren"). */
export async function undo() {
  const step = undoStack.pop();
  if (!step) return toast("Nichts rückgängig zu machen");
  const byValue = new Map<number, string[]>();
  for (const [id, v] of step.old) byValue.set(v, [...(byValue.get(v) ?? []), id]);
  for (const [v, ids] of byValue) patch(ids, step.field === "flag" ? { flag: v } : { rating: v });
  try {
    for (const [v, ids] of byValue)
      await api(step.field === "flag" ? "/api/assets/flag" : "/api/assets/rating", { method: "PUT", json: step.field === "flag" ? { ids, flag: v } : { ids, rating: v } });
    toast(`Rückgängig: ${step.label}`);
  } catch (err) {
    toast(`Rückgängig fehlgeschlagen: ${(err as Error).message}`, "error");
  }
}

export const undoAction = { label: "Rückgängig", run: () => void undo() };

function patch(ids: string[], p: Partial<LibAsset>) {
  const set = new Set(ids);
  setState((s) => ({ assets: s.assets.map((a) => (set.has(a.id) ? { ...a, ...p } : a)) }));
}

/**
 * Keeps the current photo sensible after a change: with `advance` it moves to the next photo; when a
 * filter hides the current photo it moves on as well (to the next one still shown).
 */
function follow(before: LibAsset[], advance: boolean) {
  const s = getState();
  if (s.view === "compare") return;
  const now = visibleAssets(s);
  const shown = new Set(now.map((a) => a.id));
  const i = before.findIndex((a) => a.id === s.current);
  if (i < 0 || (!advance && shown.has(s.current!))) return pruneSelection();
  const next = before.slice(i + 1).find((a) => shown.has(a.id)) ?? [...before.slice(0, i)].reverse().find((a) => shown.has(a.id));
  if (next) setState({ current: next.id, selection: [next.id], anchor: next.id });
}

const wantsAdvance = (e?: { shiftKey?: boolean; capsLock?: boolean }) => !!(getState().autoAdvance || e?.shiftKey || e?.capsLock);

export async function setRating(ids: string[], rating: number, e?: { shiftKey?: boolean; capsLock?: boolean }) {
  if (!ids.length) return;
  const before = visibleAssets(getState());
  const old = new Map(getState().assets.map((a) => [a.id, a.rating]));
  remember(rating ? `${rating} Sterne` : "Sterne entfernt", "rating", ids);
  patch(ids, { rating });
  if (ids.length > 1) toast(rating ? `${ids.length} Fotos: ${"★".repeat(rating)}` : `${ids.length} Fotos: Sterne entfernt`, "info", undoAction);
  follow(before, ids.length === 1 && wantsAdvance(e));
  try {
    await api("/api/assets/rating", { method: "PUT", json: { ids, rating } });
  } catch (err) {
    setState((s) => ({ assets: s.assets.map((a) => (ids.includes(a.id) ? { ...a, rating: old.get(a.id) ?? null } : a)) }));
    toast(`Bewertung nicht gespeichert: ${(err as Error).message}`, "error");
  }
}

export async function setFlag(ids: string[], flag: number, e?: { shiftKey?: boolean; capsLock?: boolean }) {
  if (!ids.length) return;
  const before = visibleAssets(getState());
  const old = new Map(getState().assets.map((a) => [a.id, a.flag]));
  const label = flag === 1 ? "Markiert" : flag === -1 ? "Abgelehnt" : "Markierung aufgehoben";
  remember(label, "flag", ids);
  patch(ids, { flag });
  if (ids.length > 1) toast(`${ids.length} Fotos: ${label}`, "info", undoAction);
  follow(before, ids.length === 1 && wantsAdvance(e));
  try {
    await api("/api/assets/flag", { method: "PUT", json: { ids, flag } });
  } catch (err) {
    setState((s) => ({ assets: s.assets.map((a) => (ids.includes(a.id) ? { ...a, flag: old.get(a.id) ?? 0 } : a)) }));
    toast(`Markierung nicht gespeichert: ${(err as Error).message}`, "error");
  }
}

/** Sets flags per photo in one go (series: keep the sharpest, reject the rest). */
async function setFlags(byFlag: Map<number, string[]>, label: string) {
  remember(label, "flag", [...byFlag.values()].flat());
  for (const [flag, ids] of byFlag) if (ids.length) patch(ids, { flag });
  try {
    for (const [flag, ids] of byFlag) if (ids.length) await api("/api/assets/flag", { method: "PUT", json: { ids, flag } });
  } catch (err) {
    toast(`Markierung nicht gespeichert: ${(err as Error).message}`, "error");
  }
}

/**
 * For every series (of the given photos) whose photos are all measured: marks the sharpest as picked and
 * rejects the others. Photos already flagged by hand stay as they are. Returns the number of series done.
 */
export async function sortSeries(ids?: string[]) {
  const s = getState();
  const map = seriesMap(s.assets);
  const byId = new Map(s.assets.map((a) => [a.id, a]));
  const seen = new Set<string>();
  const pick: string[] = [];
  const reject: string[] = [];
  for (const id of ids ?? s.assets.map((a) => a.id)) {
    const ser = map.get(id);
    if (!ser || seen.has(ser.key) || !ser.best) continue;
    seen.add(ser.key);
    for (const m of ser.ids) {
      const a = byId.get(m);
      if (!a || a.flag !== 0 || a.sharp === null) continue;
      (m === ser.best ? pick : reject).push(m);
    }
  }
  await setFlags(
    new Map([
      [1, pick],
      [-1, reject],
    ]),
    "Serien vorsortiert",
  );
  return { series: seen.size, rejected: reject.length };
}

/** Takes photos out of the loaded list; the current photo moves on to the next one still shown. */
function dropAssets(ids: string[]) {
  const gone = new Set(ids);
  setState((s) => {
    const before = visibleAssets(s);
    const assets = s.assets.filter((a) => !gone.has(a.id));
    let current = s.current;
    if (current && gone.has(current)) {
      const i = before.findIndex((a) => a.id === current);
      current = before.slice(i + 1).find((a) => !gone.has(a.id))?.id ?? before.slice(0, i).reverse().find((a) => !gone.has(a.id))?.id ?? null;
    }
    const selection = s.selection.filter((x) => !gone.has(x));
    // the next photo becomes the selection, so "all" is never meant by accident
    if (!selection.length && current) selection.push(current);
    return { assets, current, selection, anchor: current, compareIds: s.compareIds.filter((x) => !gone.has(x)) };
  });
}

/** Moves all rejected photos of the loaded scope to the Immich trash. */
export async function trashRejected() {
  const ids = getState()
    .assets.filter((a) => a.flag === -1)
    .map((a) => a.id);
  if (!ids.length) return 0;
  await api("/api/assets/trash", { method: "POST", json: { ids } });
  dropAssets(ids);
  void qc.invalidateQueries({ queryKey: ["trash"] });
  return ids.length;
}

/** Restores photos from the Immich trash (they reappear in the timeline and their albums). */
export async function restorePhotos(ids: string[]) {
  if (!ids.length) return;
  try {
    await api("/api/assets/restore", { method: "POST", json: { ids } });
  } catch (e) {
    toast(`Wiederherstellen fehlgeschlagen: ${(e as Error).message}`, "error");
    return;
  }
  dropAssets(ids);
  const s = getState();
  if (s.view !== "grid" && !visibleAssets(s).length) setState({ view: "grid" });
  toast(ids.length === 1 ? "Foto wiederhergestellt" : `${ids.length} Fotos wiederhergestellt`, "success");
  // other scopes (timeline, albums, months) show them again
  void qc.invalidateQueries({ predicate: (q) => q.queryKey[0] === "assets" && (q.queryKey[1] as { kind?: string })?.kind !== "trash" });
  void qc.invalidateQueries({ queryKey: ["months"] });
  void qc.invalidateQueries({ queryKey: ["albums"] });
  void qc.invalidateQueries({ queryKey: ["trash"] });
}

/** Opens the compare view for 2–4 photos (the first becomes the active one). */
export function openCompare(ids: string[]) {
  const list = ids.slice(0, 4);
  if (list.length < 2) return;
  const s = getState();
  setState({ module: "library", back: s.view === "series" ? "series" : "grid", view: "compare", compareIds: list, current: list.includes(s.current ?? "") ? s.current : list[0] });
}

/** Shows a whole series: side by side up to 9 photos, longer series in the loupe (with its series strip). */
export function openSeries(ids: string[], at?: string) {
  const back = getState().view === "series" ? "series" : "grid";
  if (ids.length <= 9) {
    setState({ module: "library", back, view: "compare", compareIds: ids, current: at && ids.includes(at) ? at : ids[0] });
    return;
  }
  const id = at ?? ids[0];
  setState({ module: "library", back, view: "loupe", current: id, selection: [id], anchor: id });
}

/** Opens the loupe on a photo (from the grid, the series overview or the context menu). */
export function openLoupe(id?: string | null) {
  const s = getState();
  const cur = id ?? s.current ?? visibleAssets(s)[0]?.id ?? null;
  if (!cur) return;
  setState({ module: "library", back: s.view === "series" ? "series" : "grid", view: "loupe", current: cur, selection: [cur], anchor: cur });
}
