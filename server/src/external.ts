/**
 * External AI retouching with the user's own account: fal.ai (Flux Fill, pay per use, preferred) or
 * ElevenLabs (image API, GPT Image with mask, needs a Pro plan).
 * The browser sends only a crop around the area plus a mask (no metadata); the server adds the user's
 * key, waits for the generation and returns the picture. Credits are read from the subscription
 * before and after, so the app can show what an edit really cost.
 */
import type { Hono } from "hono";
import { uid } from "./context.js";
import { getSettings, saveSettings } from "./db.js";

const API = (process.env.ELEVENLABS_URL ?? "https://api.elevenlabs.io").replace(/\/+$/, "");
const MODEL = "gpt-image-2";
const RATIOS = ["1:1", "4:5", "5:4", "3:4", "4:3", "2:3", "3:2", "1:2", "2:1", "9:16", "16:9", "21:9", "1:3", "3:1"];
const MAX_B64 = 30_000_000;

type Credits = { used: number; limit: number; reset: number | null; tier: string | null };

async function el(key: string, pathname: string, init: RequestInit = {}, timeoutMs = 20_000) {
  const res = await fetch(`${API}${pathname}`, {
    ...init,
    headers: { "xi-api-key": key, "content-type": "application/json", ...(init.headers ?? {}) },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) {
    const text = await res.text();
    let msg = text.slice(0, 300);
    let code = "";
    try {
      const j = JSON.parse(text) as { detail?: { message?: string; status?: string; code?: string } | string };
      msg = typeof j.detail === "string" ? j.detail : (j.detail?.message ?? j.detail?.status ?? msg);
      code = typeof j.detail === "string" ? "" : (j.detail?.code ?? j.detail?.status ?? "");
    } catch {
      /* not JSON */
    }
    // a key restricted to some endpoints answers 401/403 "missing_permissions": say which permission is missing
    const perm = /missing_permission|insufficient_permission/i.test(code + msg);
    if (perm) msg = `Dem API-Schlüssel fehlt eine Berechtigung (${msg})`;
    else if (res.status === 401) msg = `API-Schlüssel ungültig (${msg})`;
    if (res.status === 402) msg = `Dein ElevenLabs-Abo erlaubt das nicht (${msg})`;
    throw Object.assign(new Error(`ElevenLabs: ${msg}`), { status: res.status, perm });
  }
  return res;
}

async function credits(key: string): Promise<Credits> {
  const s = (await (await el(key, "/v1/user/subscription")).json()) as {
    character_count: number;
    character_limit: number;
    next_character_count_reset_unix?: number | null;
    tier?: string;
  };
  return { used: s.character_count, limit: s.character_limit, reset: s.next_character_count_reset_unix ?? null, tier: s.tier ?? null };
}

// ---- fal.ai ---------------------------------------------------------------------------------------
const FAL_RUN = (process.env.FAL_RUN_URL ?? "https://fal.run").replace(/\/+$/, "");
const FAL_API = (process.env.FAL_API_URL ?? "https://api.fal.ai").replace(/\/+$/, "");
/** Removing: Flux Erase (fills from the surroundings, adds nothing); with a wish: Flux Fill (paints the prompt). */
const FAL_ERASE = "fal-ai/flux-pro/v1/erase";
const FAL_FILL = "fal-ai/flux-pro/v1/fill";
/** Mask selections by concept (sky, person): SAM 3, $0.005 per request (December 2026). */
const FAL_SAM = "fal-ai/sam-3/image";
/** USD for an image of `mp` megapixels (prices of fal.ai, December 2026). */
const falPrice = (wish: boolean, mp: number) => (wish ? Math.ceil(mp) * 0.05 : 0.03 + Math.max(0, Math.ceil(mp) - 1) * 0.004);

async function fal(key: string, url: string, init: RequestInit = {}, timeoutMs = 20_000) {
  const res = await fetch(url, {
    ...init,
    headers: { authorization: `Key ${key}`, "content-type": "application/json", ...(init.headers ?? {}) },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) {
    const text = await res.text();
    let msg = text.slice(0, 300);
    try {
      const j = JSON.parse(text) as { detail?: unknown; message?: string };
      msg = typeof j.detail === "string" ? j.detail : (j.message ?? JSON.stringify(j.detail ?? j).slice(0, 300));
    } catch {
      /* not JSON */
    }
    if (res.status === 401) msg = `API-Schlüssel ungültig (${msg})`;
    if (res.status === 403) msg = `Dem Schlüssel fehlt eine Berechtigung (${msg})`;
    if (res.status === 402 || /balance|credit/i.test(msg)) msg = `Guthaben reicht nicht (${msg})`;
    throw Object.assign(new Error(`fal.ai: ${msg}`), { status: res.status, perm: res.status === 403 });
  }
  return res;
}

async function falBalance(key: string) {
  const b = (await (await fal(key, `${FAL_API}/v1/account/billing?expand=credits`)).json()) as {
    credits?: { current_balance: number; currency: string };
  };
  return b.credits ? { amount: b.credits.current_balance, currency: b.credits.currency } : null;
}

/** Width and height from a PNG's IHDR. */
function pngSize(b64: string) {
  const b = Buffer.from(b64.slice(0, 64), "base64");
  return b.length >= 24 ? { w: b.readUInt32BE(16), h: b.readUInt32BE(20) } : null;
}

type Provider = "fal" | "elevenlabs";
const LABEL: Record<Provider, string> = { fal: "fal.ai", elevenlabs: "ElevenLabs" };
function active(): { provider: Provider; key: string } | null {
  const s = getSettings(uid());
  if (s.falKey) return { provider: "fal", key: s.falKey };
  if (s.elevenlabsKey) return { provider: "elevenlabs", key: s.elevenlabsKey };
  return null;
}

/** Last measured cost per user (credits of the last edit), shown as an estimate for the next one. */
const lastCost = new Map<number, string>();
const sleep = (ms: number) => new Promise((ok) => setTimeout(ok, ms));

export function externalRoutes(app: Hono) {
  app.get("/api/ext/status", async (c) => {
    const s = getSettings(uid());
    const a = active();
    const base = { hasFal: !!s.falKey, hasElevenlabs: !!s.elevenlabsKey };
    if (!a) return c.json({ configured: false, ...base });
    const out = { configured: true, ...base, kind: a.provider, provider: LABEL[a.provider], lastCost: lastCost.get(uid()) ?? null };
    try {
      if (a.provider === "fal") {
        const balance = await falBalance(a.key).catch((e: { perm?: boolean }) => {
          if (e.perm) return null; // key without billing read: works, balance unknown
          throw e;
        });
        return c.json({ ...out, balance });
      }
      return c.json({ ...out, credits: await credits(a.key) });
    } catch (e) {
      return c.json({ ...out, error: (e as Error).message });
    }
  });

  app.put("/api/ext/key", async (c) => {
    const { key, provider = "elevenlabs" } = (await c.req.json()) as { key?: string; provider?: Provider };
    const k = (key ?? "").trim();
    if (!k) return c.json({ error: "Schlüssel fehlt" }, 400);
    try {
      if (provider === "fal") await falBalance(k);
      else await credits(k);
    } catch (e) {
      // a key without the read permission still works for images, only the balance stays unknown
      if (!(e as { perm?: boolean }).perm) return c.json({ error: (e as Error).message }, 400);
    }
    saveSettings(uid(), provider === "fal" ? { falKey: k } : { elevenlabsKey: k });
    lastCost.delete(uid());
    return c.json({ ok: true });
  });

  app.delete("/api/ext/key", (c) => {
    const provider = c.req.query("provider") === "fal" ? "fal" : "elevenlabs";
    saveSettings(uid(), provider === "fal" ? { falKey: "" } : { elevenlabsKey: "" });
    lastCost.delete(uid());
    return c.json({ ok: true });
  });

  /**
   * {image, mask: base64 PNG of equal size, ratio, prompt?, resolution} → picture.
   * Mask: fal = white where to fill on black; ElevenLabs = transparent where to fill.
   */
  app.post("/api/ext/inpaint", async (c) => {
    const me = uid();
    const a = active();
    if (!a) return c.json({ error: "Keine externe KI eingerichtet (Einstellungen → KI)" }, 412);
    const b = (await c.req.json()) as { image?: string; mask?: string; ratio?: string; prompt?: string; resolution?: string };
    if (!b.image || !b.mask || b.image.length > MAX_B64 || b.mask.length > MAX_B64) return c.json({ error: "Bild oder Maske fehlt/zu groß" }, 400);
    const wish = (b.prompt ?? "").trim().slice(0, 500);
    try {
      if (a.provider === "fal") {
        const size = pngSize(b.image);
        const cost = size ? falPrice(!!wish, (size.w * size.h) / 1e6) : null;
        const image_url = `data:image/png;base64,${b.image}`;
        const mask_url = `data:image/png;base64,${b.mask}`;
        const body = wish
          ? {
              prompt: `${wish}, matching the lighting, colours, sharpness and grain of the photo`,
              image_url,
              mask_url,
              output_format: "png",
              sync_mode: true,
              safety_tolerance: "5",
            }
          : { image_url, mask_url, dilate_pixels: 0, output_format: "png", sync_mode: true, enable_safety_checker: false };
        const r = (await (await fal(a.key, `${FAL_RUN}/${wish ? FAL_FILL : FAL_ERASE}`, { method: "POST", body: JSON.stringify(body) }, 180_000)).json()) as {
          images?: { url: string; content_type?: string }[];
        };
        const url = r.images?.[0]?.url;
        if (!url) throw new Error("fal.ai: kein Bild in der Antwort");
        const bytes = url.startsWith("data:")
          ? new Uint8Array(Buffer.from(url.slice(url.indexOf(",") + 1), "base64"))
          : new Uint8Array(await (await fetch(url, { signal: AbortSignal.timeout(60_000) })).arrayBuffer());
        if (cost != null) lastCost.set(me, `${cost.toFixed(2).replace(".", ",")} $`);
        const bal = await falBalance(a.key).catch(() => null);
        return new Response(bytes, {
          headers: {
            "content-type": "image/png",
            "x-cost": cost == null ? "" : `${cost.toFixed(2).replace(".", ",")} $`,
            "x-left": bal ? `${bal.amount.toFixed(2)} ${bal.currency}` : "",
          },
        });
      }
      return await elevenlabsInpaint(me, a.key, b, wish);
    } catch (e) {
      const st = (e as { status?: number }).status;
      return c.json({ error: (e as Error).message }, st === 401 || st === 402 || st === 403 ? 400 : 502);
    }
  });
}

/** fal.ai SAM 3: { image: base64 JPEG, w, h, kind: sky | people } → same shape as /api/ai/masks. */
export function externalMaskRoutes(app: Hono) {
  app.post("/api/ext/masks", async (c) => {
    const s = getSettings(uid());
    if (!s.falKey) return c.json({ error: "Kein fal.ai-Schlüssel eingerichtet (Einstellungen → KI)" }, 412);
    const b = (await c.req.json()) as { image?: string; w?: number; h?: number; kind?: string };
    if (!b.image || b.image.length > MAX_B64 || !b.w || !b.h || !["sky", "people"].includes(b.kind ?? "")) return c.json({ error: "Ungültige Anfrage" }, 400);
    const people = b.kind === "people";
    try {
      const body = {
        image_url: `data:image/jpeg;base64,${b.image}`,
        prompt: people ? "person" : "sky",
        return_multiple_masks: people,
        max_masks: people ? 32 : 1,
        apply_mask: false,
        include_scores: true,
        include_boxes: true,
        output_format: "png",
        sync_mode: true,
      };
      const r = (await (await fal(s.falKey, `${FAL_RUN}/${FAL_SAM}`, { method: "POST", body: JSON.stringify(body) }, 120_000)).json()) as {
        masks?: { url: string }[];
        scores?: number[];
        boxes?: number[][];
      };
      const masks = [];
      for (const [i, m] of (r.masks ?? []).entries()) {
        const bytes = m.url.startsWith("data:")
          ? Buffer.from(m.url.slice(m.url.indexOf(",") + 1), "base64")
          : Buffer.from(await (await fetch(m.url, { signal: AbortSignal.timeout(60_000) })).arrayBuffer());
        const [cx, cy, bw, bh] = r.boxes?.[i] ?? [0.5, 0.5, 1, 1];
        masks.push({
          label: people ? "person" : "sky",
          score: r.scores?.[i] ?? 1,
          box: [(cx - bw / 2) * b.w, (cy - bh / 2) * b.h, (cx + bw / 2) * b.w, (cy + bh / 2) * b.h],
          area: bw * bh,
          png: bytes.toString("base64"),
        });
      }
      return c.json({ w: b.w, h: b.h, masks });
    } catch (e) {
      const st = (e as { status?: number }).status;
      return c.json({ error: (e as Error).message }, st === 401 || st === 402 || st === 403 ? 400 : 502);
    }
  });
}

async function elevenlabsInpaint(me: number, key: string, b: { image?: string; mask?: string; ratio?: string; resolution?: string }, wish: string) {
  const ratio = RATIOS.includes(b.ratio ?? "") ? b.ratio : "auto";
  const resolution = ["1K", "2K"].includes(b.resolution ?? "") ? b.resolution : "1K";
  const prompt = wish
    ? `Edit only the transparent area of the mask: ${wish}. Match the lighting, perspective, colours, sharpness and grain of the photo. Leave everything else unchanged.`
    : "Remove the object in the transparent area of the mask and fill it with the background that would be behind it, matching the surroundings " +
      "seamlessly: same lighting, perspective, colours, depth of field, sharpness and grain. Do not add new objects. Leave everything else unchanged.";
  const before = await credits(key).catch(() => null);
  const gen = (await (
    await el(
      key,
      "/v1/flows/image",
      {
        method: "POST",
        body: JSON.stringify({
          model_id: MODEL,
          prompt,
          aspect_ratio: ratio,
          resolution,
          quality: "high",
          images: [{ type: "inline_base64", content_base64: b.image, mime_type: "image/png" }],
          mask: { type: "inline_base64", content_base64: b.mask, mime_type: "image/png" },
        }),
      },
      60_000,
    )
  ).json()) as { id: string };
  const until = Date.now() + 5 * 60_000;
  let url = "";
  while (Date.now() < until) {
    await sleep(2000);
    const g = (await (await el(key, `/v1/flows/image/${encodeURIComponent(gen.id)}`)).json()) as {
      status: string;
      content_url?: string;
      error_message?: string;
      failure_reason?: string;
    };
    if (g.status === "completed" && g.content_url) {
      url = g.content_url;
      break;
    }
    if (g.status === "failed") throw new Error(`ElevenLabs: ${g.error_message ?? g.failure_reason ?? "fehlgeschlagen"}`);
  }
  if (!url) throw new Error("ElevenLabs: keine Antwort nach 5 Minuten");
  const img = await fetch(url, { signal: AbortSignal.timeout(60_000) });
  if (!img.ok) throw new Error(`Ergebnis nicht ladbar (${img.status})`);
  const bytes = new Uint8Array(await img.arrayBuffer());
  const after = await credits(key).catch(() => null);
  const cost = before && after ? Math.max(0, after.used - before.used) : null;
  if (cost) lastCost.set(me, `${cost} Credits`);
  return new Response(bytes, {
    headers: {
      "content-type": img.headers.get("content-type") ?? "image/png",
      "x-cost": cost == null ? "" : `${cost} Credits`,
      "x-left": after ? `${after.limit - after.used} Credits` : "",
    },
  });
}
