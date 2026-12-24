import { lstatSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, mkdirSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import * as crypto from "node:crypto";
import { BundleError, deriveKeys, kdfOk, newHeader, readBundle, writeBundle } from "../../src/domain/bundle-format.js";
import { memberPathOk, pack, unpack, type PackMember } from "../../src/domain/bundle-archive.js";
import { CHUNK_BYTES, KDF_LIMITS } from "@orcie/contract";

// D131 slice 1 (design `docs/design/d131-export-import.md` § The file, § Import checks 1-2; QA on f79adf80 and 85914a30).

const PASS = "correct horse battery staple";
const meta = { createdAt: "2026-12-16T20:00:00.000Z", scope: "agents" as const, includes: { browser: false, vault: false } };
async function* chunks(...bs: Buffer[]) { for (const b of bs) yield b; }
const write = async (plain: Buffer[], pass = PASS, header = newHeader(meta)) => { const out: Buffer[] = []; await writeBundle(pass, header, chunks(...plain), (b) => out.push(b)); return Buffer.concat(out); };
const readAll = async (file: Buffer, pass = PASS) => { const b = await readBundle(pass, chunks(file)); const got: Buffer[] = []; for await (const p of b.plain) got.push(p); return { header: b.header, plain: Buffer.concat(got) }; };
const code = async (p: Promise<unknown>) => { try { await p; return "ok"; } catch (e) { return e instanceof BundleError ? e.code : `other: ${String(e)}`; } };
/** The records after the header, as [offset, length] in the file. */
function records(file: Buffer): Array<[number, number]> {
  let at = file.indexOf(0x0a, "orcie-bundle\n".length) + 1;
  const out: Array<[number, number]> = [];
  while (at < file.length) { const len = file.readUInt32BE(at + 1); out.push([at, 5 + len]); at += 5 + len; }
  return out;
}

describe("D131 bundle format: the encrypted stream", () => {
  it("round trip over several records, with the header in clear holding no name or secret", { timeout: 20_000 }, async () => {
    const big = crypto.randomBytes(CHUNK_BYTES * 2 + 123);
    const file = await write([big.subarray(0, 1000), big.subarray(1000)]);
    expect(records(file).length).toBe(3);
    expect(file.includes(Buffer.from(PASS))).toBe(false);
    expect(file.subarray(0, 300).toString("utf8")).not.toMatch(/horse|vault":true/);
    const r = await readAll(file);
    expect(r.plain.equals(big)).toBe(true);
    expect(r.header.scope).toBe("agents");
    // An empty stream is one (empty) last record.
    expect((await readAll(await write([]))).plain.length).toBe(0);
  });

  it("a wrong passphrase and any damage give the same code; a changed header, a flipped byte or tag, dropped, repeated, reordered or truncated records, no last record, bytes after it (mutation: no flag in the AAD; the counter is also the nonce, so dropping it from the AAD alone is equivalent)", { timeout: 60_000 }, async () => {
    const file = await write([crypto.randomBytes(CHUNK_BYTES * 2 + 10)]);
    const recs = records(file);
    const hdrEnd = recs[0]![0];
    const part = (i: number) => file.subarray(recs[i]![0], recs[i]![0] + recs[i]![1]);
    const head = file.subarray(0, hdrEnd);
    const flip = (at: number) => { const f = Buffer.from(file); f[at]! ^= 1; return f; };
    const h = head.toString("utf8").replace('"scope":"agents"', '"scope":"team"');
    const cases: Record<string, Buffer> = {
      "header changed": Buffer.concat([Buffer.from(h, "utf8"), file.subarray(hdrEnd)]),
      "byte in a record": flip(recs[1]![0] + 20),
      "byte in a tag": flip(recs[1]![0] + recs[1]![1] - 1),
      "record dropped": Buffer.concat([head, part(0), part(2)]),
      "record repeated": Buffer.concat([head, part(0), part(0), part(1), part(2)]),
      "records reordered": Buffer.concat([head, part(1), part(0), part(2)]),
      "no last record": Buffer.concat([head, part(0), part(1)]),
      "truncated inside a record": file.subarray(0, file.length - 7),
      "bytes after the last": Buffer.concat([file, Buffer.from([0])]),
      "last flag moved": (() => { const f = Buffer.from(file); f[recs[2]![0]] = 0; f[recs[1]![0]] = 1; return f; })(),
      // The truncation the flag in the AAD stops: drop the real last record and mark the one before it last.
      "cut short, earlier record flagged last": (() => { const p1 = Buffer.from(part(1)); p1[0] = 1; return Buffer.concat([head, part(0), p1]); })(),
    };
    for (const [name, f] of Object.entries(cases)) expect(await code(readAll(f)), name).toBe("wrong_passphrase_or_damaged");
    expect(await code(readAll(file, "another passphrase entirely"))).toBe("wrong_passphrase_or_damaged");
    expect(await code(readAll(file))).toBe("ok");
  });

  it("not a bundle, another version, and KDF work factors outside the bounds are refused before scrypt runs (QA: N at most 2^18, maxmem to match)", async () => {
    const file = await write([Buffer.from("x")]);
    // ESM exports can't be spied on, so: one real key derivation takes longer than all of these refusals together.
    const t0 = performance.now(); await deriveKeys(PASS, newHeader(meta).kdf); const oneKdf = performance.now() - t0;
    const t1 = performance.now();
    const withHeader = (edit: (h: Record<string, unknown>) => void) => {
      const nl = file.indexOf(0x0a, 13);
      const h = JSON.parse(file.subarray(13, nl).toString("utf8")) as Record<string, unknown>;
      edit(h);
      return Buffer.concat([file.subarray(0, 13), Buffer.from(`${JSON.stringify(h)}\n`), file.subarray(nl + 1)]);
    };
    expect(await code(readAll(Buffer.from("PK\u0003\u0004 not a bundle")))).toBe("not_a_bundle");
    expect(await code(readAll(withHeader((h) => { h["version"] = 2; })))).toBe("version_unsupported");
    for (const k of [{ N: 65536 }, { N: 524288 }, { N: 131073 }, { r: 16 }, { p: 5 }, { p: 0 }, { salt: "short" }, { extra: 1 }]) {
      expect(await code(readAll(withHeader((h) => { Object.assign(h["kdf"] as object, k); }))), JSON.stringify(k)).toBe("kdf_out_of_bounds");
    }
    expect(performance.now() - t1).toBeLessThan(oneKdf);
    expect(KDF_LIMITS.maxN).toBe(262144);
    expect(kdfOk({ name: "scrypt", N: 262144, r: 8, p: 1, salt: crypto.randomBytes(16).toString("base64url") })).toBe(true);
  });

  it("the stream key and the vault key differ, and a passphrase under 12 characters can't write a bundle", async () => {
    const h = newHeader(meta);
    const k = await deriveKeys(PASS, h.kdf);
    expect(k.stream.equals(k.vault)).toBe(false);
    await expect(writeBundle("too short", h, chunks(), () => undefined)).rejects.toThrow(/12/);
    // NFC: the same passphrase typed composed or decomposed opens the same bundle.
    const file = await write([Buffer.from("x")], "café au lait, s'il vous");
    expect((await readAll(file, "café au lait, s'il vous")).plain.toString()).toBe("x");
  });
});

describe("D131 bundle archive: unpack checks", () => {
  let dirs: string[] = [];
  afterEach(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); dirs = []; });
  const fresh = () => { const d = mkdtempSync(join(tmpdir(), "orcie-d131-")); dirs.push(d); return d; };
  const archive = async (members: PackMember[]) => { const out: Buffer[] = []; for await (const b of pack(members)) out.push(b); return Buffer.concat(out); };
  const unpackCode = async (a: Buffer, root = fresh(), maxTotal = 1 << 30) => code(unpack(chunks(a), root, { maxTotal }));
  /** A hand-made member frame, for what pack() refuses to write. */
  const member = (h: object, data = Buffer.alloc(0)) => { const j = Buffer.from(JSON.stringify(h)); const p = Buffer.alloc(5); p.write("M", 0); p.writeUInt32BE(j.length, 1); return Buffer.concat([p, j, data]); };
  const trailer = (members: object[]) => { const j = Buffer.from(JSON.stringify({ version: 1, members })); const p = Buffer.alloc(5); p.write("E", 0); p.writeUInt32BE(j.length, 1); return Buffer.concat([p, j]); };
  const sha = (b: Buffer) => crypto.createHash("sha256").update(b).digest("hex");

  it("round trip: folders and files land with masked modes (0755 folders and executables, 0644 files), whatever the bundle asked", async () => {
    const a = await archive([{ path: "agents/a1", type: "dir" }, { path: "agents/a1/notes.md", type: "file", data: Buffer.from("hello") },
      { path: "agents/a1/bin/run.sh", type: "file", exec: true, data: Buffer.from("#!/bin/sh\n") }, { path: "rows/agents.jsonl", type: "file", size: 3, data: chunks(Buffer.from("a"), Buffer.from("bc")) }]);
    const root = fresh();
    expect(await unpack(chunks(a), root, { maxTotal: 1000 })).toEqual({ files: 3, bytes: 18 });
    expect(readFileSync(join(root, "agents/a1/notes.md"), "utf8")).toBe("hello");
    expect(statSync(join(root, "agents/a1/notes.md")).mode & 0o7777).toBe(0o644);
    expect(statSync(join(root, "agents/a1/bin/run.sh")).mode & 0o7777).toBe(0o755);
    expect(statSync(join(root, "agents/a1/bin")).mode & 0o7777).toBe(0o755);
    // A header asking for setuid or a mode of its own is refused outright (no "mode" key exists).
    expect(await unpackCode(Buffer.concat([member({ path: "x", type: "file", size: 0, mode: 0o4777 }), trailer([])]))).toBe("bad_entry");
  });

  it("refuses ../, absolute paths, empty or dot segments, NUL, backslashes, and any member kind but file or dir (links, devices) (mutation: drop memberPathOk)", async () => {
    for (const p of ["../x", "a/../../x", "/etc/passwd", "a//b", "./a", "a/.", "a\u0000b", "a\nb", "a\u001bb", "a\u007fb", "a\u0085b", "a\ud800b", "", "a/" + "b".repeat(256), "a/" + "\u00e9".repeat(128)]) {
      expect(memberPathOk(p), JSON.stringify(p)).toBe(false);
      const root = fresh();
      expect(await unpackCode(Buffer.concat([member({ path: p, type: "file", size: 1 }, Buffer.from("x")), trailer([{ path: p, type: "file", size: 1, sha256: sha(Buffer.from("x")) }])]), root), JSON.stringify(p)).toBe("bad_entry");
    }
    for (const type of ["symlink", "link", "hardlink", "char", "fifo"]) {
      expect(await unpackCode(Buffer.concat([member({ path: "a", type, size: 0, target: "/etc" }), trailer([])])), type).toBe("bad_entry");
    }
  });

  it("QA on a5210763: names with a space, an umlaut, an emoji or a backslash pack and unpack (mutation: the old ASCII-only segment rule)", async () => {
    const names = ["my notes.txt", "Gr\u00fc\u00dfe/\u00fcber.md", "\ud83d\ude80 launch.txt", "a\\b", "\u00e9".repeat(127)];
    for (const n of names) expect(memberPathOk(n), n).toBe(true);
    const root = fresh();
    await unpack(chunks(await archive(names.map((n, i) => ({ path: n, type: "file" as const, data: Buffer.from(`f${i}`) })))), root, { maxTotal: 1000 });
    names.forEach((n, i) => expect(readFileSync(join(root, ...n.split("/")), "utf8"), n).toBe(`f${i}`));
  });

  it("never follows or overwrites what is already there: a symlinked parent or an existing file is refused (mutation: drop O_EXCL|O_NOFOLLOW or the parent lstat)", async () => {
    const outside = fresh();
    const root = fresh();
    symlinkSync(outside, join(root, "agents"));
    const a = await archive([{ path: "agents/evil.txt", type: "file", data: Buffer.from("x") }]);
    expect(await unpackCode(a, root)).toBe("bad_entry");
    expect(existsSync(join(outside, "evil.txt"))).toBe(false);
    const root2 = fresh();
    symlinkSync(join(outside, "target"), join(root2, "f"));
    expect(await unpackCode(await archive([{ path: "f", type: "file", data: Buffer.from("x") }]), root2)).toBe("bad_entry");
    expect(existsSync(join(outside, "target"))).toBe(false);
    expect(lstatSync(join(root2, "f")).isSymbolicLink()).toBe(true);
  });

  it("sizes: a member bigger or smaller than its header, a total over the cap (too_large), and a manifest that doesn't match what was unpacked", async () => {
    const x = Buffer.from("xyz");
    const ok = (extra: Buffer[] = [], man: object[] = [{ path: "f", type: "file", size: 3, sha256: sha(x) }]) => Buffer.concat([member({ path: "f", type: "file", size: 3 }, x), ...extra, trailer(man)]);
    expect(await unpackCode(ok())).toBe("ok");
    expect(await unpackCode(Buffer.concat([member({ path: "f", type: "file", size: 5 }, x), trailer([])]))).toBe("bad_entry"); // runs into the trailer
    expect(await unpackCode(ok(), fresh(), 2)).toBe("too_large");
    expect(await unpackCode(ok([], [{ path: "f", type: "file", size: 3, sha256: sha(Buffer.from("abc")) }]))).toBe("bad_entry"); // hash
    expect(await unpackCode(ok([], []))).toBe("bad_entry"); // a member the manifest doesn't list
    expect(await unpackCode(ok([], [{ path: "f", type: "file", size: 3, sha256: sha(x) }, { path: "g", type: "file", size: 0 }]))).toBe("bad_entry"); // one it lists but never came
    expect(await unpackCode(Buffer.concat([member({ path: "f", type: "file", size: 3 }, x), member({ path: "f", type: "file", size: 3 }, x), trailer([])]))).toBe("bad_entry"); // twice
    expect(await unpackCode(ok().subarray(0, 10))).toBe("bad_entry"); // no trailer
    expect(await unpackCode(Buffer.concat([ok(), Buffer.from("M")]))).toBe("bad_entry"); // bytes after it
  });

  it("whole path: pack -> writeBundle -> readBundle -> unpack", { timeout: 20_000 }, async () => {
    const data = crypto.randomBytes(200_000);
    const out: Buffer[] = [];
    await writeBundle(PASS, newHeader(meta), pack([{ path: "agents/a1/data.bin", type: "file", data }]), (b) => out.push(b));
    const b = await readBundle(PASS, chunks(Buffer.concat(out)));
    const root = fresh();
    mkdirSync(join(root, "u"));
    await unpack(b.plain, join(root, "u"), { maxTotal: 1 << 30 });
    expect(readFileSync(join(root, "u/agents/a1/data.bin")).equals(data)).toBe(true);
  });
});
