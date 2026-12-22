/**
 * User accounts. The first visitor of a fresh installation creates the admin account (like Immich
 * itself), so set it up right after the first start. The admin can add further users; every user
 * connects their own Immich account under Einstellungen.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import type { Context, Hono, MiddlewareHandler } from "hono";
import { getCookie, setCookie, deleteCookie } from "hono/cookie";
import { HTTPException } from "hono/http-exception";
import { DATA_DIR } from "./config.js";
import { clientIp } from "./delivery.js";
import { currentUser, runAs, type User } from "./context.js";
import { db } from "./db.js";
import {
  checkSecondFactor,
  createLoginChallenge,
  deletePasskey,
  disableTotp,
  dropLoginChallenge,
  useLoginChallenge,
  finishPasskeyLogin,
  finishPasskeyRegistration,
  hasTotp,
  issueRecoveryCodes,
  listPasskeys,
  newTotpSecret,
  passkeyLoginOptions,
  passkeyRegistrationOptions,
  checkTotp,
  recoveryLeft,
  totpSetupInfo,
} from "./security.js";

const COOKIE = "immerse_session";
const YEAR = 365 * 24 * 3600;
const USERNAME = /^[a-zA-Z0-9._@-]{2,64}$/;

const sha = (s: string) => crypto.createHash("sha256").update(s).digest("hex");

const scrypt = promisify(crypto.scrypt) as (pw: string, salt: Buffer, len: number, o: crypto.ScryptOptions) => Promise<Buffer>;
const SCRYPT = { N: 16384, r: 8, p: 1 };

/** Runs beside the main thread: checking a password must not hold up everyone else's requests. */
export async function hashPassword(pw: string) {
  const salt = crypto.randomBytes(16);
  const key = await scrypt(pw, salt, 64, SCRYPT);
  return `scrypt$${salt.toString("hex")}$${key.toString("hex")}`;
}

async function checkPassword(pw: string, stored: string) {
  const [, saltHex, keyHex] = stored.split("$");
  if (!saltHex || !keyHex) return false;
  const key = await scrypt(pw.slice(0, 1000), Buffer.from(saltHex, "hex"), 64, SCRYPT);
  return crypto.timingSafeEqual(key, Buffer.from(keyHex, "hex"));
}

/** Compared against when the user does not exist, so the answer takes as long either way. */
const DUMMY = await hashPassword(crypto.randomBytes(16).toString("hex"));

interface UserRow {
  id: number;
  username: string;
  password: string;
  is_admin: number;
  created_at: number;
}

const toUser = (r: UserRow): User => ({
  id: r.id,
  username: r.username,
  isAdmin: !!r.is_admin,
});
const userCount = () => (db.prepare("SELECT COUNT(*) AS n FROM users").get() as { n: number }).n;
const adminCount = () =>
  (
    db.prepare("SELECT COUNT(*) AS n FROM users WHERE is_admin = 1").get() as {
      n: number;
    }
  ).n;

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
  setCookie(c, COOKIE, token, {
    httpOnly: true,
    sameSite: "Lax",
    secure,
    path: "/",
    maxAge: YEAR,
  });
}

