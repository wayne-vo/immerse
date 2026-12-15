/**
 * Second factor and passkeys.
 *  - TOTP (RFC 6238, SHA-1, 6 digits, 30 s) – every authenticator app understands it – plus ten one-time
 *    recovery codes.
 *  - Passkeys (WebAuthn): Face ID / Touch ID / Windows Hello / security key. A passkey is a complete sign-in
 *    on its own (device + biometrics/PIN), so it skips password and code.
 * Same approach as Intersphere.
 */
import crypto from "node:crypto";
import type { Context } from "hono";
import QRCode from "qrcode";
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
  type AuthenticationResponseJSON,
  type AuthenticatorTransportFuture,
  type RegistrationResponseJSON,
} from "@simplewebauthn/server";
import { db } from "./db.js";

const sha = (s: string) => crypto.createHash("sha256").update(s).digest("hex");

// ---- TOTP ---------------------------------------------------------------------------------

const STEP = 30;
const DIGITS = 6;
const B32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

function base32Encode(buf: Buffer) {
  let bits = 0;
  let value = 0;
  let out = "";
  for (const byte of buf) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += B32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}

function base32Decode(input: string) {
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const ch of input.toUpperCase().replace(/[^A-Z2-7]/g, "")) {
    value = (value << 5) | B32.indexOf(ch);
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

export const newTotpSecret = () => base32Encode(crypto.randomBytes(20));

export function totpCode(secret: string, step: number) {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const h = crypto.createHmac("sha1", base32Decode(secret)).update(counter).digest();
  const o = h[h.length - 1] & 0xf;
  return String((h.readUInt32BE(o) & 0x7fffffff) % 10 ** DIGITS).padStart(DIGITS, "0");
}

/** The matching time step (one step of clock drift either way), or null. Steps up to `lastStep` are spent. */
export function checkTotp(secret: string, code: string, lastStep = 0, ts = Date.now()): number | null {
  const clean = code.replace(/\s+/g, "");
  if (!/^\d{6}$/.test(clean)) return null;
  const now = Math.floor(ts / 1000 / STEP);
  for (let d = -1; d <= 1; d++) {
    const step = now + d;
    if (step <= lastStep) continue;
    if (crypto.timingSafeEqual(Buffer.from(totpCode(secret, step)), Buffer.from(clean))) return step;
  }
  return null;
}

export async function totpSetupInfo(secret: string, account: string) {
  const label = encodeURIComponent(`Immerse:${account}`);
  const q = new URLSearchParams({
    secret,
    issuer: "Immerse",
    algorithm: "SHA1",
    digits: String(DIGITS),
    period: String(STEP),
  });
  const uri = `otpauth://totp/${label}?${q}`;
  const qr = await QRCode.toString(uri, {
    type: "svg",
    margin: 1,
    errorCorrectionLevel: "M",
  });
  return { secret, uri, qr };
}

// ---- Recovery codes -----------------------------------------------------------------------

const RC_ALPHABET = "abcdefghjkmnpqrstuvwxyz23456789";
const normRc = (c: string) => c.toLowerCase().replace(/[^a-z0-9]/g, "");

/** Replaces the recovery codes of a user; the plain codes are shown once. */
export function issueRecoveryCodes(userId: number) {
  const codes: string[] = [];
  for (let i = 0; i < 10; i++) {
    let raw = "";
    for (let j = 0; j < 10; j++) raw += RC_ALPHABET[crypto.randomInt(RC_ALPHABET.length)];
    codes.push(`${raw.slice(0, 5)}-${raw.slice(5)}`);
  }
  db.prepare("DELETE FROM recovery_codes WHERE user_id = ?").run(userId);
  const ins = db.prepare("INSERT INTO recovery_codes (user_id, code_hash) VALUES (?, ?)");
  for (const c of codes) ins.run(userId, sha(normRc(c)));
  return codes;
}

export const recoveryLeft = (userId: number) =>
  (db.prepare("SELECT COUNT(*) AS n FROM recovery_codes WHERE user_id = ? AND used_at IS NULL").get(userId) as { n: number }).n;

/** Checks an authenticator code or spends a recovery code. */
export function checkSecondFactor(userId: number, input: string): "totp" | "recovery" | null {
  const row = db.prepare("SELECT totp_secret, totp_last_step FROM users WHERE id = ?").get(userId) as
    | { totp_secret: string | null; totp_last_step: number }
    | undefined;
  if (!row?.totp_secret) return null;
  const code = input.trim();
  if (/^\d[\d\s]{4,8}\d$/.test(code)) {
    const step = checkTotp(row.totp_secret, code, row.totp_last_step);
    if (step === null) return null;
    // Guarded: the same code cannot be used twice, not even by two parallel requests.
    return db.prepare("UPDATE users SET totp_last_step = ? WHERE id = ? AND totp_last_step < ?").run(step, userId, step).changes === 1 ? "totp" : null;
  }
  const n = normRc(code);
  if (n.length !== 10) return null;
  const r = db.prepare("UPDATE recovery_codes SET used_at = ? WHERE user_id = ? AND code_hash = ? AND used_at IS NULL").run(Date.now(), userId, sha(n));
  return r.changes === 1 ? "recovery" : null;
}

export function disableTotp(userId: number) {
  db.prepare("UPDATE users SET totp_secret = NULL, totp_pending = NULL, totp_last_step = 0 WHERE id = ?").run(userId);
  db.prepare("DELETE FROM recovery_codes WHERE user_id = ?").run(userId);
}

export const hasTotp = (userId: number) =>
  !!(db.prepare("SELECT totp_secret FROM users WHERE id = ?").get(userId) as { totp_secret: string | null } | undefined)?.totp_secret;

// ---- Login challenges (password right, second factor pending) ------------------------------

const loginChallenges = new Map<string, { userId: number; expires: number; attempts: number }>();

export function createLoginChallenge(userId: number) {
  const now = Date.now();
  for (const [k, v] of loginChallenges) if (v.expires < now) loginChallenges.delete(k);
  const token = crypto.randomBytes(24).toString("base64url");
  loginChallenges.set(sha(token), {
    userId,
    expires: now + 5 * 60_000,
    attempts: 0,
  });
  return token;
}

/** The user of a valid challenge (counts the attempt; at most five). */
export function useLoginChallenge(token: string): number | null {
  const k = sha(token);
  const c = loginChallenges.get(k);
  if (!c) return null;
  if (c.expires < Date.now() || c.attempts >= 5) {
    loginChallenges.delete(k);
    return null;
  }
  c.attempts++;
  return c.userId;
}

export const dropLoginChallenge = (token: string) => loginChallenges.delete(sha(token));

// ---- Passkeys ------------------------------------------------------------------------------

interface PasskeyRow {
  id: string;
  user_id: number;
  public_key: Uint8Array;
  counter: number;
  transports: string | null;
  name: string;
  created_at: number;
  last_used_at: number | null;
}

/**
 * Relying party = the address Immerse is opened at. Behind a reverse proxy the original host and scheme come
 * from the forwarded headers; PUBLIC_URL overrides both. Passkeys need HTTPS (or localhost).
 */
export function relyingParty(c: Context) {
  let origin = process.env.PUBLIC_URL?.replace(/\/+$/, "");
  if (!origin) {
    const url = new URL(c.req.url);
    const proto = c.req.header("x-forwarded-proto")?.split(",")[0]?.trim() || url.protocol.replace(":", "");
    const host = c.req.header("x-forwarded-host")?.split(",")[0]?.trim() || c.req.header("host") || url.host;
    origin = `${proto}://${host}`;
  }
  return { rpID: new URL(origin).hostname, origin };
}

const pending = new Map<string, { challenge: string; expires: number }>();
function remember(key: string, challenge: string) {
  const now = Date.now();
  for (const [k, v] of pending) if (v.expires < now) pending.delete(k);
  pending.set(key, { challenge, expires: now + 5 * 60_000 });
}
function take(key: string) {
  const v = pending.get(key);
  pending.delete(key);
  return v && v.expires > Date.now() ? v.challenge : null;
}

export function listPasskeys(userId: number) {
  const rows = db
    .prepare("SELECT id, name, created_at, last_used_at FROM passkeys WHERE user_id = ? ORDER BY created_at")
    .all(userId) as unknown as PasskeyRow[];
  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    createdAt: r.created_at,
    lastUsedAt: r.last_used_at,
  }));
}

