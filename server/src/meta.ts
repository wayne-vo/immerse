/**
 * Photo info (shooting data): what Immich knows from the EXIF data, plus details Immich does not keep
 * (exposure program, metering, flash, white balance, 35 mm equivalent, serial numbers …), read with
 * exiftool from the start of the original file. The metadata of JPEG, HEIC and the common RAW formats sits
 * in the first few hundred KB, so only the first MB is fetched (Range request) unless the original is in
 * the cache anyway. Results are kept in memory.
 */
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import type { Hono } from "hono";
import { CACHE_DIR } from "./config.js";
import { uid } from "./context.js";
import { getSettings } from "./db.js";
import {
  cameraName,
  extOf,
  immichFetch,
  immichJson,
  isRawName,
  type ImmichAsset,
} from "./immich.js";

const HEAD_BYTES = 1024 * 1024;
const MAX_CACHED = 400;

/** Extra tags read by exiftool; values printed in German where exiftool has a translation. */
const TAGS = [
  "ExposureCompensation#",
  "ExposureProgram",
  "ExposureMode",
  "MeteringMode",
  "Flash",
  "WhiteBalance",
  "FocalLength35efl#",
  "FocusMode",
  "AFAreaMode",
  "DriveMode",
  "ShutterMode",
  "ImageStabilization",
  "ColorSpace",
  "SerialNumber",
  "InternalSerialNumber",
  "LensSerialNumber",
  "ShutterCount",
  "ImageCount",
  "Software",
  "FirmwareVersion",
  "Artist",
  "Copyright",
  "SubjectDistance",
  "FocusDistance",
];

/** German for the English values exiftool has no translation for (Canon, Nikon, Sony, Fujifilm maker notes). */
const WORDS: [RegExp, string][] = [
  [/\s*\(Live View\)/i, ""],
  [/^One-?shot AF$/i, "Einzel-AF"],
  [/^AI Servo AF$/i, "Nachführ-AF"],
  [/^AI Focus AF$/i, "Automatischer AF"],
  [/^Manual Focus(?: \(\d+\))?$/i, "Manuell"],
  [/^Electronic First Curtain$/i, "Elektronischer erster Vorhang"],
  [/^Mechanical(?: shutter)?$/i, "Mechanisch"],
  [/^Electronic(?: shutter)?$/i, "Elektronisch"],
  [/^Single(?:-frame)?(?: Shooting)?$/i, "Einzelbild"],
  [/^Continuous(?: Shooting)?$/i, "Serienbild"],
  [/^(Ein|Aus|On|Off) \(\d+\)$/, "$1"],
  [/^On$/, "Ein"],
  [/^Off$/, "Aus"],
];
const german = (v: string | null) => {
  if (!v) return v;
  let s = v;
  for (const [re, to] of WORDS) s = s.replace(re, to);
  return s.replace(/^On$/, "Ein").replace(/^Off$/, "Aus").trim() || null;
};

export interface PhotoMeta {
  id: string;
  name: string;
  raw: boolean;
  format: string | null;
  date: string;
  timeZone: string | null;
  camera: string | null;
  lens: string | null;
  focalLength: number | null;
  /** 35 mm equivalent focal length (crop factor applied). */
  focal35: number | null;
  fNumber: number | null;
  exposureTime: string | null;
  iso: number | null;
  /** Exposure compensation in EV. */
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
  place: {
    city: string | null;
    state: string | null;
    country: string | null;
    lat: number | null;
    lon: number | null;
  } | null;
  immichLink: string | null;
  /** false when the extra details could not be read (exiftool missing, file unreadable). */
  detailed: boolean;
}

const cache = new Map<string, PhotoMeta>();

const str = (v: unknown) => {
  if (v === undefined || v === null) return null;
  const s = String(v).trim();
  return s && s !== "0" && !/^unknown/i.test(s) && s !== "Unbekannt" ? s : null;
};
const num = (v: unknown) => {
  const n = typeof v === "number" ? v : Number.parseFloat(String(v ?? ""));
  return Number.isFinite(n) ? n : null;
};

function exiftool(file: string): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    execFile(
      "exiftool",
      [
        "-j",
        "-lang",
        "de",
        "-fast",
        "-m",
        "-q",
        ...TAGS.map((t) => `-${t}`),
        file,
      ],
      { maxBuffer: 2 * 1024 * 1024, timeout: 15000 },
      (err, stdout) => {
        // exiftool exits 1 on minor problems; the JSON is still there
        try {
          const j = JSON.parse(stdout) as Record<string, unknown>[];
          resolve(j[0] ?? {});
        } catch {
          reject(err ?? new Error("exiftool: keine Ausgabe"));
        }
      },
    );
  });
}

/** The cached original, or the first MB of it in a temporary file. */
async function headOf(
  id: string,
  fileName: string,
): Promise<{ file: string; temp: boolean }> {
  const cached = path.join(
    CACHE_DIR,
    `${id.toLowerCase()}.orig.${extOf(fileName) || "bin"}`,
  );
  if (fs.existsSync(cached)) return { file: cached, temp: false };
  const res = await immichFetch(`/assets/${id}/original`, {
    headers: {
      accept: "application/octet-stream",
      range: `bytes=0-${HEAD_BYTES - 1}`,
    },
  });
  if (!res.ok || !res.body) throw new Error(`Immich ${res.status}`);
  // Without Range support the whole file comes: read only the first MB.
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let n = 0;
  while (n < HEAD_BYTES) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    n += value.length;
  }
  void reader.cancel().catch(() => undefined);
  const file = path.join(
    os.tmpdir(),
    `immerse-meta-${process.pid}-${Math.random().toString(36).slice(2)}.${extOf(fileName) || "bin"}`,
  );
  await fsp.writeFile(
    file,
    Buffer.concat(chunks.map((c) => Buffer.from(c))).subarray(0, HEAD_BYTES),
  );
  return { file, temp: true };
}

