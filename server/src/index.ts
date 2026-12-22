import fs from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import { serve } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import { Hono, type Context } from "hono";
import { HTTPException } from "hono/http-exception";
import { secureHeaders } from "hono/secure-headers";
import { authRoutes, pruneSessions, requireAuth, sameOrigin } from "./auth.js";
import { DATA_DIR, PORT, VERSION } from "./config.js";
import { compressJson, pagePolicy } from "./delivery.js";
import { mapLimit } from "./limit.js";
import { currentUser, uid } from "./context.js";
import { db, getSettings, saveSettings, type Settings } from "./db.js";
import { cacheUsage, developed, packed, prepare, type DevelopSize } from "./develop.js";
import { enqueue, listJobs } from "./finalize.js";
import { aiRoutes } from "./ai.js";
import { externalMaskRoutes, externalRoutes } from "./external.js";
import { lensRoutes } from "./lens.js";
import { metaRoutes } from "./meta.js";
import { shareRoutes } from "./share.js";
import { libraryRoutes } from "./library.js";
import { isSyncing, loosePhotoIds } from "./folders.js";
import { cullRoutes, marksMap, type Marks } from "./cull.js";
import { cameraName, cleanUrl, immichFetch, immichJson, ImmichError, resolveBase, isRawName, isWebImage, type ImmichAlbum, type ImmichAsset } from "./immich.js";

const app = new Hono();

app.onError((err, c) => {
  const status = err instanceof ImmichError || err instanceof HTTPException ? err.status : err instanceof SyntaxError ? 400 : 500;
  if (status >= 500) console.error(err);
  return c.json({ error: err.message }, status as 500);
});

app.use("*", secureHeaders({ xFrameOptions: "SAMEORIGIN", referrerPolicy: "same-origin", crossOriginResourcePolicy: false, crossOriginOpenerPolicy: false }));
app.use("/api/*", compressJson);
app.use("/api/*", sameOrigin);
app.use("/api/*", async (c, next) => {
  c.header("cache-control", "no-store");
  await next();
});
app.use("/api/*", requireAuth);
authRoutes(app);
libraryRoutes(app);
aiRoutes(app);
lensRoutes(app);
metaRoutes(app);
shareRoutes(app);
externalRoutes(app);
externalMaskRoutes(app);
cullRoutes(app);

app.get("/api/health", (c) => c.json({ ok: true, version: VERSION }));

// ---- Settings -------------------------------------------------------------------------

function publicSettings(s: Settings) {
  const { apiKey, elevenlabsKey, falKey, ...rest } = s;
  return { ...rest, hasApiKey: !!apiKey, hasElevenlabsKey: !!elevenlabsKey, hasFalKey: !!falKey };
}

app.get("/api/settings", (c) => c.json(publicSettings(getSettings(uid()))));

app.put("/api/settings", async (c) => {
  const body = (await c.req.json()) as Partial<Settings> & { disconnect?: boolean };
  const patch: Partial<Settings> = {};
  if (body.disconnect) patch.apiKey = "";
  for (const k of ["immichUrl", "immichLocalUrl"] as const) {
    const v = body[k];
    if (typeof v !== "string") continue;
    const url = cleanUrl(v);
    if (url && !/^https?:\/\/[^\s/]+/i.test(url)) return c.json({ error: "Adresse muss mit http:// oder https:// beginnen" }, 400);
    patch[k] = url;
  }
  if (typeof body.apiKey === "string" && body.apiKey.trim()) patch.apiKey = body.apiKey.trim();
  if (typeof body.jpegQuality === "number") patch.jpegQuality = Math.min(100, Math.max(50, Math.round(body.jpegQuality)));
  if (typeof body.trashOriginal === "boolean") patch.trashOriginal = body.trashOriginal;
  saveSettings(uid(), patch);
  return c.json(publicSettings(getSettings(uid())));
});

