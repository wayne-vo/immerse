import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { DATA_DIR } from "./config.js";

export const db = new DatabaseSync(path.join(DATA_DIR, "immerse.db"));
db.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA busy_timeout = 5000; PRAGMA foreign_keys = ON;");

/**
 * Keeps prepared statements instead of compiling the same SQL on every call. Lists with a varying number of
 * placeholders create many variants, so the oldest ones make room.
 */
const compile = db.prepare.bind(db);
const statements = new Map<string, ReturnType<typeof compile>>();
db.prepare = ((sql: string) => {
  let st = statements.get(sql);
  if (!st) {
    st = compile(sql);
    if (statements.size >= 300) statements.delete(statements.keys().next().value!);
    statements.set(sql, st);
  }
  return st;
}) as typeof db.prepare;

const tableExists = (name: string) => !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name);

/**
 * Migrations run once each, in order (PRAGMA user_version). Strings are plain SQL, functions may also
 * move files. Never change a migration that has shipped – append a new one.
 */
const migrations: (string | (() => void))[] = [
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

  // v2: user accounts. Every user has their own Immich connection, recipes, presets and history.
  // An installation from the single-password era becomes user 1 "admin" with the old password.
  () => {
    db.exec(`
      CREATE TABLE users (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        username TEXT NOT NULL UNIQUE COLLATE NOCASE,
        password TEXT NOT NULL,
        is_admin INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL
      );
      CREATE TABLE user_settings (
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        key TEXT NOT NULL,
        value TEXT NOT NULL,
        PRIMARY KEY (user_id, key)
      );`);

    const legacy = tableExists("auth")
      ? (db.prepare("SELECT value FROM auth WHERE key = 'password'").get() as { value: string } | undefined)
      : undefined;
    if (legacy) db.prepare("INSERT INTO users (id, username, password, is_admin, created_at) VALUES (1, 'admin', ?, 1, ?)").run(legacy.value, Date.now());
    const owner = legacy ? 1 : null;

    // Old global settings → settings of user 1. "immichUrl" was the internal address.
    if (owner) {
      const old: Record<string, unknown> = {};
      for (const r of db.prepare("SELECT key, value FROM settings").all() as { key: string; value: string }[]) {
        try {
          old[r.key] = JSON.parse(r.value);
        } catch {
          /* ignore */
        }
      }
      const internal = typeof old.immichUrl === "string" ? old.immichUrl : "";
      const pub = typeof old.immichPublicUrl === "string" ? old.immichPublicUrl : "";
      const mapped: Record<string, unknown> = {
        immichUrl: pub || internal,
        immichLocalUrl: pub ? internal : "",
        apiKey: old.apiKey ?? "",
        jpegQuality: old.jpegQuality ?? 92,
        trashOriginal: old.trashOriginal ?? true,
      };
      const ins = db.prepare("INSERT INTO user_settings (user_id, key, value) VALUES (1, ?, ?)");
      for (const [k, v] of Object.entries(mapped)) ins.run(k, JSON.stringify(v));
    }
    db.exec("DROP TABLE settings");

    // Recipes, presets and history get an owner. Without an old password there is no data to keep.
    db.exec(`
      CREATE TABLE recipes2 (
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        asset_id TEXT NOT NULL,
        recipe TEXT NOT NULL,
        file_name TEXT,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (user_id, asset_id)
      );
      CREATE TABLE presets2 (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        recipe TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );
      CREATE TABLE finalized2 (
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        asset_id TEXT NOT NULL,
        new_asset_id TEXT NOT NULL,
        file_name TEXT,
        recipe TEXT NOT NULL,
        trashed INTEGER NOT NULL DEFAULT 0,
        finalized_at INTEGER NOT NULL,
        PRIMARY KEY (user_id, asset_id)
      );`);
    if (owner) {
      db.exec(`
        INSERT INTO recipes2 SELECT 1, asset_id, recipe, file_name, updated_at FROM recipes;
        INSERT INTO presets2 (id, user_id, name, recipe, created_at) SELECT id, 1, name, recipe, created_at FROM presets;
        INSERT INTO finalized2 SELECT 1, asset_id, new_asset_id, file_name, recipe, trashed, finalized_at FROM finalized;`);
    }
    db.exec(`
      DROP TABLE recipes; ALTER TABLE recipes2 RENAME TO recipes;
      DROP TABLE presets; ALTER TABLE presets2 RENAME TO presets;
      DROP TABLE finalized; ALTER TABLE finalized2 RENAME TO finalized;
      CREATE INDEX recipes_updated ON recipes (user_id, updated_at);`);

    // Sessions now belong to a user; old ones are dropped (everyone signs in once more).
    if (tableExists("sessions")) db.exec("DROP TABLE sessions");
    if (tableExists("auth")) db.exec("DROP TABLE auth");
    db.exec(`
      CREATE TABLE sessions (
        token_hash TEXT PRIMARY KEY,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        created_at INTEGER NOT NULL,
        last_seen INTEGER NOT NULL,
        agent TEXT
      );`);

    // Edited-look thumbnails move into a folder per user.
    const thumbs = path.join(DATA_DIR, "thumbs");
    if (fs.existsSync(thumbs)) {
      const loose = fs.readdirSync(thumbs).filter((n) => n.endsWith(".jpg"));
      if (owner && loose.length) {
        fs.mkdirSync(path.join(thumbs, "1"), { recursive: true });
        for (const n of loose) fs.renameSync(path.join(thumbs, n), path.join(thumbs, "1", n));
      } else for (const n of loose) fs.rmSync(path.join(thumbs, n), { force: true });
    }
  },

  // v3: folders for albums (Immich has none). Nested; an album sits in at most one folder per user.
  `CREATE TABLE album_folders (
     id INTEGER PRIMARY KEY AUTOINCREMENT,
     user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
     parent_id INTEGER REFERENCES album_folders(id) ON DELETE CASCADE,
     name TEXT NOT NULL,
     created_at INTEGER NOT NULL
   );
   CREATE TABLE album_folder_items (
     user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
     album_id TEXT NOT NULL,
     folder_id INTEGER NOT NULL REFERENCES album_folders(id) ON DELETE CASCADE,
     PRIMARY KEY (user_id, album_id)
   );`,

  // v4: second factor (authenticator app + recovery codes) and passkeys (Face ID / Touch ID / security key).
  `ALTER TABLE users ADD COLUMN totp_secret TEXT;
   ALTER TABLE users ADD COLUMN totp_pending TEXT;
   ALTER TABLE users ADD COLUMN totp_last_step INTEGER NOT NULL DEFAULT 0;
   CREATE TABLE recovery_codes (
     user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
     code_hash TEXT NOT NULL,
     used_at INTEGER,
     PRIMARY KEY (user_id, code_hash)
   );
   CREATE TABLE passkeys (
     id TEXT PRIMARY KEY,
     user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
     public_key BLOB NOT NULL,
     counter INTEGER NOT NULL DEFAULT 0,
     transports TEXT,
     name TEXT NOT NULL,
     created_at INTEGER NOT NULL,
     last_used_at INTEGER
   );
   CREATE INDEX passkeys_user ON passkeys (user_id);`,

  // v5: culling. Pick/reject flags live in Immerse (Immich has no such field), star ratings in Immich.
  // sharp = focus score measured by the browser (Laplacian energy of the preview), null = not measured.
  `CREATE TABLE asset_marks (
     user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
     asset_id TEXT NOT NULL,
     flag INTEGER NOT NULL DEFAULT 0,
     sharp REAL,
     updated_at INTEGER NOT NULL,
     PRIMARY KEY (user_id, asset_id)
   );`,

  // v6: small picture signature (16×16 gray, measured with the focus score) to split series by content.
  `ALTER TABLE asset_marks ADD COLUMN sig TEXT;`,

  // v7: folders are Immich tags now (shared with other apps on the same Immich). Which album sits in which
  // folder stays here (Immich cannot tag an album); the path helps to find a folder again after it was rebuilt.
  // The v3 tables are converted per user on first use (folders.ts) and then left empty.
  `CREATE TABLE album_tags (
     user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
     album_id TEXT NOT NULL,
     tag_id TEXT NOT NULL,
     tag_path TEXT NOT NULL,
     PRIMARY KEY (user_id, album_id)
   );`,
];