async function details(id: string, fileName: string) {
  const h = await headOf(id, fileName);
  try {
    return await exiftool(h.file);
  } finally {
    if (h.temp) await fsp.rm(h.file, { force: true });
  }
}

export async function photoMeta(id: string): Promise<PhotoMeta> {
  const key = `${uid()}:${id}`;
  const hit = cache.get(key);
  const a = await immichJson<ImmichAsset>(`/assets/${id}`);
  const e = a.exifInfo ?? {};
  let x: Record<string, unknown> = {};
  let detailed = false;
  if (hit?.detailed) {
    detailed = true;
  } else {
    try {
      x = await details(a.id, a.originalFileName);
      detailed = true;
    } catch (err) {
      console.warn(`Aufnahmedaten ${id}: ${(err as Error).message}`);
    }
  }
  const s = getSettings(uid());
  const hasPlace =
    e.city || e.country || (e.latitude != null && e.longitude != null);
  const focal35 = hit?.focal35 ?? num(x.FocalLength35efl);
  const m: PhotoMeta = {
    id: a.id,
    name: a.originalFileName,
    raw: isRawName(a.originalFileName),
    format: extOf(a.originalFileName)?.toUpperCase() || null,
    date: a.localDateTime ?? e.dateTimeOriginal ?? a.fileCreatedAt,
    timeZone: e.timeZone ?? null,
    camera: cameraName(e.make, e.model),
    lens: e.lensModel ?? null,
    focalLength: e.focalLength ?? null,
    // equal to the focal length on full frame: nothing to add then
    focal35:
      focal35 && e.focalLength && Math.abs(focal35 - e.focalLength) > 0.5
        ? focal35
        : null,
    fNumber: e.fNumber ?? null,
    exposureTime: e.exposureTime ?? null,
    iso: e.iso ?? null,
    rating: e.rating ?? null,
    favorite: a.isFavorite,
    description: str(e.description),
    width: a.width ?? e.exifImageWidth ?? null,
    height: a.height ?? e.exifImageHeight ?? null,
    fileSize: e.fileSizeInByte ?? null,
    place: hasPlace
      ? {
          city: e.city ?? null,
          state: e.state ?? null,
          country: e.country ?? null,
          lat: e.latitude ?? null,
          lon: e.longitude ?? null,
        }
      : null,
    immichLink: s.immichUrl ? `${s.immichUrl}/photos/${a.id}` : null,
    detailed,
    ...(hit?.detailed
      ? pick(hit)
      : {
          bias: num(x.ExposureCompensation),
          program: str(x.ExposureProgram),
          exposureMode: str(x.ExposureMode),
          metering: str(x.MeteringMode),
          flash: str(x.Flash),
          whiteBalance: str(x.WhiteBalance),
          focusMode: german(str(x.FocusMode)),
          afArea: german(str(x.AFAreaMode)),
          drive: german(str(x.DriveMode)),
          shutter: german(str(x.ShutterMode)),
          stabilizer: german(str(x.ImageStabilization)),
          distance: str(x.SubjectDistance) ?? str(x.FocusDistance),
          colorSpace: str(x.ColorSpace),
          serial: str(x.SerialNumber) ?? str(x.InternalSerialNumber),
          lensSerial: str(x.LensSerialNumber),
          shutterCount: num(x.ShutterCount) ?? num(x.ImageCount),
          software: str(x.Software) ?? str(x.FirmwareVersion),
          artist: str(x.Artist),
          copyright: str(x.Copyright),
        }),
  };
  if (detailed) {
    cache.delete(key);
    cache.set(key, m);
    while (cache.size > MAX_CACHED)
      cache.delete(cache.keys().next().value as string);
  }
  return m;
}

/** The exiftool part of a cached entry (the Immich part is always fresh: rating, favorite, place can change). */
function pick(m: PhotoMeta) {
  const {
    bias,
    program,
    exposureMode,
    metering,
    flash,
    whiteBalance,
    focusMode,
    afArea,
    drive,
    shutter,
    stabilizer,
    distance,
    colorSpace,
    serial,
    lensSerial,
    shutterCount,
    software,
    artist,
    copyright,
  } = m;
  return {
    bias,
    program,
    exposureMode,
    metering,
    flash,
    whiteBalance,
    focusMode,
    afArea,
    drive,
    shutter,
    stabilizer,
    distance,
    colorSpace,
    serial,
    lensSerial,
    shutterCount,
    software,
    artist,
    copyright,
  };
}

export function metaRoutes(app: Hono) {
  app.get("/api/assets/:id/meta", async (c) => {
    const id = c.req.param("id");
    if (!/^[0-9a-f-]{36}$/i.test(id))
      return c.json({ error: "Ungültige Asset-ID" }, 400);
    return c.json(await photoMeta(id));
  });
}
