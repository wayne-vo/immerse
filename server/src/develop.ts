/**
 * RAW development on the server: LibRaw's dcraw_emu demosaics the RAW and applies the camera colour
 * matrix and the white balance recorded by the camera. The result is linear 16-bit ProPhoto RGB (PPM, a
 * wide gamut, so saturated colours are not clipped to sRGB here), which the
 * browser turns into a float texture – every look adjustment happens in the browser (WebGL), for the
 * preview as well as for the final JPEG, so both always match.
 *
 * Results are cached in CACHE_DIR (least recently used files are removed above CACHE_BYTES).
 */
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { spawn } from "node:child_process";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { CACHE_BYTES, CACHE_DIR } from "./config.js";
import { extOf, immichFetch, ImmichError } from "./immich.js";

export type DevelopSize = "half" | "full";

const inflight = new Map<string, Promise<string>>();

/** One dcraw_emu at a time: a full-size develop needs a few hundred MB of RAM. */
let chain: Promise<unknown> = Promise.resolve();
function serial<T>(fn: () => Promise<T>): Promise<T> {
  const run = chain.then(fn, fn);
  chain = run.catch(() => undefined);
  return run;
}

const safeId = (id: string) => {
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw new ImmichError("Ungültige Asset-ID", 400);
  return id.toLowerCase();
};

async function touch(file: string) {
  const now = new Date();
  await fsp.utimes(file, now, now).catch(() => undefined);
}

async function exists(file: string) {
  try {
    await fsp.access(file);
    return true;
  } catch {
    return false;
  }
}

/** Downloads the original file of an asset into the cache (once). */
export async function originalFile(id: string, fileName: string): Promise<string> {
  const key = `${safeId(id)}.orig.${extOf(fileName) || "bin"}`;
  const file = path.join(CACHE_DIR, key);
  if (await exists(file)) {
    await touch(file);
    return file;
  }
  let p = inflight.get(key);
  if (!p) {
    p = (async () => {
      const res = await immichFetch(`/assets/${id}/original`, { headers: { accept: "application/octet-stream" } });
      if (!res.ok || !res.body) throw new ImmichError(`Original konnte nicht geladen werden (${res.status})`, 502);
      const tmp = `${file}.${process.pid}.part`;
      await pipeline(Readable.fromWeb(res.body as never), fs.createWriteStream(tmp));
      await fsp.rename(tmp, file);
      void prune();
      return file;
    })().finally(() => inflight.delete(key));
    inflight.set(key, p);
  }
  return p;
}

function runDcraw(input: string, output: string, size: DevelopSize) {
  return new Promise<void>((resolve, reject) => {
    // -4 linear 16-bit (no gamma, no auto brightening), -w camera white balance, -o 4 ProPhoto primaries,
    // -q 3 AHD demosaic, -H 2 blend clipped highlights (keeps them neutral instead of magenta).
    const args = ["-4", "-w", "-o", "4", "-q", "3", "-H", "2"];
    if (size === "half") args.push("-h");
    args.push("-Z", "-", input);
    const out = fs.createWriteStream(output);
    const p = spawn("dcraw_emu", args, { stdio: ["ignore", "pipe", "pipe"] });
    let err = "";
    p.stderr.on("data", (d) => (err += d.toString()));
    p.stdout.pipe(out);
    p.on("error", (e) => reject(new Error(`dcraw_emu nicht verfügbar: ${e.message}`)));
    p.on("close", (code) => {
      out.close(() => {
        if (code === 0) resolve();
        else reject(new Error(`RAW konnte nicht entwickelt werden: ${err.trim() || `Code ${code}`}`));
      });
    });
  });
}

/** Developed RAW as 16-bit PPM (big-endian, linear ProPhoto RGB). */
export async function developed(id: string, fileName: string, size: DevelopSize): Promise<string> {
  const key = `${safeId(id)}.${size}.wide.ppm`;
  const file = path.join(CACHE_DIR, key);
  if (await exists(file)) {
    await touch(file);
    return file;
  }
  let p = inflight.get(key);
  if (!p) {
    p = (async () => {
      const orig = await originalFile(id, fileName);
      const tmp = `${file}.${process.pid}.part`;
      await serial(() => runDcraw(orig, tmp, size));
      await fsp.rename(tmp, file);
      void prune();
      return file;
    })().finally(() => inflight.delete(key));
    inflight.set(key, p);
  }
  return p;
}

let pruning = false;
export async function prune() {
  if (pruning) return;
  pruning = true;
  try {
    const names = await fsp.readdir(CACHE_DIR);
    const files: { f: string; size: number; t: number }[] = [];
    for (const n of names) {
      if (n.endsWith(".part")) continue;
      const f = path.join(CACHE_DIR, n);
      const st = await fsp.stat(f).catch(() => null);
      if (st?.isFile()) files.push({ f, size: st.size, t: st.mtimeMs });
    }
    let total = files.reduce((a, b) => a + b.size, 0);
    files.sort((a, b) => a.t - b.t);
    for (const x of files) {
      if (total <= CACHE_BYTES) break;
      await fsp.rm(x.f, { force: true });
      total -= x.size;
    }
  } finally {
    pruning = false;
  }
}

/** Removes every cached file of an asset (after finalizing). */
export async function forget(id: string) {
  const pre = `${safeId(id)}.`;
  for (const n of await fsp.readdir(CACHE_DIR)) if (n.startsWith(pre)) await fsp.rm(path.join(CACHE_DIR, n), { force: true });
}

export async function cacheUsage() {
  let total = 0;
  for (const n of await fsp.readdir(CACHE_DIR)) {
    const st = await fsp.stat(path.join(CACHE_DIR, n)).catch(() => null);
    if (st?.isFile()) total += st.size;
  }
  return { bytes: total, limit: CACHE_BYTES };
}
