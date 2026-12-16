/**
 * AI retouching through an optional IOPaint container (LaMa/MAT for removing, SAM 2 for selecting objects).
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
/** Automatic mask selections (segment.py in the IOPaint container); defaults to port 8081 of IOPaint's host. */
const SEGMENT = (process.env.SEGMENT_URL ?? (IOPAINT ? IOPAINT.replace(/:\d+$/, "") + ":8081" : "")).replace(/\/+$/, "");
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

/** Models the app uses: LaMa for thin areas at full resolution, MAT for large areas (at most 512 px). */
const MODELS = ["lama", "mat"];
let current = "";
/** Switches IOPaint's model if needed (it holds one at a time); call inside serial(). */
async function useModel(name: string) {
  if (!current) {
    const m = (await fetch(`${IOPAINT}/api/v1/model`, { signal: AbortSignal.timeout(5000) }).then((r) => r.json())) as { name?: string };
    current = m.name ?? "";
  }
  if (current === name) return;
  current = "";
  await iopaint("/api/v1/model", { name }, 120_000);
  current = name;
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
    // the automatic selections run next to IOPaint but are asked separately (they can be up while it starts)
    const masks = SEGMENT
      ? await fetch(`${SEGMENT}/health`, { signal: AbortSignal.timeout(3000) })
          .then((r) => r.ok)
          .catch(() => false)
      : false;
    if (!IOPAINT) return c.json({ available: false, masks, reason: "IOPaint ist nicht eingerichtet" });
    try {
      const res = await fetch(`${IOPAINT}/api/v1/server-config`, { signal: AbortSignal.timeout(4000) });
      if (!res.ok) return c.json({ available: false, masks, reason: `IOPaint antwortet ${res.status}` });
      const cfg = (await res.json()) as { plugins?: { name: string }[]; modelInfos?: { name: string }[] };
      const model = await fetch(`${IOPAINT}/api/v1/model`, { signal: AbortSignal.timeout(4000) })
        .then((r) => r.json() as Promise<{ name?: string }>)
        .catch(() => ({ name: undefined }));
      return c.json({
        available: true,
        masks,
        model: model.name ?? null,
        models: (cfg.modelInfos ?? []).map((m) => m.name).filter((n) => MODELS.includes(n)),
        segment: !!cfg.plugins?.some((p) => p.name === "InteractiveSeg"),
      });
    } catch (e) {
      return c.json({ available: false, masks, reason: `IOPaint nicht erreichbar (${(e as Error).message})` });
    }
  });

  /** { image, mask } as base64 PNG/JPEG → PNG of the filled crop. */
  app.post("/api/ai/inpaint", async (c) => {
    if (!IOPAINT) return c.json({ error: "IOPaint ist nicht eingerichtet" }, 503);
    const { image, mask, model } = (await c.req.json()) as { image: string; mask: string; model?: string };
    if (typeof image !== "string" || typeof mask !== "string" || image.length + mask.length > MAX_B64) return c.json({ error: "Ungültige Anfrage" }, 400);
    const name = model && MODELS.includes(model) ? model : "lama";
    const res = await serial(async () => {
      await useModel(name);
      // "Resize": large areas are filled at max. 1280 px (fast on a CPU) and scaled back; pixels outside the mask stay untouched
      return iopaint("/api/v1/inpaint", { image, mask, hd_strategy: "Resize", hd_strategy_resize_limit: 1280 }, 180_000);
    }).catch((e) => {
      current = "";
      throw e;
    });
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

  /** { image: base64 JPEG (≤ 1024 px), kind: subject | sky | people } → { w, h, masks: [{ label, score, box, area, png }] } */
  app.post("/api/ai/masks", async (c) => {
    if (!SEGMENT) return c.json({ error: "Automatische Auswahl ist nicht eingerichtet" }, 503);
    const { image, kind } = (await c.req.json()) as { image: string; kind: string };
    if (typeof image !== "string" || image.length > MAX_B64 || !["subject", "sky", "people"].includes(kind)) return c.json({ error: "Ungültige Anfrage" }, 400);
    try {
      // the first call loads the model (and may download it), so allow plenty of time
      const res = await serial(() =>
        fetch(`${SEGMENT}/segment`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ image, kind }),
          signal: AbortSignal.timeout(300_000),
        }),
      );
      if (!res.ok) return c.json({ error: `Auswahl fehlgeschlagen (${res.status})` }, 502);
      return new Response(await res.arrayBuffer(), { headers: { "content-type": "application/json" } });
    } catch (e) {
      return c.json({ error: `Automatische Auswahl nicht erreichbar (${(e as Error).message})` }, 502);
    }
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
