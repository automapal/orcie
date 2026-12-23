// #568: the sidecar's download handling (packages/browser/src/downloads.mjs): per-file cap, safe names, collisions.
import { rmSync, mkdirSync, mkdtempSync, existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createDownloads, safeName } from "../../../browser/src/downloads.mjs";

const setup = (maxBytes = 100) => {
  const dir = mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), "dl-"));
  const saved: { name: string; size: number }[] = [];
  const refused: unknown[] = [];
  const cancelled: string[] = [];
  const d = createDownloads({ dir, maxBytes, cancel: (g) => cancelled.push(g), onSaved: (f) => saved.push(f), onRefused: (f) => refused.push(f) });
  return { dir, saved, refused, cancelled, d };
};

describe("safeName", () => {
  it("keeps only a basename and drops leading dots and control characters", () => {
    expect(safeName("../../etc/passwd")).toBe("passwd");
    expect(safeName("C:\\x\\y\\evil.exe")).toBe("evil.exe");
    expect(safeName(".bashrc")).toBe("bashrc");
    expect(safeName("..")).toBe("download");
    expect(safeName("a\u0000b\nc.txt")).toBe("a_b_c.txt");
    expect(safeName(undefined)).toBe("download");
  });
  it("limits length, keeps a short extension, and numbers collisions", () => {
    const n = safeName(`${"a".repeat(300)}.pdf`);
    expect(n.length).toBe(120);
    expect(n.endsWith(".pdf")).toBe(true);
    expect(safeName("r.pdf", new Set(["r.pdf"]))).toBe("r-2.pdf");
    expect(safeName("r.pdf", new Set(["r.pdf", "r-2.pdf"]))).toBe("r-3.pdf");
    expect(safeName("README", new Set(["README"]))).toBe("README-2");
  });
});

