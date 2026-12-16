// D131 slice 1: the export bundle's file format (design `docs/design/d131-export-import.md` § The file; shapes and limits in
// `@orcie/contract` export-bundle.ts). Pure: bytes in, bytes out. Nothing here reads the database or the agents' folders.
//
//   "orcie-bundle\n" <header line: BundleHeader JSON> "\n" <records>
//   record = flag (1 byte: 0, or 1 for the last) | length (4 bytes, big-endian: ciphertext + 16-byte tag) | ciphertext | tag
//
// Keys: scrypt(passphrase NFC, salt) -> HKDF-SHA256 into the stream key and the vault key. Each record is AES-256-GCM with
// nonce = 4 zero bytes || 8-byte big-endian counter (one fresh key per file, so a nonce is never reused) and AAD = SHA-256 of
// the magic and header line || counter || flag, so a changed header, a reordered, dropped, repeated or truncated record, or a
// stream with no last record all fail. A wrong passphrase and a damaged file give the same error.
import { createCipheriv, createDecipheriv, createHash, hkdfSync, randomBytes, scrypt as scryptCb } from "node:crypto";
import { BUNDLE_MAGIC, BUNDLE_VERSION, CHUNK_BYTES, KDF, KDF_LIMITS, PASSPHRASE_MAX, PASSPHRASE_MIN, type BundleHeader, type ImportFailure } from "@orcie/contract";

export class BundleError extends Error {
  constructor(readonly code: ImportFailure) { super(code); this.name = "BundleError"; }
}

const MAGIC = Buffer.from(BUNDLE_MAGIC, "utf8");
const HEADER_MAX = 4096;
const TAG = 16;
const DAMAGED = "wrong_passphrase_or_damaged" as const;

/** The passphrase as it is used: NFC, 12 to 1024 characters. Throws on anything else (the route answers 400 before this). */
export function passphraseOk(p: unknown): p is string {
  if (typeof p !== "string") return false;
  const n = p.normalize("NFC");
  return [...n].length >= PASSPHRASE_MIN && [...n].length <= PASSPHRASE_MAX;
}

type Kdf = BundleHeader["kdf"];
/** QA on f79adf80: a header outside these bounds is refused before scrypt runs (no downgrade, no memory bomb). */
export function kdfOk(k: unknown): k is Kdf {
  if (!k || typeof k !== "object") return false;
  const o = k as Record<string, unknown>;
  const n = o["N"], r = o["r"], p = o["p"], salt = o["salt"];
  return o["name"] === "scrypt" && Object.keys(o).length === 5
    && typeof n === "number" && Number.isInteger(n) && n >= KDF_LIMITS.minN && n <= KDF_LIMITS.maxN && (n & (n - 1)) === 0
    && r === KDF_LIMITS.r && typeof p === "number" && Number.isInteger(p) && p >= 1 && p <= KDF_LIMITS.maxP
    && typeof salt === "string" && /^[A-Za-z0-9_-]{22}$/.test(salt) && Buffer.from(salt, "base64url").length === KDF.saltBytes;
}

const scrypt = (pass: string, salt: Buffer, k: Kdf) => new Promise<Buffer>((resolve, reject) =>
  scryptCb(pass.normalize("NFC"), salt, 32, { N: k.N, r: k.r, p: k.p, maxmem: KDF_LIMITS.maxmemBytes }, (e, key) => (e ? reject(e) : resolve(key))));

export interface BundleKeys { stream: Buffer; vault: Buffer }
export async function deriveKeys(passphrase: string, kdf: Kdf): Promise<BundleKeys> {
  if (!kdfOk(kdf)) throw new BundleError("kdf_out_of_bounds");
  const salt = Buffer.from(kdf.salt, "base64url");
  const master = await scrypt(passphrase, salt, kdf);
  const sub = (info: string) => Buffer.from(hkdfSync("sha256", master, salt, info, 32));
  const keys = { stream: sub("orcie/bundle/v1/stream"), vault: sub("orcie/bundle/v1/vault") };
  master.fill(0);
  return keys;
}

const headerKeys = ["magic", "version", "kdf", "createdAt", "scope", "includes"];
function headerOk(h: unknown): h is BundleHeader {
  if (!h || typeof h !== "object" || Array.isArray(h)) return false;
  const o = h as Record<string, unknown>;
  if (Object.keys(o).length !== headerKeys.length || !headerKeys.every((k) => k in o)) return false;
  const inc = o["includes"] as Record<string, unknown> | null;
  return o["magic"] === "orcie-bundle" && typeof o["createdAt"] === "string" && (o["createdAt"] as string).length <= 40
    && (o["scope"] === "agents" || o["scope"] === "team" || o["scope"] === "workspace")
    && !!inc && typeof inc === "object" && Object.keys(inc).length === 2 && typeof inc["browser"] === "boolean" && typeof inc["vault"] === "boolean";
}

/** A new header with fresh salt and the release's work factors. */
export function newHeader(meta: { createdAt: string; scope: BundleHeader["scope"]; includes: BundleHeader["includes"] }): BundleHeader {
  return { magic: "orcie-bundle", version: BUNDLE_VERSION, kdf: { name: "scrypt", N: KDF.N, r: KDF.r, p: KDF.p, salt: randomBytes(KDF.saltBytes).toString("base64url") }, ...meta };
}

const headerBytes = (h: BundleHeader) => Buffer.concat([MAGIC, Buffer.from(`${JSON.stringify(h)}\n`, "utf8")]);
const nonceOf = (i: bigint) => { const n = Buffer.alloc(12); n.writeBigUInt64BE(i, 4); return n; };
const aadOf = (hh: Buffer, i: bigint, last: boolean) => { const c = Buffer.alloc(9); c.writeBigUInt64BE(i, 0); c[8] = last ? 1 : 0; return Buffer.concat([hh, c]); };

