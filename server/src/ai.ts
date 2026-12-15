/**
 * AI retouching through an optional IOPaint container (LaMa for removing, SAM 2 for selecting objects).
 * The browser sends a crop of the photo plus a mask; the result is stored as a "patch" PNG per user and
 * referenced from the recipe (spot with mode "ai"), so preview and export composite the same pixels.
 *
 * IOPAINT_URL (e.g. http://iopaint:8080) enables it; without it the UI hides the AI tools.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { Hono } from "hono";
import { DATA_DIR } from "./config.js";
import { uid } from "./context.js";

const IOPAINT = (process.env.IOPAINT_URL ?? "").replace(/\/+$/, "");
const PATCH_DIR = path.join(DATA_DIR, "patches");
const MAX_B64 = 40_000_000;

/** One AI request at a time: on a CPU a second one would only make both slow (and use twice the RAM). */
let chain: Promise<unknown> = Promise.resolve();
function serial<T>(fn: () => Promise<T>): Promise<T> {
  const run = chain.then(fn, fn);
  chain = run.catch(() => undefined);
  return run;
}

async function iopaint(pathname: string, body: unknown, timeoutMs: number): Promise<Response> {
  const res = await fetch(`${IOPAINT}${pathname}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) throw new Error(`IOPaint antwortet ${res.status}: ${(await res.text()).slice(0, 200)}`);
  return res;
}

const patchFile = (id: string) => {
  if (!/^[0-9a-f]{32}$/.test(id)) throw new Error("Ungültige Patch-ID");
  const dir = path.join(PATCH_DIR, String(uid()));
  fs.mkdirSync(dir, { recursive: true });
  return path.join(dir, `${id}.png`);
};

const isPng = (b: Uint8Array) => b.length > 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47;

export function aiRoutes(app: Hono) {
  app.get("/api/ai/status", async (c) => {
    if (!IOPAINT) return c.json({ available: false, reason: "IOPaint ist nicht eingerichtet" });
    try {
      const res = await fetch(`${IOPAINT}/api/v1/server-config`, { signal: AbortSignal.timeout(4000) });
      if (!res.ok) return c.json({ available: false, reason: `IOPaint antwortet ${res.status}` });
      const cfg = (await res.json()) as { plugins?: { name: string }[]; modelInfos?: unknown };
      const model = await fetch(`${IOPAINT}/api/v1/model`, { signal: AbortSignal.timeout(4000) })
        .then((r) => r.json() as Promise<{ name?: string }>)
        .catch(() => ({ name: undefined }));
      return c.json({ available: true, model: model.name ?? null, segment: !!cfg.plugins?.some((p) => p.name === "InteractiveSeg") });
    } catch (e) {
      return c.json({ available: false, reason: `IOPaint nicht erreichbar (${(e as Error).message})` });
    }
  });

  /** { image, mask } as base64 PNG/JPEG → PNG of the filled crop. */
  app.post("/api/ai/inpaint", async (c) => {
    if (!IOPAINT) return c.json({ error: "IOPaint ist nicht eingerichtet" }, 503);
    const { image, mask } = (await c.req.json()) as { image: string; mask: string };
    if (typeof image !== "string" || typeof mask !== "string" || image.length + mask.length > MAX_B64) return c.json({ error: "Ungültige Anfrage" }, 400);
    const res = await serial(() =>
      // "Resize": large areas are filled at max. 1280 px (fast on a CPU) and scaled back; pixels outside the mask stay untouched
      iopaint("/api/v1/inpaint", { image, mask, hd_strategy: "Resize", hd_strategy_resize_limit: 1280 }, 180_000),
    );
    return new Response(await res.arrayBuffer(), { headers: { "content-type": res.headers.get("content-type") ?? "image/png" } });
  });

  /** { image, clicks: [[x, y, 1|0]] } → PNG mask (alpha = selected), via SAM. */
  app.post("/api/ai/segment", async (c) => {
    if (!IOPAINT) return c.json({ error: "IOPaint ist nicht eingerichtet" }, 503);
    const { image, clicks } = (await c.req.json()) as { image: string; clicks: number[][] };
    if (typeof image !== "string" || image.length > MAX_B64 || !Array.isArray(clicks) || !clicks.length) return c.json({ error: "Ungültige Anfrage" }, 400);
    const pts = clicks.slice(0, 20).map((p) => [Math.round(Number(p[0])), Math.round(Number(p[1])), p[2] ? 1 : 0]);
    const res = await serial(() => iopaint("/api/v1/run_plugin_gen_mask", { name: "InteractiveSeg", image, clicks: pts }, 120_000));
    return new Response(await res.arrayBuffer(), { headers: { "content-type": "image/png" } });
  });

  /** Stores a patch PNG (RGB = result, alpha = blend mask); the id is the content hash. */
  app.post("/api/patches", async (c) => {
    const buf = new Uint8Array(await c.req.arrayBuffer());
    if (buf.length > 30_000_000 || !isPng(buf)) return c.json({ error: "Ungültiges Bild" }, 400);
    const id = crypto.createHash("sha256").update(buf).digest("hex").slice(0, 32);
    const f = patchFile(id);
    if (!fs.existsSync(f)) fs.writeFileSync(f, buf);
    return c.json({ id });
  });

  app.get("/api/patches/:id", (c) => {
    const f = patchFile(c.req.param("id"));
    if (!fs.existsSync(f)) return c.json({ error: "Patch nicht gefunden" }, 404);
    // content-addressed: never changes
    return new Response(fs.readFileSync(f), { headers: { "content-type": "image/png", "cache-control": "private, max-age=31536000, immutable" } });
  });
}
