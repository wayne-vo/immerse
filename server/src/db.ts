import { DatabaseSync } from "node:sqlite";
import path from "node:path";
import { DATA_DIR } from "./config.js";

export const db = new DatabaseSync(path.join(DATA_DIR, "immerse.db"));
db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;");

const migrations: string[] = [
  `CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
   CREATE TABLE recipes (
     asset_id TEXT PRIMARY KEY,
     recipe TEXT NOT NULL,
     file_name TEXT,
     updated_at INTEGER NOT NULL
   );
   CREATE TABLE presets (
     id INTEGER PRIMARY KEY AUTOINCREMENT,
     name TEXT NOT NULL,
     recipe TEXT NOT NULL,
     created_at INTEGER NOT NULL
   );
   CREATE TABLE finalized (
     asset_id TEXT PRIMARY KEY,
     new_asset_id TEXT NOT NULL,
     file_name TEXT,
     recipe TEXT NOT NULL,
     trashed INTEGER NOT NULL DEFAULT 0,
     finalized_at INTEGER NOT NULL
   );`,
];

const version = (db.prepare("PRAGMA user_version").get() as { user_version: number }).user_version;
for (let i = version; i < migrations.length; i++) {
  db.exec("BEGIN");
  try {
    db.exec(migrations[i]);
    db.exec(`PRAGMA user_version = ${i + 1}`);
    db.exec("COMMIT");
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
}

// ---- Settings ------------------------------------------------------------------------

export interface Settings {
  immichUrl: string;
  /** Address opened in the browser for "In Immich öffnen" links. */
  immichPublicUrl: string;
  apiKey: string;
  jpegQuality: number;
  trashOriginal: boolean;
}

const DEFAULTS: Settings = {
  immichUrl: "",
  immichPublicUrl: "",
  apiKey: "",
  jpegQuality: 92,
  trashOriginal: true,
};

export function getSettings(): Settings {
  const rows = db.prepare("SELECT key, value FROM settings").all() as { key: string; value: string }[];
  const s: Record<string, unknown> = { ...DEFAULTS };
  for (const r of rows) {
    try {
      s[r.key] = JSON.parse(r.value);
    } catch {
      /* ignore broken rows */
    }
  }
  return s as unknown as Settings;
}

export function saveSettings(patch: Partial<Settings>) {
  const stmt = db.prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value");
  for (const [k, v] of Object.entries(patch)) {
    if (!(k in DEFAULTS) || v === undefined) continue;
    stmt.run(k, JSON.stringify(v));
  }
}
