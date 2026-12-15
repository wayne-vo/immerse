/**
 * User accounts. The first visitor of a fresh installation creates the admin account (like Immich
 * itself), so set it up right after the first start. The admin can add further users; every user
 * connects their own Immich account under Einstellungen.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { Context, Hono, MiddlewareHandler } from "hono";
import { getCookie, setCookie, deleteCookie } from "hono/cookie";
import { getConnInfo } from "@hono/node-server/conninfo";
import { DATA_DIR } from "./config.js";
import { currentUser, runAs, type User } from "./context.js";
import { db } from "./db.js";

const COOKIE = "immerse_session";
const YEAR = 365 * 24 * 3600;
const USERNAME = /^[a-zA-Z0-9._@-]{2,64}$/;

const sha = (s: string) => crypto.createHash("sha256").update(s).digest("hex");

export function hashPassword(pw: string) {
  const salt = crypto.randomBytes(16);
  const key = crypto.scryptSync(pw, salt, 64, { N: 16384, r: 8, p: 1 });
  return `scrypt$${salt.toString("hex")}$${key.toString("hex")}`;
}

function checkPassword(pw: string, stored: string) {
  const [, saltHex, keyHex] = stored.split("$");
  if (!saltHex || !keyHex) return false;
  const key = crypto.scryptSync(pw, Buffer.from(saltHex, "hex"), 64, { N: 16384, r: 8, p: 1 });
  return crypto.timingSafeEqual(key, Buffer.from(keyHex, "hex"));
}

/** Compared against when the user does not exist, so the answer takes as long either way. */
const DUMMY = hashPassword(crypto.randomBytes(16).toString("hex"));

/** Client address, honouring a reverse proxy (X-Real-IP / X-Forwarded-For). */
export function clientIp(c: Context) {
  const fwd = c.req.header("x-real-ip") ?? c.req.header("x-forwarded-for")?.split(",")[0]?.trim();
  if (fwd) return fwd;
  try {
    return getConnInfo(c).remote.address ?? "";
  } catch {
    return "";
  }
}

interface UserRow {
  id: number;
  username: string;
  password: string;
  is_admin: number;
  created_at: number;
}

const toUser = (r: UserRow): User => ({ id: r.id, username: r.username, isAdmin: !!r.is_admin });
const userCount = () => (db.prepare("SELECT COUNT(*) AS n FROM users").get() as { n: number }).n;
const adminCount = () => (db.prepare("SELECT COUNT(*) AS n FROM users WHERE is_admin = 1").get() as { n: number }).n;

function newSession(c: Context, userId: number) {
  const token = crypto.randomBytes(32).toString("base64url");
  const now = Date.now();
  db.prepare("INSERT INTO sessions (token_hash, user_id, created_at, last_seen, agent) VALUES (?, ?, ?, ?, ?)").run(
    sha(token),
    userId,
    now,
    now,
    c.req.header("user-agent") ?? "",
  );
  const secure = c.req.header("x-forwarded-proto") === "https" || new URL(c.req.url).protocol === "https:";
  setCookie(c, COOKIE, token, { httpOnly: true, sameSite: "Lax", secure, path: "/", maxAge: YEAR });
}

function sessionUser(c: Context): User | null {
  const token = getCookie(c, COOKIE);
  if (!token) return null;
  const h = sha(token);
  const row = db
    .prepare("SELECT u.id, u.username, u.password, u.is_admin, u.created_at, s.last_seen FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ?")
    .get(h) as (UserRow & { last_seen: number }) | undefined;
  if (!row) return null;
  if (Date.now() - row.last_seen > 3600_000) db.prepare("UPDATE sessions SET last_seen = ? WHERE token_hash = ?").run(Date.now(), h);
  return toUser(row);
}

