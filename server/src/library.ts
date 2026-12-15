/**
 * Album folders (kept in Immerse, Immich has none) and the import of new photos into Immich.
 */
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { Hono } from "hono";
import { TMP_DIR } from "./config.js";
import { uid } from "./context.js";
import { db } from "./db.js";
import { immichFetch, immichJson, ImmichError, type ImmichAlbum } from "./immich.js";

interface FolderRow {
  id: number;
  parent_id: number | null;
  name: string;
}

function ownFolder(id: unknown): FolderRow | null {
  if (id === null || id === undefined) return null;
  const row = db.prepare("SELECT id, parent_id, name FROM album_folders WHERE id = ? AND user_id = ?").get(Number(id), uid()) as
    | FolderRow
    | undefined;
  if (!row) throw new ImmichError("Ordner nicht gefunden", 404);
  return row;
}

/** True when `candidate` is `id` itself or lies somewhere below it. */
function isInside(candidate: number, id: number) {
  let cur: number | null = candidate;
  for (let guard = 0; cur !== null && guard < 1000; guard++) {
    if (cur === id) return true;
    cur = (db.prepare("SELECT parent_id FROM album_folders WHERE id = ?").get(cur) as { parent_id: number | null } | undefined)?.parent_id ?? null;
  }
  return false;
}

function assign(albumId: string, folderId: number | null) {
  if (folderId === null) db.prepare("DELETE FROM album_folder_items WHERE user_id = ? AND album_id = ?").run(uid(), albumId);
  else
    db.prepare(
      "INSERT INTO album_folder_items (user_id, album_id, folder_id) VALUES (?, ?, ?) ON CONFLICT(user_id, album_id) DO UPDATE SET folder_id = excluded.folder_id",
    ).run(uid(), albumId, folderId);
}

const cleanName = (v: unknown) => (typeof v === "string" ? v.trim().slice(0, 120) : "");

