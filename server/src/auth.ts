/**
 * Single-user login. Immerse is reachable from the internet (NPM) and may move photos to the Immich
 * trash, so every API call needs a session. The password is set on the first visit – only from the
 * home network, so nobody outside can claim the fresh installation.
 */
import crypto from "node:crypto";
import type { Context, Hono, MiddlewareHandler } from "hono";
import { getCookie, setCookie, deleteCookie } from "hono/cookie";
import { getConnInfo } from "@hono/node-server/conninfo";
import { db } from "./db.js";

db.exec(`CREATE TABLE IF NOT EXISTS auth (key TEXT PRIMARY KEY, value TEXT NOT NULL);
         CREATE TABLE IF NOT EXISTS sessions (token_hash TEXT PRIMARY KEY, created_at INTEGER NOT NULL, last_seen INTEGER NOT NULL, agent TEXT)`);

const COOKIE = "immerse_session";
const YEAR = 365 * 24 * 3600;

const sha = (s: string) => crypto.createHash("sha256").update(s).digest("hex");

function getHash(): string | null {
  const row = db.prepare("SELECT value FROM auth WHERE key = 'password'").get() as { value: string } | undefined;
  return row?.value ?? null;
}

function hashPassword(pw: string) {
  const salt = crypto.randomBytes(16);
  const key = crypto.scryptSync(pw, salt, 64, { N: 16384, r: 8, p: 1 });
  return `scrypt$${salt.toString("hex")}$${key.toString("hex")}`;
}

function checkPassword(pw: string, stored: string) {
  const [, saltHex, keyHex] = stored.split("$");
  const key = crypto.scryptSync(pw, Buffer.from(saltHex, "hex"), 64, { N: 16384, r: 8, p: 1 });
  return crypto.timingSafeEqual(key, Buffer.from(keyHex, "hex"));
}

/** Client address, honouring the reverse proxy (NPM sets X-Real-IP / X-Forwarded-For). */
export function clientIp(c: Context) {
  const fwd = c.req.header("x-real-ip") ?? c.req.header("x-forwarded-for")?.split(",")[0]?.trim();
  if (fwd) return fwd;
  try {
    return getConnInfo(c).remote.address ?? "";
  } catch {
    return "";
  }
}

/** Private ranges: LAN, loopback and the Docker bridge (port mapping can hide the LAN address). */
const isHomeNet = (ip: string) =>
  /^(::ffff:)?(192\.168\.|127\.|10\.|172\.(1[6-9]|2\d|3[01])\.)/.test(ip) || ip === "::1";

function newSession(c: Context) {
  const token = crypto.randomBytes(32).toString("base64url");
  const now = Date.now();
  db.prepare("INSERT INTO sessions (token_hash, created_at, last_seen, agent) VALUES (?, ?, ?, ?)").run(sha(token), now, now, c.req.header("user-agent") ?? "");
  const secure = c.req.header("x-forwarded-proto") === "https" || new URL(c.req.url).protocol === "https:";
  setCookie(c, COOKIE, token, { httpOnly: true, sameSite: "Lax", secure, path: "/", maxAge: YEAR });
}

function sessionOk(c: Context) {
  const token = getCookie(c, COOKIE);
  if (!token) return false;
  const h = sha(token);
  const row = db.prepare("SELECT last_seen FROM sessions WHERE token_hash = ?").get(h) as { last_seen: number } | undefined;
  if (!row) return false;
  if (Date.now() - row.last_seen > 3600_000) db.prepare("UPDATE sessions SET last_seen = ? WHERE token_hash = ?").run(Date.now(), h);
  return true;
}

export const requireAuth: MiddlewareHandler = async (c, next) => {
  const p = c.req.path;
  if (p === "/api/health" || p.startsWith("/api/auth/")) return next();
  if (!sessionOk(c)) return c.json({ error: "Nicht angemeldet", auth: true }, 401);
  return next();
};

let failures = 0;

export function authRoutes(app: Hono) {
  app.get("/api/auth/state", (c) => {
    const hasPw = !!getHash();
    return c.json({ setup: !hasPw, canSetup: !hasPw && isHomeNet(clientIp(c)), loggedIn: hasPw && sessionOk(c) });
  });

  app.post("/api/auth/setup", async (c) => {
    if (getHash()) return c.json({ error: "Passwort ist schon festgelegt" }, 409);
    if (!isHomeNet(clientIp(c))) return c.json({ error: "Die Ersteinrichtung geht nur aus dem Heimnetz." }, 403);
    const { password } = (await c.req.json()) as { password?: string };
    if (!password || password.length < 8) return c.json({ error: "Mindestens 8 Zeichen" }, 400);
    db.prepare("INSERT INTO auth (key, value) VALUES ('password', ?)").run(hashPassword(password));
    newSession(c);
    return c.json({ ok: true });
  });

  app.post("/api/auth/login", async (c) => {
    const stored = getHash();
    if (!stored) return c.json({ error: "Noch kein Passwort festgelegt" }, 409);
    const { password } = (await c.req.json()) as { password?: string };
    if (!password || !checkPassword(password, stored)) {
      failures++;
      await new Promise((r) => setTimeout(r, Math.min(5000, 500 * failures)));
      return c.json({ error: "Passwort falsch" }, 401);
    }
    failures = 0;
    newSession(c);
    return c.json({ ok: true });
  });

  app.post("/api/auth/logout", (c) => {
    const token = getCookie(c, COOKIE);
    if (token) db.prepare("DELETE FROM sessions WHERE token_hash = ?").run(sha(token));
    deleteCookie(c, COOKIE, { path: "/" });
    return c.json({ ok: true });
  });

  app.post("/api/auth/password", async (c) => {
    if (!sessionOk(c)) return c.json({ error: "Nicht angemeldet" }, 401);
    const { current, password } = (await c.req.json()) as { current?: string; password?: string };
    const stored = getHash();
    if (!stored || !current || !checkPassword(current, stored)) return c.json({ error: "Aktuelles Passwort falsch" }, 401);
    if (!password || password.length < 8) return c.json({ error: "Mindestens 8 Zeichen" }, 400);
    db.prepare("UPDATE auth SET value = ? WHERE key = 'password'").run(hashPassword(password));
    // Sign out on every other device.
    const keep = sha(getCookie(c, COOKIE) ?? "");
    db.prepare("DELETE FROM sessions WHERE token_hash != ?").run(keep);
    return c.json({ ok: true });
  });
}