app.get("/api/status", async (c) => {
  const s = getSettings(uid());
  if (!(s.immichUrl || s.immichLocalUrl) || !s.apiKey) return c.json({ configured: false });
  try {
    const [version, user] = await Promise.all([
      immichJson<{ major: number; minor: number; patch: number }>("/server/version"),
      immichJson<{ name: string; email: string }>("/users/me"),
    ]);
    const { via } = await resolveBase(s);
    return c.json({
      configured: true,
      ok: true,
      version: `${version.major}.${version.minor}.${version.patch}`,
      user: user.name || user.email,
      via,
      cache: await cacheUsage(),
    });
  } catch (e) {
    return c.json({ configured: true, ok: false, error: (e as Error).message });
  }
});

// ---- Library --------------------------------------------------------------------------

app.get("/api/albums", async (c) => {
  const albums = await immichJson<ImmichAlbum[]>("/albums");
  albums.sort((a, b) => (b.endDate ?? "").localeCompare(a.endDate ?? ""));
  return c.json(
    albums.map((a) => ({ id: a.id, name: a.albumName, count: a.assetCount, cover: a.albumThumbnailAssetId ?? null, end: a.endDate ?? null })),
  );
});

app.get("/api/months", async (c) => {
  const buckets = await immichJson<{ timeBucket: string; count: number }[]>("/timeline/buckets?visibility=timeline");
  return c.json(buckets.map((b) => ({ month: b.timeBucket.slice(0, 7), count: b.count })));
});

interface LibAsset {
  id: string;
  name: string;
  raw: boolean;
  date: string;
  favorite: boolean;
  width: number | null;
  height: number | null;
  thumbhash: string | null;
  edited: number | null;
  rating: number | null;
  /** 1 = picked, -1 = rejected, 0 = none (Immerse only). */
  flag: number;
  /** Focus score measured by the browser, null = not measured yet. */
  sharp: number | null;
  /** Picture signature for splitting series by content (see web lib/sharpness.ts). */
  sig: string | null;
  camera: string | null;
}

type Meta = { edited: Map<string, number>; marks: Map<string, Marks> };

function toLib(a: ImmichAsset, meta: Meta): LibAsset {
  const m = meta.marks.get(a.id);
  const e = a.exifInfo;
  return {
    id: a.id,
    name: a.originalFileName,
    raw: isRawName(a.originalFileName),
    date: a.localDateTime ?? a.fileCreatedAt,
    favorite: a.isFavorite,
    width: a.width ?? a.exifInfo?.exifImageWidth ?? null,
    height: a.height ?? a.exifInfo?.exifImageHeight ?? null,
    thumbhash: a.thumbhash ?? null,
    edited: meta.edited.get(a.id) ?? null,
    rating: e?.rating ?? null,
    flag: m?.flag ?? 0,
    sharp: m?.sharp ?? null,
    sig: m?.sig ?? null,
    camera: [e?.make, e?.model].filter(Boolean).join(" ") || null,
  };
}

const metaFor = (ids: string[]): Meta => ({ edited: editedMap(ids), marks: marksMap(ids) });

function editedMap(ids: string[]) {
  const m = new Map<string, number>();
  if (!ids.length) return m;
  const rows = db
    .prepare(`SELECT asset_id, updated_at FROM recipes WHERE user_id = ? AND asset_id IN (SELECT value FROM json_each(?))`)
    .all(uid(), JSON.stringify(ids)) as {
    asset_id: string;
    updated_at: number;
  }[];
  for (const r of rows) m.set(r.asset_id, r.updated_at);
  return m;
}