export function libraryRoutes(app: Hono) {
  // ---- Folders --------------------------------------------------------------------------

  app.get("/api/folders", (c) => {
    const folders = db.prepare("SELECT id, parent_id, name FROM album_folders WHERE user_id = ? ORDER BY name COLLATE NOCASE").all(uid()) as unknown as FolderRow[];
    const items = db.prepare("SELECT album_id, folder_id FROM album_folder_items WHERE user_id = ?").all(uid()) as { album_id: string; folder_id: number }[];
    return c.json({
      folders: folders.map((f) => ({ id: f.id, parentId: f.parent_id, name: f.name })),
      albums: Object.fromEntries(items.map((i) => [i.album_id, i.folder_id])),
    });
  });

  app.post("/api/folders", async (c) => {
    const body = (await c.req.json()) as { name?: string; parentId?: number | null };
    const name = cleanName(body.name);
    if (!name) return c.json({ error: "Name fehlt" }, 400);
    const parent = ownFolder(body.parentId);
    const r = db.prepare("INSERT INTO album_folders (user_id, parent_id, name, created_at) VALUES (?, ?, ?, ?)").run(uid(), parent?.id ?? null, name, Date.now());
    return c.json({ id: Number(r.lastInsertRowid) });
  });

  app.patch("/api/folders/:id", async (c) => {
    const f = ownFolder(c.req.param("id"))!;
    const body = (await c.req.json()) as { name?: string; parentId?: number | null };
    const name = cleanName(body.name);
    if (name) db.prepare("UPDATE album_folders SET name = ? WHERE id = ?").run(name, f.id);
    if (body.parentId !== undefined) {
      const parent = ownFolder(body.parentId);
      if (parent && isInside(parent.id, f.id)) return c.json({ error: "Ein Ordner kann nicht in sich selbst liegen" }, 400);
      db.prepare("UPDATE album_folders SET parent_id = ? WHERE id = ?").run(parent?.id ?? null, f.id);
    }
    return c.json({ ok: true });
  });

  /** Deletes a folder only: its albums and subfolders move up one level. Nothing in Immich changes. */
  app.delete("/api/folders/:id", (c) => {
    const f = ownFolder(c.req.param("id"))!;
    db.exec("BEGIN");
    try {
      db.prepare("UPDATE album_folders SET parent_id = ? WHERE parent_id = ? AND user_id = ?").run(f.parent_id, f.id, uid());
      if (f.parent_id === null) db.prepare("DELETE FROM album_folder_items WHERE folder_id = ? AND user_id = ?").run(f.id, uid());
      else db.prepare("UPDATE album_folder_items SET folder_id = ? WHERE folder_id = ? AND user_id = ?").run(f.parent_id, f.id, uid());
      db.prepare("DELETE FROM album_folders WHERE id = ?").run(f.id);
      db.exec("COMMIT");
    } catch (e) {
      db.exec("ROLLBACK");
      throw e;
    }
    return c.json({ ok: true });
  });

  app.put("/api/folders/assign", async (c) => {
    const { albumIds, folderId } = (await c.req.json()) as { albumIds?: string[]; folderId?: number | null };
    const folder = ownFolder(folderId);
    for (const id of albumIds ?? []) if (typeof id === "string" && id) assign(id, folder?.id ?? null);
    return c.json({ ok: true });
  });

  // ---- Albums ---------------------------------------------------------------------------

  app.post("/api/albums", async (c) => {
    const body = (await c.req.json()) as { name?: string; folderId?: number | null; assetIds?: string[] };
    const name = cleanName(body.name);
    if (!name) return c.json({ error: "Name fehlt" }, 400);
    const folder = ownFolder(body.folderId);
    const album = await immichJson<ImmichAlbum>("/albums", { method: "POST", json: { albumName: name, assetIds: body.assetIds ?? [] } });
    if (folder) assign(album.id, folder.id);
    return c.json({ id: album.id, name: album.albumName });
  });

  app.put("/api/albums/:id/assets", async (c) => {
    const { assetIds } = (await c.req.json()) as { assetIds?: string[] };
    const ids = (assetIds ?? []).filter((x) => typeof x === "string");
    // Immich takes large lists, but keep requests moderate.
    for (let i = 0; i < ids.length; i += 500) {
      await immichJson(`/albums/${c.req.param("id")}/assets`, { method: "PUT", json: { ids: ids.slice(i, i + 500) } });
    }
    return c.json({ ok: true, count: ids.length });
  });

  // ---- Import ---------------------------------------------------------------------------

  /**
   * One file per request, the raw bytes as body (no multipart in the browser, so large RAWs stream straight
   * to disk). Query: name, modified (ms since epoch). Immich recognises duplicates by checksum and answers
   * with the existing asset, which is then treated like a new one (e.g. added to the chosen album).
   */
  app.post("/api/import", async (c) => {
    const name = path.basename(c.req.query("name") ?? "").slice(0, 255);
    if (!name) return c.json({ error: "Dateiname fehlt" }, 400);
    const body = c.req.raw.body;
    if (!body) return c.json({ error: "Leere Datei" }, 400);
    const modified = Number(c.req.query("modified"));
    const when = new Date(Number.isFinite(modified) && modified > 0 ? modified : Date.now()).toISOString();

    const tmp = path.join(TMP_DIR, `import-${crypto.randomUUID()}`);
    try {
      await pipeline(Readable.fromWeb(body as import("node:stream/web").ReadableStream), fs.createWriteStream(tmp));
      const size = (await fsp.stat(tmp)).size;
      if (!size) return c.json({ error: "Leere Datei" }, 400);
      const form = new FormData();
      form.append("assetData", await fs.openAsBlob(tmp), name);
      form.append("fileCreatedAt", when);
      form.append("fileModifiedAt", when);
      form.append("filename", name);
      const up = await immichFetch("/assets", { method: "POST", body: form });
      if (!up.ok) throw new ImmichError(`Immich: Upload fehlgeschlagen (${up.status}) ${(await up.text()).slice(0, 200)}`, 502);
      const res = (await up.json()) as { id: string; status: "created" | "duplicate" | "replaced" };
      return c.json({ id: res.id, status: res.status, size });
    } finally {
      await fsp.rm(tmp, { force: true });
    }
  });
}
