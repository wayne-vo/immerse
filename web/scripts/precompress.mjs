// After the build: stores every larger text file of dist/ as .br and .gz too, so the server can send the small
// version without compressing on each request.
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";

const dist = path.join(import.meta.dirname, "../dist");
let before = 0;
let after = 0;
for (const name of fs.readdirSync(dist, { recursive: true })) {
  const file = path.join(dist, String(name));
  if (!/\.(m?js|css|html|svg|json|webmanifest|wasm)$/.test(file) || !fs.statSync(file).isFile()) continue;
  const data = fs.readFileSync(file);
  if (data.length < 1024) continue;
  const br = zlib.brotliCompressSync(data, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 11, [zlib.constants.BROTLI_PARAM_SIZE_HINT]: data.length } });
  fs.writeFileSync(`${file}.br`, br);
  fs.writeFileSync(`${file}.gz`, zlib.gzipSync(data, { level: 9 }));
  before += data.length;
  after += br.length;
}
console.log(`precompressed: ${(before / 1024).toFixed(0)} KB → ${(after / 1024).toFixed(0)} KB (brotli)`);
