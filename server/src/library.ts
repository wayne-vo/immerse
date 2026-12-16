/**
 * Albums (folders: see folders.ts) and the import of new photos into Immich.
 */
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { Hono } from "hono";
import { TMP_DIR } from "./config.js";
import { checkFolder, fileNewAlbum, folderRoutes, tagAlbumAdditions } from "./folders.js";
import { immichFetch, immichJson, ImmichError, type ImmichAlbum } from "./immich.js";

const cleanName = (v: unknown) => (typeof v === "string" ? v.trim().slice(0, 120) : "");

export function libraryRoutes(app: Hono) {
  folderRoutes(app);

  // ---- Albums ---------------------------------------------------------------------------

  app.post("/api/albums", async (c) => {
    const body = (await c.req.json()) as { name?: string; folderId?: string | null; assetIds?: string[] };
    const name = cleanName(body.name);
    if (!name) return c.json({ error: "Name fehlt" }, 400);
    await checkFolder(body.folderId);
    const album = await immichJson<ImmichAlbum>("/albums", { method: "POST", json: { albumName: name, assetIds: body.assetIds ?? [] } });
    await fileNewAlbum(album.id, body.folderId);
    return c.json({ id: album.id, name: album.albumName });
  });

  app.put("/api/albums/:id/assets", async (c) => {
    const { assetIds } = (await c.req.json()) as { assetIds?: string[] };
    const ids = (assetIds ?? []).filter((x) => typeof x === "string");
    // Immich takes large lists, but keep requests moderate.
    for (let i = 0; i < ids.length; i += 500) {
      await immichJson(`/albums/${c.req.param("id")}/assets`, { method: "PUT", json: { ids: ids.slice(i, i + 500) } });
    }
    // Photos of an album in a folder carry the folder's tag.
    await tagAlbumAdditions(c.req.param("id"), ids);
    return c.json({ ok: true, count: ids.length });
  });

  /** Takes photos out of an album (they stay in the library). */
  app.delete("/api/albums/:id/assets", async (c) => {
    const { assetIds } = (await c.req.json()) as { assetIds?: string[] };
    const ids = (assetIds ?? []).filter((x) => typeof x === "string");
    for (let i = 0; i < ids.length; i += 500) {
      await immichJson(`/albums/${c.req.param("id")}/assets`, { method: "DELETE", json: { ids: ids.slice(i, i + 500) } });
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
