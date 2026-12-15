/**
 * External AI retouching with the user's own ElevenLabs account (image API, GPT Image with mask).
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

/** Last measured cost per user (credits of the last edit), shown as an estimate for the next one. */
const lastCost = new Map<number, number>();
const sleep = (ms: number) => new Promise((ok) => setTimeout(ok, ms));

export function externalRoutes(app: Hono) {
  app.get("/api/ext/status", async (c) => {
    const key = getSettings(uid()).elevenlabsKey;
    if (!key) return c.json({ configured: false });
    try {
      return c.json({ configured: true, provider: "ElevenLabs", credits: await credits(key), lastCost: lastCost.get(uid()) ?? null });
    } catch (e) {
      return c.json({ configured: true, provider: "ElevenLabs", error: (e as Error).message, lastCost: lastCost.get(uid()) ?? null });
    }
  });

  app.put("/api/ext/key", async (c) => {
    const { key } = (await c.req.json()) as { key?: string };
    const k = (key ?? "").trim();
    if (!k) return c.json({ error: "Schlüssel fehlt" }, 400);
    try {
      await credits(k);
    } catch (e) {
      // without the "User: read" permission the key still works for images, only the credits stay unknown
      if (!(e as { perm?: boolean }).perm) return c.json({ error: (e as Error).message }, 400);
    }
    saveSettings(uid(), { elevenlabsKey: k });
    return c.json({ ok: true });
  });

  app.delete("/api/ext/key", (c) => {
    saveSettings(uid(), { elevenlabsKey: "" });
    lastCost.delete(uid());
    return c.json({ ok: true });
  });

  /** {image, mask: base64 PNG of equal size (mask: transparent = may change), ratio, prompt?, resolution} → picture */
  app.post("/api/ext/inpaint", async (c) => {
    const me = uid();
    const key = getSettings(me).elevenlabsKey;
    if (!key) return c.json({ error: "Keine externe KI eingerichtet (Einstellungen → KI)" }, 412);
    const b = (await c.req.json()) as { image?: string; mask?: string; ratio?: string; prompt?: string; resolution?: string };
    if (!b.image || !b.mask || b.image.length > MAX_B64 || b.mask.length > MAX_B64) return c.json({ error: "Bild oder Maske fehlt/zu groß" }, 400);
    const ratio = RATIOS.includes(b.ratio ?? "") ? b.ratio : "auto";
    const resolution = ["1K", "2K"].includes(b.resolution ?? "") ? b.resolution : "1K";
    const wish = (b.prompt ?? "").trim().slice(0, 500);
    const prompt = wish
      ? `Edit only the transparent area of the mask: ${wish}. Match the lighting, perspective, colours, sharpness and grain of the photo. Leave everything else unchanged.`
      : "Remove the object in the transparent area of the mask and fill it with the background that would be behind it, matching the surroundings " +
        "seamlessly: same lighting, perspective, colours, depth of field, sharpness and grain. Do not add new objects. Leave everything else unchanged.";
    try {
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
      if (cost) lastCost.set(me, cost);
      return new Response(bytes, {
        headers: {
          "content-type": img.headers.get("content-type") ?? "image/png",
          "x-credits-used": cost == null ? "" : String(cost),
          "x-credits-left": after ? String(after.limit - after.used) : "",
        },
      });
    } catch (e) {
      const st = (e as { status?: number }).status;
      return c.json({ error: (e as Error).message }, st === 401 || st === 402 ? 400 : 502);
    }
  });
}
