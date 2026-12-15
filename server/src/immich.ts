import { getSettings } from "./db.js";

export class ImmichError extends Error {
  constructor(
    message: string,
    public status: number,
  ) {
    super(message);
  }
}

function base() {
  const s = getSettings();
  if (!s.immichUrl || !s.apiKey) throw new ImmichError("Immich ist noch nicht eingerichtet (Einstellungen).", 412);
  return { url: s.immichUrl.replace(/\/+$/, ""), key: s.apiKey };
}

/** Raw request against the Immich API (path without /api prefix). */
export async function immichFetch(path: string, init: RequestInit = {}): Promise<Response> {
  const { url, key } = base();
  const headers = new Headers(init.headers);
  headers.set("x-api-key", key);
  if (!headers.has("accept")) headers.set("accept", "application/json");
  let res: Response;
  try {
    res = await fetch(`${url}/api${path}`, { ...init, headers });
  } catch (e) {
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