export const deletePasskey = (userId: number, id: string) => db.prepare("DELETE FROM passkeys WHERE id = ? AND user_id = ?").run(id, userId).changes > 0;

export async function passkeyRegistrationOptions(c: Context, user: { id: number; username: string }) {
  const { rpID } = relyingParty(c);
  const existing = db.prepare("SELECT id, transports FROM passkeys WHERE user_id = ?").all(user.id) as { id: string; transports: string | null }[];
  const options = await generateRegistrationOptions({
    rpName: "Immerse",
    rpID,
    userName: user.username,
    userDisplayName: user.username,
    userID: new TextEncoder().encode(`immerse-${user.id}`),
    attestationType: "none",
    excludeCredentials: existing.map((e) => ({
      id: e.id,
      transports: e.transports ? (JSON.parse(e.transports) as AuthenticatorTransportFuture[]) : undefined,
    })),
    // Discoverable: sign in without typing the user name.
    authenticatorSelection: {
      residentKey: "required",
      userVerification: "required",
    },
  });
  remember(`reg:${user.id}`, options.challenge);
  return options;
}

export async function finishPasskeyRegistration(c: Context, userId: number, response: RegistrationResponseJSON, name: string) {
  const challenge = take(`reg:${userId}`);
  if (!challenge) return "Zeit abgelaufen, bitte noch einmal versuchen";
  const { rpID, origin } = relyingParty(c);
  try {
    const v = await verifyRegistrationResponse({
      response,
      expectedChallenge: challenge,
      expectedOrigin: origin,
      expectedRPID: rpID,
      requireUserVerification: true,
    });
    if (!v.verified || !v.registrationInfo) return "Passkey konnte nicht geprüft werden";
    const cred = v.registrationInfo.credential;
    db.prepare("INSERT INTO passkeys (id, user_id, public_key, counter, transports, name, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)").run(
      cred.id,
      userId,
      cred.publicKey,
      cred.counter,
      cred.transports ? JSON.stringify(cred.transports) : null,
      name.trim().slice(0, 80) || "Passkey",
      Date.now(),
    );
    return null;
  } catch (e) {
    return `Passkey konnte nicht geprüft werden (${(e as Error).message})`;
  }
}

