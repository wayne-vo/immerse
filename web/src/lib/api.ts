import type { LensProfile } from "./engine/lens";
import type { Recipe } from "./engine/recipe";

export class ApiError extends Error {
  constructor(
    message: string,
    public status: number,
    public auth = false,
  ) {
    super(message);
  }
}

export async function api<T = unknown>(path: string, init: RequestInit & { json?: unknown } = {}): Promise<T> {
  const { json, ...rest } = init;
  const headers = new Headers(rest.headers);
  if (json !== undefined) headers.set("content-type", "application/json");
  const res = await fetch(path, { ...rest, headers, body: json !== undefined ? JSON.stringify(json) : rest.body, credentials: "same-origin" });
  if (!res.ok) {
    let msg = `Fehler ${res.status}`;
    let auth = false;
    try {
      const b = (await res.json()) as { error?: string; auth?: boolean };
      if (b.error) msg = b.error;
      auth = !!b.auth;
    } catch {
      /* not json */
    }
    if (auth) window.dispatchEvent(new Event("immerse:logout"));
    throw new ApiError(msg, res.status, auth);
  }
  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}

export interface LibAsset {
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
  /** 1 = picked, -1 = rejected, 0 = none. */
  flag: number;
  /** Focus score (see lib/sharpness.ts), null = not measured yet. */
  sharp: number | null;
  /** 16×16 gray picture signature (base64), null = not measured yet. */
  sig: string | null;
  camera: string | null;
}

export interface AssetInfo extends LibAsset {
  lens: string | null;
  fNumber: number | null;
  exposureTime: string | null;
  iso: number | null;
  focalLength: number | null;
  immichLink: string | null;
}

/** Shooting data of a photo (Immich EXIF + details read by exiftool on the server). */
export interface PhotoMeta {
  id: string;
  name: string;
  raw: boolean;
  format: string | null;
  /** Local time of the shot (as recorded, shown without conversion). */
  date: string;
  timeZone: string | null;
  camera: string | null;
  lens: string | null;
  focalLength: number | null;
  focal35: number | null;
  fNumber: number | null;
  exposureTime: string | null;
  iso: number | null;
  bias: number | null;
  program: string | null;
  exposureMode: string | null;
  metering: string | null;
  flash: string | null;
  whiteBalance: string | null;
  focusMode: string | null;
  afArea: string | null;
  drive: string | null;
  shutter: string | null;
  stabilizer: string | null;
  distance: string | null;
  colorSpace: string | null;
  width: number | null;
  height: number | null;
  fileSize: number | null;
  serial: string | null;
  lensSerial: string | null;
  shutterCount: number | null;
  software: string | null;
  artist: string | null;
  copyright: string | null;
  description: string | null;
  rating: number | null;
  favorite: boolean;
  place: { city: string | null; state: string | null; country: string | null; lat: number | null; lon: number | null } | null;
  immichLink: string | null;
  detailed: boolean;
}

export interface LensInfo {
  exif: { lens: string | null; camera: string | null; focal: number | null; fNumber: number | null };
  cropFactor: number | null;
  profile: LensProfile | null;
  /** Lensfun lenses for the camera's mount, to pick by hand */
  choices: string[];
}

/** Lensfun profile for a photo (from its EXIF data, or the lens picked by hand). */
export const lensFor = (id: string, name?: string) =>
  api<LensInfo>(`/api/assets/${id}/lens${name ? `?name=${encodeURIComponent(name)}` : ""}`);

export interface Album {
  id: string;
  name: string;
  count: number;
  cover: string | null;
  end: string | null;
}

export interface Preset {
  id: number;
  name: string;
  recipe: Recipe;
}

export interface Settings {
  /** Public address of Immich (links, fallback). */
  immichUrl: string;
  /** Optional address in the home network, preferred by the server. */
  immichLocalUrl: string;
  hasApiKey: boolean;
  jpegQuality: number;
  trashOriginal: boolean;
}

export interface Status {
  configured: boolean;
  ok?: boolean;
  version?: string;
  user?: string;
  via?: "local" | "public";
  error?: string;
  cache?: { bytes: number; limit: number };
}

export interface User {
  id: number;
  username: string;
  isAdmin: boolean;
}

export interface AuthState {
  setup: boolean;
  loggedIn: boolean;
  user: User | null;
}

export interface UserListItem extends User {
  createdAt: number;
  immich: boolean;
  twoFactor: boolean;
  passkeys: number;
}

export interface Job {
  id: number;
  assetId: string;
  fileName: string;
  state: "queued" | "running" | "done" | "error";
  step: string;
  error?: string;
  newAssetId?: string;
}

export type Scope =
  | { kind: "all" }
  | { kind: "month"; month: string }
  | { kind: "album"; id: string; name: string }
  /** A folder: sub-folders and albums above, its photos without an album below; `all` = every photo incl. sub-folders. */
  | { kind: "folder"; id: string; name: string; all?: boolean }
  | { kind: "edited" }
  | { kind: "favorites" }
  | { kind: "trash" };

/** Bumped when the browser uploaded a new edited thumbnail (the recipe is saved before it, see Develop). */
const thumbBust = new Map<string, number>();
export function thumbUploaded(id: string) {
  thumbBust.set(id, Date.now());
  window.dispatchEvent(new CustomEvent("immerse:thumb", { detail: id }));
}
export const thumbUrl = (id: string, edited: number | null) =>
  edited ? `/api/recipes/${id}/thumb?v=${edited}&b=${thumbBust.get(id) ?? 0}` : `/api/assets/${id}/thumb`;

export function saveRecipe(id: string, recipe: Recipe | null, fileName?: string) {
  return api(`/api/recipes/${id}`, { method: "PUT", json: { recipe, fileName } });
}

/** A folder is an Immich tag; sub-folders are nested tags ("Urlaub/2019"). */
export interface Folder {
  id: string;
  parentId: string | null;
  name: string;
  /** Full tag path, e.g. "Urlaub/2019/Rom". */
  path: string;
}

export interface FolderData {
  folders: Folder[];
  /** albumId → folderId */
  albums: Record<string, string>;
  /** The placement of the albums is being read from the photos' tags right now. */
  syncing?: boolean;
}

export interface ImportResult {
  id: string;
  status: "created" | "duplicate" | "replaced";
  size: number;
}

export interface SecurityState {
  totp: boolean;
  recoveryLeft: number;
  passkeys: { id: string; name: string; createdAt: number; lastUsedAt: number | null }[];
}
