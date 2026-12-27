// #1440 slice 1: a strict reader for plugin packages (docs/design/plugin-host.md §7). It only reads into memory; nothing is
// written to disk here. ustar, optionally gzipped; pax headers for long paths. Anything it doesn't understand is refused
// rather than skipped: links of either kind, device files, GNU long names, a pax linkpath, unsafe or duplicate paths, a file
// where a directory is needed, a bad header checksum, bytes after the end marker, and more than the §7 limits. [automapal-orcie-be]
import { gunzipSync } from "node:zlib";
import { PLUGIN_LIMITS } from "@orcie/contract";
import { safePath } from "./paths.js";

export interface PackageFile { readonly path: string; readonly size: number; readonly data: Uint8Array }
export interface TarRefusal { readonly ok: false; readonly code: string; readonly detail: string }
export type TarRead = { ok: true; files: readonly PackageFile[]; dirs: readonly string[] } | TarRefusal;

const BLOCK = 512;
const no = (code: string, detail: string): TarRefusal => ({ ok: false, code, detail });
const utf8 = new TextDecoder("utf-8", { fatal: true });

function field(h: Uint8Array, off: number, len: number): string | undefined {
  const raw = h.subarray(off, off + len);
  const end = raw.indexOf(0);
  try { return utf8.decode(end < 0 ? raw : raw.subarray(0, end)); } catch { return undefined; }
}
/** An octal number field; undefined if it isn't one (base-256 sizes are refused: nothing that large fits the limits). */
function octal(h: Uint8Array, off: number, len: number): number | undefined {
  const s = field(h, off, len);
  if (s === undefined) return undefined;
  const t = s.replace(/[ ]+$/, "").replace(/^[ ]+/, "");
  if (!/^[0-7]{1,12}$/.test(t)) return undefined;
  return parseInt(t, 8);
}
const isZero = (b: Uint8Array): boolean => b.every((x) => x === 0);

function checksumOk(h: Uint8Array): boolean {
  const want = octal(h, 148, 8);
  if (want === undefined) return false;
  let sum = 0;
  for (let i = 0; i < BLOCK; i++) sum += i >= 148 && i < 156 ? 0x20 : h[i]!;
  return sum === want;
}

/** pax records: `<len> <key>=<value>\n`, each length counting the whole record. */
function paxRecords(body: Uint8Array): Map<string, string> | undefined {
  const out = new Map<string, string>();
  let i = 0;
  while (i < body.length) {
    const sp = body.indexOf(0x20, i);
    if (sp < 0 || sp - i > 8) return undefined;
    const lenS = String.fromCharCode(...body.subarray(i, sp));
    if (!/^[1-9][0-9]*$/.test(lenS)) return undefined;
    const len = Number(lenS);
    if (i + len > body.length || len <= sp - i + 1 || body[i + len - 1] !== 0x0a) return undefined;
    let rec: string;
    try { rec = utf8.decode(body.subarray(sp + 1, i + len - 1)); } catch { return undefined; }
    const eq = rec.indexOf("=");
    if (eq <= 0) return undefined;
    out.set(rec.slice(0, eq), rec.slice(eq + 1));
    i += len;
  }
  return out;
}

