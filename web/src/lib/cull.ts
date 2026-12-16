/**
 * Culling actions like Lightroom: star ratings (0–5, stored in Immich), pick/reject flags (Immerse),
 * auto-advance, series and the Immich trash for rejected photos.
 */
import { api, type LibAsset } from "./api";
import { seriesMap } from "./filters";
import { getState, pruneSelection, setState, targets, visibleAssets } from "./store";
import { toast } from "../components/ui";

/** Photos a rating key applies to: the photo on screen in loupe, compare and Develop, else the selection. */
export function cullTargets(): string[] {
  const s = getState();
  if (s.view !== "grid" || s.module === "develop") return s.current ? [s.current] : [];
  return targets();
}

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
  patch(ids, { rating });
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
  patch(ids, { flag });
  follow(before, ids.length === 1 && wantsAdvance(e));
  try {
    await api("/api/assets/flag", { method: "PUT", json: { ids, flag } });
  } catch (err) {
    setState((s) => ({ assets: s.assets.map((a) => (ids.includes(a.id) ? { ...a, flag: old.get(a.id) ?? 0 } : a)) }));
    toast(`Markierung nicht gespeichert: ${(err as Error).message}`, "error");
  }
}

/** Sets flags per photo in one go (series: keep the sharpest, reject the rest). */
async function setFlags(byFlag: Map<number, string[]>) {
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
  );
  return { series: seen.size, rejected: reject.length };
}

/** Moves all rejected photos of the loaded scope to the Immich trash. */
export async function trashRejected() {
  const ids = getState()
    .assets.filter((a) => a.flag === -1)
    .map((a) => a.id);
  if (!ids.length) return 0;
  await api("/api/assets/trash", { method: "POST", json: { ids } });
  const gone = new Set(ids);
  setState((s) => {
    const before = visibleAssets(s);
    const assets = s.assets.filter((a) => !gone.has(a.id));
    let current = s.current;
    if (current && gone.has(current)) {
      const i = before.findIndex((a) => a.id === current);
      current = before.slice(i + 1).find((a) => !gone.has(a.id))?.id ?? before.slice(0, i).reverse().find((a) => !gone.has(a.id))?.id ?? null;
    }
    return { assets, current, selection: s.selection.filter((x) => !gone.has(x)), compareIds: s.compareIds.filter((x) => !gone.has(x)) };
  });
  return ids.length;
}

/** Opens the compare view for 2–4 photos (the first becomes the active one). */
export function openCompare(ids: string[]) {
  const list = ids.slice(0, 4);
  if (list.length < 2) return;
  const s = getState();
  setState({ view: "compare", compareIds: list, current: list.includes(s.current ?? "") ? s.current : list[0] });
}