const version = (db.prepare("PRAGMA user_version").get() as { user_version: number }).user_version;
for (let i = version; i < migrations.length; i++) {
  db.exec("BEGIN");
  try {
    const m = migrations[i];
    if (typeof m === "string") db.exec(m);
    else m();
    db.exec(`PRAGMA user_version = ${i + 1}`);
    db.exec("COMMIT");
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
}

// ---- Settings (per user) -------------------------------------------------------------------

export interface Settings {
  /** Public address of Immich (e.g. https://photos.example.com). Used for links and as fallback. */
  immichUrl: string;
  /** Optional address inside the home network; preferred by the server when it answers. */
  immichLocalUrl: string;
  apiKey: string;
  jpegQuality: number;
  trashOriginal: boolean;
  /** API key of the user's own ElevenLabs account for external AI retouching (never sent to the browser). */
  elevenlabsKey: string;
  /** API key of the user's own fal.ai account (Flux Fill), preferred over ElevenLabs when set. */
  falKey: string;
}

const DEFAULTS: Settings = {
  immichUrl: "",
  immichLocalUrl: "",
  apiKey: "",
  jpegQuality: 92,
  trashOriginal: true,
  elevenlabsKey: "",
  falKey: "",
};

export function getSettings(userId: number): Settings {
  const rows = db.prepare("SELECT key, value FROM user_settings WHERE user_id = ?").all(userId) as { key: string; value: string }[];
  const s: Record<string, unknown> = { ...DEFAULTS };
  for (const r of rows) {
    if (!(r.key in DEFAULTS)) continue;
    try {
      s[r.key] = JSON.parse(r.value);
    } catch {
      /* ignore broken rows */
    }
  }
  return s as unknown as Settings;
}

export function saveSettings(userId: number, patch: Partial<Settings>) {
  const stmt = db.prepare(
    "INSERT INTO user_settings (user_id, key, value) VALUES (?, ?, ?) ON CONFLICT(user_id, key) DO UPDATE SET value = excluded.value",
  );
  for (const [k, v] of Object.entries(patch)) {
    if (!(k in DEFAULTS) || v === undefined) continue;
    stmt.run(userId, k, JSON.stringify(v));
  }
}
