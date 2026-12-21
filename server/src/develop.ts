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
import { once } from "node:events";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import zlib from "node:zlib";
import { CACHE_BYTES, CACHE_DIR } from "./config.js";
import { runAs, type User } from "./context.js";
import { extOf, immichFetch, immichJson, ImmichError, isRawName, type ImmichAsset } from "./immich.js";

export type DevelopSize = "half" | "full";

const inflight = new Map<string, Promise<string>>();

/**
 * One dcraw_emu at a time (a full-size develop needs a few hundred MB of RAM). Jobs for a photo someone
 * is waiting for (priority 0) run before background preparation (priority 1); a waiting background job is
 * moved up when the same file is asked for.
 */
interface Job {
  key: string;
  prio: number;
  run: () => Promise<void>;
}
const jobs: Job[] = [];
let jobRunning = false;
function schedule(key: string, prio: number, fn: () => Promise<void>): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    jobs.push({ key, prio, run: () => fn().then(resolve, reject) });
    void nextJob();
  });
}
function bump(key: string) {
  for (const j of jobs) if (j.key === key) j.prio = 0;
}
async function nextJob() {
  if (jobRunning || !jobs.length) return;
  let best = 0;
  for (let i = 1; i < jobs.length; i++) if (jobs[i].prio < jobs[best].prio) best = i;
  const [job] = jobs.splice(best, 1);
  jobRunning = true;
  try {
    await job.run();
  } finally {
    jobRunning = false;
    void nextJob();
  }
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

function dcrawArgs(input: string, size: DevelopSize) {
  // -4 linear 16-bit (no gamma, no auto brightening), -w camera white balance, -o 4 ProPhoto primaries,
  // -q 3 AHD demosaic, -H 2 blend clipped highlights (keeps them neutral instead of magenta).
  const args = ["-4", "-w", "-o", "4", "-q", "3", "-H", "2"];
  if (size === "half") args.push("-h");
  args.push("-Z", "-", input);
  return args;
}

function runDcraw(input: string, output: string, size: DevelopSize) {
  return new Promise<void>((resolve, reject) => {
    const args = dcrawArgs(input, size);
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

/**
 * Develops straight into the packed transfer format (lossless, about a third smaller than the PPM):
 *   "IMZ1\n<w> <h>\n<bytes of the first stream>\n" + zlib(low bytes) + zlib(high bytes)
 * Each 16-bit sample is stored as the difference to the same channel of the pixel on its left (0 at the
 * start of a row), modulo 2^16, split into a plane of low bytes and a plane of high bytes: the high
 * bytes are nearly constant and compress well on their own. Streams row by row, so even a full-size
 * develop needs little memory and no PPM on disk.
 */
async function runDcrawPacked(input: string, output: string, size: DevelopSize) {
  const p = spawn("dcraw_emu", dcrawArgs(input, size), { stdio: ["ignore", "pipe", "pipe"] });
  let err = "";
  p.stderr.on("data", (d) => (err += d.toString()));
  const closed = new Promise<number | null>((resolve, reject) => {
    p.on("error", (e) => reject(new Error(`dcraw_emu nicht verfügbar: ${e.message}`)));
    p.on("close", resolve);
  });
  closed.catch(() => undefined);
  // temporary names end in .part, so the cache pruning leaves them alone
  const loFile = `${output}.lo.part`;
  const hiFile = `${output}.hi.part`;
  const lo = zlib.createDeflate({ level: 1 });
  const hi = zlib.createDeflate({ level: 1 });
  const loDone = pipeline(lo, fs.createWriteStream(loFile));
  const hiDone = pipeline(hi, fs.createWriteStream(hiFile));
  let w = 0;
  let h = 0;
  try {
    let head: Buffer | null = Buffer.alloc(0);
    let rowBytes = 0;
    let row: Buffer = Buffer.alloc(0);
    let fill = 0;
    for await (const chunk of p.stdout as AsyncIterable<Buffer>) {
      let data = chunk;
      if (head) {
        head = Buffer.concat([head, data]);
        // "P6\n<w> <h>\n<max>\n"
        const m = /^P6\s+(\d+)\s+(\d+)\s+(\d+)\s/.exec(head.subarray(0, 64).toString("latin1"));
        if (!m) {
          if (head.length > 64) throw new Error("Unbekanntes Format der RAW-Entwicklung");
          continue;
        }
        w = Number(m[1]);
        h = Number(m[2]);
        if (Number(m[3]) !== 65535) throw new Error("RAW-Entwicklung nicht in 16 Bit");
        rowBytes = w * 6;
        row = Buffer.allocUnsafe(rowBytes);
        data = head.subarray(m[0].length);
        head = null;
      }
      let off = 0;
      while (off < data.length) {
        const n = Math.min(rowBytes - fill, data.length - off);
        data.copy(row, fill, off, off + n);
        fill += n;
        off += n;
        if (fill < rowBytes) break;
        fill = 0;
        const l = Buffer.allocUnsafe(w * 3);
        const u = Buffer.allocUnsafe(w * 3);
        let p0 = 0;
        let p1 = 0;
        let p2 = 0;
        for (let i = 0, j = 0; j < w * 3; i += 6, j += 3) {
          const v0 = (row[i] << 8) | row[i + 1];
          const v1 = (row[i + 2] << 8) | row[i + 3];
          const v2 = (row[i + 4] << 8) | row[i + 5];
          const d0 = (v0 - p0) & 0xffff;
          const d1 = (v1 - p1) & 0xffff;
          const d2 = (v2 - p2) & 0xffff;
          l[j] = d0 & 255;
          u[j] = d0 >> 8;
          l[j + 1] = d1 & 255;
          u[j + 1] = d1 >> 8;
          l[j + 2] = d2 & 255;
          u[j + 2] = d2 >> 8;
          p0 = v0;
          p1 = v1;
          p2 = v2;
        }
        lo.write(l);
        hi.write(u);
        // check after each wait: the other stream may have drained meanwhile
        if (lo.writableNeedDrain) await once(lo, "drain");
        if (hi.writableNeedDrain) await once(hi, "drain");
      }
    }
    const code = await closed;
    if (code !== 0) throw new Error(`RAW konnte nicht entwickelt werden: ${err.trim() || `Code ${code}`}`);
    if (!w || !h) throw new Error("RAW-Entwicklung ohne Bilddaten");
    lo.end();
    hi.end();
    await Promise.all([loDone, hiDone]);
    const loSize = (await fsp.stat(loFile)).size;
    const out = fs.createWriteStream(output);
    out.write(`IMZ1\n${w} ${h}\n${loSize}\n`);
    await pipeline(fs.createReadStream(loFile), out, { end: false });
    await pipeline(fs.createReadStream(hiFile), out);
  } catch (e) {
    p.kill();
    lo.destroy();
    hi.destroy();
    await Promise.allSettled([loDone, hiDone]);
    throw e;
  } finally {
    await fsp.rm(loFile, { force: true });
    await fsp.rm(hiFile, { force: true });
  }
}

/** Developed RAW in the packed transfer format (see runDcrawPacked). prio 0 = someone is waiting. */
export async function packed(id: string, fileName: string, size: DevelopSize, prio = 0): Promise<string> {
  const key = `${safeId(id)}.${size}.wide.imz`;
  const file = path.join(CACHE_DIR, key);
  if (await exists(file)) {
    await touch(file);
    return file;
  }
  let p = inflight.get(key);
  if (p) {
    if (prio === 0) bump(key);
    return p;
  }
  p = (async () => {
    const orig = await originalFile(id, fileName);
    const tmp = `${file}.${process.pid}.part`;
    await schedule(key, prio, () => runDcrawPacked(orig, tmp, size));
    await fsp.rename(tmp, file);
    void prune();
    return file;
  })().finally(() => inflight.delete(key));
  inflight.set(key, p);
  return p;
}

/**
 * Background preparation: photos someone is likely to open next (around the selected one) are
 * downloaded and developed ahead of time, so opening them only transfers the finished file. One photo
 * at a time, behind every request someone waits for; a newer wish of the same user replaces the older.
 */
const PREPARE_MAX = 24;
const wishes = new Map<number, { user: User; ids: string[] }>();
let preparing = false;

export function prepare(user: User, ids: string[]) {
  wishes.set(user.id, { user, ids: ids.filter((x) => /^[0-9a-f-]{36}$/i.test(x)).slice(0, PREPARE_MAX) });
  void prepareLoop();
}

async function prepareLoop() {
  if (preparing) return;
  preparing = true;
  try {
    for (;;) {
      const wish = [...wishes.values()].find((x) => x.ids.length);
      if (!wish) break;
      const id = wish.ids.shift()!;
      const key = path.join(CACHE_DIR, `${safeId(id)}.half.wide.imz`);
      if (await exists(key)) {
        await touch(key);
        continue;
      }
      await runAs(wish.user, async () => {
        const a = await immichJson<ImmichAsset>(`/assets/${id}`);
        if (isRawName(a.originalFileName)) await packed(a.id, a.originalFileName, "half", 1);
      }).catch((e) => console.warn(`Vorbereiten von ${id} fehlgeschlagen: ${(e as Error).message}`));
    }
    for (const [k, v] of wishes) if (!v.ids.length) wishes.delete(k);
  } finally {
    preparing = false;
  }
}

/** Developed RAW as 16-bit PPM (big-endian, linear ProPhoto RGB). Kept for pages loaded before the packed format. */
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
      await schedule(key, 0, () => runDcraw(orig, tmp, size));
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
