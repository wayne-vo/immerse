/**
 * Lens correction profiles from the Lensfun database (server/lensfun/lensfun.json, built by
 * scripts/lensfun.mjs). The server picks the lens from the EXIF data, interpolates the calibrations
 * for the photo's focal length and aperture and converts them into image-relative polynomials, so the
 * browser's shader only evaluates them.
 *
 * Units of the returned profile: r = distance from the image centre / half the image diagonal.
 *  dist  f(r) = p0 + p1 r + p2 r² + p3 r³ + p4 r⁴; a corrected pixel at radius r is read from r·f(r)
 *  tcaR/tcaB  same for the red/blue channel on top of the distorted radius (p0 + p1 r + p2 r²)
 *  vig   the lens darkens by 1 + k1 r² + k2 r⁴ + k3 r⁶
 */
import fs from "node:fs";
import type { Hono } from "hono";
import { immichJson, type ImmichAsset } from "./immich.js";

type Dist = [number, "p", number, number, number] | [number, "3", number] | [number, "5", number, number];
interface Lens {
  m: string;
  n: string;
  mt: string | null;
  c: number;
  a?: number;
  d?: Dist[];
  t?: [number, number, number, number, number, number, number][];
  v?: [number, number, number, number, number][];
}
interface Db {
  cameras: [string, string, number, string | null][];
  lenses: Lens[];
}

export interface LensProfile {
  name: string;
  dist: number[] | null;
  tcaR: number[] | null;
  tcaB: number[] | null;
  vig: number[] | null;
}

let db: Db | null = null;
function load(): Db {
  if (db) return db;
  const file = process.env.LENSFUN_JSON ?? new URL("../lensfun/lensfun.json", import.meta.url);
  try {
    db = JSON.parse(fs.readFileSync(file, "utf8")) as Db;
  } catch (e) {
    console.error(`Lensfun-Daten nicht lesbar: ${(e as Error).message}`);
    db = { cameras: [], lenses: [] };
  }
  return db;
}

/** "Canon RF-S 18-150mm F3.5-6.3 IS STM" and "RF-S18-150mm F3.5-6.3 IS STM" → "rfs18150mmf3563isstm" */
const norm = (s: string, maker?: string | null) => {
  let x = s.toLowerCase();
  if (maker) {
    const m = maker.toLowerCase().split(/\s/)[0];
    if (x.startsWith(m)) x = x.slice(m.length);
  }
  return x.replace(/[^a-z0-9]/g, "");
};

/** Focal range and widest aperture from a lens name: "18-150mm F3.5-6.3" → [18, 150, 3.5]. */
function parseName(s: string): [number, number, number] | null {
  const f = /(\d+(?:\.\d+)?)(?:\s*-\s*(\d+(?:\.\d+)?))?\s*mm/i.exec(s);
  if (!f) return null;
  const a = /(?:f\/?|1:)\s*(\d+(?:\.\d+)?)/i.exec(s.slice(f.index));
  const lo = Number(f[1]);
  return [lo, f[2] ? Number(f[2]) : lo, a ? Number(a[1]) : 0];
}

function camera(make?: string | null, model?: string | null) {
  if (!model) return null;
  const n = norm(model, make);
  return load().cameras.find((c) => norm(c[1], c[0]) === n) ?? null;
}

/** Best Lensfun lens for an EXIF lens name (optionally restricted to the camera's mount). */
export function findLens(name: string, make?: string | null, mount?: string | null): Lens | null {
  const lenses = load().lenses;
  const n = norm(name, make);
  const exact = lenses.filter((l) => norm(l.n, l.m) === n || norm(l.n) === norm(name));
  if (exact.length) return exact.find((l) => !mount || l.mt === mount) ?? exact[0];
  // same focal range and aperture, then the most shared characters
  const p = parseName(name);
  if (!p) return null;
  let best: Lens | null = null;
  let score = 0;
  for (const l of lenses) {
    const q = parseName(l.n);
    if (!q || q[0] !== p[0] || q[1] !== p[1] || (p[2] && q[2] && Math.abs(q[2] - p[2]) > 0.05)) continue;
    const a = norm(l.n, l.m);
    let s = mount && l.mt === mount ? 3 : 0;
    for (const tok of name.toLowerCase().split(/[^a-z0-9.]+/)) if (tok && a.includes(tok.replace(/[^a-z0-9]/g, ""))) s += tok.length;
    if (make && l.m.toLowerCase().startsWith(make.toLowerCase().split(/\s/)[0])) s += 2;
    if (s > score) [best, score] = [l, s];
  }
  return best;
}

const lerp = (a: number[], b: number[], t: number) => a.map((x, i) => x + (b[i] - x) * t);