app.post("/api/assets/search", async (c) => {
  const q = (await c.req.json()) as {
    albumId?: string;
    folderId?: string;
    /** With `folderId`: every photo of the folder and its sub-folders (default: only those without an album). */
    folderAll?: boolean;
    month?: string;
    page?: number;
    edited?: boolean;
    favorite?: boolean;
    trash?: boolean;
  };
  if (q.folderId && !q.folderAll) {
    // A folder like a directory: its sub-folders and albums are shown above, here only its photos without an album.
    // While the albums' folders are being worked out, which photos are without an album is not known yet.
    if (isSyncing()) return c.json({ items: [], nextPage: null, total: 0, pending: true });
    const loose = await loosePhotoIds(q.folderId);
    const items: ImmichAsset[] = [];
    for (let page = 1; loose.size && page <= 100; page++) {
      const res = await immichJson<{ assets: { items: ImmichAsset[]; nextPage: string | null } }>("/search/metadata", {
        method: "POST",
        json: { page, size: 1000, type: "IMAGE", withExif: true, order: "desc", tagIds: [q.folderId] },
      });
      for (const a of res.assets.items) if (loose.has(a.id) && a.type === "IMAGE" && !a.isTrashed) items.push(a);
      if (!res.assets.nextPage) break;
    }
    const meta = metaFor(items.map((a) => a.id));
    return c.json({ items: items.map((a) => toLib(a, meta)), nextPage: null, total: items.length });
  }
  if (q.edited) {
    // Everything with a recipe, newest edit first.
    const rows = db.prepare("SELECT asset_id FROM recipes WHERE user_id = ? ORDER BY updated_at DESC LIMIT 1000").all(uid()) as { asset_id: string }[];
    const ids = rows.map((r) => r.asset_id);
    const assets = (await mapLimit(ids, 12, (id) => immichJson<ImmichAsset>(`/assets/${id}`).catch(() => null))).filter(
      (a): a is ImmichAsset => !!a && !a.isTrashed,
    );
    const meta = metaFor(ids);
    return c.json({ items: assets.map((a) => toLib(a, meta)), nextPage: null, total: assets.length });
  }
  const body: Record<string, unknown> = { page: q.page ?? 1, size: 500, type: "IMAGE", withExif: true, order: "desc", visibility: "timeline" };
  if (q.albumId) {
    body.albumIds = [q.albumId];
    delete body.visibility;
  }
  if (q.folderId) {
    // A folder is a tag; Immich's tag search includes all sub-folders.
    body.tagIds = [q.folderId];
    delete body.visibility;
  }
  if (q.favorite) body.isFavorite = true;
  if (q.trash) {
    // The Immich trash: only trashed assets, whatever their visibility (archived ones too).
    delete body.visibility;
    body.withDeleted = true;
    body.trashedAfter = new Date(0).toISOString();
  }
  if (q.month && /^\d{4}-\d{2}$/.test(q.month)) {
    const [y, m] = q.month.split("-").map(Number);
    body.takenAfter = new Date(Date.UTC(y, m - 1, 1)).toISOString();
    body.takenBefore = new Date(Date.UTC(m === 12 ? y + 1 : y, m === 12 ? 0 : m, 1)).toISOString();
  }
  const res = await immichJson<{ assets: { items: ImmichAsset[]; nextPage: string | null; total: number } }>("/search/metadata", {
    method: "POST",
    json: body,
  });
  const items = res.assets.items.filter((a) => a.type === "IMAGE" && (q.trash ? a.isTrashed !== false : !a.isTrashed));
  const meta = metaFor(items.map((a) => a.id));
  return c.json({ items: items.map((a) => toLib(a, meta)), nextPage: res.assets.nextPage ? Number(res.assets.nextPage) : null, total: res.assets.total });
});

app.get("/api/assets/:id/info", async (c) => {
  const a = await immichJson<ImmichAsset>(`/assets/${c.req.param("id")}`);
  const e = a.exifInfo ?? {};
  const s = getSettings(uid());
  return c.json({
    ...toLib(a, metaFor([a.id])),
    camera: cameraName(e.make, e.model),
    lens: e.lensModel ?? null,
    fNumber: e.fNumber ?? null,
    exposureTime: e.exposureTime ?? null,
    iso: e.iso ?? null,
    focalLength: e.focalLength ?? null,
    immichLink: s.immichUrl ? `${s.immichUrl}/photos/${a.id}` : null,
  });
});

