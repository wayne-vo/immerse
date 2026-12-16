/**
 * Finalizing: the browser renders the finished JPEG (same engine as the preview) and hands it over.
 * The server then works through a queue, one photo at a time:
 *   1. copy the metadata of the original into the JPEG (exiftool), orientation reset (already applied)
 *   2. upload the JPEG to Immich as a new asset (Immich v3 cannot replace the file of an asset)
 *   3. add it to the same albums, copy tags (folders), favourite, rating and description
 *   4. move the original to the Immich trash (not deleted for good – that happens when the trash is emptied)
 */
import fsp from "node:fs/promises";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { TMP_DIR } from "./config.js";
import { currentUser, runAs, uid, type User } from "./context.js";
import { db, getSettings } from "./db.js";
import { forget, originalFile } from "./develop.js";
import { tagAssets } from "./folders.js";
import { immichFetch, immichJson, type ImmichAlbum, type ImmichAsset } from "./immich.js";

const exec = promisify(execFile);

export type JobState = "queued" | "running" | "done" | "error";

export interface Job {
  id: number;
  userId: number;
  assetId: string;
  fileName: string;
  state: JobState;
  step: string;
  error?: string;
  newAssetId?: string;
  createdAt: number;
  finishedAt?: number;
}

const jobs: Job[] = [];
const files = new Map<number, string>();
let nextId = 1;
let running = false;

export function listJobs() {
  const me = uid();
  return jobs.filter((j) => j.userId === me).slice(-200);
}

const owners = new Map<number, User>();

export async function enqueue(assetId: string, jpeg: Uint8Array, fileName: string, recipe: string): Promise<Job> {
  const user = currentUser();
  const existing = jobs.find((j) => j.userId === user.id && j.assetId === assetId && (j.state === "queued" || j.state === "running"));
  if (existing) return existing;
  const job: Job = { id: nextId++, userId: user.id, assetId, fileName, state: "queued", step: "Wartet", createdAt: Date.now() };
  const file = path.join(TMP_DIR, `final-${job.id}.jpg`);
  await fsp.writeFile(file, jpeg);
  files.set(job.id, file);
  recipes.set(job.id, recipe);
  owners.set(job.id, user);
  jobs.push(job);
  void work();
  return job;
}

const recipes = new Map<number, string>();

async function work() {
  if (running) return;
  running = true;
  try {
    for (;;) {
      const job = jobs.find((j) => j.state === "queued");
      if (!job) break;
      job.state = "running";
      try {
        await runAs(owners.get(job.id)!, () => finalizeOne(job));
        job.state = "done";
        job.step = "Fertig";
      } catch (e) {
        job.state = "error";
        job.error = (e as Error).message;
      } finally {
        job.finishedAt = Date.now();
        const f = files.get(job.id);
        if (f) await fsp.rm(f, { force: true });
        files.delete(job.id);
        recipes.delete(job.id);
        owners.delete(job.id);
      }
    }
  } finally {
    running = false;
  }
}

const jpgName = (name: string) => name.replace(/\.[^.]+$/, "") + ".jpg";

async function finalizeOne(job: Job) {
  const me = uid();
  const settings = getSettings(me);
  const jpeg = files.get(job.id)!;

  job.step = "Lade Asset-Infos";
  const asset = await immichJson<ImmichAsset>(`/assets/${job.assetId}`);
  if (asset.isTrashed) throw new Error("Das Original liegt schon im Papierkorb.");

  job.step = "Übernehme Metadaten";
  const orig = await originalFile(asset.id, asset.originalFileName);
  const args = [
    "-overwrite_original",
    "-q",
    "-m",
    "-TagsFromFile",
    orig,
    "-all:all",
    "-unsafe",
    "--ICC_Profile:all",
    "--ThumbnailImage",
    "--PreviewImage",
    "--JpgFromRaw",
    "--OtherImage",
    "-Orientation#=1",
    "-Software=Immerse",
  ];
  const rating = asset.exifInfo?.rating;
  if (typeof rating === "number" && rating > 0) args.push(`-XMP:Rating=${rating}`);
  args.push(jpeg);
  try {
    await exec("exiftool", args, { maxBuffer: 8 * 1024 * 1024 });
  } catch (e) {
    // exiftool exits 1 on minor warnings with -m too; only fail if the file is gone.
    await fsp.access(jpeg).catch(() => {
      throw new Error(`exiftool: ${(e as Error).message}`);
    });
  }

  job.step = "Lade JPEG zu Immich hoch";
  const bytes = await fsp.readFile(jpeg);
  const form = new FormData();
  const name = jpgName(asset.originalFileName);
  form.append("assetData", new Blob([bytes], { type: "image/jpeg" }), name);
  form.append("fileCreatedAt", asset.fileCreatedAt);
  form.append("fileModifiedAt", new Date().toISOString());
  form.append("filename", name);
  const up = await immichFetch("/assets", { method: "POST", body: form });
  if (!up.ok) throw new Error(`Upload fehlgeschlagen (${up.status}): ${(await up.text()).slice(0, 300)}`);
  const created = (await up.json()) as { id: string; status: string };
  job.newAssetId = created.id;

  job.step = "Übernehme Alben, Ordner und Favorit";
  const albums = await immichJson<ImmichAlbum[]>(`/albums?assetId=${asset.id}`);
  for (const a of albums) {
    await immichJson(`/albums/${a.id}/assets`, { method: "PUT", json: { ids: [created.id] } });
  }
  // Tags = folders (Immerse and other apps sort by them), so the JPEG stays where the original was.
  for (const t of asset.tags ?? []) await tagAssets(t.id, [created.id]);
  const upd: Record<string, unknown> = { ids: [created.id] };
  if (asset.isFavorite) upd.isFavorite = true;
  if (typeof rating === "number" && rating > 0) upd.rating = rating;
  if (Object.keys(upd).length > 1) await immichJson("/assets", { method: "PUT", json: upd });
  const description = asset.exifInfo?.description;
  if (description) await immichJson(`/assets/${created.id}`, { method: "PUT", json: { description } });

  let trashed = 0;
  if (settings.trashOriginal && created.id !== asset.id) {
    job.step = "Original in den Papierkorb";
    await immichJson("/assets", { method: "DELETE", json: { ids: [asset.id], force: false } });
    trashed = 1;
  }

  const recipe = recipes.get(job.id) ?? db.prepare("SELECT recipe FROM recipes WHERE user_id = ? AND asset_id = ?").get(me, asset.id)?.recipe ?? "{}";
  db.prepare(
    `INSERT INTO finalized (user_id, asset_id, new_asset_id, file_name, recipe, trashed, finalized_at) VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(user_id, asset_id) DO UPDATE SET new_asset_id = excluded.new_asset_id, recipe = excluded.recipe, trashed = excluded.trashed, finalized_at = excluded.finalized_at`,
  ).run(me, asset.id, created.id, asset.originalFileName, String(recipe), trashed, Date.now());
  db.prepare("DELETE FROM recipes WHERE user_id = ? AND asset_id = ?").run(me, asset.id);
  if (trashed) await forget(asset.id);
}
