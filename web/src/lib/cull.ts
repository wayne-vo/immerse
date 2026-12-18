/**
 * Culling actions: star ratings (0–5, stored in Immich), pick/reject flags (Immerse),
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

type UndoStep = { label: string; revert: () => Promise<void> };
const undoStack: UndoStep[] = [];

function pushUndo(step: UndoStep) {
  undoStack.push(step);
  if (undoStack.length > 50) undoStack.shift();
}

/** Remembers the current flag or rating of these photos, so `undo()` can put it back. */
function remember(label: string, field: "flag" | "rating", ids: string[]) {
  const set = new Set(ids);
  const old = new Map(getState().assets.filter((a) => set.has(a.id)).map((a) => [a.id, field === "flag" ? a.flag : (a.rating ?? 0)]));
  pushUndo({
    label,
    revert: async () => {
      const byValue = new Map<number, string[]>();
      for (const [id, v] of old) byValue.set(v, [...(byValue.get(v) ?? []), id]);
      for (const [v, ids] of byValue) patch(ids, field === "flag" ? { flag: v } : { rating: v });
      for (const [v, ids] of byValue)
        await api(field === "flag" ? "/api/assets/flag" : "/api/assets/rating", { method: "PUT", json: field === "flag" ? { ids, flag: v } : { ids, rating: v } });
    },
  });
}

/** Takes back the last rating, flag, favorite or trash step (also a whole "Serien vorsortieren"). */
export async function undo() {
  const step = undoStack.pop();
  if (!step) return toast("Nichts rückgängig zu machen");
  try {
    await step.revert();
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
  return (await trashPhotos(ids, false)) ? ids.length : 0;
}

/** Restores photos from the Immich trash (they reappear in the timeline and their albums). */
const plural = (n: number, one: string, many: string) => (n === 1 ? one : `${n} ${many}`);

/** Reloads every loaded photo list (the photos of an undone trash step come back in their places). */
function reloadLists() {
  void qc.invalidateQueries({ queryKey: ["assets"] });
  void qc.invalidateQueries({ queryKey: ["months"] });
  void qc.invalidateQueries({ queryKey: ["albums"] });
  void qc.invalidateQueries({ queryKey: ["trash"] });
}

/**
 * Moves photos to the Immich trash (from the context menu or the Delete key). Restorable there and with
 * "Rückgängig"; from 10 photos on it asks first.
 */
export async function trashPhotos(ids: string[], ask = true) {
  if (!ids.length || getState().scope.kind === "trash") return false;
  if (ask && ids.length >= 10 && !confirm(`${ids.length} Fotos in den Papierkorb verschieben?`)) return;
  try {
    await api("/api/assets/trash", { method: "POST", json: { ids } });
  } catch (err) {
    toast(`Papierkorb fehlgeschlagen: ${(err as Error).message}`, "error");
    return false;
  }
  dropAssets(ids);
  const s = getState();
  if (s.view !== "grid" && !visibleAssets(s).length) setState({ view: s.back });
  const label = plural(ids.length, "Foto im Papierkorb", "Fotos im Papierkorb");
  pushUndo({
    label,
    revert: async () => {
      await api("/api/assets/restore", { method: "POST", json: { ids } });
      reloadLists();
    },
  });
  toast(label, "info", undoAction);
  // other lists drop them when shown next; the current one is already up to date
  void qc.invalidateQueries({ queryKey: ["assets"], refetchType: "none" });
  void qc.invalidateQueries({ queryKey: ["months"] });
  void qc.invalidateQueries({ queryKey: ["albums"] });
  void qc.invalidateQueries({ queryKey: ["trash"] });
  return true;
}

/** Favorite on/off (stored in Immich), with undo. */
export async function setFavorite(ids: string[], favorite: boolean) {
  if (!ids.length) return;
  const set = new Set(ids);
  const old = new Map(getState().assets.filter((a) => set.has(a.id)).map((a) => [a.id, a.favorite]));
  patch(ids, { favorite });
  const save = (list: string[], v: boolean) => api("/api/assets/favorite", { method: "PUT", json: { ids: list, favorite: v } });
  pushUndo({
    label: favorite ? "Favorit" : "Kein Favorit",
    revert: async () => {
      const on = [...old].filter(([, v]) => v).map(([id]) => id);
      const off = [...old].filter(([, v]) => !v).map(([id]) => id);
      patch(on, { favorite: true });
      patch(off, { favorite: false });
      if (on.length) await save(on, true);
      if (off.length) await save(off, false);
    },
  });
  if (ids.length > 1) toast(`${ids.length} Fotos: ${favorite ? "Favorit" : "kein Favorit"}`, "info", undoAction);
  try {
    await save(ids, favorite);
    void qc.invalidateQueries({ predicate: (q) => q.queryKey[0] === "assets" && (q.queryKey[1] as { kind?: string })?.kind === "favorites", refetchType: "none" });
  } catch (err) {
    for (const [id, v] of old) patch([id], { favorite: v });
    toast(`Favorit nicht gespeichert: ${(err as Error).message}`, "error");
  }
}

/** Adds photos to an album, or to a new one (name given). Returns the album name. */
export async function addToAlbum(ids: string[], album: { id: string; name: string } | { newName: string; folderId?: string | null }) {
  let name: string;
  if ("newName" in album) {
    const a = await api<{ id: string; name: string }>("/api/albums", {
      method: "POST",
      json: { name: album.newName, assetIds: ids, folderId: album.folderId ?? null },
    });
    void qc.invalidateQueries({ queryKey: ["folders"] });
    name = a.name;
  } else {
    await api(`/api/albums/${album.id}/assets`, { method: "PUT", json: { assetIds: ids } });
    name = album.name;
  }
  void qc.invalidateQueries({ queryKey: ["albums"] });
  void qc.invalidateQueries({ predicate: (q) => q.queryKey[0] === "assets" && (q.queryKey[1] as { kind?: string })?.kind === "album", refetchType: "none" });
  toast(`${plural(ids.length, "1 Foto", "Fotos")} zu „${name}“ hinzugefügt`, "success");
  return name;
}

/** Takes photos out of the album that is shown (they stay in the library), with undo. */
export async function removeFromAlbum(ids: string[]) {
  const scope = getState().scope;
  if (scope.kind !== "album" || !ids.length) return;
  try {
    await api(`/api/albums/${scope.id}/assets`, { method: "DELETE", json: { assetIds: ids } });
  } catch (err) {
    return toast(`Entfernen fehlgeschlagen: ${(err as Error).message}`, "error");
  }
  dropAssets(ids);
  const label = `${plural(ids.length, "1 Foto", "Fotos")} aus „${scope.name}“ entfernt`;
  pushUndo({
    label,
    revert: async () => {
      await api(`/api/albums/${scope.id}/assets`, { method: "PUT", json: { assetIds: ids } });
      reloadLists();
    },
  });
  toast(label, "info", undoAction);
  void qc.invalidateQueries({ queryKey: ["albums"] });
}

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