async function pipeImmich(c: Context, res: Response, cache = "private, max-age=86400") {
  if (!res.ok || !res.body) return c.json({ error: `Immich ${res.status}` }, res.status === 404 ? 404 : 502);
  const headers: Record<string, string> = { "content-type": res.headers.get("content-type") ?? "application/octet-stream", "cache-control": cache };
  const len = res.headers.get("content-length");
  if (len) headers["content-length"] = len;
  return new Response(res.body, { status: 200, headers });
}

app.get("/api/assets/:id/thumb", async (c) => {
  const size = c.req.query("size") === "preview" ? "preview" : c.req.query("size") === "fullsize" ? "fullsize" : "thumbnail";
  const res = await immichFetch(`/assets/${c.req.param("id")}/thumbnail?size=${size}`, { headers: { accept: "image/*" } });
  return pipeImmich(c, res);
});

/** Develop these RAWs ahead of time (the photos around the selected one), in the background. */
app.post("/api/assets/prepare", async (c) => {
  const { ids } = (await c.req.json()) as { ids?: string[] };
  prepare(currentUser(), Array.isArray(ids) ? ids.filter((x) => typeof x === "string") : []);
  return c.json({ ok: true });
});

/**
 * Source pixels for the editor.
 *  RAW: developed by dcraw_emu → linear ProPhoto RGB, 16 bit. size=half for editing, full for export.
 *  enc=imz: packed, lossless transfer format (see develop.ts), otherwise a 16-bit PPM.
 *  Other images: the original when the browser can decode it, else Immich's full-size JPEG.
 */
app.get("/api/assets/:id/source", async (c) => {
  const id = c.req.param("id");
  const size: DevelopSize = c.req.query("size") === "full" ? "full" : "half";
  const a = await immichJson<ImmichAsset>(`/assets/${id}`);
  if (isRawName(a.originalFileName)) {
    const imz = c.req.query("enc") === "imz";
    const file = imz ? await packed(a.id, a.originalFileName, size) : await developed(a.id, a.originalFileName, size);
    const st = fs.statSync(file);
    return new Response(Readable.toWeb(fs.createReadStream(file)) as ReadableStream, {
      headers: {
        "content-type": imz ? "application/octet-stream" : "image/x-portable-pixmap",
        "content-length": String(st.size),
        "x-immerse-kind": "raw",
        "x-immerse-gamut": "prophoto",
        "cache-control": "private, max-age=3600",
      },
    });
  }
  const res = isWebImage(a.originalFileName)
    ? await immichFetch(`/assets/${id}/original`, { headers: { accept: "*/*" } })
    : await immichFetch(`/assets/${id}/thumbnail?size=fullsize`, { headers: { accept: "image/*" } });
  const out = await pipeImmich(c, res, "private, max-age=3600");
  out.headers.set("x-immerse-kind", "image");
  return out;
});

// ---- Recipes --------------------------------------------------------------------------

const GROUPS = ["wb", "basic", "curve", "hsl", "detail", "lens", "effects", "geo", "spots", "masks"] as const;

function readRecipe(id: string): Record<string, unknown> | null {
  const row = db.prepare("SELECT recipe FROM recipes WHERE user_id = ? AND asset_id = ?").get(uid(), id) as { recipe: string } | undefined;
  return row ? (JSON.parse(row.recipe) as Record<string, unknown>) : null;
}

function writeRecipe(id: string, recipe: Record<string, unknown> | null, fileName?: string) {
  if (!recipe || !Object.keys(recipe).some((k) => (GROUPS as readonly string[]).includes(k))) {
    db.prepare("DELETE FROM recipes WHERE user_id = ? AND asset_id = ?").run(uid(), id);
    return;
  }
  db.prepare(
    `INSERT INTO recipes (user_id, asset_id, recipe, file_name, updated_at) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(user_id, asset_id) DO UPDATE SET recipe = excluded.recipe, file_name = COALESCE(excluded.file_name, recipes.file_name), updated_at = excluded.updated_at`,
  ).run(uid(), id, JSON.stringify(recipe), fileName ?? null, Date.now());
}

