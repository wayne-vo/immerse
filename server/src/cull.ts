/**
 * Culling: pick/reject flags (kept in Immerse), star ratings (written to Immich),
 * focus scores measured by the browser, and moving rejected photos to the Immich trash.
 */
import type { Hono } from "hono";
import { uid } from "./context.js";
import { db } from "./db.js";
import { immichJson, ImmichError } from "./immich.js";

export interface Marks {
  flag: number;
  sharp: number | null;
  sig: string | null;
}

/** Flags and focus scores of the given assets (only rows that exist). */
export function marksMap(ids: string[]) {
  const m = new Map<string, Marks>();
  for (let i = 0; i < ids.length; i += 500) {
    const part = ids.slice(i, i + 500);
    const rows = db
      .prepare(`SELECT asset_id, flag, sharp, sig FROM asset_marks WHERE user_id = ? AND asset_id IN (${part.map(() => "?").join(",")})`)
      .all(uid(), ...part) as { asset_id: string; flag: number; sharp: number | null; sig: string | null }[];
    for (const r of rows) m.set(r.asset_id, { flag: r.flag, sharp: r.sharp, sig: r.sig });
  }
  return m;
}

const cleanIds = (v: unknown) => {
  if (!Array.isArray(v)) throw new ImmichError("ids fehlen", 400);
  const ids = v.filter((x): x is string => typeof x === "string" && /^[0-9a-f-]{36}$/i.test(x));
  if (ids.length > 5000) throw new ImmichError("Zu viele Fotos auf einmal", 400);
  return ids;
};

export function cullRoutes(app: Hono) {
  /** Star rating 0–5, stored in Immich (shows there and in every other app that reads it). */
  app.put("/api/assets/rating", async (c) => {
    const body = (await c.req.json()) as { ids?: unknown; rating?: unknown };
    const ids = cleanIds(body.ids);
    const rating = Math.round(Number(body.rating));
    if (!(rating >= 0 && rating <= 5)) return c.json({ error: "Bewertung muss 0 bis 5 sein" }, 400);
    if (!ids.length) return c.json({ ok: true });
    try {
      await immichJson("/assets", { method: "PUT", json: { ids, rating } });
    } catch (e) {
      // Some Immich versions only accept null for "no rating".
      if (rating !== 0) throw e;
      await immichJson("/assets", { method: "PUT", json: { ids, rating: null } });
    }
    return c.json({ ok: true });
  });

  /** Pick (1), reject (-1) or clear (0). */
  app.put("/api/assets/flag", async (c) => {
    const body = (await c.req.json()) as { ids?: unknown; flag?: unknown };
    const ids = cleanIds(body.ids);
    const flag = Number(body.flag);
    if (![-1, 0, 1].includes(flag)) return c.json({ error: "Ungültige Markierung" }, 400);
    const stmt = db.prepare(
      `INSERT INTO asset_marks (user_id, asset_id, flag, updated_at) VALUES (?, ?, ?, ?)
       ON CONFLICT(user_id, asset_id) DO UPDATE SET flag = excluded.flag, updated_at = excluded.updated_at`,
    );
    db.exec("BEGIN");
    try {
      for (const id of ids) stmt.run(uid(), id, flag, Date.now());
      db.exec("COMMIT");
    } catch (e) {
      db.exec("ROLLBACK");
      throw e;
    }
    return c.json({ ok: true });
  });

  /** Focus scores and picture signatures measured in the browser: { scores: { [id]: number }, sigs: { [id]: string } }. */
  app.put("/api/assets/sharpness", async (c) => {
    const { scores, sigs } = (await c.req.json()) as { scores?: Record<string, unknown>; sigs?: Record<string, unknown> };
    const stmt = db.prepare(
      `INSERT INTO asset_marks (user_id, asset_id, sharp, sig, updated_at) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(user_id, asset_id) DO UPDATE SET sharp = excluded.sharp, sig = COALESCE(excluded.sig, asset_marks.sig)`,
    );
    const sigOf = (id: string) => {
      const v = sigs?.[id];
      return typeof v === "string" && /^[A-Za-z0-9+/=]{1,600}$/.test(v) ? v : null;
    };
    const entries = Object.entries(scores ?? {})
      .filter(([id, v]) => /^[0-9a-f-]{36}$/i.test(id) && typeof v === "number" && Number.isFinite(v))
      .slice(0, 2000);
    db.exec("BEGIN");
    try {
      for (const [id, v] of entries) stmt.run(uid(), id, Math.round((v as number) * 1000) / 1000, sigOf(id), Date.now());
      db.exec("COMMIT");
    } catch (e) {
      db.exec("ROLLBACK");
      throw e;
    }
    return c.json({ ok: true, count: entries.length });
  });

  /**
   * Moves photos to the Immich trash (restorable there). Their flag is cleared; focus score and picture
   * signature stay, so a restored photo needs no new measurement.
   */
  app.post("/api/assets/trash", async (c) => {
    const ids = cleanIds(((await c.req.json()) as { ids?: unknown }).ids);
    if (!ids.length) return c.json({ ok: true, count: 0 });
    for (let i = 0; i < ids.length; i += 500) {
      await immichJson("/assets", { method: "DELETE", json: { ids: ids.slice(i, i + 500), force: false } });
    }
    const upd = db.prepare("UPDATE asset_marks SET flag = 0 WHERE user_id = ? AND asset_id = ?");
    for (const id of ids) upd.run(uid(), id);
    return c.json({ ok: true, count: ids.length });
  });

  /** Favorite on/off, stored in Immich. */
  app.put("/api/assets/favorite", async (c) => {
    const body = (await c.req.json()) as { ids?: unknown; favorite?: unknown };
    const ids = cleanIds(body.ids);
    if (!ids.length) return c.json({ ok: true, count: 0 });
    for (let i = 0; i < ids.length; i += 500) {
      await immichJson("/assets", { method: "PUT", json: { ids: ids.slice(i, i + 500), isFavorite: body.favorite === true } });
    }
    return c.json({ ok: true, count: ids.length });
  });

  /** Days until Immich empties its trash by itself (0 = moved photos are deleted right away). */
  app.get("/api/trash/info", async (c) => {
    const cfg = await immichJson<{ trashDays?: number }>("/server/config").catch(() => null);
    return c.json({ days: typeof cfg?.trashDays === "number" ? cfg.trashDays : null });
  });

  /** Takes photos back out of the Immich trash. A finalized original then counts as kept again. */
  app.post("/api/assets/restore", async (c) => {
    const ids = cleanIds(((await c.req.json()) as { ids?: unknown }).ids);
    if (!ids.length) return c.json({ ok: true, count: 0 });
    for (let i = 0; i < ids.length; i += 500) {
      await immichJson("/trash/restore/assets", { method: "POST", json: { ids: ids.slice(i, i + 500) } });
    }
    const upd = db.prepare("UPDATE finalized SET trashed = 0 WHERE user_id = ? AND asset_id = ?");
    for (const id of ids) upd.run(uid(), id);
    return c.json({ ok: true, count: ids.length });
  });
}