export const requireAuth: MiddlewareHandler = async (c, next) => {
  const p = c.req.path;
  if (p === "/api/health" || p.startsWith("/api/auth/")) return next();
  const user = sessionUser(c);
  if (!user) return c.json({ error: "Nicht angemeldet", auth: true }, 401);
  if (p.startsWith("/api/users") && !user.isAdmin) return c.json({ error: "Nur für Administratoren" }, 403);
  await runAs(user, () => next());
};

/** Slows down password guessing per client address (resets after a successful login). */
const failures = new Map<string, { n: number; t: number }>();
async function throttle(ip: string) {
  const f = failures.get(ip);
  if (f && Date.now() - f.t > 15 * 60_000) failures.delete(ip);
  const n = failures.get(ip)?.n ?? 0;
  if (n) await new Promise((r) => setTimeout(r, Math.min(10_000, 500 * n)));
}

function validPassword(pw: unknown): pw is string {
  return typeof pw === "string" && pw.length >= 8 && pw.length <= 256;
}

function removeUserFiles(id: number) {
  fs.rmSync(path.join(DATA_DIR, "thumbs", String(id)), { recursive: true, force: true });
}

export function authRoutes(app: Hono) {
  app.get("/api/auth/state", (c) => {
    const user = sessionUser(c);
    return c.json({ setup: userCount() === 0, loggedIn: !!user, user });
  });

  /** First start: create the admin account. Only possible while there is no user at all. */
  app.post("/api/auth/setup", async (c) => {
    const { username, password } = (await c.req.json()) as { username?: string; password?: string };
    const name = username?.trim() ?? "";
    if (!USERNAME.test(name)) return c.json({ error: "Benutzername: 2–64 Zeichen, nur Buchstaben, Ziffern und . _ @ -" }, 400);
    if (!validPassword(password)) return c.json({ error: "Passwort: mindestens 8 Zeichen" }, 400);
    const hash = hashPassword(password);
    db.exec("BEGIN IMMEDIATE");
    let id: number;
    try {
      if (userCount() > 0) {
        db.exec("ROLLBACK");
        return c.json({ error: "Immerse ist bereits eingerichtet. Bitte anmelden." }, 409);
      }
      id = Number(db.prepare("INSERT INTO users (username, password, is_admin, created_at) VALUES (?, ?, 1, ?)").run(name, hash, Date.now()).lastInsertRowid);
      db.exec("COMMIT");
    } catch (e) {
      db.exec("ROLLBACK");
      throw e;
    }
    newSession(c, id);
    return c.json({ ok: true });
  });

  app.post("/api/auth/login", async (c) => {
    const ip = clientIp(c);
    await throttle(ip);
    const { username, password } = (await c.req.json()) as { username?: string; password?: string };
    const row = db.prepare("SELECT * FROM users WHERE username = ?").get(username?.trim() ?? "") as UserRow | undefined;
    const ok = checkPassword(password ?? "", row?.password ?? DUMMY);
    if (!row || !ok) {
      const f = failures.get(ip) ?? { n: 0, t: 0 };
      failures.set(ip, { n: f.n + 1, t: Date.now() });
      return c.json({ error: "Benutzername oder Passwort falsch" }, 401);
    }
    failures.delete(ip);
    newSession(c, row.id);
    return c.json({ ok: true });
  });

  app.post("/api/auth/logout", (c) => {
    const token = getCookie(c, COOKIE);
    if (token) db.prepare("DELETE FROM sessions WHERE token_hash = ?").run(sha(token));
    deleteCookie(c, COOKIE, { path: "/" });
    return c.json({ ok: true });
  });

  app.post("/api/auth/password", async (c) => {
    const user = sessionUser(c);
    if (!user) return c.json({ error: "Nicht angemeldet", auth: true }, 401);
    const { current, password } = (await c.req.json()) as { current?: string; password?: string };
    const row = db.prepare("SELECT password FROM users WHERE id = ?").get(user.id) as { password: string };
    if (!current || !checkPassword(current, row.password)) return c.json({ error: "Aktuelles Passwort falsch" }, 401);
    if (!validPassword(password)) return c.json({ error: "Mindestens 8 Zeichen" }, 400);
    db.prepare("UPDATE users SET password = ? WHERE id = ?").run(hashPassword(password), user.id);
    // Sign out on every other device.
    db.prepare("DELETE FROM sessions WHERE user_id = ? AND token_hash != ?").run(user.id, sha(getCookie(c, COOKIE) ?? ""));
    return c.json({ ok: true });
  });

  // ---- User management (admins only, checked in requireAuth) --------------------------------

  app.get("/api/users", (c) => {
    const rows = db.prepare("SELECT id, username, is_admin, created_at FROM users ORDER BY id").all() as unknown as UserRow[];
    const connected = new Set(
      (db.prepare("SELECT user_id FROM user_settings WHERE key = 'apiKey' AND value != '\"\"'").all() as { user_id: number }[]).map((r) => r.user_id),
    );
    return c.json(rows.map((r) => ({ ...toUser(r), createdAt: r.created_at, immich: connected.has(r.id) })));
  });

  app.post("/api/users", async (c) => {
    const { username, password, isAdmin } = (await c.req.json()) as { username?: string; password?: string; isAdmin?: boolean };
    const name = username?.trim() ?? "";
    if (!USERNAME.test(name)) return c.json({ error: "Benutzername: 2–64 Zeichen, nur Buchstaben, Ziffern und . _ @ -" }, 400);
    if (!validPassword(password)) return c.json({ error: "Passwort: mindestens 8 Zeichen" }, 400);
    if (db.prepare("SELECT 1 FROM users WHERE username = ?").get(name)) return c.json({ error: "Diesen Benutzernamen gibt es schon" }, 409);
    const r = db.prepare("INSERT INTO users (username, password, is_admin, created_at) VALUES (?, ?, ?, ?)").run(name, hashPassword(password), isAdmin ? 1 : 0, Date.now());
    return c.json({ id: Number(r.lastInsertRowid) });
  });

  app.put("/api/users/:id", async (c) => {
    const id = Number(c.req.param("id"));
    const target = db.prepare("SELECT * FROM users WHERE id = ?").get(id) as UserRow | undefined;
    if (!target) return c.json({ error: "Benutzer nicht gefunden" }, 404);
    const { password, isAdmin } = (await c.req.json()) as { password?: string; isAdmin?: boolean };
    if (password !== undefined) {
      if (!validPassword(password)) return c.json({ error: "Passwort: mindestens 8 Zeichen" }, 400);
      db.prepare("UPDATE users SET password = ? WHERE id = ?").run(hashPassword(password), id);
      if (id !== currentUser().id) db.prepare("DELETE FROM sessions WHERE user_id = ?").run(id);
    }
    if (typeof isAdmin === "boolean" && isAdmin !== !!target.is_admin) {
      if (!isAdmin && adminCount() <= 1) return c.json({ error: "Es muss mindestens einen Administrator geben" }, 400);
      db.prepare("UPDATE users SET is_admin = ? WHERE id = ?").run(isAdmin ? 1 : 0, id);
    }
    return c.json({ ok: true });
  });

  app.delete("/api/users/:id", (c) => {
    const id = Number(c.req.param("id"));
    if (id === currentUser().id) return c.json({ error: "Das eigene Konto kann nicht gelöscht werden" }, 400);
    const target = db.prepare("SELECT * FROM users WHERE id = ?").get(id) as UserRow | undefined;
    if (!target) return c.json({ error: "Benutzer nicht gefunden" }, 404);
    if (target.is_admin && adminCount() <= 1) return c.json({ error: "Es muss mindestens einen Administrator geben" }, 400);
    // Recipes, presets, history, settings and sessions go with the user (ON DELETE CASCADE).
    db.prepare("DELETE FROM users WHERE id = ?").run(id);
    removeUserFiles(id);
    return c.json({ ok: true });
  });
}
