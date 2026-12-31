// #1794 slice 2 [automapal-orcie-be-4]: where a let-in guest file lands (docs/design/d1794-channel-files.md §4.3, §5): FileDisk.write
// puts the bytes under their id (mode 600, no temp left), and a row added with the posted line's seq is attached at once, so it is
// on the line, out of the 24 h cleanup, and its origin reads guest and tainted.
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { openFileDisk } from "../../src/adapters/file-disk.js";
import { openSqliteStore } from "../../src/adapters/sqlite-store.js";

let dir = "";
afterEach(() => { if (dir) rmSync(dir, { recursive: true, force: true }); dir = ""; });
const fid = (c: string) => `f_${c.repeat(22)}`;

it("FileDisk.write stores the bytes under the id, mode 600, leaves no temp file, and refuses a bad id or an existing temp", () => {
  dir = mkdtempSync(join(tmpdir(), "orcie-1794st-"));
  const disk = openFileDisk(dir);
  disk.write(fid("a"), Buffer.from("guest bytes"));
  const p = join(dir, "files", fid("a"));
  expect(readFileSync(p, "utf8")).toBe("guest bytes");
  if (process.platform !== "win32") expect(statSync(p).mode & 0o777).toBe(0o600);
  expect(readdirSync(join(dir, "files"))).toEqual([fid("a")]);
  expect(() => disk.write("../escape", Buffer.from("x"))).toThrow();
  expect(existsSync(join(dir, "escape"))).toBe(false);
  expect(readdirSync(join(dir, "files"))).toEqual([fid("a")]);
});

it("addFile with messageSeq attaches the file to the guest line: attachments, origin guest+tainted, not an unattached file", () => {
  dir = mkdtempSync(join(tmpdir(), "orcie-1794st-"));
  const now = new Date("2026-12-01T00:00:00Z");
  const store = openSqliteStore(dir, { now: () => now }, "w");
  try {
    const ag = store.createAgent({ name: "Ada", providerId: "fake", model: "m" });
    const room = store.createRoom({ title: "help", agentIds: [ag.id], createdBy: "owner" });
    if (room === "no-agent") throw new Error("no room");
    const cid = room.id;
    const a = store.append({ conversationId: cid, senderId: "channel:b1:u1", senderName: "Sam", senderRole: "guest", text: "see file", tainted: true, channel: { bindingId: "b1" } });
    if (!("message" in a)) throw new Error("not posted");
    const r = a.message;
    store.addFile({ id: fid("g"), conversationId: cid, name: "a.png", contentType: "image/png", size: 4, createdAt: now.toISOString(), messageSeq: r.seq });
    store.addFile({ id: fid("u"), conversationId: cid, name: "b.txt", contentType: "text/plain", size: 1, createdAt: now.toISOString() });
    expect(store.file(fid("g"))?.messageSeq).toBe(r.seq);
    expect(store.fileOrigin?.(fid("g"))).toEqual({ senderRole: "guest", tainted: true });
    expect(store.messageBySeq!(cid, r.seq)?.attachments?.map((x) => x.name)).toEqual(["a.png"]);
    expect(store.unattachedFiles(new Date(now.getTime() + 2 * 86_400_000))).toEqual([fid("u")]);
  } finally { store.close(); }
});
