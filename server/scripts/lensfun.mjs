#!/usr/bin/env node
/**
 * Converts the Lensfun database (XML, https://github.com/lensfun/lensfun, data/db) into the compact
 * JSON that the server reads (server/lensfun/lensfun.json).
 *
 *   git clone --depth 1 https://github.com/lensfun/lensfun /tmp/lensfun
 *   node server/scripts/lensfun.mjs /tmp/lensfun/data/db server/lensfun/lensfun.json
 *
 * The Lensfun database is licensed under CC BY-SA 3.0 (see server/lensfun/README.md).
 * Only what Immerse uses is kept: cameras (crop factor), lenses with distortion, TCA and vignetting.
 */
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const [dir, out] = process.argv.slice(2);
if (!dir || !out) {
  console.error("usage: lensfun.mjs <lensfun/data/db> <out.json>");
  process.exit(1);
}

/** First child element without a lang attribute (Lensfun has translated names). */
const tag = (xml, name) => {
  const re = new RegExp(`<${name}(\\s[^>]*)?>([^<]*)</${name}>`, "g");
  let first = null;
  for (const m of xml.matchAll(re)) {
    if (!m[1] || !/lang=/.test(m[1])) return m[2].trim();
    first ??= m[2].trim();
  }
  return first;
};
const attrs = (s) => Object.fromEntries([...s.matchAll(/([\w-]+)="([^"]*)"/g)].map((m) => [m[1], m[2]]));
const num = (v, d = 0) => (v === undefined || v === "" ? d : Number(v));
const r6 = (x) => Math.round(x * 1e7) / 1e7;

const cameras = [];
const lenses = [];
for (const f of readdirSync(dir).filter((f) => f.endsWith(".xml")).sort()) {
  const xml = readFileSync(join(dir, f), "utf8").replace(/<!--[\s\S]*?-->/g, "");
  for (const m of xml.matchAll(/<camera>([\s\S]*?)<\/camera>/g)) {
    const b = m[1];
    const crop = Number(tag(b, "cropfactor"));
    if (!crop) continue;
    cameras.push([tag(b, "maker"), tag(b, "model"), crop, tag(b, "mount")]);
  }
  for (const m of xml.matchAll(/<lens>([\s\S]*?)<\/lens>/g)) {
    const b = m[1];
    const crop = Number(tag(b, "cropfactor"));
    if (!crop) continue;
    const ar = tag(b, "aspect-ratio");
    let aspect = 1.5;
    if (ar) {
      const [x, y] = ar.split(":").map(Number);
      aspect = y ? x / y : x;
    }
    if (aspect < 1) aspect = 1 / aspect;
    const d = [];
    const t = [];
    const v = new Map(); // focal|aperture → [distance, k1, k2, k3]
    for (const c of b.matchAll(/<(distortion|tca|vignetting)\s([^>]*)\/?>/g)) {
      const a = attrs(c[2]);
      const focal = num(a.focal);
      if (c[1] === "distortion") {
        if (a.model === "ptlens") d.push([focal, "p", r6(num(a.a)), r6(num(a.b)), r6(num(a.c))]);
        else if (a.model === "poly3") d.push([focal, "3", r6(num(a.k1))]);
        else if (a.model === "poly5") d.push([focal, "5", r6(num(a.k1)), r6(num(a.k2))]);
      } else if (c[1] === "tca") {
        if (a.model === "poly3")
          t.push([focal, r6(num(a.vr, 1)), r6(num(a.cr)), r6(num(a.br)), r6(num(a.vb, 1)), r6(num(a.cb)), r6(num(a.bb))]);
        else if (a.model === "linear") t.push([focal, r6(num(a.kr, 1)), 0, 0, r6(num(a.kb, 1)), 0, 0]);
      } else if (a.model === "pa") {
        // Immerse uses the farthest calibrated focus distance (landscapes and most other photos).
        const key = `${focal}|${num(a.aperture)}`;
        const dist = num(a.distance, 1000);
        const prev = v.get(key);
        if (!prev || dist > prev[0]) v.set(key, [dist, r6(num(a.k1)), r6(num(a.k2)), r6(num(a.k3))]);
      }
    }
    if (!d.length && !t.length && !v.size) continue;
    const vig = [...v.entries()].map(([k, x]) => [...k.split("|").map(Number), x[1], x[2], x[3]]);
    const lens = { m: tag(b, "maker"), n: tag(b, "model"), mt: tag(b, "mount"), c: crop };
    if (aspect !== 1.5) lens.a = Math.round(aspect * 1e4) / 1e4;
    if (d.length) lens.d = d.sort((x, y) => x[0] - y[0]);
    if (t.length) lens.t = t.sort((x, y) => x[0] - y[0]);
    if (vig.length) lens.v = vig.sort((x, y) => x[0] - y[0] || x[1] - y[1]);
    lenses.push(lens);
  }
}

writeFileSync(out, JSON.stringify({ source: "Lensfun database (CC BY-SA 3.0), https://github.com/lensfun/lensfun", cameras, lenses }));
console.log(`${cameras.length} cameras, ${lenses.length} lenses → ${out}`);
