// [automapal-orcie-be]
import { gzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { readTar } from "../src/tar.js";
import { safePath } from "../src/paths.js";
import { header, paxBody, tar } from "./tarfix.js";

const code = (b: Uint8Array): string => { const r = readTar(b); return r.ok ? "ok" : r.code; };

describe("safePath", () => {
  it.each([["./a/b.js", "a/b.js"], ["a.js", "a.js"], ["dir/x-y_z.txt", "dir/x-y_z.txt"]])("keeps %j as %j", (p, out) => expect(safePath(p)).toBe(out));
  it.each(["", "/etc/passwd", "../x", "a/../../x", "a/./b", "a//b", "a\\b", "C:x", "a\nb", ".", "a/", "x".repeat(256)])("refuses %j", (p) => expect(safePath(p)).toBeUndefined());
});

describe("readTar", () => {
  it("reads files and directories, POSIX prefix joined", () => {
    const r = readTar(tar([{ name: "a/", type: "5" }, { name: "a/b.txt", data: "hi" }, { name: "c.js", prefix: "deep/er", data: "x" }, { name: "deep/", type: "5" }]));
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.files.map((f) => [f.path, f.size, Buffer.from(f.data).toString()])).toEqual([["a/b.txt", 2, "hi"], ["deep/er/c.js", 1, "x"]]);
      expect(r.dirs).toEqual(expect.arrayContaining(["a", "deep"]));
    }
  });

  it("accepts GNU magic, pax paths and a git 'g' comment", () => {
    const long = `${"d".repeat(120)}/main.js`;
    const pax = paxBody({ path: long });
    const g = paxBody({ comment: "0123abcd" });
    const r = readTar(tar([
      { name: "pax_global_header", type: "g", data: g },
      { name: "PaxHeaders/x", type: "x", data: pax },
      { name: "short", data: "ok" },
      { name: "gnu.txt", data: "g", magic: "gnu" },
    ]));
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.files.map((f) => f.path)).toEqual([long, "gnu.txt"]);
  });

  it("reads gzip, and refuses bad gzip and a gzip bomb", () => {
    expect(code(gzipSync(tar([{ name: "a.txt", data: "x" }])))).toBe("ok");
    expect(code(new Uint8Array([0x1f, 0x8b, 8, 0, 0, 0, 0, 0, 0, 3, 1, 2, 3]))).toBe("gzip_invalid");
    expect(code(gzipSync(new Uint8Array(37 * 1024 * 1024)))).toBe("too_large");
  });

  it("refuses unsafe paths", () => {
    expect(code(tar([{ name: "/etc/passwd", data: "x" }]))).toBe("path_invalid");
    expect(code(tar([{ name: "../evil.js", data: "x" }]))).toBe("path_invalid");
    expect(code(tar([{ name: "a/../../evil.js", data: "x" }]))).toBe("path_invalid");
    expect(code(tar([{ name: "PaxHeaders/x", type: "x", data: paxBody({ path: "../../x" }) }, { name: "x", data: "1" }]))).toBe("path_invalid");
  });

  it("refuses links, GNU long names, devices and sparse files", () => {
    expect(code(tar([{ name: "l", type: "2", linkname: "/etc/passwd" }]))).toBe("link");
    expect(code(tar([{ name: "h", type: "1", linkname: "a" }]))).toBe("link");
    expect(code(tar([{ name: "PaxHeaders/x", type: "x", data: paxBody({ linkpath: "/etc" }) }, { name: "x", data: "" }]))).toBe("link");
    expect(code(tar([{ name: "././@LongLink", type: "L", data: "long/name\0" }, { name: "x", data: "" }]))).toBe("tar_unsupported");
    expect(code(tar([{ name: "dev", type: "3" }]))).toBe("tar_unsupported");
    expect(code(tar([{ name: "fifo", type: "6" }]))).toBe("tar_unsupported");
    expect(code(tar([{ name: "PaxHeaders/x", type: "x", data: paxBody({ "GNU.sparse.size": "10" }) }, { name: "x", data: "" }]))).toBe("tar_unsupported");
    expect(code(tar([{ name: "g", type: "g", data: paxBody({ path: "x" }) }, { name: "x", data: "" }]))).toBe("tar_unsupported");
  });

  it("refuses duplicates and file/directory conflicts", () => {
    expect(code(tar([{ name: "a", data: "1" }, { name: "./a", data: "2" }]))).toBe("duplicate_path");
    expect(code(tar([{ name: "a", data: "1" }, { name: "a/", type: "5" }]))).toBe("path_conflict");
    expect(code(tar([{ name: "a/", type: "5" }, { name: "a", data: "1" }]))).toBe("path_conflict");
    expect(code(tar([{ name: "a", data: "1" }, { name: "a/b", data: "2" }]))).toBe("path_conflict");
    expect(code(tar([{ name: "a/b", data: "2" }, { name: "a", data: "1" }]))).toBe("path_conflict");
  });

  it("refuses paths that one case- or normalisation-insensitive disk would unpack into one (PR 1462 review)", () => {
    expect(code(tar([{ name: "lib/a.js", data: "1" }, { name: "lib/A.js", data: "2" }]))).toBe("path_case_conflict");
    // A parent folder that differs only in case, whether the folder is implied or has its own entry.
    expect(code(tar([{ name: "lib/a.js", data: "1" }, { name: "Lib/b.js", data: "2" }]))).toBe("path_case_conflict");
    expect(code(tar([{ name: "LIB/", type: "5" }, { name: "lib/b.js", data: "2" }]))).toBe("path_case_conflict");
    // A file and a folder that differ only in case.
    expect(code(tar([{ name: "Main", data: "1" }, { name: "main/x.js", data: "2" }]))).toBe("path_case_conflict");
    // NFC é vs NFD e + U+0301, and ß vs SS.
    expect(code(tar([{ name: "caf\u00e9.js", data: "1" }, { name: "cafe\u0301.js", data: "2" }]))).toBe("path_case_conflict");
    expect(code(tar([{ name: "stra\u00dfe.js", data: "1" }, { name: "STRASSE.js", data: "2" }]))).toBe("path_case_conflict");
    // The same folder written twice, or as an entry and as a parent, is still fine.
    const ok = readTar(tar([{ name: "lib/", type: "5" }, { name: "lib/", type: "5" }, { name: "lib/a.js", data: "1" }, { name: "lib/b.js", data: "2" }]));
    expect(ok.ok).toBe(true);
  });

  it("refuses broken framing", () => {
    expect(code(tar([{ name: "a", data: "1", badSum: true }]))).toBe("tar_checksum");
    expect(code(tar([{ name: "a", data: "1" }], { end: false }))).toBe("tar_truncated");
    expect(code(tar([{ name: "a", data: "1" }], { end: new Uint8Array(1024).fill(1, 1023) }))).toBe("tar_trailing");
    expect(code(tar([{ name: "a", data: "1" }]).subarray(0, 1000))).toBe("tar_invalid");
    expect(code(tar([{ name: "a", size: 4096, data: "1" }]))).toBe("tar_truncated");
    const old = header({ name: "a" });
    old.fill(0, 257, 265);
    let sum = 0;
    for (let i = 0; i < 512; i++) sum += i >= 148 && i < 156 ? 0x20 : old[i]!;
    old.set(Buffer.from(`${sum.toString(8).padStart(6, "0")}\0`), 148);
    expect(code(Buffer.concat([old, new Uint8Array(1024)]))).toBe("tar_format");
  });

  it("refuses a directory with a size, and files over the unpacked cap", () => {
    expect(code(tar([{ name: "d/", type: "5", data: "x" }]))).toBe("tar_invalid");
    const big = new Uint8Array(11 * 1024 * 1024);
    expect(code(tar([{ name: "a", data: big }, { name: "b", data: big }]))).toBe("too_large");
  });

  it("refuses too many entries", () => {
    const ents = Array.from({ length: 10_001 }, (_, i) => ({ name: `f${i}`, data: "" }));
    expect(code(tar(ents))).toBe("too_many_entries");
  });
});