function sessionUser(c: Context): User | null {
  const token = getCookie(c, COOKIE);
  if (!token) return null;
  const h = sha(token);
  const row = db
    .prepare(
      "SELECT u.id, u.username, u.password, u.is_admin, u.created_at, s.last_seen FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ?",
    )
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

/**
 * Against password guessing, per client address: every failure makes the next try wait longer, and after twenty
 * within a quarter of an hour the address has to pause – waiting alone does not stop many tries at the same time.
 */
const WINDOW = 15 * 60_000;
const MAX_FAILURES = 20;
const failures = new Map<string, { n: number; t: number }>();
async function throttle(key: string) {
  const now = Date.now();
  if (failures.size > 1000) for (const [k, v] of failures) if (now - v.t > WINDOW) failures.delete(k);
  const f = failures.get(key);
  const n = f && now - f.t <= WINDOW ? f.n : 0;
  if (n >= MAX_FAILURES) throw new HTTPException(429, { message: "Zu viele Fehlversuche. Bitte in einer Viertelstunde noch einmal versuchen." });
  // Counts right away (a success clears it), so tries sent all at once do not slip past.
  failures.set(key, { n: n + 1, t: now });
  if (n) await new Promise((r) => setTimeout(r, Math.min(10_000, 500 * n)));
}

/**
 * Requests that change something must come from Immerse's own pages. Browsers say where a request comes from
 * (Sec-Fetch-Site, Origin); other sites – also other apps on the same domain – are turned away.
 */
export const sameOrigin: MiddlewareHandler = async (c, next) => {
  if (!["GET", "HEAD", "OPTIONS"].includes(c.req.method)) {
    const site = c.req.header("sec-fetch-site");
    if (site ? site !== "same-origin" && site !== "none" : foreignOrigin(c)) return c.json({ error: "Anfrage von einer fremden Seite abgelehnt" }, 403);
  }
  await next();
};
/** Older browsers only send Origin; it must name the host the request went to. */
function foreignOrigin(c: Context) {
  const origin = c.req.header("origin");
  if (!origin) return false;
  const hosts = [c.req.header("x-forwarded-host")?.split(",")[0]?.trim(), c.req.header("host")];
  try {
    return !hosts.includes(new URL(origin).host);
  } catch {
    return true;
  }
}

/** Devices that have not been here for a year (as long as the cookie lives) are signed out. */
export function pruneSessions() {
  db.prepare("DELETE FROM sessions WHERE last_seen < ?").run(Date.now() - YEAR * 1000);
}

function validPassword(pw: unknown): pw is string {
  return typeof pw === "string" && pw.length >= 8 && pw.length <= 256;
}

function removeUserFiles(id: number) {
  fs.rmSync(path.join(DATA_DIR, "thumbs", String(id)), {
    recursive: true,
    force: true,
  });
}

export function authRoutes(app: Hono) {
  app.get("/api/auth/state", (c) => {
    const user = sessionUser(c);
    return c.json({ setup: userCount() === 0, loggedIn: !!user, user });
  });

  /** First start: create the admin account. Only possible while there is no user at all. */
  app.post("/api/auth/setup", async (c) => {
    const { username, password } = (await c.req.json()) as {
      username?: string;
      password?: string;
    };
    const name = username?.trim() ?? "";
    if (!USERNAME.test(name))
      return c.json(
        {
          error: "Benutzername: 2–64 Zeichen, nur Buchstaben, Ziffern und . _ @ -",
        },
        400,
      );
    if (!validPassword(password)) return c.json({ error: "Passwort: mindestens 8 Zeichen" }, 400);
    const hash = await hashPassword(password);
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
    const { username, password } = (await c.req.json()) as {
      username?: string;
      password?: string;
    };
    const row = db.prepare("SELECT * FROM users WHERE username = ?").get(username?.trim() ?? "") as UserRow | undefined;
    const ok = await checkPassword(String(password ?? ""), row?.password ?? DUMMY);
    if (!row || !ok) {
      return c.json({ error: "Benutzername oder Passwort falsch" }, 401);
    }
    failures.delete(ip);
    // Password right: with a second factor the session only comes after the code.
    if (hasTotp(row.id))
      return c.json({
        ok: false,
        twoFactor: true,
        challenge: createLoginChallenge(row.id),
      });
    newSession(c, row.id);
    return c.json({ ok: true });
  });

  app.post("/api/auth/login/2fa", async (c) => {
    const ip = clientIp(c);
    await throttle(`2fa:${ip}`);
    const { challenge, code } = (await c.req.json()) as {
      challenge?: string;
      code?: string;
    };
    const userId = challenge ? useLoginChallenge(challenge) : null;
    if (!userId)
      return c.json(
        {
          error: "Anmeldung abgelaufen, bitte noch einmal mit Passwort anmelden",
          expired: true,
        },
        401,
      );
    const method = checkSecondFactor(userId, String(code ?? ""));
    if (!method) {
      return c.json({ error: "Code falsch" }, 401);
    }
    failures.delete(`2fa:${ip}`);
    dropLoginChallenge(challenge!);
    newSession(c, userId);
    return c.json({
      ok: true,
      usedRecoveryCode: method === "recovery",
      recoveryLeft: recoveryLeft(userId),
    });
  });

  /** Passkey sign-in, step 1: a challenge for the device. */
  app.post("/api/auth/passkey/options", async (c) => c.json(await passkeyLoginOptions(c)));

  /** Step 2: the signed answer. A passkey replaces password and code. */
  app.post("/api/auth/passkey/verify", async (c) => {
    const ip = clientIp(c);
    await throttle(`pk:${ip}`);
    const { key, response } = (await c.req.json()) as {
      key?: string;
      response?: never;
    };
    if (!key || !response) return c.json({ error: "Ungültige Anfrage" }, 400);
    const r = await finishPasskeyLogin(c, key, response);
    if ("error" in r) {
      return c.json({ error: r.error }, 401);
    }
    failures.delete(`pk:${ip}`);
    newSession(c, r.userId);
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
    const { current, password } = (await c.req.json()) as {
      current?: string;
      password?: string;
    };
    const row = db.prepare("SELECT password FROM users WHERE id = ?").get(user.id) as { password: string };
    if (!current || !(await checkPassword(String(current), row.password))) return c.json({ error: "Aktuelles Passwort falsch" }, 401);
    if (!validPassword(password)) return c.json({ error: "Mindestens 8 Zeichen" }, 400);
    db.prepare("UPDATE users SET password = ? WHERE id = ?").run(await hashPassword(password), user.id);
    // Sign out on every other device.
    db.prepare("DELETE FROM sessions WHERE user_id = ? AND token_hash != ?").run(user.id, sha(getCookie(c, COOKIE) ?? ""));
    return c.json({ ok: true });
  });

  // ---- Own security: authenticator app, recovery codes, passkeys (signed-in user) -------------

  const confirmPassword = async (userId: number, pw: unknown) => {
    const row = db.prepare("SELECT password FROM users WHERE id = ?").get(userId) as { password: string };
    return typeof pw === "string" && (await checkPassword(pw, row.password));
  };

  app.get("/api/me/security", (c) => {
    const me = currentUser();
    return c.json({
      totp: hasTotp(me.id),
      recoveryLeft: recoveryLeft(me.id),
      passkeys: listPasskeys(me.id),
    });
  });

  /** Step 1: a new secret (kept as pending until a code from the app confirms it). */
  app.post("/api/me/totp/setup", async (c) => {
    const me = currentUser();
    if (hasTotp(me.id)) return c.json({ error: "Zwei-Faktor ist schon eingerichtet" }, 409);
    const secret = newTotpSecret();
    db.prepare("UPDATE users SET totp_pending = ? WHERE id = ?").run(secret, me.id);
    return c.json(await totpSetupInfo(secret, me.username));
  });

  /** Step 2: the first code from the app switches it on and returns the recovery codes (shown once). */
  app.post("/api/me/totp/enable", async (c) => {
    const me = currentUser();
    const { code } = (await c.req.json()) as { code?: string };
    const row = db.prepare("SELECT totp_pending FROM users WHERE id = ?").get(me.id) as { totp_pending: string | null };
    if (!row.totp_pending) return c.json({ error: "Bitte die Einrichtung neu starten" }, 400);
    const step = checkTotp(row.totp_pending, String(code ?? ""));
    if (step === null)
      return c.json(
        {
          error: "Code falsch – Uhrzeit am Handy prüfen und den aktuellen Code eingeben",
        },
        400,
      );
    db.prepare("UPDATE users SET totp_secret = totp_pending, totp_pending = NULL, totp_last_step = ? WHERE id = ?").run(step, me.id);
    return c.json({ ok: true, recoveryCodes: issueRecoveryCodes(me.id) });
  });

  app.post("/api/me/totp/disable", async (c) => {
    const me = currentUser();
    const { password } = (await c.req.json()) as { password?: string };
    if (!(await confirmPassword(me.id, password))) return c.json({ error: "Passwort falsch" }, 401);
    disableTotp(me.id);
    return c.json({ ok: true });
  });

  app.post("/api/me/recovery-codes", async (c) => {
    const me = currentUser();
    const { password } = (await c.req.json()) as { password?: string };
    if (!(await confirmPassword(me.id, password))) return c.json({ error: "Passwort falsch" }, 401);
    if (!hasTotp(me.id)) return c.json({ error: "Zwei-Faktor ist nicht eingerichtet" }, 400);
    return c.json({ recoveryCodes: issueRecoveryCodes(me.id) });
  });

  app.post("/api/me/passkeys/options", async (c) => c.json(await passkeyRegistrationOptions(c, currentUser())));

  app.post("/api/me/passkeys", async (c) => {
    const { name, response } = (await c.req.json()) as {
      name?: string;
      response?: never;
    };
    if (!response) return c.json({ error: "Ungültige Anfrage" }, 400);
    const err = await finishPasskeyRegistration(c, currentUser().id, response, name ?? "");
    if (err) return c.json({ error: err }, 400);
    return c.json({ ok: true });
  });

  app.delete("/api/me/passkeys/:id", (c) => {
    if (!deletePasskey(currentUser().id, c.req.param("id"))) return c.json({ error: "Passkey nicht gefunden" }, 404);
    return c.json({ ok: true });
  });

  // ---- User management (admins only, checked in requireAuth) --------------------------------

  app.get("/api/users", (c) => {
    const rows = db.prepare("SELECT id, username, is_admin, created_at FROM users ORDER BY id").all() as unknown as UserRow[];
    const connected = new Set(
      (db.prepare("SELECT user_id FROM user_settings WHERE key = 'apiKey' AND value != '\"\"'").all() as { user_id: number }[]).map((r) => r.user_id),
    );
    return c.json(
      rows.map((r) => ({
        ...toUser(r),
        createdAt: r.created_at,
        immich: connected.has(r.id),
        twoFactor: hasTotp(r.id),
        passkeys: listPasskeys(r.id).length,
      })),
    );
  });

  app.post("/api/users", async (c) => {
    const { username, password, isAdmin } = (await c.req.json()) as {
      username?: string;
      password?: string;
      isAdmin?: boolean;
    };
    const name = username?.trim() ?? "";
    if (!USERNAME.test(name))
      return c.json(
        {
          error: "Benutzername: 2–64 Zeichen, nur Buchstaben, Ziffern und . _ @ -",
        },
        400,
      );
    if (!validPassword(password)) return c.json({ error: "Passwort: mindestens 8 Zeichen" }, 400);
    if (db.prepare("SELECT 1 FROM users WHERE username = ?").get(name)) return c.json({ error: "Diesen Benutzernamen gibt es schon" }, 409);
    const r = db
      .prepare("INSERT INTO users (username, password, is_admin, created_at) VALUES (?, ?, ?, ?)")
      .run(name, await hashPassword(password), isAdmin ? 1 : 0, Date.now());
    return c.json({ id: Number(r.lastInsertRowid) });
  });

  app.put("/api/users/:id", async (c) => {
    const id = Number(c.req.param("id"));
    const target = db.prepare("SELECT * FROM users WHERE id = ?").get(id) as UserRow | undefined;
    if (!target) return c.json({ error: "Benutzer nicht gefunden" }, 404);
    const { password, isAdmin, resetSecurity } = (await c.req.json()) as {
      password?: string;
      isAdmin?: boolean;
      resetSecurity?: boolean;
    };
    // Lost phone: the admin switches off the second factor and removes all passkeys of the user.
    if (resetSecurity) {
      disableTotp(id);
      db.prepare("DELETE FROM passkeys WHERE user_id = ?").run(id);
    }
    if (password !== undefined) {
      if (!validPassword(password)) return c.json({ error: "Passwort: mindestens 8 Zeichen" }, 400);
      db.prepare("UPDATE users SET password = ? WHERE id = ?").run(await hashPassword(password), id);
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
