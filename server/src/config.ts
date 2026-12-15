import path from "node:path";
import fs from "node:fs";

export const DATA_DIR = path.resolve(process.env.DATA_DIR ?? "/data");
export const PORT = Number(process.env.PORT ?? 3000);
export const CACHE_DIR = path.join(DATA_DIR, "cache");
export const TMP_DIR = path.join(DATA_DIR, "tmp");
/** Upper limit for developed RAW files kept in CACHE_DIR. */
export const CACHE_BYTES = Math.max(1, Number(process.env.CACHE_GB ?? 8)) * 1024 ** 3;
export const VERSION = process.env.IMMERSE_VERSION ?? "0.1.0";

for (const d of [DATA_DIR, CACHE_DIR, TMP_DIR]) fs.mkdirSync(d, { recursive: true });
