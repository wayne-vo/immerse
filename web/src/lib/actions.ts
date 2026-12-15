import { useSyncExternalStore } from "react";
import { api, type LibAsset, type Settings } from "./api";
import { GROUPS, LOCAL_GROUPS, pick, type Group, type Recipe } from "./engine/recipe";
import { finalizeOne } from "./export";
import { getState, setState } from "./store";
import { toast } from "../components/ui";

export async function fetchRecipes(ids: string[]): Promise<Record<string, Recipe>> {
  if (!ids.length) return {};
  return api<Record<string, Recipe>>("/api/recipes/query", { method: "POST", json: { ids } });
}

/** Marks assets as edited/unedited in the grid after a bulk change. */
export function markEdited(ids: string[], edited: boolean) {
  const now = Date.now();
  const set = new Set(ids);
  setState((s) => ({ assets: s.assets.map((a) => (set.has(a.id) ? { ...a, edited: edited ? now : null } : a)) }));
  window.dispatchEvent(new CustomEvent("immerse:recipes-changed", { detail: ids }));
}

export async function applyToMany(ids: string[], recipe: Recipe, groups: Group[]) {
  if (!ids.length || !groups.length) return;
  await api("/api/recipes/apply", { method: "POST", json: { ids, recipe: pick(recipe, groups), groups } });
  markEdited(ids, true);
}

export async function resetMany(ids: string[]) {
  await api("/api/recipes/reset", { method: "POST", json: { ids } });
  markEdited(ids, false);
  toast(ids.length === 1 ? "Zurückgesetzt" : `${ids.length} Fotos zurückgesetzt`);
}

export const DEFAULT_COPY_GROUPS: Group[] = GROUPS.filter((g) => !LOCAL_GROUPS.includes(g));

export function copySettings(recipe: Recipe, groups: Group[]) {
  setState({ clipboard: { recipe, groups } });
  toast("Einstellungen kopiert");
}

export async function pasteSettings(ids: string[]) {
  const cb = getState().clipboard;
  if (!cb) return toast("Nichts kopiert", "error");
  await applyToMany(ids, cb.recipe, cb.groups);
  toast(ids.length === 1 ? "Einstellungen eingefügt" : `Auf ${ids.length} Fotos eingefügt`, "success");
}

// ---- Finalize queue (rendering happens here in the browser) ------------------------------

export interface FinalItem {
  id: string;
  name: string;
  state: "wait" | "render" | "sent" | "error";
  step: string;
  error?: string;
}

let queue: FinalItem[] = [];
const subs = new Set<() => void>();
let busy = false;

function emit() {
  queue = [...queue];
  subs.forEach((f) => f());
}

export function useFinalQueue() {
  return useSyncExternalStore(
    (f) => {
      subs.add(f);
      return () => subs.delete(f);
    },
    () => queue,
  );
}

export function clearFinished() {
  queue = queue.filter((q) => q.state === "wait" || q.state === "render");
  emit();
}

export function finalize(assets: LibAsset[]) {
  for (const a of assets) {
    if (queue.some((q) => q.id === a.id && (q.state === "wait" || q.state === "render"))) continue;
    queue = queue.filter((q) => q.id !== a.id);
    queue.push({ id: a.id, name: a.name, state: "wait", step: "Wartet" });
  }
  emit();
  void run();
}

async function run() {
  if (busy) return;
  busy = true;
  window.addEventListener("beforeunload", warn);
  try {
    const settings = await api<Settings>("/api/settings");
    for (;;) {
      const item = queue.find((q) => q.state === "wait");
      if (!item) break;
      item.state = "render";
      emit();
      try {
        const recipe = (await api<{ recipe: Recipe | null }>(`/api/recipes/${item.id}`)).recipe;
        await finalizeOne(item.id, item.name, recipe, settings.jpegQuality, (s) => {
          item.step = s;
          emit();
        });
        item.state = "sent";
        item.step = "Server übernimmt";
      } catch (e) {
        item.state = "error";
        item.error = (e as Error).message;
      }
      emit();
    }
  } finally {
    busy = false;
    window.removeEventListener("beforeunload", warn);
  }
}

function warn(e: BeforeUnloadEvent) {
  e.preventDefault();
}
