/**
 * The rendering engine (WebGL2). The same code renders the on-screen preview and the final JPEG,
 * so what you see is what gets exported.
 *
 *  pass 0  luminance pyramid of the source (1/2 … 1/32): linear and log2 luminance – local averages
 *          for texture, clarity, dehaze and the base layer of highlights/shadows
 *  pass 1  colour and tone in source space: white balance and exposure (scene-linear, unclipped),
 *          highlights/shadows/contrast/texture/clarity in stops, filmic roll-off to the display
 *          (whites = its white point), base curve, dehaze, blacks, tone curve, HSL,
 *          vibrance/saturation → display-referred sRGB in a float texture (with mipmaps)
 *          (lens vignetting is corrected first, on the linear data)
 *  pass 2  geometry (crop/rotate/straighten via one affine matrix, then lens distortion and colour
 *          fringes), noise reduction, sharpening, vignette, grain
 *
 * Every radius is relative to the image size, so the preview (smaller proxy) and the full-size export
 * look the same.
 */
import { curveLut, sampleCurve } from "./curve";
import { outputSize, outputToSource, type Affine } from "./geo";
import { lensParams, makeMapper, type LensParams, type LensProfile } from "./lens";
import { activeMasks } from "./mask";
import { HSL_BANDS, MAX_MASKS, type Full } from "./recipe";
import type { Source } from "./source";

/** RAW look: baseline exposure (stops) and the base tone curve, scene stops relative to middle grey →
 *  display value (sRGB-encoded). Fitted to the tone response of camera JPEGs (measured on real RAW +
 *  JPEG pairs), with a softer shoulder that keeps ~1.5 stops above the camera's clipping point. */
const RAW_BASELINE_EV = 1.5;
const BASE_MIN = -10;
const BASE_MAX = 5;
const RAW_BASE: [number, number][] = [
  [-10, 0],
  [-7, 0.004],
  [-6, 0.012],
  [-5, 0.03],
  [-4, 0.062],
  [-3, 0.125],
  [-2, 0.225],
  [-1, 0.39],
  [0, 0.575],
  [1, 0.76],
  [2, 0.885],
  [3, 0.955],
  [3.8, 0.99],
  [4.5, 1],
  [5, 1],
];
/** Share of a per-channel curve in the RAW look (a little extra colour in the midtones, like film). */
const RAW_PER_CHANNEL = 0.25;
/** Colour noise reduction every RAW gets (combined with the slider), like a camera does. */
const RAW_COLOR_NR = 0.25;

function baseLut(n = 256): Float32Array {
  const pts = RAW_BASE.map(([x, y]) => [(x - BASE_MIN) / (BASE_MAX - BASE_MIN), y] as [number, number]);
  const v = sampleCurve(pts, n);
  const out = new Float32Array(n * 4);
  for (let i = 0; i < n; i++) out[i * 4] = v[i];
  return out;
}

const VS = `#version 300 es
in vec2 p;
out vec2 uv;
void main() { uv = p * 0.5 + 0.5; gl_Position = vec4(p, 0.0, 1.0); }`;

/** Downsample: 4 bilinear taps = 4×4 box. Level 0 converts RGB → (linear luminance, log2 luminance);
 *  the log channel averages to a geometric mean, the base layer for the local tone adjustments. */
const FS_DOWN = `#version 300 es
precision highp float;
in vec2 uv;
uniform sampler2D tex;
uniform vec2 texel;
uniform bool first;
out vec4 o;
vec2 l(vec2 q) {
  vec3 c = texture(tex, q).rgb;
  if (!first) return c.rg;
  float y = max(dot(c, vec3(0.2126, 0.7152, 0.0722)), 0.0);
  return vec2(y, log2(max(y, 1.0e-5)));
}
void main() {
  vec2 d = texel * 0.5;
  vec2 v = (l(uv + vec2(-d.x, -d.y)) + l(uv + vec2(d.x, -d.y)) + l(uv + vec2(-d.x, d.y)) + l(uv + vec2(d.x, d.y))) * 0.25;
  o = vec4(v, 0.0, 1.0);
}`;

/**
 * Tone and colour: exposure, highlights, shadows, contrast, texture and clarity work
 * on scene-referred linear data (values above 1 still hold detail) in stops (log2 luminance). Highlights
 * and shadows move an edge-aware local base layer, so local contrast survives; only then a filmic
 * roll-off maps the scene to the display (whites set its white point), keeping the hue.
 */