/** Writes a bundle: the header, then `plain` cut into CHUNK_BYTES records. `out` gets the file's bytes in order. */
export async function writeBundle(passphrase: string, header: BundleHeader, plain: AsyncIterable<Buffer>, out: (b: Buffer) => unknown): Promise<void> {
  if (!passphraseOk(passphrase)) throw new Error("passphrase must be 12 to 1024 characters");
  const keys = await deriveKeys(passphrase, header.kdf);
  const hb = headerBytes(header);
  const hh = createHash("sha256").update(hb).digest();
  await out(hb);
  let i = 0n;
  let pending: Buffer = Buffer.alloc(0);
  const seal = async (piece: Buffer, last: boolean) => {
    const c = createCipheriv("aes-256-gcm", keys.stream, nonceOf(i), { authTagLength: TAG });
    c.setAAD(aadOf(hh, i, last));
    const body = Buffer.concat([c.update(piece), c.final(), c.getAuthTag()]);
    const pre = Buffer.alloc(5); pre[0] = last ? 1 : 0; pre.writeUInt32BE(body.length, 1);
    await out(Buffer.concat([pre, body]));
    i++;
  };
  for await (const b of plain) {
    pending = pending.length ? Buffer.concat([pending, b]) : b;
    // Keep at least one byte back, so the last record always carries data or is the only (empty) one.
    while (pending.length > CHUNK_BYTES) { await seal(pending.subarray(0, CHUNK_BYTES), false); pending = pending.subarray(CHUNK_BYTES); }
  }
  await seal(pending, true);
  keys.stream.fill(0); keys.vault.fill(0);
}

/** Exactly-n reads over a byte stream. */
class Reader {
  private buf: Buffer = Buffer.alloc(0);
  private done = false;
  private readonly it: AsyncIterator<Buffer>;
  constructor(src: AsyncIterable<Buffer>) { this.it = src[Symbol.asyncIterator](); }
  private async fill(n: number) {
    while (this.buf.length < n && !this.done) {
      const r = await this.it.next();
      if (r.done) this.done = true; else this.buf = this.buf.length ? Buffer.concat([this.buf, r.value]) : r.value;
    }
  }
  async take(n: number): Promise<Buffer | null> { await this.fill(n); if (this.buf.length < n) return null; const o = this.buf.subarray(0, n); this.buf = this.buf.subarray(n); return o; }
  async line(max: number): Promise<Buffer | null> {
    for (;;) {
      const nl = this.buf.indexOf(0x0a);
      if (nl >= 0) { const o = this.buf.subarray(0, nl); this.buf = this.buf.subarray(nl + 1); return o; }
      if (this.buf.length > max || this.done) return null;
      await this.fill(this.buf.length + 1);
    }
  }
  async atEnd(): Promise<boolean> { await this.fill(1); return this.buf.length === 0; }
}

/**
 * Opens a bundle: the header is checked (magic, version, KDF bounds) before any key is derived, then each record is decrypted
 * and handed on only after its tag passed. The generator throws BundleError on any failure, including a stream that ends
 * without its last record or has bytes after it, so a caller must treat what it got as untrusted until the generator ends.
 */
export async function readBundle(passphrase: string, src: AsyncIterable<Buffer>): Promise<{ header: BundleHeader; keys: BundleKeys; plain: AsyncGenerator<Buffer> }> {
  const r = new Reader(src);
  const magic = await r.take(MAGIC.length);
  if (!magic || !magic.equals(MAGIC)) throw new BundleError("not_a_bundle");
  const line = await r.line(HEADER_MAX);
  if (!line) throw new BundleError("not_a_bundle");
  let h: unknown;
  try { h = JSON.parse(line.toString("utf8")); } catch { throw new BundleError("not_a_bundle"); }
  if (h && typeof h === "object" && (h as Record<string, unknown>)["version"] !== BUNDLE_VERSION) throw new BundleError("version_unsupported");
  if (!h || typeof h !== "object" || !kdfOk((h as Record<string, unknown>)["kdf"])) throw new BundleError("kdf_out_of_bounds");
  if (!headerOk(h)) throw new BundleError("not_a_bundle");
  const header = h;
  if (!passphraseOk(passphrase)) throw new BundleError(DAMAGED);
  const keys = await deriveKeys(passphrase, header.kdf);
  const hh = createHash("sha256").update(Buffer.concat([MAGIC, line, Buffer.from("\n")])).digest();
  async function* plain(): AsyncGenerator<Buffer> {
    for (let i = 0n; ; i++) {
      const pre = await r.take(5);
      if (!pre) throw new BundleError(DAMAGED); // ended without the last record
      const flag = pre[0]!, len = pre.readUInt32BE(1);
      if (flag > 1 || len < TAG || len > CHUNK_BYTES + TAG) throw new BundleError(DAMAGED);
      const body = await r.take(len);
      if (!body) throw new BundleError(DAMAGED);
      let out: Buffer;
      try {
        const d = createDecipheriv("aes-256-gcm", keys.stream, nonceOf(i), { authTagLength: TAG });
        d.setAAD(aadOf(hh, i, flag === 1));
        d.setAuthTag(body.subarray(len - TAG));
        out = Buffer.concat([d.update(body.subarray(0, len - TAG)), d.final()]);
      } catch { throw new BundleError(DAMAGED); }
      if (flag === 1) {
        if (!(await r.atEnd())) throw new BundleError(DAMAGED); // bytes after the last record
        if (out.length) yield out;
        return;
      }
      yield out;
    }
  }
  return { header, keys, plain: plain() };
}