export async function passkeyLoginOptions(c: Context) {
  const { rpID } = relyingParty(c);
  const options = await generateAuthenticationOptions({
    rpID,
    userVerification: "required",
  });
  const key = crypto.randomBytes(24).toString("base64url");
  remember(`auth:${key}`, options.challenge);
  return { key, options };
}

/** The user id when the signed answer checks out, else an error text. */
export async function finishPasskeyLogin(c: Context, key: string, response: AuthenticationResponseJSON): Promise<{ userId: number } | { error: string }> {
  const challenge = take(`auth:${key}`);
  if (!challenge) return { error: "Zeit abgelaufen, bitte noch einmal versuchen" };
  const row = db.prepare("SELECT * FROM passkeys WHERE id = ?").get(String(response?.id ?? "")) as PasskeyRow | undefined;
  if (!row) return { error: "Dieser Passkey ist hier nicht (mehr) registriert" };
  const { rpID, origin } = relyingParty(c);
  try {
    const v = await verifyAuthenticationResponse({
      response,
      expectedChallenge: challenge,
      expectedOrigin: origin,
      expectedRPID: rpID,
      requireUserVerification: true,
      credential: {
        id: row.id,
        publicKey: new Uint8Array(row.public_key),
        counter: row.counter,
        transports: row.transports ? (JSON.parse(row.transports) as AuthenticatorTransportFuture[]) : undefined,
      },
    });
    if (!v.verified) return { error: "Passkey ungültig" };
    db.prepare("UPDATE passkeys SET counter = ?, last_used_at = ? WHERE id = ?").run(v.authenticationInfo.newCounter, Date.now(), row.id);
    return { userId: row.user_id };
  } catch {
    return { error: "Passkey ungültig" };
  }
}
