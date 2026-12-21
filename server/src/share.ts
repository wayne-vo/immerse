/**
 * Sharing / exporting an edited photo without touching Immich.
 * The browser renders the photo (same engine as preview and finalize) and sends it here as JPEG or PNG.
 * The server converts it to the requested format (sharp/libvips), copies the metadata of the original
 * (all, without location, or none) and sends the file straight back. Nothing is uploaded or changed in Immich;
 * the original is only read for its metadata.
 */
import fsp from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { Hono } from "hono";
import sharp from "sharp";
import { TMP_DIR } from "./config.js";
import { originalFile } from "./develop.js";
import { immichJson, type ImmichAsset } from "./immich.js";

const exec = promisify(execFile);

export const SHARE_FORMATS = ["jpeg", "png", "webp", "avif", "tiff"] as const;
export type ShareFormat = (typeof SHARE_FORMATS)[number];
export type ShareMeta = "all" | "nogps" | "none";

const EXT: Record<ShareFormat, string> = { jpeg: "jpg", png: "png", webp: "webp", avif: "avif", tiff: "tif" };
const MIME: Record<ShareFormat, string> = {
  jpeg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
  avif: "image/avif",
  tiff: "image/tiff",
};

const isJpeg = (b: Uint8Array) => b[0] === 0xff && b[1] === 0xd8;
const isPng = (b: Uint8Array) => b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47;

/** Converts the browser's rendering (JPEG for JPEG, otherwise lossless PNG) into the target format. */
export async function convert(input: Uint8Array, format: ShareFormat, quality: number): Promise<Uint8Array> {
  // JPEG is encoded by the browser at the chosen quality, PNG is already lossless: keep them as they are.
  if (format === "jpeg" || format === "png") return input;
  const img = sharp(input, { limitInputPixels: false }).withIccProfile("srgb");
  const q = Math.max(1, Math.min(100, Math.round(quality)));
  const out =
    format === "webp"
      ? img.webp({ quality: q, effort: 4, smartSubsample: true })
      : format === "avif"
        ? img.avif({ quality: q, effort: 4, chromaSubsampling: q >= 90 ? "4:4:4" : "4:2:0" })
        : img.tiff({ compression: "lzw", predictor: "horizontal" });
  return new Uint8Array(await out.toBuffer());
}

/** Copies the original's metadata into the exported file (orientation reset: the pixels are upright). */
async function copyMeta(file: string, asset: ImmichAsset, meta: ShareMeta) {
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
    // keep the size the file really has, not the one of the original
    "--ImageWidth",
    "--ImageHeight",
    "--ExifImageWidth",
    "--ExifImageHeight",
    "--BitsPerSample",
    "--Compression",
    "--PhotometricInterpretation",
    "--StripOffsets",
    "--StripByteCounts",
    "--RowsPerStrip",
    "--SamplesPerPixel",
    "--PlanarConfiguration",
  ];
  // without location: delete after copying (exclusions with -TagsFromFile do not catch the GPS group)
  if (meta === "nogps")
    args.push(
      "-GPS:all=",
      "-XMP-exif:GPS*=",
      "-XMP-iptcExt:LocationShown*=",
      "-XMP-iptcExt:LocationCreated*=",
      "-XMP-iptcCore:Location=",
      "-XMP-photoshop:City=",
      "-XMP-photoshop:State=",
      "-XMP-photoshop:Country=",
      "-IPTC:City=",
      "-IPTC:Sub-location=",
      "-IPTC:Province-State=",
      "-IPTC:Country-PrimaryLocationName=",
    );
  args.push("-Orientation#=1", "-Software=Immerse");
  const rating = asset.exifInfo?.rating;
  if (typeof rating === "number" && rating > 0) args.push(`-XMP:Rating=${rating}`);
  const description = asset.exifInfo?.description;
  if (description) args.push(`-XMP-dc:Description=${description}`, `-EXIF:ImageDescription=${description}`);
  args.push(file);
  try {
    await exec("exiftool", args, { maxBuffer: 8 * 1024 * 1024 });
  } catch (e) {
    // exiftool exits 1 on minor warnings even with -m; a missing exiftool just means: no metadata.
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return;
    await fsp.access(file).catch(() => {
      throw new Error(`exiftool: ${(e as Error).message}`);
    });
  }
}

export const shareName = (original: string, format: ShareFormat) => original.replace(/\.[^.]+$/, "") + "." + EXT[format];

export function shareRoutes(app: Hono) {
  app.post("/api/share/:id", async (c) => {
    const id = c.req.param("id");
    if (!/^[0-9a-f-]{36}$/i.test(id)) return c.json({ error: "Ungültige Asset-ID" }, 400);
    const format = (c.req.query("format") ?? "jpeg") as ShareFormat;
    if (!SHARE_FORMATS.includes(format)) return c.json({ error: "Unbekanntes Format" }, 400);
    const meta = (["all", "nogps", "none"].includes(c.req.query("meta") ?? "") ? c.req.query("meta") : "nogps") as ShareMeta;
    const quality = Number(c.req.query("quality") ?? 90) || 90;
    const body = new Uint8Array(await c.req.arrayBuffer());
    if (body.length < 100 || !(isJpeg(body) || isPng(body))) return c.json({ error: "Kein JPEG/PNG" }, 400);
    if (format === "jpeg" && !isJpeg(body)) return c.json({ error: "Für JPEG bitte ein JPEG senden" }, 400);

    const asset = await immichJson<ImmichAsset>(`/assets/${id}`);
    const out = await convert(body, format, quality);
    let bytes = out;
    if (meta !== "none") {
      const file = path.join(TMP_DIR, `share-${randomUUID()}.${EXT[format]}`);
      try {
        await fsp.writeFile(file, out);
        await copyMeta(file, asset, meta);
        bytes = new Uint8Array(await fsp.readFile(file));
      } finally {
        await fsp.rm(file, { force: true });
      }
    }
    const name = shareName(asset.originalFileName, format);
    return new Response(bytes as unknown as BodyInit, {
      headers: {
        "content-type": MIME[format],
        "content-length": String(bytes.length),
        "content-disposition": `attachment; filename*=UTF-8''${encodeURIComponent(name)}`,
        "x-immerse-name": encodeURIComponent(name),
        "cache-control": "no-store",
      },
    });
  });
}