app.post("/api/recipes/query", async (c) => {
  const { ids } = (await c.req.json()) as { ids: string[] };
  const wanted = (Array.isArray(ids) ? ids : []).filter((x) => typeof x === "string").slice(0, 2000);
  const rows = db
    .prepare("SELECT asset_id, recipe FROM recipes WHERE user_id = ? AND asset_id IN (SELECT value FROM json_each(?))")
    .all(uid(), JSON.stringify(wanted)) as { asset_id: string; recipe: string }[];
  return c.json(Object.fromEntries(rows.map((r) => [r.asset_id, JSON.parse(r.recipe)])));
});

app.get("/api/recipes/:id", (c) => c.json({ recipe: readRecipe(c.req.param("id")) }));

/** Small JPEG of the edited look, rendered by the browser, shown in the library grid. */
const THUMB_DIR = path.join(DATA_DIR, "thumbs");
const thumbFile = (id: string) => {
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw new ImmichError("Ungültige Asset-ID", 400);
  const dir = path.join(THUMB_DIR, String(uid()));
  fs.mkdirSync(dir, { recursive: true });
  return path.join(dir, `${id.toLowerCase()}.jpg`);
};

app.put("/api/recipes/:id/thumb", async (c) => {
  const buf = new Uint8Array(await c.req.arrayBuffer());
  if (buf.length > 2_000_000 || buf[0] !== 0xff) return c.json({ error: "Ungültiges Vorschaubild" }, 400);
  fs.writeFileSync(thumbFile(c.req.param("id")), buf);
  return c.json({ ok: true });
});

app.get("/api/recipes/:id/thumb", (c) => {
  const f = thumbFile(c.req.param("id"));
  // not uploaded yet (the recipe is saved first): show the original instead of a broken image
  if (!fs.existsSync(f)) return c.redirect(`/api/assets/${c.req.param("id")}/thumb`, 302);
  return new Response(fs.readFileSync(f), { headers: { "content-type": "image/jpeg", "cache-control": "no-cache" } });
});

app.put("/api/recipes/:id", async (c) => {
  const { recipe, fileName } = (await c.req.json()) as { recipe: Record<string, unknown> | null; fileName?: string };
  writeRecipe(c.req.param("id"), recipe, fileName);
  return c.json({ ok: true });
});

