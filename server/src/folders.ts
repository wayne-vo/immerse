/**
 * Folders for albums, kept as Immich tags.
 *
 * Immich has no folders, but it has nested tags: the tag "Urlaub/2019/Rom" is the folder "Rom" inside "2019"
 * inside "Urlaub". Immerse shows the user's whole tag tree as folders (the same structure other apps on the same
 * Immich show), and writes new folders back as tags. An album cannot carry a tag in Immich, so which album sits in
 * which folder is stored here (`album_tags`); every photo of such an album gets the folder's tag, so the
 * structure is also visible per photo everywhere else.
 *
 * Rules (same as for photos sorted into folders elsewhere):
 *  - a photo "in" a folder carries exactly that folder's tag (not the tags of the folders above it);
 *  - moving an album takes the old folder's tag off its photos (unless another album keeps them there) and
 *    puts the new one on;
 *  - Immich cannot rename or move a tag (its path is fixed), so renaming/moving a folder rebuilds it with
 *    everything below and moves the photos over;
 *  - dissolving a folder moves its content (albums, sub-folders, photos) one level up.
 */
import type { Hono } from "hono";
import { currentUser, runAs, uid } from "./context.js";
import { db } from "./db.js";
import { immichJson, ImmichError, type ImmichAlbum } from "./immich.js";

export interface Tag {
  id: string;
  name: string;
  /** Full path, e.g. "Urlaub/2019/Rom". */
  value: string;
  parentId: string | null;
}

type TagDto = { id: string; name: string; value: string; parentId?: string | null };
const toTag = (t: TagDto): Tag => ({ id: t.id, name: t.name, value: t.value, parentId: t.parentId ?? null });

const isUuid = (v: unknown): v is string => typeof v === "string" && /^[0-9a-f-]{36}$/i.test(v);

// ---- Immich calls ------------------------------------------------------------------------

export async function listTags(): Promise<Tag[]> {
  return (await immichJson<TagDto[]>("/tags")).map(toTag);
}

async function createTag(name: string, parentId: string | null): Promise<Tag> {
  return toTag(await immichJson<TagDto>("/tags", { method: "POST", json: { name, ...(parentId ? { parentId } : {}) } }));
}

/** Creates every missing level of the given paths ("A/B/C") and returns the tags by path. */
async function upsertTags(paths: string[]): Promise<Map<string, Tag>> {
  const out = new Map<string, Tag>();
  if (!paths.length) return out;
  const res = await immichJson<TagDto[]>("/tags", { method: "PUT", json: { tags: paths } });
  for (const t of res) out.set(t.value, toTag(t));
  return out;
}

async function deleteTag(id: string) {
  await immichJson(`/tags/${id}`, { method: "DELETE" }).catch((e: ImmichError) => {
    if (e.status !== 404) throw e;
  });
}

export async function tagAssets(tagId: string, ids: string[]) {
  for (let i = 0; i < ids.length; i += 1000) await immichJson(`/tags/${tagId}/assets`, { method: "PUT", json: { ids: ids.slice(i, i + 1000) } });
}

async function untagAssets(tagId: string, ids: string[]) {
  for (let i = 0; i < ids.length; i += 1000) await immichJson(`/tags/${tagId}/assets`, { method: "DELETE", json: { ids: ids.slice(i, i + 1000) } });
}

/** Ids of all photos and videos matching a search (any visibility, trash excluded). */
async function searchIds(filter: Record<string, unknown>, limit = 50_000): Promise<string[]> {
  const out: string[] = [];
  for (let page = 1; out.length < limit; page++) {
    const res = await immichJson<{ assets: { items: { id: string; isTrashed?: boolean }[]; nextPage: string | null } }>("/search/metadata", {
      method: "POST",
      json: { ...filter, page, size: 1000 },
    });
    for (const a of res.assets.items) if (!a.isTrashed) out.push(a.id);
    if (!res.assets.nextPage) break;
  }
  return out;
}

const albumAssetIds = (albumId: string) => searchIds({ albumIds: [albumId] });
/** Photos of a tag including those of its sub-tags (Immich's tag search covers the whole subtree). */
const tagAssetIds = (tagId: string) => searchIds({ tagIds: [tagId] });

// ---- Mapping album → folder ----------------------------------------------------------------

