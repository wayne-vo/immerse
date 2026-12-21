/**
 * Loads the pixels of a photo as linear RGB floats.
 *  RAW: the server develops it with LibRaw (dcraw_emu) and sends linear ProPhoto RGB, 16 bit, in a packed
 *  lossless format (IMZ1, see server develop.ts; a 16-bit PPM where the browser cannot inflate). It is converted to linear sRGB primaries here, unclipped: colours outside sRGB keep
 *  negative components, and the renderer maps them into the display gamut smoothly.
 *  Other images: decoded by the browser, sRGB → linear.
 */

export interface Source {
  id: string;
  kind: "raw" | "image";
  w: number;
  h: number;
  /** Linear RGB (sRGB primaries, may lie outside 0…1 for wide-gamut RAW data), 3 floats per pixel. */
  data: Float32Array;
  /** Smaller than the original (half-size RAW development or scaled down): a full-size load has more detail. */
  reduced?: boolean;
}

export type SourceSize = "half" | "full";

function parsePpm(buf: ArrayBuffer): { w: number; h: number; max: number; offset: number } {
  const bytes = new Uint8Array(buf, 0, Math.min(64, buf.byteLength));
  let pos = 0;
  const tokens: string[] = [];
  while (tokens.length < 4 && pos < bytes.length) {
    while (pos < bytes.length && /\s/.test(String.fromCharCode(bytes[pos]))) pos++;
    if (bytes[pos] === 35) {
      // comment
      while (pos < bytes.length && bytes[pos] !== 10) pos++;
      continue;
    }
    let t = "";
    while (pos < bytes.length && !/\s/.test(String.fromCharCode(bytes[pos]))) t += String.fromCharCode(bytes[pos++]);
    tokens.push(t);
  }
  if (tokens[0] !== "P6") throw new Error("Unbekanntes Format der RAW-Entwicklung");
  return { w: Number(tokens[1]), h: Number(tokens[2]), max: Number(tokens[3]), offset: pos + 1 };
}

/** Area-average downscale of interleaved RGB floats. */
export function downscale(src: Float32Array, w: number, h: number, maxEdge: number) {
  const s = Math.max(w, h) / maxEdge;
  if (s <= 1) return { data: src, w, h };
  const ow = Math.max(1, Math.round(w / s));
  const oh = Math.max(1, Math.round(h / s));
  const out = new Float32Array(ow * oh * 3);
  const sx = w / ow;
  const sy = h / oh;
  for (let y = 0; y < oh; y++) {
    const y0 = Math.floor(y * sy);
    const y1 = Math.max(y0 + 1, Math.floor((y + 1) * sy));
    for (let x = 0; x < ow; x++) {
      const x0 = Math.floor(x * sx);
      const x1 = Math.max(x0 + 1, Math.floor((x + 1) * sx));
      let r = 0;
      let g = 0;
      let b = 0;
      for (let yy = y0; yy < y1; yy++) {
        let i = (yy * w + x0) * 3;
        for (let xx = x0; xx < x1; xx++) {
          r += src[i];
          g += src[i + 1];
          b += src[i + 2];
          i += 3;
        }
      }
      const n = (y1 - y0) * (x1 - x0);
      const o = (y * ow + x) * 3;
      out[o] = r / n;
      out[o + 1] = g / n;
      out[o + 2] = b / n;
    }
  }
  return { data: out, w: ow, h: oh };
}

/** Linear ProPhoto RGB → linear sRGB: inverse of LibRaw's sRGB → ProPhoto output matrix (Bradford D65/D50). */
const PROPHOTO_TO_SRGB = [
  [2.034193, -0.72742, -0.306766],
  [-0.228811, 1.231729, -0.002922],
  [-0.008565, -0.153273, 1.161839],
];

const SRGB_TO_LINEAR = (() => {
  const t = new Float32Array(256);
  for (let i = 0; i < 256; i++) {
    const c = i / 255;
    t[i] = c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  }
  return t;
})();

const canInflate = typeof DecompressionStream !== "undefined";