/** Copies the chosen groups of a recipe onto many photos (sync / paste / preset). */
app.post("/api/recipes/apply", async (c) => {
  const { ids, recipe, groups } = (await c.req.json()) as { ids: string[]; recipe: Record<string, unknown>; groups: string[] };
  const gs = (groups ?? []).filter((g) => (GROUPS as readonly string[]).includes(g));
  db.exec("BEGIN");
  try {
    for (const id of ids) {
      const cur = readRecipe(id) ?? {};
      for (const g of gs) {
        if (recipe[g] === undefined || recipe[g] === null) delete cur[g];
        else cur[g] = recipe[g];
      }
      writeRecipe(id, cur);
    }
    db.exec("COMMIT");
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
  return c.json({ ok: true, count: ids.length });
});

app.post("/api/recipes/reset", async (c) => {
  const { ids } = (await c.req.json()) as { ids: string[] };
  for (const id of ids) {
    db.prepare("DELETE FROM recipes WHERE user_id = ? AND asset_id = ?").run(uid(), id);
    fs.rmSync(thumbFile(id), { force: true });
  }
  return c.json({ ok: true });
});

// ---- Presets --------------------------------------------------------------------------

app.get("/api/presets", (c) => {
  const rows = db.prepare("SELECT id, name, recipe FROM presets WHERE user_id = ? ORDER BY name COLLATE NOCASE").all(uid()) as { id: number; name: string; recipe: string }[];
  return c.json(rows.map((r) => ({ id: r.id, name: r.name, recipe: JSON.parse(r.recipe) })));
});

app.post("/api/presets", async (c) => {
  const { name, recipe } = (await c.req.json()) as { name: string; recipe: unknown };
  if (!name?.trim()) return c.json({ error: "Name fehlt" }, 400);
  const r = db.prepare("INSERT INTO presets (user_id, name, recipe, created_at) VALUES (?, ?, ?, ?)").run(uid(), name.trim(), JSON.stringify(recipe), Date.now());
  return c.json({ id: Number(r.lastInsertRowid) });
});

app.put("/api/presets/:id", async (c) => {
  const { name, recipe } = (await c.req.json()) as { name?: string; recipe?: unknown };
  const id = Number(c.req.param("id"));
  if (name?.trim()) db.prepare("UPDATE presets SET name = ? WHERE id = ? AND user_id = ?").run(name.trim(), id, uid());
  if (recipe) db.prepare("UPDATE presets SET recipe = ? WHERE id = ? AND user_id = ?").run(JSON.stringify(recipe), id, uid());
  return c.json({ ok: true });
});

app.delete("/api/presets/:id", (c) => {
  db.prepare("DELETE FROM presets WHERE id = ? AND user_id = ?").run(Number(c.req.param("id")), uid());
  return c.json({ ok: true });
});

// ---- Finalize -------------------------------------------------------------------------

app.post("/api/finalize/:id", async (c) => {
  const id = c.req.param("id");
  const fileName = c.req.query("name") ?? "";
  const buf = new Uint8Array(await c.req.arrayBuffer());
  if (buf.length < 1000 || buf[0] !== 0xff || buf[1] !== 0xd8) return c.json({ error: "Kein JPEG" }, 400);
  const recipe = JSON.stringify(readRecipe(id) ?? {});
  const job = await enqueue(id, buf, fileName, recipe);
  return c.json(job);
});

app.get("/api/finalize/jobs", (c) => c.json(listJobs()));

app.get("/api/finalized", (c) => {
  const rows = db
    .prepare("SELECT asset_id, new_asset_id, file_name, trashed, finalized_at FROM finalized WHERE user_id = ? ORDER BY finalized_at DESC LIMIT 500")
    .all(uid());
  return c.json(rows);
});

// ---- Web app --------------------------------------------------------------------------

const WEB_DIR = path.resolve(import.meta.dirname, "../../web/dist");
const INDEX = path.join(WEB_DIR, "index.html");
if (fs.existsSync(INDEX)) {
  const root = path.relative(process.cwd(), WEB_DIR) || ".";
  const index = fs.readFileSync(INDEX, "utf8");
  const policy = pagePolicy(index)();
  // Built files exist as .br/.gz too (web/scripts/precompress.mjs); the browser gets the small version.
  app.use("/assets/*", serveStatic({ root, precompressed: true, onFound: (_p, c) => c.header("cache-control", "public, max-age=31536000, immutable") }));
  // A file of an earlier version is a real 404. Answering with the page (as before, and marked "keep for a year")
  // left an open tab with HTML where it expected a script.
  app.get("/assets/*", (c) => c.text("Nicht gefunden", 404));
  app.use(
    "/*",
    serveStatic({
      root,
      precompressed: true,
      onFound: (p, c) => {
        c.header("cache-control", "no-cache");
        if (/index\.html(\.\w+)?$/.test(p)) c.header("content-security-policy", policy);
      },
    }),
  );
  app.get("*", (c) => {
    c.header("cache-control", "no-cache");
    c.header("content-security-policy", policy);
    return c.html(index);
  });
} else {
  app.get("*", (c) => c.text("Web-App nicht gebaut", 404));
}

pruneSessions();
setInterval(pruneSessions, 24 * 3600_000).unref();

serve({ fetch: app.fetch, port: PORT }, (info) => console.log(`Immerse ${VERSION} läuft auf Port ${info.port}`));
