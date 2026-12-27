// Verbatim copy of packTar, listFiles and DEV_ONLY from orcie-plugins tools/check-all.mjs (at the #1538 move), kept as the
// reference packPlugin must match byte for byte. Do not edit. [automapal-orcie-be-2]
// DEV_ONLY is check-all.mjs's after orcie-plugins PR 10, which leaves out releases/ and author.json. [automapal-orcie-be-4]
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { gzipSync } from "node:zlib";

export const DEV_ONLY = [/^README(\..+)?\.md$/, /^try\.mjs$/, /^test\//, /^node_modules\//, /^package(-lock)?\.json$/, /\.orcieplugin$/, /\.sig$/, /^releases\//, /^author\.json$/];

export function packTar(dir, files) {
  const blocks = [];
  const header = (name, size, type, mode) => {
    const h = Buffer.alloc(512);
    const octal = (off, len, n) => h.write(`${n.toString(8).padStart(len - 1, "0")}\0`, off, len, "ascii");
    h.write(name, 0, 100, "utf8");
    octal(100, 8, mode); octal(108, 8, 0); octal(116, 8, 0); octal(124, 12, size); octal(136, 12, 0);
    h.write(type, 156, 1, "ascii");
    h.write("ustar\0" + "00", 257, 8, "ascii");
    h.fill(0x20, 148, 156);
    let sum = 0;
    for (const b of h) sum += b;
    h.write(`${sum.toString(8).padStart(6, "0")}\0 `, 148, 8, "ascii");
    blocks.push(h);
  };
  const body = (data) => { blocks.push(data, Buffer.alloc((512 - (data.length % 512)) % 512)); };
  for (const f of [...files].sort()) {
    const data = readFileSync(join(dir, f));
    if (Buffer.byteLength(f) > 100) {
      // A pax record is "<len> path=<f>\n", where <len> counts the whole record, its own digits included.
      const rest = ` path=${f}\n`;
      const restLen = Buffer.byteLength(rest);
      let n = restLen;
      while (n !== restLen + String(n).length) n = restLen + String(n).length;
      const rec = Buffer.from(`${n}${rest}`);
      header("PaxHeader", rec.length, "x", 0o644);
      body(rec);
    }
    header(Buffer.byteLength(f) > 100 ? "long-path" : f, data.length, "0", statSync(join(dir, f)).mode & 0o111 ? 0o755 : 0o644);
    body(data);
  }
  blocks.push(Buffer.alloc(1024));
  const gz = gzipSync(Buffer.concat(blocks), { level: 9 });
  gz[9] = 3; // the gzip "made on" byte: zlib sets it per platform, so pin it to Unix for the same bytes everywhere
  return gz;
}

export function listFiles(dir, base = dir) {
  const out = [];
  for (const name of readdirSync(dir).sort()) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...listFiles(p, base));
    else out.push(relative(base, p).split("\\").join("/"));
  }
  return out;
}
