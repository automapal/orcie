// #85: file bytes on disk with no files row (an upload cut off between writing its bytes and its row) are removed by the file
// sweep once an hour old; bytes with a row, in this workspace or another, and young orphans stay. Author: automapal-orcie-be-2
import { existsSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { openFileDisk } from "../../src/adapters/file-disk.js";
import { openSqliteStore } from "../../src/adapters/sqlite-store.js";
import { ownerSession } from "../../test-support/browser-auth.js";

let dir = ""; let srv: RunningServer | undefined;
afterEach(async () => { await srv?.stop(); srv = undefined; if (dir) rmSync(dir, { recursive: true, force: true }); });

const id = (c: string) => `f_${c.repeat(22)}`;
const twoHoursAgo = () => new Date(Date.now() - 2 * 3600_000);
const write = (fid: string, old: boolean) => {
  const p = join(dir, "files", fid);
  writeFileSync(p, "bytes", { mode: 0o600 });
  if (old) utimesSync(p, twoHoursAgo(), twoHoursAgo());
  return p;
};

it("start-up sweep: an hour-old orphan goes; a young orphan, an uploaded file, another workspace's file and temp names stay", async () => {
  dir = mkdtempSync(join(tmpdir(), "orcie-d85-"));
  srv = await startServer({ port: 0, dataDir: dir, testLogin: true });
  const s = await ownerSession(srv.url, dir, false);
  const up = await fetch(`${srv.url}/api/files?conversationId=dm-echo`, { method: "POST", body: new Uint8Array(Buffer.from("hello")), headers: { cookie: s.cookie, "x-csrf-token": s.csrf, "content-type": "application/octet-stream" } });
  expect(up.status).toBe(201);
  const kept = (await up.json() as { id: string }).id;
  await srv.stop(); srv = undefined;

  // Another workspace in the same data folder has a row for its own file.
  const other = openSqliteStore(dir, { now: () => new Date() }, "other");
  other.addFile({ id: id("o"), conversationId: "dm-x", name: "o.txt", contentType: "text/plain", size: 5, createdAt: new Date().toISOString() });
  other.close();

  mkdirSync(join(dir, "files"), { recursive: true });
  utimesSync(join(dir, "files", kept), twoHoursAgo(), twoHoursAgo());
  const orphan = write(id("a"), true), young = write(id("b"), false), others = write(id("o"), true), stray = write("notes.txt", true);

  srv = await startServer({ port: 0, dataDir: dir, testLogin: true }); // sweeps at start
  expect(existsSync(orphan)).toBe(false);
  expect([existsSync(young), existsSync(others), existsSync(stray), existsSync(join(dir, "files", kept))]).toEqual([true, true, true, true]);
});

it("idsOlderThan lists only committed file ids older than the cut", () => {
  dir = mkdtempSync(join(tmpdir(), "orcie-d85d-"));
  const disk = openFileDisk(dir);
  write(id("a"), true); write(id("b"), false); write("notes.txt", true); write(".up-0123456789abcdef", true);
  expect(disk.idsOlderThan(new Date(Date.now() - 3600_000))).toEqual([id("a")]);
});
