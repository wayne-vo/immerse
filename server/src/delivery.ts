import crypto from "node:crypto";
import net from "node:net";
import { promisify } from "node:util";
import zlib from "node:zlib";
import { getConnInfo } from "@hono/node-server/conninfo";
import type { Context, MiddlewareHandler } from "hono";

/** Small things every answer goes through: client address, compression, content security policy. */

const local = new net.BlockList();
for (const [ip, bits] of [["10.0.0.0", 8], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.168.0.0", 16], ["100.64.0.0", 10]] as const) local.addSubnet(ip, bits, "ipv4");
local.addAddress("::1", "ipv6");
local.addSubnet("fc00::", 7, "ipv6");
local.addSubnet("fe80::", 10, "ipv6");

/**
 * The client's address for login throttling. Proxies append the address they see to X-Forwarded-For, so only
 * the last entry can be trusted: everything before it comes from the client and could be made up to get around
 * the limit. The header counts only when the connection itself comes from a proxy in the local network.
 */
export function clientIp(c: Context): string {
  let peer = "";
  try {
    peer = (getConnInfo(c).remote.address ?? "").replace(/^::ffff:/i, "");
  } catch {
    /* no socket (tests) */
  }
  const kind = net.isIP(peer);
  if (kind && !local.check(peer, kind === 6 ? "ipv6" : "ipv4")) return peer;
  const forwarded = c.req.header("x-forwarded-for")?.split(",").at(-1)?.trim();
  return forwarded || c.req.header("x-real-ip")?.trim() || peer || "unknown";
}

const brotli = promisify(zlib.brotliCompress) as (b: Buffer, o: zlib.BrotliOptions) => Promise<Buffer>;
const gzip = promisify(zlib.gzip) as (b: Buffer, o: zlib.ZlibOptions) => Promise<Buffer>;
const MIN_BYTES = 1024;

/**
 * Compresses JSON answers (lists shrink to about a tenth). Only complete JSON made by this server: passed-on files
 * carry a length, a range or a file name and stay as they are, event streams are never held back.
 */
export const compressJson: MiddlewareHandler = async (c, next) => {
  await next();
  const res = c.res;
  const h = res.headers;
  if (c.req.method === "HEAD" || !res.body || res.status === 204 || res.status === 206 || res.status === 304) return;
  if (!/^application\/json\b/i.test(h.get("content-type") ?? "")) return;
  if (h.has("content-encoding") || h.has("content-length") || h.has("content-range") || h.has("content-disposition")) return;
  const accept = c.req.header("accept-encoding") ?? "";
  const enc = /\bbr\b/.test(accept) ? "br" : /\bgzip\b/.test(accept) ? "gzip" : null;
  if (!enc) return;
  const headers = new Headers(h);
  const body = Buffer.from(await res.arrayBuffer());
  let out: Buffer = body;
  if (body.length >= MIN_BYTES) {
    out = enc === "br" ? await brotli(body, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 4, [zlib.constants.BROTLI_PARAM_SIZE_HINT]: body.length } }) : await gzip(body, { level: 5 });
    headers.set("content-encoding", enc);
    headers.append("vary", "accept-encoding");
  }
  c.res = undefined;
  c.res = new Response(new Uint8Array(out), { status: res.status, headers });
};

/**
 * Policy for the app page: scripts only from our own files (plus the inline snippet in index.html, by its hash),
 * so markup smuggled into a page cannot run code. Pictures, styles and frames stay open on purpose – previews
 * rendered in `srcdoc` frames inherit this policy.
 */
export function pagePolicy(indexHtml: string) {
  const inline = [...indexHtml.matchAll(/<script(?![^>]*\ssrc=)[^>]*>([\s\S]*?)<\/script>/g)].map((m) => `'sha256-${crypto.createHash("sha256").update(m[1]).digest("base64")}'`);
  return (extraScripts: string[] = []) =>
    [
      ["script-src", "'self'", "'wasm-unsafe-eval'", ...inline, ...extraScripts].join(" "),
      "worker-src 'self' blob:",
      "object-src 'none'",
      "base-uri 'self'",
      "form-action 'self'",
      "frame-ancestors 'self'",
    ].join("; ");
}