interface Row {
  album_id: string;
  tag_id: string;
  tag_path: string;
}

const rows = () => db.prepare("SELECT album_id, tag_id, tag_path FROM album_tags WHERE user_id = ?").all(uid()) as unknown as Row[];

function setRow(albumId: string, tag: Tag | null) {
  if (!tag) db.prepare("DELETE FROM album_tags WHERE user_id = ? AND album_id = ?").run(uid(), albumId);
  else
    db.prepare(
      `INSERT INTO album_tags (user_id, album_id, tag_id, tag_path) VALUES (?, ?, ?, ?)
       ON CONFLICT(user_id, album_id) DO UPDATE SET tag_id = excluded.tag_id, tag_path = excluded.tag_path`,
    ).run(uid(), albumId, tag.id, tag.value);
}

/**
 * Albums whose folder tag is gone (renamed, moved or deleted in another app): found again by path, or by the
 * tags on one of the album's photos (a moved folder keeps its name). Otherwise the album becomes loose.
 */
async function repair(all: Tag[]) {
  const byId = new Map(all.map((t) => [t.id, t]));
  const byPath = new Map(all.map((t) => [t.value.toLowerCase(), t]));
  for (const r of rows()) {
    const t = byId.get(r.tag_id);
    if (t) {
      if (t.value !== r.tag_path) setRow(r.album_id, t);
      continue;
    }
    let found = byPath.get(r.tag_path.toLowerCase()) ?? null;
    if (!found) {
      try {
        const [first] = await searchIds({ albumIds: [r.album_id] }, 1);
        const asset = first ? await immichJson<{ tags?: TagDto[] }>(`/assets/${first}`) : null;
        const own = (asset?.tags ?? []).map(toTag).filter((x) => byId.has(x.id));
        const leaf = r.tag_path.split("/").pop()!.toLowerCase();
        found = own.find((x) => x.name.toLowerCase() === leaf) ?? (own.length === 1 ? own[0] : null);
      } catch {
        found = null;
      }
    }
    setRow(r.album_id, found);
  }
}

/** Puts `tag` on all photos of the album, and takes `old` off (except photos another album keeps in `old`). */
async function moveAlbum(albumId: string, old: string | null, tag: Tag | null) {
  const ids = await albumAssetIds(albumId);
  if (old && old !== tag?.id && ids.length) {
    const keep = new Set<string>();
    for (const r of rows()) if (r.tag_id === old && r.album_id !== albumId) for (const id of await albumAssetIds(r.album_id)) keep.add(id);
    const off = ids.filter((id) => !keep.has(id));
    if (off.length) await untagAssets(old, off);
  }
  if (tag && ids.length) await tagAssets(tag.id, ids);
  setRow(albumId, tag);
}

/** Tags photos that were added to a filed album (from Immerse; additions elsewhere are caught by `syncSoon`). */
export async function tagAlbumAdditions(albumId: string, ids: string[]) {
  const row = db.prepare("SELECT tag_id FROM album_tags WHERE user_id = ? AND album_id = ?").get(uid(), albumId) as { tag_id: string } | undefined;
  if (row && ids.length) await tagAssets(row.tag_id, ids);
}

// ---- Background sync -----------------------------------------------------------------------

const SYNC_EVERY = 10 * 60_000;
const lastSync = new Map<number, number>();
const syncing = new Set<number>();

/**
 * Photos added to an album in another app (e.g. the Immich app) carry no folder tag yet: at most every ten
 * minutes, the folder list re-applies each filed album's tag to all its photos (tagging twice changes nothing).
 * Albums deleted in Immich lose their entry.
 */
function syncSoon(force = false) {
  const user = currentUser();
  if (syncing.has(user.id) || (!force && Date.now() - (lastSync.get(user.id) ?? 0) < SYNC_EVERY)) return;
  syncing.add(user.id);
  lastSync.set(user.id, Date.now());
  void runAs(user, async () => {
    try {
      const albums = new Set((await immichJson<ImmichAlbum[]>("/albums")).map((a) => a.id));
      for (const r of rows()) {
        if (!albums.has(r.album_id)) {
          setRow(r.album_id, null);
          continue;
        }
        const ids = await albumAssetIds(r.album_id);
        if (ids.length) await tagAssets(r.tag_id, ids);
      }
    } catch (e) {
      console.warn(`folders: sync for user ${user.id} failed: ${(e as Error).message}`);
    } finally {
      syncing.delete(user.id);
    }
  });
}

