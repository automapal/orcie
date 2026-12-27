// The deterministic plugin packer (#1538, docs/design/plugin-store.md §4.1), moved here from orcie-plugins tools/check-all.mjs so
// `orcie plugin pack`, the store's CI and the server rebuild a folder into the same bytes. [automapal-orcie-be-2]
//
// It packs with Node alone, so it runs the same on Linux, macOS and Windows (macOS bsdtar has no --sort=name and Windows may have
// no tar): ustar, sorted paths, owner 0, time 0, mode 644 or 755, a pax header for paths over 100 bytes, then gzip level 9 with no
// name or time and the "made on" byte pinned to Unix. The bytes match across machines on the same Node (zlib) version.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { gzipSync } from "node:zlib";

/** Files a plugin folder may have that don't go in the package (paths relative to the folder, "/"-separated). */
export const PLUGIN_DEV_ONLY: readonly RegExp[] = [
  /^README(\..+)?\.md$/, /^try\.mjs$/, /^test\//, /^node_modules\//, /^package(-lock)?\.json$/, /\.orcieplugin$/, /\.sig$/,
  // Store metadata next to a plugin (docs/design/plugin-store.md §4.3): publish writes author.json after it signs, so it can't be in
  // the signed bytes, and releases/ holds the .sig files.
  /^releases\//, /^author\.json$/,
];

/** Every file under `dir` that goes in the package, sorted, relative and "/"-separated. */
export function pluginFiles(dir: string): string[] {
  return listFiles(dir).filter((f) => !PLUGIN_DEV_ONLY.some((re) => re.test(f)));
}

/** Packs a plugin folder into `.orcieplugin` bytes. The same folder always gives the same bytes (and digest). */
export function packPlugin(dir: string): Uint8Array {
  return packTar(dir, pluginFiles(dir));
}

/** Packs the given files of `dir` (relative, "/"-separated) in sorted order. */
export function packTar(dir: string, files: readonly string[]): Uint8Array {
  const blocks: Buffer[] = [];
  const header = (name: string, size: number, type: string, mode: number): void => {
    const h = Buffer.alloc(512);
    const octal = (off: number, len: number, n: number): void => { h.write(`${n.toString(8).padStart(len - 1, "0")}\0`, off, len, "ascii"); };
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
  const body = (data: Buffer): void => { blocks.push(data, Buffer.alloc((512 - (data.length % 512)) % 512)); };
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
  return new Uint8Array(gz.buffer, gz.byteOffset, gz.length);
}

function listFiles(dir: string, base = dir): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir).sort()) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...listFiles(p, base));
    else out.push(relative(base, p).split("\\").join("/"));
  }
  return out;
}