const FS_COLOR = `#version 300 es
precision highp float;
in vec2 uv;
uniform sampler2D src;
uniform sampler2D blurT;   // ~1/4  (texture, base layer)
uniform sampler2D blurC;   // ~1/16 (clarity, base layer)
uniform sampler2D blurD;   // ~1/32 (dehaze)
uniform sampler2D lut;
uniform sampler2D baseLut; // RAW base tone curve: stops around middle grey → display value
uniform bool rawLook;
uniform bool neutral;      // "before": no adjustments
uniform vec3 wbMul;
uniform float uBaseGain;
uniform float gExp, gCon, gHigh, gShad, gWhite, gBlack, gTex, gClar, gDehaze, gVib, gSat;
// masks: one 8-bit layer each (source space) and their local adjustments, added inside the mask
uniform mediump sampler2DArray masks;
uniform int maskN;
uniform vec4 mA[${MAX_MASKS}], mB[${MAX_MASKS}], mC[${MAX_MASKS}];
uniform float hueC[8], hueW[8], hHue[8], hSat[8], hLum[8];
uniform bool vigOn;        // lens vignetting correction
uniform vec3 vigK;
uniform float vigAmt, vigMan;
uniform vec2 srcPx;
out vec4 o;

const vec3 LW = vec3(0.2126, 0.7152, 0.0722);
const float RAW_PC = ${RAW_PER_CHANNEL.toFixed(2)};
const float MG = -2.4739;  // log2(0.18), middle grey
float luma(vec3 c) { return dot(c, LW); }

float enc(float x) { x = max(x, 0.0); return x <= 0.0031308 ? 12.92 * x : 1.055 * pow(x, 1.0 / 2.4) - 0.055; }
vec3 enc3(vec3 c) { return vec3(enc(c.r), enc(c.g), enc(c.b)); }

// smooth max(t, 0)
float smax0(float t) { return 0.5 * (t + sqrt(t * t + 0.04)); }
float dec(float x) { return x <= 0.04045 ? x / 12.92 : pow((x + 0.055) / 1.055, 2.4); }

// Scene-linear luminance → display-linear. RAW: the base tone curve (log domain); 8-bit images: identity
// up to 1 (an untouched JPEG stays exactly as it is), soft shoulder above for exposure pushes.
float toneMap(float x) {
  if (rawLook) {
    float r = (log2(max(x, 1.0e-8)) - MG - ${BASE_MIN.toFixed(1)}) / ${(BASE_MAX - BASE_MIN).toFixed(1)};
    if (r >= 1.0) return 1.0;
    return dec(texture(baseLut, vec2(clamp(r, 0.0, 1.0) * 1023.0 / 1024.0 + 0.5 / 1024.0, 0.5)).r);
  }
  const float k = 0.75, W = 2.0;
  if (x <= k) return x;
  float t = (x - k) / (1.0 - k), w = (W - k) / (1.0 - k);
  return min(k + (1.0 - k) * t * (1.0 + t / (w * w)) / (1.0 + t), 1.0);
}

vec3 rgb2hsv(vec3 c) {
  vec4 K = vec4(0.0, -1.0 / 3.0, 2.0 / 3.0, -1.0);
  vec4 p = mix(vec4(c.bg, K.wz), vec4(c.gb, K.xy), step(c.b, c.g));
  vec4 q = mix(vec4(p.xyw, c.r), vec4(c.r, p.yzx), step(p.x, c.r));
  float d = q.x - min(q.w, q.y);
  float e = 1.0e-10;
  return vec3(abs(q.z + (q.w - q.y) / (6.0 * d + e)), d / (q.x + e), q.x);
}
vec3 hsv2rgb(vec3 c) {
  vec4 K = vec4(1.0, 2.0 / 3.0, 1.0 / 3.0, 3.0);
  vec3 p = abs(fract(c.xxx + K.xyz) * 6.0 - K.www);
  return c.z * mix(K.xxx, clamp(p - K.xxx, 0.0, 1.0), c.y);
}

vec3 curveLookup(vec3 p) {
  float n = 1024.0;
  vec3 q = clamp(p, 0.0, 1.0) * ((n - 1.0) / n) + 0.5 / n;
  return vec3(texture(lut, vec2(q.r, 0.5)).r, texture(lut, vec2(q.g, 0.5)).g, texture(lut, vec2(q.b, 0.5)).b);
}

// white balance shift of a mask (same formula as the global sliders)
vec3 wbShift(float t, float n) {
  vec3 m = vec3(exp2(t * 0.55), exp2(-n * 0.35), exp2(-t * 0.75));
  return m / dot(m, LW);
}

void main() {
  vec3 c = texture(src, uv).rgb * uBaseGain;   // wide-gamut RAW data may be negative
  // local adjustments of all masks at this pixel
  vec4 LA = vec4(0.0), LB = vec4(0.0), LC = vec4(0.0);
  if (!neutral) {
    for (int i = 0; i < ${MAX_MASKS}; i++) {
      if (i >= maskN) break;
      float m = texture(masks, vec3(uv, float(i))).r;
      LA += m * mA[i];
      LB += m * mB[i];
      LC += m * mC[i];
    }
  }
  float uExp = gExp + LA.x, uCon = gCon + LA.y, uHigh = gHigh + LA.z, uShad = gShad + LA.w;
  float uWhite = gWhite + LB.x, uBlack = gBlack + LB.y, uTex = gTex + LB.z, uClar = gClar + LB.w;
  float uDehaze = gDehaze + LC.x, uSat = gSat + LC.y, uVib = gVib;
  float gain = neutral ? 1.0 : exp2(uExp);
  vec3 wb = neutral ? vec3(1.0) : wbMul * ((LC.z != 0.0 || LC.w != 0.0) ? wbShift(LC.z, LC.w) : vec3(1.0));
  // lens vignetting: brighten towards the corners (r = 1 at the corner); smooth, so it also applies
  // to the local averages below
  if (vigOn) {
    vec2 q = (uv - 0.5) * srcPx;
    float r2 = dot(q, q) / (0.25 * dot(srcPx, srcPx));
    float v = 1.0 + r2 * (vigK.x + r2 * (vigK.y + r2 * vigK.z));
    gain *= pow(1.0 / max(v, 0.05), vigAmt) * exp2(vigMan * r2);
  }
  c *= wb * gain;

  // local averages with the same white balance/exposure: .r linear luminance, .g log2 luminance
  float lin = luma(wb) * gain * uBaseGain;
  float lg = log2(max(lin, 1.0e-6));
  float eT = texture(blurT, uv).g + lg;
  float eC = texture(blurC, uv).g + lg;
  float ld = texture(blurD, uv).r * lin;

  float Y = max(luma(c), 1.0e-6);
  float e = log2(Y);
  float e2 = e;
  if (!neutral) {
    // edge-aware base layer: across strong edges it falls back to the pixel itself (no halos)
    float gT = exp(-0.5 * (eT - e) * (eT - e));
    float gC = exp(-0.5 * (eC - e) * (eC - e) / 1.44);
    float b = mix(e, eT, gT) * 0.35 + mix(e, eC, gC) * 0.65;
    // highlights: compress (−) or stretch (+) the tones above middle grey, shadows: lift (+) or
    // deepen (−) the tones below it – measured on the base layer, the detail on top is kept
    // (upper and lower half of the display range). Shadows taper off towards black, so blacks stay black.
    float th = b - MG;
    float d = uHigh * (uHigh < 0.0 ? 0.5 : 0.32) * smax0(th);
    float ts = (MG - 0.5) - b;
    float tx = max(ts - 2.0, 0.0) / 3.0;
    d += uShad * (uShad > 0.0 ? 0.55 : 0.35) * smax0(ts) / (1.0 + tx * tx);
    e2 += d;
    // contrast in stops around middle grey; the ends (deep shadows, brightest highlights) stay put
    float dm = e2 - MG;
    e2 += uCon * (uCon > 0.0 ? 0.45 : 0.35) * dm * exp(-dm * dm / 16.0);
    // texture (fine) and clarity (coarse) local contrast, strongest in the midtones
    float mid = exp(-0.5 * pow((e2 - MG) / 2.2, 2.0));
    e2 += clamp(e - eT, -1.0, 1.0) * uTex * 0.9 * mid;
    e2 += clamp(e - eC, -1.5, 1.5) * uClar * 0.75 * mid;
    // whites: push the upper tones towards white (+) or pull them back (−), the dark end stays
    e2 += uWhite * 1.1 * smoothstep(MG - 0.5, MG + 3.5, e2);
  }
  c *= exp2(e2 - e);

  // tone map on luminance (keeps the hue), then compress the chroma smoothly into the display gamut:
  // q = how far towards the gamut edge a colour is (1 = on it); from 0.8 on it is rolled off, so
  // saturated gradients keep their shading instead of clipping flat
  float Yc = max(luma(c), 1.0e-6);
  float Yt = toneMap(Yc);
  vec3 pc = rawLook ? vec3(toneMap(c.r), toneMap(c.g), toneMap(c.b)) : vec3(0.0);
  c *= Yt / Yc;
  float mx = max(c.r, max(c.g, c.b));
  float mn = min(c.r, min(c.g, c.b));
  float q = max(mx > Yt ? (mx - Yt) / max(1.0 - Yt, 1.0e-5) : 0.0, mn < Yt ? (Yt - mn) / max(Yt, 1.0e-6) : 0.0);
  const float QK = 0.8;
  // tanh is clamped: some GPUs compute it as (e^2x − 1) / (e^2x + 1), which overflows to NaN (black pixels)
  if (q > QK) c = Yt + (c - Yt) * (QK + (1.0 - QK) * tanh(min((q - QK) / (1.0 - QK), 9.0))) / q;
  if (rawLook) c = mix(c, pc, RAW_PC);
  vec3 p = enc3(clamp(c, 0.0, 1.0));
  float pd = enc(toneMap(ld));
  // RAW look: a little more colour in the midtones, less in the deep shadows (sensor colour noise)
  if (rawLook) {
    float lpd = luma(p);
    p = mix(vec3(lpd), p, mix(0.7, 1.15, smoothstep(0.04, 0.25, lpd)));
  }

  if (neutral) {
    o = vec4(clamp(p, 0.0, 1.0), 1.0);
    return;
  }
  if (uClar != 0.0) p = mix(vec3(luma(p)), p, 1.0 + uClar * 0.12);

  // dehaze: remove a veil proportional to the large-scale brightness
  if (uDehaze > 0.0) {
    float h = uDehaze * 0.32 * pd;
    p = (p - h) / max(1.0 - h, 0.2);
    float lp = luma(p);
    p = mix(vec3(lp), p, 1.0 + uDehaze * 0.25);
  } else if (uDehaze < 0.0) {
    p = mix(p, vec3(pd * 0.6 + 0.35), -uDehaze * 0.45);
  }

  // blacks: move the black point (− crushes, + lifts)
  float bl = -uBlack * (uBlack < 0.0 ? 0.07 : 0.1);
  p = max((p - bl) / (1.0 - bl), 0.0);

  // tone curve
  p = curveLookup(p);

  // HSL per colour band
  vec3 hsv = rgb2hsv(clamp(p, 0.0, 1.0));
  float hdeg = hsv.x * 360.0;
  float dh = 0.0, ds = 0.0, dl = 0.0;
  for (int i = 0; i < 8; i++) {
    float d = abs(hdeg - hueC[i]);
    d = min(d, 360.0 - d);
    float w = clamp(1.0 - d / hueW[i], 0.0, 1.0);
    w = w * w * (3.0 - 2.0 * w);
    dh += w * hHue[i];
    ds += w * hSat[i];
    dl += w * hLum[i];
  }
  if (dh != 0.0 || ds != 0.0 || dl != 0.0) {
    hsv.x = fract(hsv.x + dh * 30.0 / 360.0 + 1.0);
    hsv.y = clamp(hsv.y * (1.0 + ds), 0.0, 1.0);
    hsv.z = clamp(hsv.z * (1.0 + dl * 0.45 * smoothstep(0.0, 0.35, hsv.y)), 0.0, 1.0);
    p = hsv2rgb(hsv);
  }

  // vibrance (protects saturated colours and skin) and saturation
  float lp = luma(p);
  float sat = max(p.r, max(p.g, p.b)) - min(p.r, min(p.g, p.b));
  float skin = 1.0 - smoothstep(0.0, 40.0, abs(hdeg - 25.0)) * 1.0;
  float vib = uVib * (uVib > 0.0 ? (1.0 - clamp(sat, 0.0, 1.0)) * (1.0 - skin * 0.5) * 1.4 : 1.0);
  p = mix(vec3(lp), p, 1.0 + vib);
  p = mix(vec3(luma(p)), p, 1.0 + uSat);

  o = vec4(clamp(p, 0.0, 1.0), 1.0);
}`;