// ---- Folders kept in Immerse before (v3) → tags --------------------------------------------

/** Turns the folders that only existed in Immerse into tags once, keeping every album in its folder. */
async function migrateLegacy() {
  const legacy = db.prepare("SELECT id, parent_id, name FROM album_folders WHERE user_id = ?").all(uid()) as {
    id: number;
    parent_id: number | null;
    name: string;
  }[];
  if (!legacy.length) return false;
  const byId = new Map(legacy.map((f) => [f.id, f]));
  const pathOf = (id: number): string => {
    const parts: string[] = [];
    for (let cur: number | null = id, guard = 0; cur !== null && guard < 100; guard++) {
      const f = byId.get(cur);
      if (!f) break;
      parts.unshift(cleanName(f.name) || "Ordner");
      cur = f.parent_id;
    }
    return parts.join("/");
  };
  const paths = new Map(legacy.map((f) => [f.id, pathOf(f.id)]));
  const tags = await upsertTags([...new Set(paths.values())]);
  const items = db.prepare("SELECT album_id, folder_id FROM album_folder_items WHERE user_id = ?").all(uid()) as { album_id: string; folder_id: number }[];
  for (const it of items) {
    const t = tags.get(paths.get(it.folder_id) ?? "");
    if (t) setRow(it.album_id, t);
  }
  db.prepare("DELETE FROM album_folders WHERE user_id = ?").run(uid());
  return true;
}

// ---- Rebuilding a folder elsewhere ---------------------------------------------------------

const sameName = (a: string, b: string) => a.localeCompare(b, "de", { sensitivity: "base" }) === 0;

/**
 * Re-creates folder `id` (with everything below it) as `name` under `parentId`, moves the photos and albums
 * over and deletes the old tags. With `merge`, a folder of the same name that already exists there is reused
 * (used when dissolving a folder); otherwise that is an error.
 */
async function relocate(all: Tag[], id: string, name: string, parentId: string | null, merge: boolean): Promise<Tag> {
  const root = all.find((t) => t.id === id);
  if (!root) throw new ImmichError("Ordner nicht gefunden", 404);
  const kidsOf = (pid: string | null) => all.filter((t) => t.parentId === pid);
  const clash = kidsOf(parentId).find((t) => t.id !== id && sameName(t.name, name));
  if (clash && !merge) throw new ImmichError(`Dort gibt es schon einen Ordner „${clash.name}“`, 409);

  // Collect first (direct photos of every folder in the subtree), so a failure halfway loses nothing.
  const plan: { old: Tag; ids: string[] }[] = [];
  const walk = async (t: Tag) => {
    const own = await tagAssetIds(t.id);
    const inKids = new Set<string>();
    for (const k of kidsOf(t.id)) for (const a of await tagAssetIds(k.id)) inKids.add(a);
    plan.push({ old: t, ids: own.filter((a) => !inKids.has(a)) });
    for (const k of kidsOf(t.id)) await walk(k);
  };
  await walk(root);

  const created = new Map<string, Tag>();
  for (const step of plan) {
    const isRoot = step.old.id === id;
    const parent = isRoot ? parentId : created.get(step.old.parentId!)!.id;
    const want = isRoot ? name : step.old.name;
    const existing = kidsOf(parent).find((t) => !plan.some((p) => p.old.id === t.id) && sameName(t.name, want));
    const fresh = existing ?? (await createTag(want, parent));
    if (!existing) all.push(fresh);
    created.set(step.old.id, fresh);
    if (step.ids.length) await tagAssets(fresh.id, step.ids);
  }
  for (const r of rows()) {
    const t = created.get(r.tag_id);
    if (t) setRow(r.album_id, t);
  }
  await deleteTag(id);
  return created.get(id)!;
}

const cleanName = (v: unknown) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, 120) : "");

function folderName(v: unknown) {
  const name = cleanName(v);
  if (!name) throw new ImmichError("Name fehlt", 400);
  if (/[/\\]/.test(name)) throw new ImmichError("„/“ ist in Ordnernamen nicht möglich (trennt in Immich die Ebenen)", 400);
  return name;
}