/** Reads a package. `bytes` may be gzipped (detected by its magic number). */
export function readTar(input: Uint8Array): TarRead {
  if (input.length > PLUGIN_LIMITS.packageBytes) return no("too_large", `the package is over ${PLUGIN_LIMITS.packageBytes} bytes`);
  let bytes = input;
  if (input.length >= 2 && input[0] === 0x1f && input[1] === 0x8b) {
    try { bytes = gunzipSync(input, { maxOutputLength: PLUGIN_LIMITS.packageBytes }); } catch (e) {
      return (e as { code?: string }).code === "ERR_BUFFER_TOO_LARGE" || e instanceof RangeError
        ? no("too_large", `the package unpacks to over ${PLUGIN_LIMITS.packageBytes} bytes`)
        : no("gzip_invalid", "the package isn't valid gzip");
    }
  }
  if (bytes.length % BLOCK !== 0) return no("tar_invalid", "the tar's length isn't a whole number of 512-byte blocks");

  const files: PackageFile[] = [];
  const fileSet = new Set<string>();
  const dirSet = new Set<string>();
  let total = 0, entries = 0, pax: Map<string, string> | undefined;
  let off = 0;
  // Folded form -> the exact path that first used it, for files, directories and every parent folder.
  const folded = new Map<string, string>();

  // A case-insensitive or normalisation-insensitive disk (the Mac's default) would unpack two paths that differ only in case or
  // Unicode form into one, so the code that runs wouldn't be the code that was reviewed. Refuse the second one.
  const claim = (p: string): TarRefusal | undefined => {
    const k = foldPath(p);
    const prev = folded.get(k);
    if (prev === undefined) folded.set(k, p);
    else if (prev !== p) return no("path_case_conflict", `"${p}" and "${prev}" are the same path on a case-insensitive disk`);
    return undefined;
  };

  const addParents = (p: string): TarRefusal | undefined => {
    const segs = p.split("/");
    for (let i = 1; i < segs.length; i++) {
      const parent = segs.slice(0, i).join("/");
      if (fileSet.has(parent)) return no("path_conflict", `"${p}" is inside "${parent}", which is a file`);
      const c = claim(parent);
      if (c) return c;
      dirSet.add(parent);
    }
    return undefined;
  };

  while (true) {
    if (off + BLOCK > bytes.length) return no("tar_truncated", "the tar ends without its end marker");
    const h = bytes.subarray(off, off + BLOCK);
    if (isZero(h)) {
      if (pax) return no("tar_invalid", "a pax header isn't followed by an entry");
      if (!isZero(bytes.subarray(off))) return no("tar_trailing", "there are bytes after the tar's end marker");
      break;
    }
    if (++entries > PLUGIN_LIMITS.entries * 2) return no("too_many_entries", `the package has over ${PLUGIN_LIMITS.entries} entries`);
    if (!checksumOk(h)) return no("tar_checksum", `the header at byte ${off} has a bad checksum`);
    const magic = field(h, 257, 6);
    if (magic !== "ustar" && magic !== "ustar ") return no("tar_format", "only ustar and pax archives are accepted");
    const type = String.fromCharCode(h[156]!);
    let size = octal(h, 124, 12);
    if (size === undefined) return no("tar_invalid", `the header at byte ${off} has a bad size`);
    const dataStart = off + BLOCK;
    const next = (sz: number): number => dataStart + Math.ceil(sz / BLOCK) * BLOCK;

    if (type === "x" || type === "g") {
      if (size > PLUGIN_LIMITS.manifestBytes) return no("tar_invalid", "a pax header is too large");
      if (next(size) > bytes.length) return no("tar_truncated", "the tar ends inside a pax header");
      const recs = paxRecords(bytes.subarray(dataStart, dataStart + size));
      if (!recs) return no("tar_invalid", "a pax header is malformed");
      if (type === "g") {
        // `git archive` writes one global header holding the commit id; nothing else is meaningful for a package.
        for (const k of recs.keys()) if (k !== "comment") return no("tar_unsupported", `the global pax key "${k}" isn't supported`);
      } else {
        if (pax) return no("tar_invalid", "two pax headers in a row");
        if (recs.has("linkpath")) return no("link", "links aren't allowed in a package");
        for (const k of recs.keys()) if (k.startsWith("GNU.sparse")) return no("tar_unsupported", "sparse files aren't supported");
        pax = recs;
      }
      off = next(size);
      continue;
    }

    const paxPath = pax?.get("path");
    const paxSize = pax?.get("size");
    pax = undefined;
    if (paxSize !== undefined) {
      if (!/^(0|[1-9][0-9]{0,15})$/.test(paxSize)) return no("tar_invalid", "a pax size is malformed");
      size = Number(paxSize);
    }
    let name: string | undefined;
    if (paxPath !== undefined) name = paxPath;
    else {
      const base = field(h, 0, 100), prefix = magic === "ustar" ? field(h, 345, 155) : "";
      if (base === undefined || prefix === undefined) return no("path_invalid", `the path at byte ${off} isn't UTF-8`);
      name = prefix ? `${prefix}/${base}` : base;
    }

    if (type === "1" || type === "2") return no("link", `"${name}" is a link; links aren't allowed in a package`);
    if (type === "L" || type === "K") return no("tar_unsupported", "GNU long names aren't supported; use pax (the default of modern tar)");
    const isDir = type === "5";
    if (!isDir && type !== "0" && type !== "\0" && type !== "7") return no("tar_unsupported", `"${name}" has entry type "${type}"; only files and directories are allowed`);

    const raw = isDir && name.endsWith("/") ? name.slice(0, -1) : name;
    const path = safePath(raw);
    if (path === undefined) return no("path_invalid", `"${name}" isn't a safe relative path`);

    if (isDir) {
      if (size !== 0) return no("tar_invalid", `the directory "${path}" has a size`);
      if (fileSet.has(path)) return no("path_conflict", `"${path}" is both a file and a directory`);
      const r = addParents(path) ?? claim(path);
      if (r) return r;
      dirSet.add(path);
      off = next(0);
      continue;
    }
    if (fileSet.has(path)) return no("duplicate_path", `"${path}" appears twice`);
    if (dirSet.has(path)) return no("path_conflict", `"${path}" is both a file and a directory`);
    const r = addParents(path) ?? claim(path);
    if (r) return r;
    if (files.length >= PLUGIN_LIMITS.entries) return no("too_many_entries", `the package has over ${PLUGIN_LIMITS.entries} files`);
    total += size;
    if (total > PLUGIN_LIMITS.unpackedBytes) return no("too_large", `the package's files come to over ${PLUGIN_LIMITS.unpackedBytes} bytes`);
    if (next(size) > bytes.length) return no("tar_truncated", `the tar ends inside "${path}"`);
    fileSet.add(path);
    files.push({ path, size, data: bytes.subarray(dataStart, dataStart + size) });
    off = next(size);
  }
  return { ok: true, files, dirs: [...dirSet].sort() };
}

/** A path as a case- and normalisation-insensitive disk sees it: NFC, then case-folded (upper then lower, so `ß` and `SS` meet). */
export function foldPath(p: string): string {
  return p.normalize("NFC").toUpperCase().toLowerCase().normalize("NFC");
}
