import { uid } from "./context.js";
import { getSettings, type Settings } from "./db.js";

export class ImmichError extends Error {
  constructor(
    message: string,
    public status: number,
  ) {
    super(message);
  }
}

export const cleanUrl = (u: string) => u.trim().replace(/\/+$/, "").replace(/\/api$/, "");

/** Whether a local address answered recently (checked at most once a minute per address). */
const reach = new Map<string, { ok: boolean; at: number }>();

async function ping(url: string, timeoutMs = 2500) {
  try {
    const res = await fetch(`${url}/api/server/ping`, { signal: AbortSignal.timeout(timeoutMs) });
    return res.ok;
  } catch {
    return false;
  }
}

/**
 * The address the server uses for a user's Immich: the local one when it is set and answers (fast, no
 * detour through the internet), otherwise the public one.
 */
export async function resolveBase(s: Settings): Promise<{ url: string; via: "local" | "public" }> {
  const local = cleanUrl(s.immichLocalUrl);
  if (local) {
    const r = reach.get(local);
    let ok = r?.ok;
    if (!r || Date.now() - r.at > 60_000) {
      ok = await ping(local);
      reach.set(local, { ok, at: Date.now() });
    }
    if (ok) return { url: local, via: "local" };
  }
  return { url: cleanUrl(s.immichUrl), via: "public" };
}

async function base() {
  const s = getSettings(uid());
  if (!(s.immichUrl || s.immichLocalUrl) || !s.apiKey) throw new ImmichError("Immich ist noch nicht verbunden (Einstellungen).", 412);
  const { url } = await resolveBase(s);
  if (!url) throw new ImmichError("Immich-Adresse fehlt (Einstellungen).", 412);
  return { url, key: s.apiKey };
}

/** Raw request against the Immich API (path without /api prefix). */
export async function immichFetch(path: string, init: RequestInit = {}): Promise<Response> {
  // Ids come from the browser: "..%2f" must not lead to another part of Immich's API.
  if (/(^|[/\\])\.{1,2}([/\\]|$)|%2e|%2f|%5c/i.test(path.split("?")[0])) throw new ImmichError("Ungültige Anfrage", 400);
  const { url, key } = await base();
  const headers = new Headers(init.headers);
  headers.set("x-api-key", key);
  if (!headers.has("accept")) headers.set("accept", "application/json");
  let res: Response;
  try {
    res = await fetch(`${url}/api${path}`, { ...init, headers });
  } catch (e) {
    reach.clear();
    throw new ImmichError(`Immich nicht erreichbar: ${(e as Error).message}`, 502);
  }
  return res;
}

export async function immichJson<T = unknown>(path: string, init: RequestInit & { json?: unknown } = {}): Promise<T> {
  const { json, ...rest } = init;
  const headers = new Headers(rest.headers);
  if (json !== undefined) headers.set("content-type", "application/json");
  const res = await immichFetch(path, { ...rest, headers, body: json !== undefined ? JSON.stringify(json) : rest.body });
  if (!res.ok) {
    let msg = `${res.status} ${res.statusText}`;
    try {
      const body = (await res.json()) as { message?: unknown };
      if (body?.message) msg = Array.isArray(body.message) ? body.message.join(", ") : String(body.message);
    } catch {
      /* not JSON */
    }
    throw new ImmichError(`Immich: ${msg}`, res.status === 401 || res.status === 403 ? 502 : res.status);
  }
  if (res.status === 204) return undefined as T;
  const text = await res.text();
  return (text ? JSON.parse(text) : undefined) as T;
}

// ---- Types (subset of the Immich API that Immerse uses) ---------------------------------

export interface ImmichAsset {
  id: string;
  type: "IMAGE" | "VIDEO" | "AUDIO" | "OTHER";
  originalFileName: string;
  originalMimeType?: string;
  fileCreatedAt: string;
  fileModifiedAt: string;
  localDateTime: string;
  isFavorite: boolean;
  isTrashed?: boolean;
  width?: number | null;
  height?: number | null;
  thumbhash?: string | null;
  /** Only in single-asset responses. Nested tags (path in `value`) are Immerse's folders. */
  tags?: { id: string; name: string; value: string }[];
  exifInfo?: {
    description?: string | null;
    rating?: number | null;
    make?: string | null;
    model?: string | null;
    lensModel?: string | null;
    fNumber?: number | null;
    exposureTime?: string | null;
    iso?: number | null;
    focalLength?: number | null;
    dateTimeOriginal?: string | null;
    exifImageWidth?: number | null;
    exifImageHeight?: number | null;
    fileSizeInByte?: number | null;
    timeZone?: string | null;
    latitude?: number | null;
    longitude?: number | null;
    city?: string | null;
    state?: string | null;
    country?: string | null;
  } | null;
}

export interface ImmichAlbum {
  id: string;
  albumName: string;
  assetCount: number;
  albumThumbnailAssetId?: string | null;
  startDate?: string | null;
  endDate?: string | null;
}

const RAW_EXT = new Set([
  "3fr", "ari", "arw", "bay", "cap", "cr2", "cr3", "crw", "dcr", "dcs", "dng", "drf", "eip", "erf", "fff", "gpr",
  "iiq", "k25", "kdc", "mef", "mos", "mrw", "nef", "nrw", "orf", "ori", "pef", "ptx", "pxn", "raf", "raw", "rw2",
  "rwl", "sr2", "srf", "srw", "x3f",
]);

export function extOf(name: string) {
  const m = /\.([^.]+)$/.exec(name);
  return m ? m[1].toLowerCase() : "";
}

export const isRawName = (name: string) => RAW_EXT.has(extOf(name));

/** Image formats every browser decodes directly (otherwise Immich's full-size JPEG is used). */
export const isWebImage = (name: string) => ["jpg", "jpeg", "png", "webp", "avif", "gif"].includes(extOf(name));

/** "Canon" + "Canon EOS R10" → "Canon EOS R10" (many cameras repeat the maker in the model). */
export function cameraName(make?: string | null, model?: string | null) {
  if (make && model?.toLowerCase().startsWith(make.toLowerCase().split(/\s/)[0])) return model;
  return [make, model].filter(Boolean).join(" ") || null;
}
