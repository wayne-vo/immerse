/**
 * Sharing / exporting edited photos as files – without finalizing them in Immich.
 * The browser renders each photo with its recipe (same engine as preview and finalize), the server only
 * converts the format and copies the metadata (POST /api/share/:id) and sends the file straight back.
 */
import { api } from "./api";
import type { Recipe } from "./engine/recipe";
import { renderImage } from "./export";

export type ShareFormat = "jpeg" | "png" | "webp" | "avif" | "tiff";
export type ShareMeta = "all" | "nogps" | "none";

export interface ShareOptions {
  format: ShareFormat;
  /** 1–100, for JPEG, WebP and AVIF. */
  quality: number;
  /** Longest edge in pixels, 0 = original size. */
  longEdge: number;
  meta: ShareMeta;
}

export const FORMATS: { id: ShareFormat; label: string; hint: string; lossy: boolean }[] = [
  { id: "jpeg", label: "JPEG", hint: "Passt überall, gut für Nachrichten und Web.", lossy: true },
  { id: "png", label: "PNG", hint: "Verlustfrei, aber große Dateien.", lossy: false },
  { id: "webp", label: "WebP", hint: "Kleiner als JPEG bei gleicher Qualität, für Web und Messenger.", lossy: true },
  { id: "avif", label: "AVIF", hint: "Sehr klein, sehr gut – öffnen nur neuere Geräte und Programme.", lossy: true },
  { id: "tiff", label: "TIFF", hint: "Verlustfrei (LZW, 8 Bit), für Druck und andere Programme.", lossy: false },
];

export const SIZES: { edge: number; label: string }[] = [
  { edge: 0, label: "Original" },
  { edge: 4096, label: "4096" },
  { edge: 2048, label: "2048" },
  { edge: 1080, label: "1080" },
];

export const META: { id: ShareMeta; label: string; hint: string }[] = [
  { id: "all", label: "Alle", hint: "Aufnahmedaten, Kamera, Datum und Ort bleiben drin." },
  { id: "nogps", label: "Ohne Ort", hint: "Aufnahmedaten und Datum bleiben drin, der GPS-Ort fliegt raus." },
  { id: "none", label: "Keine", hint: "Die Datei enthält keine Metadaten." },
];

/**
 * Largest edge a device can render without the browser running out of memory (iOS reloads the page then).
 * Same limits as the full-resolution view in the editor.
 */
export const SHARE_MAX_EDGE = { phone: 4096, tablet: 6144, desktop: 100000 } as const;

const KEY = "immerse.share";
export const DEFAULT_SHARE: ShareOptions = { format: "jpeg", quality: 90, longEdge: 0, meta: "nogps" };

export function loadShareOptions(): ShareOptions {
  try {
    return { ...DEFAULT_SHARE, ...(JSON.parse(localStorage.getItem(KEY) ?? "{}") as Partial<ShareOptions>) };
  } catch {
    return DEFAULT_SHARE;
  }
}
export function saveShareOptions(o: ShareOptions) {
  localStorage.setItem(KEY, JSON.stringify(o));
}

/** Renders one photo and lets the server turn it into the requested file. */
export async function exportPhoto(id: string, recipe: Recipe | null, o: ShareOptions, onStep?: (s: string) => void, maxSource?: number): Promise<File> {
  // JPEG is encoded at the chosen quality right away, everything else goes lossless to the server.
  const type = o.format === "jpeg" ? "image/jpeg" : "image/png";
  const img = await renderImage(id, recipe, { longEdge: o.longEdge, type, quality: o.quality, onStep, maxSource });
  onStep?.(o.format === "jpeg" || o.format === "png" ? "Übernehme Metadaten" : `Wandle in ${label(o.format)} um`);
  const q = new URLSearchParams({ format: o.format, quality: String(o.quality), meta: o.meta });
  const res = await fetch(`/api/share/${id}?${q}`, { method: "POST", headers: { "content-type": type }, body: img });
  if (!res.ok) {
    let msg = `Fehler ${res.status}`;
    try {
      msg = ((await res.json()) as { error?: string }).error ?? msg;
    } catch {
      /* ignore */
    }
    throw new Error(msg);
  }
  const blob = await res.blob();
  const name = decodeURIComponent(res.headers.get("x-immerse-name") ?? `${id}.${o.format}`);
  return new File([blob], name, { type: blob.type || res.headers.get("content-type") || "application/octet-stream" });
}