/** Linear interpolation of vectors keyed by x, clamped at both ends. */
function interp(items: [number, number[]][], x: number): number[] | null {
  if (!items.length) return null;
  items.sort((a, b) => a[0] - b[0]);
  if (x <= items[0][0]) return items[0][1];
  const last = items[items.length - 1];
  if (x >= last[0]) return last[1];
  for (let i = 1; i < items.length; i++) {
    const [x1, v1] = items[i];
    if (x <= x1) {
      const [x0, v0] = items[i - 1];
      return lerp(v0, v1, (x - x0) / (x1 - x0));
    }
  }
  return last[1];
}

/**
 * Profile for one photo. `cropImg` = crop factor of the camera (null: same as the calibration),
 * focal in mm, aperture as f-number (null: widest calibrated).
 */
export function profile(lens: Lens, focal: number | null, aperture: number | null, cropImg: number | null): LensProfile {
  const ci = cropImg ?? lens.c;
  const aspect = lens.a ?? 1.5;
  // Hugin models: r = 1 is half the short side of the calibration sensor; here r = 1 is half our diagonal
  const halfDiagMm = (cr: number) => Math.hypot(36, 24) / 2 / cr;
  const halfShortCal = halfDiagMm(lens.c) / Math.sqrt(1 + aspect * aspect);
  const s = halfDiagMm(ci) / halfShortCal;
  const f = focal ?? lens.d?.[0]?.[0] ?? lens.v?.[0]?.[0] ?? 0;

  const dist = interp(
    (lens.d ?? []).map((d): [number, number[]] => {
      if (d[1] === "p") {
        const [, , a, b, c] = d;
        return [d[0], [1 - a - b - c, c * s, b * s * s, a * s ** 3, 0]];
      }
      if (d[1] === "3") return [d[0], [1 - d[2], 0, d[2] * s * s, 0, 0]];
      return [d[0], [1, 0, d[2] * s * s, 0, d[3] * s ** 4]];
    }),
    f,
  );
  const tca = interp(
    (lens.t ?? []).map((t): [number, number[]] => [t[0], [t[1], t[2] * s, t[3] * s * s, t[4], t[5] * s, t[6] * s * s]]),
    f,
  );

  // vignetting: r = 1 is the corner of the calibration sensor; per focal length interpolate over the
  // aperture (in stops), then over the focal length
  let vig: number[] | null = null;
  if (lens.v?.length) {
    const byFocal = new Map<number, [number, number[]][]>();
    for (const [fl, ap, k1, k2, k3] of lens.v) {
      if (!byFocal.has(fl)) byFocal.set(fl, []);
      byFocal.get(fl)!.push([Math.log2(ap), [k1, k2, k3]]);
    }
    const stop = aperture ? Math.log2(aperture) : -Infinity;
    const k = interp(
      [...byFocal.entries()].map(([fl, list]): [number, number[]] => [fl, interp(list, stop)!]),
      f,
    );
    if (k) {
      const q = lens.c / ci;
      vig = [k[0] * q ** 2, k[1] * q ** 4, k[2] * q ** 6];
    }
  }
  return {
    name: lens.n,
    dist,
    tcaR: tca ? tca.slice(0, 3) : null,
    tcaB: tca ? tca.slice(3, 6) : null,
    vig,
  };
}

export function lensRoutes(app: Hono) {
  /** Profile for a photo from its EXIF data; ?name= picks a Lensfun lens by hand. */
  app.get("/api/assets/:id/lens", async (c) => {
    const a = await immichJson<ImmichAsset>(`/assets/${c.req.param("id")}`);
    const e = a.exifInfo ?? {};
    const cam = camera(e.make, e.model);
    const mount = cam?.[3] ?? null;
    const override = c.req.query("name");
    const lens = override
      ? (load().lenses.find((l) => l.n === override) ?? null)
      : e.lensModel
        ? findLens(e.lensModel, e.make, mount)
        : null;
    // lenses for the camera's mount (or of its maker) to choose from by hand
    const maker = (e.make ?? "").toLowerCase().split(/\s/)[0];
    const all = load().lenses.filter((l) => l.d?.length);
    const own = all.filter((l) => (mount ? l.mt === mount : maker && l.m.toLowerCase().startsWith(maker)));
    const choices = (own.length ? own : all)
      .map((l) => l.n)
      .sort((x, y) => x.localeCompare(y, "de", { numeric: true }));
    return c.json({
      exif: { lens: e.lensModel ?? null, camera: [e.make, e.model].filter(Boolean).join(" ") || null, focal: e.focalLength ?? null, fNumber: e.fNumber ?? null },
      cropFactor: cam?.[2] ?? null,
      profile: lens ? profile(lens, e.focalLength ?? null, e.fNumber ?? null, cam?.[2] ?? null) : null,
      choices,
    });
  });

}
