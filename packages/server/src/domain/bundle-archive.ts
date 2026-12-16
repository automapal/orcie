// D131 slice 1: the archive inside a bundle's encrypted stream (design § The file, § Import checks 2). Not tar: a format with
// only two member kinds, so links, devices and FIFOs can't be expressed at all, and a trailer manifest (each member's path,
// size and SHA-256) that must match what was unpacked exactly. The manifest is a trailer, not the first member, because an
// export streams `/data` and can't know the hashes before it has read the files.
//
//   member  = "M" | length (4 bytes BE) | header JSON {path, type: "file" | "dir", size, exec?} | `size` bytes (files)
//   trailer = "E" | length (4 bytes BE) | manifest JSON {version: 1, members: [{path, type, size, sha256?}]}
import { createHash } from "node:crypto";
import { chmodSync, closeSync, constants, lstatSync, mkdirSync, openSync, writeSync } from "node:fs";
import { join } from "node:path";
import { BundleError } from "./bundle-format.js";

export interface PackMember { path: string; type: "file" | "dir"; exec?: boolean; data?: Buffer | AsyncIterable<Buffer>; size?: number }
interface ManifestEntry { path: string; type: "file" | "dir"; size: number; sha256?: string }

// QA on a5210763: any UTF-8 name an agent's /data can hold (spaces, umlauts, emoji), except "/", NUL and control
// characters (C0, DEL, C1); "." and ".." are refused below. At most 255 bytes, as the file system allows.
const BAD_CHAR = /[\u0000-\u001f\u007f-\u009f/]/;
const LONE_SURROGATE = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/;
const segmentOk = (s: string) => s.length > 0 && !BAD_CHAR.test(s) && !LONE_SURROGATE.test(s) && Buffer.byteLength(s, "utf8") <= 255 && s !== "." && s !== "..";
const HEADER_MAX = 8192, MANIFEST_MAX = 64 * 1024 * 1024;

/** A member path: relative, "/"-separated, every segment a name (no "", ".", "..", NUL, control character or absolute start). */
export function memberPathOk(p: unknown): p is string {
  if (typeof p !== "string" || p.length === 0 || Buffer.byteLength(p, "utf8") > 4096) return false;
  return p.split("/").every(segmentOk);
}

const frame = (kind: "M" | "E", json: unknown) => {
  const body = Buffer.from(JSON.stringify(json), "utf8");
  const pre = Buffer.alloc(5); pre.write(kind, 0, "ascii"); pre.writeUInt32BE(body.length, 1);
  return Buffer.concat([pre, body]);
};

/** The archive's bytes for `members`, in order, then the trailer. A file's `size` must be given when `data` is a stream. */
export async function* pack(members: Iterable<PackMember> | AsyncIterable<PackMember>): AsyncGenerator<Buffer> {
  const manifest: ManifestEntry[] = [];
  for await (const m of members) {
    if (!memberPathOk(m.path)) throw new Error(`bad member path`);
    if (m.type === "dir") { manifest.push({ path: m.path, type: "dir", size: 0 }); yield frame("M", { path: m.path, type: "dir", size: 0 }); continue; }
    const size = Buffer.isBuffer(m.data) ? m.data.length : m.size;
    if (size === undefined || !Number.isSafeInteger(size) || size < 0) throw new Error("a streamed file needs its size");
    yield frame("M", { path: m.path, type: "file", size, ...(m.exec ? { exec: true } : {}) });
    const h = createHash("sha256");
    let n = 0;
    for await (const b of Buffer.isBuffer(m.data) ? [m.data] : m.data ?? []) { n += b.length; if (n > size) throw new Error("file grew while it was read"); h.update(b); yield b; }
    if (n !== size) throw new Error("file shrank while it was read");
    manifest.push({ path: m.path, type: "file", size, sha256: h.digest("hex") });
  }
  yield frame("E", { version: 1, members: manifest });
}

class Reader {
  private buf: Buffer = Buffer.alloc(0);
  private done = false;
  private readonly it: AsyncIterator<Buffer>;
  constructor(src: AsyncIterable<Buffer>) { this.it = src[Symbol.asyncIterator](); }
  private async fill(n: number) { while (this.buf.length < n && !this.done) { const r = await this.it.next(); if (r.done) this.done = true; else this.buf = this.buf.length ? Buffer.concat([this.buf, r.value]) : r.value; } }
  async take(n: number): Promise<Buffer | null> { await this.fill(n); if (this.buf.length < n) return null; const o = this.buf.subarray(0, n); this.buf = this.buf.subarray(n); return o; }
  /** Up to `max` bytes, at least one, or null at the end. */
  async some(max: number): Promise<Buffer | null> { await this.fill(1); if (this.buf.length === 0) return null; const o = this.buf.subarray(0, Math.min(max, this.buf.length)); this.buf = this.buf.subarray(o.length); return o; }
  async atEnd() { await this.fill(1); return this.buf.length === 0; }
}

