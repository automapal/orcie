// #568: the manifest of browser downloads kept in an agent's storage. Taint is on while an agent has any row.
// Author: automapal-orcie-be-4.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openSqliteDownloads, type DownloadStore } from "../../src/adapters/sqlite-downloads.js";

let dir: string; let s: DownloadStore;
const at = new Date("2026-12-21T10:00:00Z");
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "dl-")); s = openSqliteDownloads(dir); });
afterEach(() => { s.close(); rmSync(dir, { recursive: true, force: true }); });

describe("download manifest", () => {
  it("has no rows to begin with", () => { expect(s.has("a1")).toBe(false); expect(s.list("a1")).toEqual([]); });
  it("records a file and reports it", () => {
    s.add("a1", { name: "r.pdf", size: 10, sha256: "ab" }, at);
    expect(s.has("a1")).toBe(true); expect(s.has("a2")).toBe(false);
    expect(s.list("a1")).toEqual([{ name: "r.pdf", size: 10, sha256: "ab", savedAt: at.toISOString(), type: "application/pdf" }]);
  });
  it("#568: lists the source URL when known and a type from the extension (unknown is octet-stream)", () => {
    s.add("a1", { name: "r.CSV", size: 1, sha256: "a", url: "https://ex.test/r.csv" }, at); s.add("a1", { name: "blob", size: 1, sha256: "b" }, at);
    expect(s.list("a1")).toEqual([
      { name: "blob", size: 1, sha256: "b", savedAt: at.toISOString(), type: "application/octet-stream" },
      { name: "r.CSV", size: 1, sha256: "a", savedAt: at.toISOString(), type: "text/csv", url: "https://ex.test/r.csv" },
    ]);
  });
  it("keys on (agent, name): the same name twice is one row, another agent is separate", () => {
    s.add("a1", { name: "r.pdf", size: 10, sha256: "ab" }, at);
    s.add("a1", { name: "r.pdf", size: 20, sha256: "cd" }, at);
    s.add("a2", { name: "r.pdf", size: 5, sha256: "ef" }, at);
    expect(s.list("a1")).toHaveLength(1); expect(s.list("a1")[0]!.size).toBe(20); expect(s.list("a2")).toHaveLength(1);
  });
  it("clear deletes only that agent's rows and returns the count", () => {
    s.add("a1", { name: "x", size: 1, sha256: "a" }, at); s.add("a1", { name: "y", size: 1, sha256: "b" }, at); s.add("a2", { name: "x", size: 1, sha256: "a" }, at);
    expect(s.clear("a1")).toBe(2); expect(s.has("a1")).toBe(false); expect(s.has("a2")).toBe(true); expect(s.clear("a1")).toBe(0);
  });
  it("survives a reopen", () => {
    s.add("a1", { name: "x", size: 1, sha256: "a" }, at); s.close(); s = openSqliteDownloads(dir);
    expect(s.has("a1")).toBe(true);
  });
  it("the per-file cap is 100 MB until set, then kept across a reopen, and refuses nonsense", () => {
    expect(s.maxMb()).toBe(100);
    s.setMaxMb(250); s.close(); s = openSqliteDownloads(dir);
    expect(s.maxMb()).toBe(250);
    for (const bad of [0, -1, Number.NaN, 1.5, Number.MAX_VALUE]) expect(() => s.setMaxMb(bad)).toThrow();
    expect(s.maxMb()).toBe(250);
    s.setMaxMb(20_000); expect(s.maxMb()).toBe(20_000); // #633: the server bounds it by the browser disk, not the store
  });
  it("#633: download asks are kept per agent by request id until dropped", () => {
    s.addAsk(7, "a1", { url: "https://ex.test/b", name: "b.iso", size: 5 }); s.addAsk(3, "a1", { url: "https://ex.test/a", name: "a.iso", size: 4 }); s.addAsk(9, "a2", { url: "https://x", name: "x", size: 1 });
    expect(s.asksFor("a1").map((a) => a.requestId)).toEqual([3, 7]);
    expect(s.ask(7)).toEqual({ requestId: 7, agentId: "a1", url: "https://ex.test/b", name: "b.iso", size: 5 });
    s.dropAsk(7); expect(s.ask(7)).toBeUndefined(); expect(s.asksFor("a1")).toHaveLength(1);
    s.close(); s = openSqliteDownloads(dir); expect(s.asksFor("a2")).toHaveLength(1);
  });
});