async function ownTag(all: Tag[], id: unknown): Promise<Tag | null> {
  if (id === null || id === undefined) return null;
  const t = isUuid(id) ? all.find((x) => x.id === id) : undefined;
  if (!t) throw new ImmichError("Ordner nicht gefunden", 404);
  return t;
}

// ---- Routes ----------------------------------------------------------------------------------

export function folderRoutes(app: Hono) {
  app.get("/api/folders", async (c) => {
    if (await migrateLegacy()) syncSoon(true);
    const all = await listTags();
    await repair(all);
    syncSoon();
    return c.json({
      folders: all.map((t) => ({ id: t.id, parentId: t.parentId, name: t.name, path: t.value })),
      albums: Object.fromEntries(rows().map((r) => [r.album_id, r.tag_id])),
    });
  });

  app.post("/api/folders", async (c) => {
    const body = (await c.req.json()) as { name?: string; parentId?: string | null };
    const name = folderName(body.name);
    const all = await listTags();
    const parent = await ownTag(all, body.parentId);
    const clash = all.find((t) => t.parentId === (parent?.id ?? null) && sameName(t.name, name));
    if (clash) throw new ImmichError(`Dort gibt es schon einen Ordner „${clash.name}“`, 409);
    const t = await createTag(name, parent?.id ?? null);
    return c.json({ id: t.id });
  });

  /** Rename and/or move (Immich has neither for tags, so the folder is rebuilt). */
  app.patch("/api/folders/:id", async (c) => {
    const body = (await c.req.json()) as { name?: string; parentId?: string | null };
    const all = await listTags();
    const f = (await ownTag(all, c.req.param("id")))!;
    const name = body.name !== undefined ? folderName(body.name) : f.name;
    const parent = body.parentId !== undefined ? await ownTag(all, body.parentId) : all.find((t) => t.id === f.parentId) ?? null;
    if (parent) {
      for (let p: Tag | undefined = parent; p; p = all.find((t) => t.id === p!.parentId))
        if (p.id === f.id) throw new ImmichError("Ein Ordner kann nicht in sich selbst liegen", 400);
    }
    if (name === f.name && (parent?.id ?? null) === f.parentId) return c.json({ id: f.id });
    const t = await relocate(all, f.id, name, parent?.id ?? null, false);
    return c.json({ id: t.id });
  });

  /** Dissolves a folder: albums, sub-folders and photos move up one level. The albums and photos stay. */
  app.delete("/api/folders/:id", async (c) => {
    let all = await listTags();
    const f = (await ownTag(all, c.req.param("id")))!;
    for (const k of all.filter((t) => t.parentId === f.id)) {
      await relocate(all, k.id, k.name, f.parentId, true);
      all = await listTags();
    }
    const parent = all.find((t) => t.id === f.parentId) ?? null;
    if (parent) {
      const ids = await tagAssetIds(f.id);
      if (ids.length) await tagAssets(parent.id, ids);
    }
    for (const r of rows()) if (r.tag_id === f.id) setRow(r.album_id, parent);
    await deleteTag(f.id);
    return c.json({ ok: true });
  });

  /** Files albums into a folder (or none): their photos get the folder's tag. */
  app.put("/api/folders/assign", async (c) => {
    const { albumIds, folderId } = (await c.req.json()) as { albumIds?: string[]; folderId?: string | null };
    const all = await listTags();
    const tag = await ownTag(all, folderId);
    const current = new Map(rows().map((r) => [r.album_id, r.tag_id]));
    for (const id of albumIds ?? []) if (isUuid(id)) await moveAlbum(id, current.get(id) ?? null, tag);
    return c.json({ ok: true });
  });
}

/** Files a freshly created album (with its photos) into a folder. */
export async function fileNewAlbum(albumId: string, folderId: unknown) {
  if (folderId === null || folderId === undefined) return;
  const tag = await ownTag(await listTags(), folderId);
  if (tag) await moveAlbum(albumId, null, tag);
}

/** Checks a folder id before an album is created for it (so no album is created for a typo). */
export async function checkFolder(folderId: unknown) {
  if (folderId === null || folderId === undefined) return;
  await ownTag(await listTags(), folderId);
}