async function inflate(part: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([part as BlobPart]).stream().pipeThrough(new DecompressionStream("deflate"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/**
 * IMZ1 (see the server's runDcrawPacked) → linear sRGB floats, unclipped: undo the left-neighbour
 * differences and convert from ProPhoto primaries in one pass.
 */
async function unpackImz(buf: ArrayBuffer): Promise<{ w: number; h: number; data: Float32Array }> {
  let bytes: Uint8Array | null = new Uint8Array(buf);
  const head = new TextDecoder().decode(bytes.subarray(0, Math.min(64, bytes.length)));
  const m = /^IMZ1\n(\d+) (\d+)\n(\d+)\n/.exec(head);
  if (!m) throw new Error("Unbekanntes Format der RAW-Entwicklung");
  const w = Number(m[1]);
  const h = Number(m[2]);
  const loLen = Number(m[3]);
  const start = m[0].length;
  const [lo, hi] = await Promise.all([inflate(bytes.subarray(start, start + loLen)), inflate(bytes.subarray(start + loLen))]);
  bytes = null;
  const n = w * h * 3;
  if (lo.length !== n || hi.length !== n) throw new Error("RAW-Übertragung unvollständig");
  const out = new Float32Array(n);
  const inv = 1 / 65535;
  const [m0, m1, m2] = PROPHOTO_TO_SRGB;
  const rw = w * 3;
  for (let y = 0, i = 0; y < h; y++) {
    let p0 = 0;
    let p1 = 0;
    let p2 = 0;
    for (const end = i + rw; i < end; i += 3) {
      p0 = (p0 + (lo[i] | (hi[i] << 8))) & 0xffff;
      p1 = (p1 + (lo[i + 1] | (hi[i + 1] << 8))) & 0xffff;
      p2 = (p2 + (lo[i + 2] | (hi[i + 2] << 8))) & 0xffff;
      const r = p0 * inv;
      const g = p1 * inv;
      const b = p2 * inv;
      out[i] = m0[0] * r + m0[1] * g + m0[2] * b;
      out[i + 1] = m1[0] * r + m1[1] * g + m1[2] * b;
      out[i + 2] = m2[0] * r + m2[1] * g + m2[2] * b;
    }
  }
  return { w, h, data: out };
}

export async function loadSource(id: string, size: SourceSize, maxEdge: number, signal?: AbortSignal, onProgress?: (p: number) => void): Promise<Source> {
  const res = await fetch(`/api/assets/${id}/source?size=${size}${canInflate ? "&enc=imz" : ""}`, { signal });
  if (!res.ok) {
    let msg = `Fehler ${res.status}`;
    try {
      msg = ((await res.json()) as { error?: string }).error ?? msg;
    } catch {
      /* ignore */
    }
    throw new Error(msg);
  }
  const kind = res.headers.get("x-immerse-kind") === "raw" ? "raw" : "image";
  const buf = await readWithProgress(res, onProgress);

  if (kind === "raw" && res.headers.get("content-type") === "application/octet-stream") {
    const { w, h, data } = await unpackImz(buf);
    const d = downscale(data, w, h, maxEdge);
    return { id, kind, ...d, reduced: size === "half" || d.w < w };
  }

  if (kind === "raw") {
    const { w, h, max, offset } = parsePpm(buf);
    const n = w * h * 3;
    const out = new Float32Array(n);
    const dv = new DataView(buf, offset);
    const inv = 1 / max;
    if (max > 255) for (let i = 0; i < n; i++) out[i] = dv.getUint16(i * 2, false) * inv;
    else for (let i = 0; i < n; i++) out[i] = SRGB_TO_LINEAR[dv.getUint8(i)];
    if (res.headers.get("x-immerse-gamut") === "prophoto") {
      const [m0, m1, m2] = PROPHOTO_TO_SRGB;
      for (let i = 0; i < n; i += 3) {
        const r = out[i];
        const g = out[i + 1];
        const b = out[i + 2];
        out[i] = m0[0] * r + m0[1] * g + m0[2] * b;
        out[i + 1] = m1[0] * r + m1[1] * g + m1[2] * b;
        out[i + 2] = m2[0] * r + m2[1] * g + m2[2] * b;
      }
    }
    const d = downscale(out, w, h, maxEdge);
    return { id, kind, ...d, reduced: size === "half" || d.w < w };
  }

  const bmp = await createImageBitmap(new Blob([buf]), { imageOrientation: "from-image" });
  const s = Math.min(1, maxEdge / Math.max(bmp.width, bmp.height));
  const w = Math.max(1, Math.round(bmp.width * s));
  const h = Math.max(1, Math.round(bmp.height * s));
  const cv = new OffscreenCanvas(w, h);
  const ctx = cv.getContext("2d")!;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(bmp, 0, 0, w, h);
  bmp.close();
  const px = ctx.getImageData(0, 0, w, h).data;
  const data = new Float32Array(w * h * 3);
  for (let i = 0, j = 0; i < px.length; i += 4, j += 3) {
    data[j] = SRGB_TO_LINEAR[px[i]];
    data[j + 1] = SRGB_TO_LINEAR[px[i + 1]];
    data[j + 2] = SRGB_TO_LINEAR[px[i + 2]];
  }
  return { id, kind, w, h, data, reduced: s < 1 };
}

async function readWithProgress(res: Response, onProgress?: (p: number) => void): Promise<ArrayBuffer> {
  const total = Number(res.headers.get("content-length") ?? 0);
  if (!onProgress || !total || !res.body) return res.arrayBuffer();
  const chunks: Uint8Array[] = [];
  const reader = res.body.getReader();
  let got = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    got += value.length;
    onProgress(Math.min(1, got / total));
  }
  const out = new Uint8Array(got);
  let o = 0;
  for (const c of chunks) {
    out.set(c, o);
    o += c.length;
  }
  return out.buffer;
}