describe("downloads cap and hand-off", () => {
  it("renames a finished file to its safe name", () => {
    const { dir, saved, d } = setup();
    d.begin({ guid: "g1", suggestedFilename: "../a.txt" });
    writeFileSync(join(dir, "g1"), "hello");
    d.progress({ guid: "g1", state: "completed", totalBytes: 5, receivedBytes: 5 });
    expect(saved).toEqual([{ name: "a.txt", size: 5 }]);
    expect(readdirSync(dir)).toEqual(["a.txt"]);
  });
  it("two downloads with one name do not overwrite each other", () => {
    const { dir, saved, d } = setup();
    for (const g of ["g1", "g2"]) { d.begin({ guid: g, suggestedFilename: "a.txt" }); writeFileSync(join(dir, g), g); d.progress({ guid: g, state: "completed" }); }
    expect(saved.map((s) => s.name)).toEqual(["a.txt", "a-2.txt"]);
  });
  it("a name freed by the server can be used again", () => {
    const { dir, saved, d } = setup();
    d.begin({ guid: "g1", suggestedFilename: "a.txt" }); writeFileSync(join(dir, "g1"), "x"); d.progress({ guid: "g1", state: "completed" });
    rmSync(join(dir, "a.txt")); d.released("a.txt");
    d.begin({ guid: "g2", suggestedFilename: "a.txt" }); writeFileSync(join(dir, "g2"), "x"); d.progress({ guid: "g2", state: "completed" });
    expect(saved.map((s) => s.name)).toEqual(["a.txt", "a.txt"]);
  });
  it("cancels at once when the length is known and over the cap", () => {
    const { dir, refused, cancelled, d } = setup(100);
    d.begin({ guid: "g1", suggestedFilename: "big.bin" });
    writeFileSync(join(dir, "g1"), "x");
    d.progress({ guid: "g1", state: "inProgress", totalBytes: 101, receivedBytes: 1 });
    expect(cancelled).toEqual(["g1"]);
    expect(refused).toEqual([{ name: "big.bin", reason: "over_cap", maxBytes: 100, size: 101 }]);
    expect(existsSync(join(dir, "g1"))).toBe(false);
  });
  it("cancels a streamed file (length unknown) as soon as received passes the cap, once", () => {
    const { dir, saved, refused, cancelled, d } = setup(100);
    d.begin({ guid: "g1", suggestedFilename: "s.bin" });
    writeFileSync(join(dir, "g1.crdownload"), "x");
    d.progress({ guid: "g1", state: "inProgress", totalBytes: 0, receivedBytes: 100 });
    expect(cancelled).toEqual([]);
    d.progress({ guid: "g1", state: "inProgress", totalBytes: 0, receivedBytes: 101 });
    d.progress({ guid: "g1", state: "inProgress", totalBytes: 0, receivedBytes: 150 });
    d.progress({ guid: "g1", state: "completed", totalBytes: 0, receivedBytes: 150 });
    expect(cancelled).toEqual(["g1"]);
    expect(refused).toHaveLength(1);
    expect(saved).toEqual([]);
    expect(readdirSync(dir)).toEqual([]);
  });
  it("refuses a completed file whose size on disk is over the cap even if progress under-reported", () => {
    const { dir, saved, refused, d } = setup(10);
    d.begin({ guid: "g1", suggestedFilename: "l.bin" });
    writeFileSync(join(dir, "g1"), "x".repeat(11));
    d.progress({ guid: "g1", state: "completed", totalBytes: 5, receivedBytes: 5 });
    expect(saved).toEqual([]);
    expect(refused).toHaveLength(1);
    expect(readdirSync(dir)).toEqual([]);
  });
  it("#633: reports the http(s) URL a file came from (refused, saved, listed), never a data: or blob: one", () => {
    const { dir, saved, refused, d } = setup(10);
    d.begin({ guid: "g1", suggestedFilename: "big.iso", url: "https://ex.test/big.iso" });
    d.progress({ guid: "g1", state: "inProgress", totalBytes: 50, receivedBytes: 1 });
    expect(refused).toEqual([{ name: "big.iso", reason: "over_cap", maxBytes: 10, url: "https://ex.test/big.iso", size: 50 }]);
    d.begin({ guid: "g2", suggestedFilename: "a.txt", url: "https://ex.test/a.txt" }); writeFileSync(join(dir, "g2"), "x"); d.progress({ guid: "g2", state: "completed" });
    d.begin({ guid: "g3", suggestedFilename: "b.txt", url: "data:text/plain,x" }); writeFileSync(join(dir, "g3"), "x"); d.progress({ guid: "g3", state: "completed" });
    expect(saved).toEqual([{ name: "a.txt", size: 1, url: "https://ex.test/a.txt" }, { name: "b.txt", size: 1 }]);
    expect(d.urlOf("a.txt")).toBe("https://ex.test/a.txt"); expect(d.urlOf("b.txt")).toBeUndefined();
    d.released("a.txt"); expect(d.urlOf("a.txt")).toBeUndefined();
  });
  it("#633: the server's limits replace the cap and the allowances; an allowance lets one download of that URL past the cap", () => {
    const { dir, saved, refused, d } = setup(10);
    expect(d.limits(20, [{ url: "https://ex.test/big", maxBytes: 100 }, { url: "ftp://x", maxBytes: 5 }, { url: "https://ex.test/n", maxBytes: 0 }])).toEqual({ maxBytes: 20, allowed: 1 });
    expect(d.maxBytes).toBe(20);
    expect(d.limits(0, "nope")).toEqual({ maxBytes: 20, allowed: 1 });
    d.begin({ guid: "g1", suggestedFilename: "big", url: "https://ex.test/big" });
    d.progress({ guid: "g1", state: "inProgress", totalBytes: 80, receivedBytes: 1 }); writeFileSync(join(dir, "g1"), "x".repeat(80)); d.progress({ guid: "g1", state: "completed" });
    expect(saved).toEqual([{ name: "big", size: 80, url: "https://ex.test/big" }]);
    d.begin({ guid: "g2", suggestedFilename: "big", url: "https://ex.test/big" });
    d.progress({ guid: "g2", state: "inProgress", totalBytes: 80, receivedBytes: 1 });
    expect(refused).toEqual([{ name: "big", reason: "over_cap", maxBytes: 20, url: "https://ex.test/big", size: 80 }]);
    expect(d.limits(30, [])).toEqual({ maxBytes: 30, allowed: 0 });
  });
  it("removes the partial file of a canceled download and ignores unknown guids", () => {
    const { dir, saved, d } = setup();
    d.begin({ guid: "g1", suggestedFilename: "a.txt" }); writeFileSync(join(dir, "g1"), "x");
    d.progress({ guid: "g1", state: "canceled" });
    d.progress({ guid: "nope", state: "completed" });
    expect(saved).toEqual([]);
    expect(readdirSync(dir)).toEqual([]);
  });
});