const FS_OUT = `#version 300 es
precision highp float;
in vec2 uv;
uniform sampler2D img;
uniform vec2 srcTexel;     // 1 / source size
uniform mat3 geo;          // output uv → source uv
uniform vec2 outSize;      // output size in pixels (of this render)
uniform float gSharp, sharpPx, sharpThr;
uniform float gNrLum, nrCol, nrPx;
uniform mediump sampler2DArray masks;
uniform int maskN;
uniform vec4 mD[${MAX_MASKS}];   // per mask: sharpening amount, noise reduction, sharpening radius (px), threshold
uniform int showMask;            // preview: tint this mask layer (−1 = none)   // noise reduction: luminance / colour amount 0..1, step in source px
uniform float vigAmt, vigMid, grainAmt, grainScale;
uniform vec3 bg;
uniform bool distOn, caOn;   // lens distortion, colour fringes
uniform float dP[5];
uniform float lensZoom;
uniform vec3 caR, caB;
out vec4 o;

float hash(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }

// colour fringes: red and blue are read at a slightly different radius than green
float fR = 1.0, fB = 1.0;
vec3 tap(vec2 q) {
  vec3 g = texture(img, q).rgb;
  if (!caOn) return g;
  return vec3(texture(img, 0.5 + (q - 0.5) * fR).r, g.g, texture(img, 0.5 + (q - 0.5) * fB).b);
}
vec3 tap0(vec2 q) {
  vec3 g = textureLod(img, q, 0.0).rgb;
  if (!caOn) return g;
  return vec3(textureLod(img, 0.5 + (q - 0.5) * fR, 0.0).r, g.g, textureLod(img, 0.5 + (q - 0.5) * fB, 0.0).b);
}

void main() {
  vec2 ov = vec2(uv.x, 1.0 - uv.y);   // output, y down
  vec2 s = (geo * vec3(ov, 1.0)).xy;   // source uv, y down
  if (s.x < 0.0 || s.y < 0.0 || s.x > 1.0 || s.y > 1.0) { o = vec4(bg, 1.0); return; }
  vec2 t = vec2(s.x, s.y);
  // lens: s is a position in the corrected image, t the one in the original
  vec2 sp = 1.0 / srcTexel;
  float hd = 0.5 * length(sp);
  if (distOn) {
    vec2 q = (s - 0.5) * sp * lensZoom;
    float r = length(q) / hd;
    float f = dP[0] + r * (dP[1] + r * (dP[2] + r * (dP[3] + r * dP[4])));
    t = 0.5 + q * f / sp;
    if (t.x < 0.0 || t.y < 0.0 || t.x > 1.0 || t.y > 1.0) { o = vec4(bg, 1.0); return; }
  }
  if (caOn) {
    float r = length((t - 0.5) * sp) / hd;
    fR = caR.x + r * (caR.y + r * caR.z);
    fB = caB.x + r * (caB.y + r * caB.z);
  }
  vec3 c = tap(t);
  float sharpAmt = gSharp, nrLum = gNrLum;
  for (int i = 0; i < ${MAX_MASKS}; i++) {
    if (i >= maskN) break;
    vec4 d = mD[i];
    if (d.x == 0.0 && d.y == 0.0) continue;
    float m = texture(masks, vec3(t, float(i))).r;
    sharpAmt += m * min(d.x, 0.0); // negative = less of the global sharpening; positive runs below with its own radius
    nrLum += m * d.y;
  }
  sharpAmt = max(sharpAmt, 0.0);
  nrLum = clamp(nrLum, 0.0, 1.0);

  // Noise reduction: edge-preserving (bilateral) average over a 5x5 grid. Luminance uses a tight
  // brightness tolerance, colour averages only the chroma over a wider grid, stopped at luminance edges.
  if (nrLum > 0.0 || nrCol > 0.0) {
    const vec3 W = vec3(0.2126, 0.7152, 0.0722);
    vec3 c0 = tap0(t);
    float l0 = dot(c0, W);
    float sl = 0.006 + nrLum * 0.07;           // brightness tolerance
    float lsum = 0.0, lw = 0.0;
    vec3 csum = vec3(0.0); float cw = 0.0;
    for (int y = -2; y <= 2; y++) {
      for (int x = -2; x <= 2; x++) {
        vec2 o = vec2(float(x), float(y));
        float sp = exp(-dot(o, o) / 4.5);
        if (nrLum > 0.0) {
          vec3 q = tap0(t + o * srcTexel * nrPx);
          float d = dot(q, W) - l0;
          float w = sp * exp(-d * d / (2.0 * sl * sl));
          lsum += dot(q, W) * w; lw += w;
        }
        if (nrCol > 0.0) {
          vec3 q = tap0(t + o * srcTexel * nrPx * 2.5);
          float d = dot(q, W) - l0;
          float w = sp * exp(-d * d / 0.02);
          csum += (q - dot(q, W)) * w; cw += w;
        }
      }
    }
    float l = nrLum > 0.0 ? mix(l0, lsum / lw, min(1.0, nrLum * 1.5)) : l0;
    vec3 ch = c0 - l0;
    if (nrCol > 0.0) ch = mix(ch, csum / cw, nrCol);
    c = vec3(l) + ch;
  }

  if (sharpAmt > 0.0 && sharpPx > 0.25) {
    vec2 r = srcTexel * sharpPx;
    vec3 c0 = tap0(t);
    vec3 b = (tap0(t + vec2(r.x, 0.0)) + tap0(t - vec2(r.x, 0.0))
            + tap0(t + vec2(0.0, r.y)) + tap0(t - vec2(0.0, r.y))) * 0.25;
    vec3 d = c0 - b;
    // with noise reduction, keep the sharpening from bringing the noise back
    float thr = sharpThr + nrLum * 0.03;
    float m = smoothstep(thr, thr * 2.0 + 0.002, abs(dot(d, vec3(0.333))));
    c += d * sharpAmt * 1.6 * m;
  }
  // masked sharpening with its own amount, radius and detail
  for (int i = 0; i < ${MAX_MASKS}; i++) {
    if (i >= maskN) break;
    vec4 md = mD[i];
    if (md.x <= 0.0 || md.z <= 0.25) continue;
    float mk = texture(masks, vec3(t, float(i))).r;
    if (mk <= 0.0) continue;
    vec2 r = srcTexel * md.z;
    vec3 c0 = tap0(t);
    vec3 b = (tap0(t + vec2(r.x, 0.0)) + tap0(t - vec2(r.x, 0.0))
            + tap0(t + vec2(0.0, r.y)) + tap0(t - vec2(0.0, r.y))) * 0.25;
    vec3 d = c0 - b;
    float thr = md.w + nrLum * 0.03;
    float e = smoothstep(thr, thr * 2.0 + 0.002, abs(dot(d, vec3(0.333))));
    c += d * md.x * 1.6 * e * mk;
  }

  if (vigAmt != 0.0) {
    vec2 q = (ov - 0.5) * 2.0;
    float a = outSize.x / outSize.y;
    q.x *= a > 1.0 ? 1.0 : a;
    q.y *= a > 1.0 ? 1.0 / a : 1.0;
    float d = length(q) / 1.4142;
    float v = smoothstep(vigMid * 0.9, 1.0, d);
    c = vigAmt < 0.0 ? c * (1.0 + vigAmt * v * 1.2) : mix(c, vec3(1.0), vigAmt * v);
  }

  if (grainAmt > 0.0) {
    vec2 gp = floor(ov * outSize / grainScale);
    float n = hash(gp) + hash(gp + 17.0) - 1.0;
    float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
    c += n * grainAmt * 0.12 * (1.0 - abs(l - 0.5));
  }
  if (showMask >= 0) {
    float m = texture(masks, vec3(t, float(showMask))).r;
    c = mix(clamp(c, 0.0, 1.0), vec3(0.95, 0.18, 0.12), m * 0.55);
  }
  o = vec4(clamp(c, 0.0, 1.0), 1.0);
}`;

