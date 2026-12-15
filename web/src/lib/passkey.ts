import { browserSupportsWebAuthn, startAuthentication, startRegistration } from "@simplewebauthn/browser";
import { api } from "./api";

/** Passkeys need WebAuthn and a secure page (HTTPS or localhost). */
export const passkeysSupported = () => typeof window !== "undefined" && window.isSecureContext && browserSupportsWebAuthn();

/** Sign in with Face ID / Touch ID / Windows Hello / security key. Throws when cancelled. */
export async function signInWithPasskey() {
  const { key, options } = await api<{ key: string; options: Parameters<typeof startAuthentication>[0]["optionsJSON"] }>("/api/auth/passkey/options", { method: "POST" });
  const response = await startAuthentication({ optionsJSON: options });
  await api("/api/auth/passkey/verify", { method: "POST", json: { key, response } });
}

/** Adds a passkey on this device for the signed-in user. */
export async function addPasskey(name: string) {
  const options = await api<Parameters<typeof startRegistration>[0]["optionsJSON"]>("/api/me/passkeys/options", { method: "POST" });
  const response = await startRegistration({ optionsJSON: options });
  await api("/api/me/passkeys", { method: "POST", json: { name, response } });
}

/** The browser's "cancelled / timed out" – not worth an error message. */
export const isAbort = (err: unknown) => err instanceof Error && (err.name === "NotAllowedError" || err.name === "AbortError");

/** A sensible default name for a new passkey, from the device. */
export function deviceName() {
  const ua = navigator.userAgent;
  if (/iPad|Macintosh/.test(ua) && navigator.maxTouchPoints > 1) return "iPad";
  if (/iPhone/.test(ua)) return "iPhone";
  if (/Macintosh/.test(ua)) return "Mac";
  if (/Android/.test(ua)) return "Android";
  if (/Windows/.test(ua)) return "Windows";
  return "Passkey";
}