describe("restart safety", () => {
  it("does not overwrite a saved file the server has not copied yet", () => {
    const { dir, saved, d } = setup();
    writeFileSync(join(dir, "r.pdf"), "old");
    writeFileSync(join(dir, "g1"), "new");
    d.begin({ guid: "g1", suggestedFilename: "r.pdf" });
    d.progress({ guid: "g1", state: "completed", totalBytes: 3, receivedBytes: 3 });
    expect(saved).toEqual([{ name: "r-2.pdf", size: 3 }]);
    expect(readFileSync(join(dir, "r.pdf"), "utf8")).toBe("old");
  });
});

describe("hand-off commands", () => {
  const files = async () => await import("../../../browser/src/downloads.mjs");
  const dirWith = () => {
    const dir = mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), "ho-"));
    writeFileSync(join(dir, "a.txt"), "hello world"); writeFileSync(join(dir, ".hidden"), "x"); mkdirSync(join(dir, ".part")); mkdirSync(join(dir, "sub"));
    return dir;
  };
  it("lists only plain finished files, no dot entries or folders", async () => {
    const { listSaved } = await files();
    expect(listSaved(dirWith())).toEqual([{ name: "a.txt", size: 11 }]);
  });
  it("reads in chunks and says when the file ends", async () => {
    const { readSaved } = await files();
    const dir = dirWith();
    expect(readSaved(dir, "a.txt", 0, 5)).toEqual({ data: Buffer.from("hello").toString("base64"), offset: 0, size: 11, done: false });
    expect(readSaved(dir, "a.txt", 5, 100)).toEqual({ data: Buffer.from(" world").toString("base64"), offset: 5, size: 11, done: true });
  });
  it("refuses a name list did not return", async () => {
    const { readSaved, dropSaved } = await files();
    const dir = dirWith();
    for (const n of ["../a.txt", "a/b", ".hidden", ".part", "sub", "nope", "", "a.txt/"]) {
      expect(readSaved(dir, n, 0, 5)).toEqual({ error: "no such download" });
      expect(dropSaved(dir, n)).toEqual({ error: "no such download" });
    }
    expect(existsSync(join(dir, ".hidden"))).toBe(true);
  });
  it("drops a file and caps one chunk at 4 MB", async () => {
    const { readSaved, dropSaved, CHUNK_MAX } = await files();
    const dir = dirWith();
    expect(CHUNK_MAX).toBe(4 * 1024 * 1024);
    expect(dropSaved(dir, "a.txt")).toEqual({ ok: true });
    expect(existsSync(join(dir, "a.txt"))).toBe(false);
    writeFileSync(join(dir, "big"), Buffer.alloc(CHUNK_MAX + 10));
    expect((readSaved(dir, "big", 0, 1e9) as { data: string }).data.length).toBe(Math.ceil(CHUNK_MAX / 3) * 4);
  });
});