type GL = WebGL2RenderingContext;

function compile(gl: GL, vs: string, fs: string) {
  const mk = (type: number, src: string) => {
    const s = gl.createShader(type)!;
    gl.shaderSource(s, src);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s) ?? "Shader-Fehler");
    return s;
  };
  const p = gl.createProgram()!;
  gl.attachShader(p, mk(gl.VERTEX_SHADER, vs));
  gl.attachShader(p, mk(gl.FRAGMENT_SHADER, fs));
  gl.bindAttribLocation(p, 0, "p");
  gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p) ?? "Link-Fehler");
  const locs = new Map<string, WebGLUniformLocation | null>();
  return {
    p,
    u: (name: string) => {
      if (!locs.has(name)) locs.set(name, gl.getUniformLocation(p, name));
      return locs.get(name)!;
    },
  };
}

type Prog = ReturnType<typeof compile>;

interface Target {
  tex: WebGLTexture;
  fb: WebGLFramebuffer;
  w: number;
  h: number;
}

export interface RenderOptions {
  /** Show the unedited image (keeps geometry). */
  before?: boolean;
  /** Whole frame without crop (crop tool). */
  frame?: boolean;
  /** Pixel size of the drawing buffer. */
  width: number;
  height: number;
  /** Size of the full-resolution image (long edge), for resolution-independent radii. */
  fullLong: number;
  background?: [number, number, number];
  /** preview: tint the n-th active mask */
  showMask?: number;
}