export interface UnpackOptions {
  /** Most bytes the files may add up to (UNPACKED_MAX_BYTES, or the free disk the caller measured). */
  maxTotal: number;
}

const bad = (): never => { throw new BundleError("bad_entry"); };

/**
 * Unpacks `src` into `root` (an empty folder the caller made, 0700). Every check fails the whole unpack with `bad_entry`
 * (or `too_large`); the caller then deletes `root`. Files are created new (O_EXCL, O_NOFOLLOW), so nothing already there is
 * followed or overwritten; modes are 0755 for folders and executables and 0644 otherwise, whatever the bundle says.
 * Ownership (QA on a5210763): no chown, so no root. The files belong to the server process's uid and gid, which is the user
 * every agent container runs as (main.ts passes `user: uid:gid`). An agent with its own disk image gets its /data restored
 * inside a helper container as that same user, the way archiveDisk reads it (slice 2).
 */
export async function unpack(src: AsyncIterable<Buffer>, root: string, o: UnpackOptions): Promise<{ files: number; bytes: number }> {
  const r = new Reader(src);
  const seen = new Map<string, ManifestEntry>();
  let total = 0, files = 0;
  for (;;) {
    const pre = await r.take(5);
    if (!pre) return bad();
    const kind = pre.toString("ascii", 0, 1), len = pre.readUInt32BE(1);
    if (kind === "E") {
      if (len > MANIFEST_MAX) return bad();
      const body = await r.take(len);
      if (!body || !(await r.atEnd())) return bad();
      let m: unknown; try { m = JSON.parse(body.toString("utf8")); } catch { return bad(); }
      const mm = m as { version?: unknown; members?: unknown };
      if (!mm || mm.version !== 1 || !Array.isArray(mm.members) || mm.members.length !== seen.size) return bad();
      for (const e of mm.members as ManifestEntry[]) {
        const got = seen.get(e?.path);
        if (!got || got.type !== e.type || got.size !== e.size || (got.sha256 ?? null) !== (e.sha256 ?? null)) return bad();
      }
      return { files, bytes: total };
    }
    if (kind !== "M" || len > HEADER_MAX) return bad();
    const hb = await r.take(len);
    if (!hb) return bad();
    let h: Record<string, unknown>; try { h = JSON.parse(hb.toString("utf8")) as Record<string, unknown>; } catch { return bad(); }
    const path = h["path"], type = h["type"], size = h["size"];
    if (!h || typeof h !== "object" || !memberPathOk(path) || seen.has(path) || (type !== "file" && type !== "dir")
      || typeof size !== "number" || !Number.isSafeInteger(size) || size < 0 || (type === "dir" && size !== 0)
      || Object.keys(h).some((k) => !["path", "type", "size", "exec"].includes(k)) || (h["exec"] !== undefined && h["exec"] !== true)) return bad();
    const segs = path.split("/");
    // Every parent must be a folder this unpack made (a plain folder, never a link), so nothing leads outside `root`.
    let dir = root;
    for (const s of segs.slice(0, -1)) {
      dir = join(dir, s);
      const st = (() => { try { return lstatSync(dir); } catch { return undefined; } })();
      if (!st) { mkdirSync(dir, { mode: 0o755 }); chmodSync(dir, 0o755); }
      else if (!st.isDirectory() || st.isSymbolicLink()) return bad();
    }
    const target = join(root, ...segs);
    if (type === "dir") {
      try { mkdirSync(target, { mode: 0o755 }); } catch { if (!lstatSync(target).isDirectory()) return bad(); }
      chmodSync(target, 0o755);
      seen.set(path, { path, type: "dir", size: 0 });
      continue;
    }
    total += size;
    if (total > o.maxTotal) throw new BundleError("too_large");
    let fd: number;
    try { fd = openSync(target, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600); } catch { return bad(); }
    const hash = createHash("sha256");
    try {
      let left = size;
      while (left > 0) {
        const b = await r.some(Math.min(left, 1 << 20));
        if (!b) return bad();
        hash.update(b); writeSync(fd, b); left -= b.length;
      }
    } finally { closeSync(fd); }
    chmodSync(target, h["exec"] === true ? 0o755 : 0o644);
    seen.set(path, { path, type: "file", size, sha256: hash.digest("hex") });
    files++;
  }
}