const label = (f: ShareFormat) => FORMATS.find((x) => x.id === f)?.label ?? f;

/** Whether the system share sheet (iPhone, iPad, Android, some desktops) can take these files. */
export function canShareFiles(files: File[]): boolean {
  try {
    return typeof navigator.share === "function" && typeof navigator.canShare === "function" && navigator.canShare({ files });
  } catch {
    return false;
  }
}

/** Opens the system share sheet. Must run directly in a tap/click handler (user activation). */
export async function shareFiles(files: File[]): Promise<boolean> {
  try {
    await navigator.share({ files });
    return true;
  } catch (e) {
    if ((e as Error).name === "AbortError") return false;
    throw e;
  }
}

/** Saves a file (or a ZIP of several) through the browser. Runs best directly in a click handler. */
export function downloadBlob(blob: Blob, name: string) {
  const a = document.createElement("a");
  const url = URL.createObjectURL(blob);
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

/** Unique names inside one batch (two photos called IMG_0001 from different cameras). */
export function uniqueNames(files: File[]): File[] {
  const seen = new Map<string, number>();
  return files.map((f) => {
    const n = seen.get(f.name.toLowerCase()) ?? 0;
    seen.set(f.name.toLowerCase(), n + 1);
    if (!n) return f;
    const dot = f.name.lastIndexOf(".");
    const name = dot > 0 ? `${f.name.slice(0, dot)}-${n + 1}${f.name.slice(dot)}` : `${f.name}-${n + 1}`;
    return new File([f], name, { type: f.type });
  });
}

// ---- minimal ZIP writer (stored, no compression: photos are compressed already) ----------

const CRC = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

/** Builds a ZIP archive of the files. */
export async function zipFiles(files: File[]): Promise<Blob> {
  const enc = new TextEncoder();
  const parts: BlobPart[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;
  const now = new Date();
  const dosTime = (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1);
  const dosDate = ((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate();
  for (const f of files) {
    const data = new Uint8Array(await f.arrayBuffer());
    let crc = 0xffffffff;
    for (let i = 0; i < data.length; i++) crc = CRC[(crc ^ data[i]) & 0xff] ^ (crc >>> 8);
    crc = (crc ^ 0xffffffff) >>> 0;
    const name = enc.encode(f.name);
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true);
    local.setUint16(4, 20, true);
    local.setUint16(6, 0x0800, true); // UTF-8 names
    local.setUint16(8, 0, true); // stored
    local.setUint16(10, dosTime, true);
    local.setUint16(12, dosDate, true);
    local.setUint32(14, crc, true);
    local.setUint32(18, data.length, true);
    local.setUint32(22, data.length, true);
    local.setUint16(26, name.length, true);
    local.setUint16(28, 0, true);
    parts.push(local.buffer, name as BlobPart, f);
    const cd = new DataView(new ArrayBuffer(46));
    cd.setUint32(0, 0x02014b50, true);
    cd.setUint16(4, 20, true);
    cd.setUint16(6, 20, true);
    cd.setUint16(8, 0x0800, true);
    cd.setUint16(10, 0, true);
    cd.setUint16(12, dosTime, true);
    cd.setUint16(14, dosDate, true);
    cd.setUint32(16, crc, true);
    cd.setUint32(20, data.length, true);
    cd.setUint32(24, data.length, true);
    cd.setUint16(28, name.length, true);
    cd.setUint32(42, offset, true);
    const entry = new Uint8Array(46 + name.length);
    entry.set(new Uint8Array(cd.buffer), 0);
    entry.set(name, 46);
    central.push(entry);
    offset += 30 + name.length + data.length;
  }
  const cdSize = central.reduce((s, c) => s + c.length, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, files.length, true);
  end.setUint16(10, files.length, true);
  end.setUint32(12, cdSize, true);
  end.setUint32(16, offset, true);
  return new Blob([...parts, ...(central as BlobPart[]), end.buffer], { type: "application/zip" });
}

/** Fetches the saved recipe of a photo. */
export async function savedRecipe(id: string): Promise<Recipe | null> {
  return (await api<{ recipe: Recipe | null }>(`/api/recipes/${id}`)).recipe;
}