export class Renderer {
  readonly gl: GL;
  private quad: WebGLBuffer;
  private pDown: Prog;
  private pColor: Prog;
  private pOut: Prog;
  private srcTex: WebGLTexture | null = null;
  private lutTex: WebGLTexture;
  private baseTex: WebGLTexture;
  private pyramid: Target[] = [];
  private color: Target | null = null;
  private src: Source | null = null;
  private lutKey = "";
  private colorKey = "";
  private lens: LensProfile | null = null;
  private maskTex: WebGLTexture;
  private maskDim = { w: 1, h: 1, n: 1 };
  private maskN = 0;
  private maskKey = "";
  readonly maxTexture: number;

  constructor(readonly canvas: HTMLCanvasElement | OffscreenCanvas) {
    const gl = canvas.getContext("webgl2", { antialias: false, premultipliedAlpha: false, preserveDrawingBuffer: true }) as GL | null;
    if (!gl) throw new Error("WebGL2 wird von diesem Browser nicht unterstützt.");
    if (!gl.getExtension("EXT_color_buffer_float")) throw new Error("Der Browser kann nicht in Float-Texturen rendern (EXT_color_buffer_float).");
    gl.getExtension("OES_texture_float_linear");
    this.gl = gl;
    this.maxTexture = gl.getParameter(gl.MAX_TEXTURE_SIZE) as number;
    this.quad = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.quad);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    this.pDown = compile(gl, VS, FS_DOWN);
    this.pColor = compile(gl, VS, FS_COLOR);
    this.pOut = compile(gl, VS, FS_OUT);
    this.lutTex = this.makeTex(1024, 1, gl.RGBA16F, gl.RGBA, gl.FLOAT, null, gl.LINEAR);
    this.baseTex = this.makeTex(1024, 1, gl.RGBA16F, gl.RGBA, gl.FLOAT, baseLut(1024), gl.LINEAR);
    this.maskTex = this.makeMaskTex(1, 1, 1);
  }

  private makeMaskTex(w: number, h: number, n: number) {
    const gl = this.gl;
    const t = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, t);
    gl.texStorage3D(gl.TEXTURE_2D_ARRAY, 1, gl.R8, w, h, n);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    this.maskDim = { w, h, n };
    return t;
  }

  /**
   * Mask layers (see engine/mask.ts), in the order of activeMasks(recipe). Only layers whose
   * content changed (by key) are uploaded again.
   */
  setMasks(mw: number, mh: number, layers: { key: string; data: () => Uint8Array }[]) {
    const gl = this.gl;
    const n = layers.length;
    const all = `${mw}x${mh}|` + layers.map((l) => l.key).join("|");
    if (all === this.maskKey) return;
    const old = this.maskKey.split("|");
    const fresh = mw !== this.maskDim.w || mh !== this.maskDim.h || Math.max(1, n) > this.maskDim.n;
    if (fresh) {
      gl.deleteTexture(this.maskTex);
      // a little room to grow, so adding a mask does not reallocate every time
      this.maskTex = this.makeMaskTex(mw, mh, Math.min(MAX_MASKS, Math.max(1, n + (n ? 2 : 0))));
    }
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.maskTex);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    layers.forEach((l, i) => {
      if (!fresh && old[0] === `${mw}x${mh}` && old[i + 1] === l.key) return;
      gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, 0, 0, 0, i, mw, mh, 1, gl.RED, gl.UNSIGNED_BYTE, l.data());
    });
    this.maskN = n;
    this.maskKey = all;
    this.colorKey = "";
  }

  private makeTex(w: number, h: number, internal: number, format: number, type: number, data: ArrayBufferView | null, filter: number) {
    const gl = this.gl;
    const t = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texImage2D(gl.TEXTURE_2D, 0, internal, w, h, 0, format, type, data);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter === gl.LINEAR_MIPMAP_LINEAR ? gl.LINEAR : filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return t;
  }

  private makeTarget(w: number, h: number, mip = false): Target {
    const gl = this.gl;
    const tex = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    if (mip) {
      const levels = Math.floor(Math.log2(Math.max(w, h))) + 1;
      gl.texStorage2D(gl.TEXTURE_2D, levels, gl.RGBA16F, w, h);
    } else gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, w, h, 0, gl.RGBA, gl.HALF_FLOAT, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, mip ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    const fb = gl.createFramebuffer()!;
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) throw new Error("Framebuffer unvollständig");
    return { tex, fb, w, h };
  }

  private freeTarget(t: Target | null) {
    if (!t) return;
    this.gl.deleteTexture(t.tex);
    this.gl.deleteFramebuffer(t.fb);
  }

  get source() {
    return this.src;
  }

  /** Lensfun profile of the current photo (used when the recipe turns the profile on). */
  setLens(p: LensProfile | null) {
    if (JSON.stringify(p) === JSON.stringify(this.lens)) return;
    this.lens = p;
    this.colorKey = "";
  }

  lensParams(r: Full, before = false): LensParams | null {
    return this.src ? lensParams(r.lens, this.lens, this.src.w, this.src.h, before) : null;
  }

  /** Uploads source pixels (linear RGB floats, spots already applied) and builds the pyramid. */
  setSource(src: Source, data: Float32Array = src.data) {
    const gl = this.gl;
    if (src.w > this.maxTexture || src.h > this.maxTexture) throw new Error(`Bild zu groß für die Grafikkarte (max. ${this.maxTexture} px).`);
    if (this.srcTex && this.src && this.src.w === src.w && this.src.h === src.h) {
      gl.bindTexture(gl.TEXTURE_2D, this.srcTex);
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, src.w, src.h, gl.RGB, gl.FLOAT, data);
    } else {
      if (this.srcTex) gl.deleteTexture(this.srcTex);
      this.srcTex = this.makeTex(src.w, src.h, gl.RGB16F, gl.RGB, gl.FLOAT, data, gl.LINEAR);
      for (const t of this.pyramid) this.freeTarget(t);
      this.freeTarget(this.color);
      this.pyramid = [];
      let w = src.w;
      let h = src.h;
      for (let i = 0; i < 5; i++) {
        w = Math.max(1, Math.ceil(w / 2));
        h = Math.max(1, Math.ceil(h / 2));
        this.pyramid.push(this.makeTarget(w, h));
      }
      this.color = this.makeTarget(src.w, src.h, true);
    }
    this.src = src;
    this.colorKey = "";
    this.buildPyramid();
  }

  private draw() {
    const gl = this.gl;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.quad);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }

  private buildPyramid() {
    const gl = this.gl;
    const P = this.pDown;
    gl.useProgram(P.p);
    let prev = this.srcTex!;
    let pw = this.src!.w;
    let ph = this.src!.h;
    this.pyramid.forEach((t, i) => {
      gl.bindFramebuffer(gl.FRAMEBUFFER, t.fb);
      gl.viewport(0, 0, t.w, t.h);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, prev);
      gl.uniform1i(P.u("tex"), 0);
      gl.uniform2f(P.u("texel"), 1 / pw, 1 / ph);
      gl.uniform1i(P.u("first"), i === 0 ? 1 : 0);
      this.draw();
      prev = t.tex;
      pw = t.w;
      ph = t.h;
    });
  }

  private colorPass(r: Full, before: boolean) {
    const gl = this.gl;
    const lp = this.lensParams(r, before);
    const ms = activeMasks(r);
    const key = JSON.stringify([before, r.wb, r.basic, r.curve, r.hsl, this.src?.kind, lp?.vig, this.maskKey, ms.map((m) => m.adj)]);
    if (key === this.colorKey) return;
    this.colorKey = key;

    const lk = JSON.stringify(r.curve);
    if (lk !== this.lutKey) {
      this.lutKey = lk;
      gl.bindTexture(gl.TEXTURE_2D, this.lutTex);
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 1024, 1, gl.RGBA, gl.FLOAT, curveLut(r.curve));
    }

    const P = this.pColor;
    const t = this.color!;
    gl.useProgram(P.p);
    gl.bindFramebuffer(gl.FRAMEBUFFER, t.fb);
    gl.viewport(0, 0, t.w, t.h);
    const bind = (unit: number, tex: WebGLTexture, name: string) => {
      gl.activeTexture(gl.TEXTURE0 + unit);
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.uniform1i(P.u(name), unit);
    };
    bind(0, this.srcTex!, "src");
    bind(1, this.pyramid[1].tex, "blurT");
    bind(2, this.pyramid[3].tex, "blurC");
    bind(3, this.pyramid[4].tex, "blurD");
    bind(4, this.lutTex, "lut");
    bind(5, this.baseTex, "baseLut");
    gl.activeTexture(gl.TEXTURE6);
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.maskTex);
    gl.uniform1i(P.u("masks"), 6);
    const n = Math.min(this.maskN, ms.length);
    gl.uniform1i(P.u("maskN"), n);
    if (n) {
      const A: number[] = [];
      const B: number[] = [];
      const C: number[] = [];
      for (const m of ms.slice(0, n)) {
        const a = m.adj;
        A.push(a.exposure, a.contrast / 100, a.highlights / 100, a.shadows / 100);
        B.push(a.whites / 100, a.blacks / 100, a.texture / 100, a.clarity / 100);
        C.push(a.dehaze / 100, a.saturation / 100, a.temp / 100, a.tint / 100);
      }
      gl.uniform4fv(P.u("mA"), A);
      gl.uniform4fv(P.u("mB"), B);
      gl.uniform4fv(P.u("mC"), C);
    }

    const b = r.basic;
    // White balance: temperature moves blue↔amber, tint green↔magenta (multipliers on linear data).
    const temp = r.wb.temp / 100;
    const tint = r.wb.tint / 100;
    const mul: [number, number, number] = [Math.pow(2, temp * 0.55), Math.pow(2, -tint * 0.35), Math.pow(2, -temp * 0.75)];
    const norm = 0.2126 * mul[0] + 0.7152 * mul[1] + 0.0722 * mul[2];
    gl.uniform3f(P.u("wbMul"), mul[0] / norm, mul[1] / norm, mul[2] / norm);
    gl.uniform1i(P.u("neutral"), before ? 1 : 0);
    // RAW: base curve and a baseline exposure (like a camera profile), so an untouched RAW
    // looks roughly like the camera JPEG instead of flat and dark linear data.
    // The LibRaw development puts the sensor's white at ~0.5–0.8; the white point leaves ~1.3 stops of
    // highlight headroom above 1.0 that highlights/whites can pull back.
    const raw = this.src?.kind === "raw";
    gl.uniform1i(P.u("rawLook"), raw ? 1 : 0);
    gl.uniform1f(P.u("uBaseGain"), raw ? Math.pow(2, RAW_BASELINE_EV) : 1);
    gl.uniform1f(P.u("gExp"), b.exposure);
    gl.uniform1f(P.u("gCon"), b.contrast / 100);
    gl.uniform1f(P.u("gHigh"), b.highlights / 100);
    gl.uniform1f(P.u("gShad"), b.shadows / 100);
    gl.uniform1f(P.u("gWhite"), b.whites / 100);
    gl.uniform1f(P.u("gBlack"), b.blacks / 100);
    gl.uniform1f(P.u("gTex"), b.texture / 100);
    gl.uniform1f(P.u("gClar"), b.clarity / 100);
    gl.uniform1f(P.u("gDehaze"), b.dehaze / 100);
    gl.uniform1f(P.u("gVib"), b.vibrance / 100);
    gl.uniform1f(P.u("gSat"), b.saturation / 100);
    const centers = HSL_BANDS.map((x) => x.hue);
    const widths = centers.map((c, i) => {
      const prev = centers[(i + 7) % 8];
      const next = centers[(i + 1) % 8];
      const d1 = (c - prev + 360) % 360;
      const d2 = (next - c + 360) % 360;
      return Math.max(d1, d2) * 1.05;
    });
    gl.uniform1fv(P.u("hueC"), centers);
    gl.uniform1fv(P.u("hueW"), widths);
    gl.uniform1fv(P.u("hHue"), r.hsl.hue.map((v) => v / 100));
    gl.uniform1fv(P.u("hSat"), r.hsl.sat.map((v) => v / 100));
    gl.uniform1fv(P.u("hLum"), r.hsl.lum.map((v) => v / 100));
    const v = lp?.vig;
    gl.uniform1i(P.u("vigOn"), v ? 1 : 0);
    gl.uniform3f(P.u("vigK"), v?.k[0] ?? 0, v?.k[1] ?? 0, v?.k[2] ?? 0);
    gl.uniform1f(P.u("vigAmt"), v?.amt ?? 0);
    gl.uniform1f(P.u("vigMan"), v?.manual ?? 0);
    gl.uniform2f(P.u("srcPx"), this.src!.w, this.src!.h);
    this.draw();
    gl.bindTexture(gl.TEXTURE_2D, t.tex);
    gl.generateMipmap(gl.TEXTURE_2D);
  }

  /** Output → source matrix for the current source (normalised coordinates). */
  matrix(r: Full, frame = false): Affine {
    return outputToSource(r.geo, this.src!.w, this.src!.h, !frame);
  }

  /** Output ↔ original source positions including the lens distortion, for overlays. */
  mapper(r: Full, frame = false) {
    return makeMapper(this.matrix(r, frame), this.lensParams(r), this.src!.w, this.src!.h);
  }

  /** Aspect-correct output size (in source pixels). */
  outputSize(r: Full, frame = false) {
    return outputSize(r.geo, this.src!.w, this.src!.h, !frame);
  }

  render(r: Full, opt: RenderOptions) {
    if (!this.src) return;
    const gl = this.gl;
    this.colorPass(r, !!opt.before);
    if (this.canvas.width !== opt.width) this.canvas.width = opt.width;
    if (this.canvas.height !== opt.height) this.canvas.height = opt.height;

    const P = this.pOut;
    gl.useProgram(P.p);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, opt.width, opt.height);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.color!.tex);
    gl.uniform1i(P.u("img"), 0);
    gl.uniform2f(P.u("srcTexel"), 1 / this.src.w, 1 / this.src.h);
    const m = this.matrix(r, opt.frame);
    // mat3 column-major: columns (a, d, 0), (b, e, 0), (c, f, 1)
    gl.uniformMatrix3fv(P.u("geo"), false, [m[0], m[3], 0, m[1], m[4], 0, m[2], m[5], 1]);
    gl.uniform2f(P.u("outSize"), opt.width, opt.height);
    const scale = Math.max(this.src.w, this.src.h) / opt.fullLong; // proxy px per full-res px
    const before = !!opt.before;
    gl.uniform1f(P.u("gSharp"), before ? 0 : r.detail.sharpen / 100);
    gl.uniform1f(P.u("sharpPx"), r.detail.radius * scale);
    gl.uniform1f(P.u("sharpThr"), ((100 - r.detail.detail) / 100) * 0.03);
    // noise is a property of full-res pixels: grid step of ~1.2 full-res px, at least one proxy pixel
    gl.uniform1f(P.u("gNrLum"), before ? 0 : (r.detail.noise ?? 0) / 100);
    // RAWs always get some colour noise reduction (the slider adds to it)
    const baseNr = this.src.kind === "raw" ? RAW_COLOR_NR : 0;
    gl.uniform1f(P.u("nrCol"), before ? 0 : 1 - (1 - baseNr) * (1 - (r.detail.colorNoise ?? 0) / 100));
    gl.uniform1f(P.u("nrPx"), Math.max(1, 1.2 * scale));
    gl.uniform1f(P.u("vigAmt"), before ? 0 : r.effects.vignette / 100);
    gl.uniform1f(P.u("vigMid"), r.effects.midpoint / 100);
    gl.uniform1f(P.u("grainAmt"), before ? 0 : r.effects.grain / 100);
    // grain size ~1.6 full-res pixels, in this render's pixels
    const outFull = outputSize(r.geo, this.src.w, this.src.h, !opt.frame);
    gl.uniform1f(P.u("grainScale"), Math.max(1, ((1.6 * opt.width) / outFull.w) * scale));
    const lp = this.lensParams(r, before);
    gl.uniform1i(P.u("distOn"), lp?.dist ? 1 : 0);
    gl.uniform1fv(P.u("dP"), lp?.dist ?? [1, 0, 0, 0, 0]);
    gl.uniform1f(P.u("lensZoom"), lp?.zoom ?? 1);
    gl.uniform1i(P.u("caOn"), lp?.ca ? 1 : 0);
    gl.uniform3fv(P.u("caR"), lp?.ca?.r ?? [1, 0, 0]);
    gl.uniform3fv(P.u("caB"), lp?.ca?.b ?? [1, 0, 0]);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.maskTex);
    gl.uniform1i(P.u("masks"), 1);
    const ms = activeMasks(r);
    const n = before ? 0 : Math.min(this.maskN, ms.length);
    gl.uniform1i(P.u("maskN"), n);
    if (n)
      gl.uniform4fv(
        P.u("mD"),
        ms.slice(0, n).flatMap((m) => [m.adj.sharpness / 100, m.adj.noise / 100, (m.adj.sharpRadius ?? 1) * scale, ((100 - (m.adj.sharpDetail ?? 25)) / 100) * 0.03]),
      );
    gl.uniform1i(P.u("showMask"), opt.showMask !== undefined && opt.showMask < n ? opt.showMask : -1);
    const bg = opt.background ?? [0.078, 0.086, 0.106];
    gl.uniform3f(P.u("bg"), bg[0], bg[1], bg[2]);
    this.draw();
  }

  /** RGB + luminance histogram (256 bins each) of the current drawing buffer, sampled sparsely. */
  histogram(): { r: Uint32Array; g: Uint32Array; b: Uint32Array; max: number } {
    const gl = this.gl;
    const w = this.canvas.width;
    const h = this.canvas.height;
    const px = new Uint8Array(w * h * 4);
    gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, px);
    const r = new Uint32Array(256);
    const g = new Uint32Array(256);
    const b = new Uint32Array(256);
    const step = Math.max(1, Math.floor((w * h) / 120000)) * 4;
    for (let i = 0; i < px.length; i += step) {
      r[px[i]]++;
      g[px[i + 1]]++;
      b[px[i + 2]]++;
    }
    let max = 1;
    for (let i = 1; i < 255; i++) max = Math.max(max, r[i], g[i], b[i]);
    return { r, g, b, max };
  }

  dispose() {
    const gl = this.gl;
    if (this.srcTex) gl.deleteTexture(this.srcTex);
    gl.deleteTexture(this.lutTex);
    gl.deleteTexture(this.baseTex);
    gl.deleteTexture(this.maskTex);
    for (const t of this.pyramid) this.freeTarget(t);
    this.freeTarget(this.color);
    gl.getExtension("WEBGL_lose_context")?.loseContext();
  }
}
