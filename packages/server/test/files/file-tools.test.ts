// D63: fetch_file and share_file on the server. QA's cases: membership on every call, the turn tainted by a file the owner
// didn't upload, the rolling 2 GB per 24 h fetch cap, share_file refused in a tainted turn, at most 10 a minute, and never a
// file or caption that holds a vault password or a live token.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { afterEach, describe, expect, it } from "vitest";
import { openFileDisk } from "../../src/adapters/file-disk.js";
import { createFileTools, FETCH_BYTES_PER_24H, platformSecretCheck } from "../../src/domain/file-tools.js";
import { uploadBudget } from "../../src/domain/files.js";
import type { AuditEvent, FileIO, StoredFile, ToolContext } from "../../src/ports.js";

const A = "f_aaaaaaaaaaaaaaaaaaaaaa", B = "f_bbbbbbbbbbbbbbbbbbbbbb";
let dir = "";
afterEach(() => { if (dir) rmSync(dir, { recursive: true, force: true }); dir = ""; });

function world(o: { origin?: Record<string, { senderRole: string; tainted: boolean }>; members?: string[] } = {}) {
  dir = mkdtempSync(join(tmpdir(), "orcie-ft-"));
  const disk = openFileDisk(dir);
  let now = new Date("2026-12-06T10:00:00Z");
  const clock = { now: () => now };
  const audits: AuditEvent[] = [];
  const files = new Map<string, StoredFile>();
  const posts: Array<{ text: string; fileId: string; cid: string }> = [];
  const members = new Set(o.members ?? ["ada|c1"]);
  const put = async (id: string, cid: string, body: string, size = Buffer.byteLength(body)) => {
    const got = await disk.receive(Readable.from([Buffer.from(body)]), { maxBytes: 1e9, take: () => true });
    if (!got.ok) throw new Error("put");
    disk.commit(got.tmp, id);
    files.set(id, { id, conversationId: cid, name: "notes.txt", contentType: "text/plain", size, createdAt: now.toISOString(), messageSeq: 1 });
  };
  const tools = createFileTools({
    clock, audit: { record: (e: AuditEvent) => { audits.push(e); }, recent: () => [] } as never, disk,
    store: { file: (id) => files.get(id), fileOrigin: (id) => o.origin?.[id], addFile: (f) => { files.set(f.id, { ...f, messageSeq: null }); }, agentFileBytes: () => 0 },
    isMember: (a, c) => members.has(`${a}|${c}`),
    uploads: uploadBudget(5 * 1024 ** 3, () => 0),
    holdsSecret: (_a, t) => t.includes("hunter2-secret"),
    post: (_a, cid, text, _t, fileId) => { posts.push({ text, fileId, cid }); return true; },
  });
  const pushed: Array<{ id: string; name: string; bytes: string }> = [];
  const shared = new Map<string, string>();
  const io: FileIO = {
    async push(id, name, bytes) { pushed.push({ id, name, bytes: bytes.toString() }); return `/data/files/${id}-${name}`; },
    async pull(path) { const b = shared.get(path); if (b === undefined) throw new Error("no such file"); return { name: path.split("/").pop()!, body: Readable.from([Buffer.from(b)]) }; },
  };
  let taints = 0;
  const ctx = (over: Partial<ToolContext> = {}): ToolContext => ({ agentId: "ada", conversationId: "c1", tainted: false, taint: () => { taints++; }, ...over });
  return { tools, io, ctx, put, pushed, shared, posts, audits, members, files, taints: () => taints, advance: (ms: number) => { now = new Date(now.getTime() + ms); } };
}

describe("fetch_file", () => {
  it("saves a file of the agent's conversation into its storage; an owner's file leaves the turn clean", async () => {
    const w = world({ origin: { [A]: { senderRole: "owner", tainted: false } } });
    await w.put(A, "c1", "hello");
    const c = w.ctx();
    expect(await w.tools.call(c, "fetch_file", { id: A }, w.io)).toBe(`Saved notes.txt (5 bytes) to /data/files/${A}-notes.txt`);
    expect(w.pushed).toEqual([{ id: A, name: "notes.txt", bytes: "hello" }]);
    expect(w.taints()).toBe(0); expect(c.tainted).toBe(false);
    expect(w.audits.map((a) => [a.kind, a.detail])).toEqual([["file.fetched", `${A} 5`]]);
  });
  it("a file a member or an agent posted, or a tainted message's, taints the rest of the turn", async () => {
    for (const origin of [{ senderRole: "member", tainted: false }, { senderRole: "agent", tainted: false }, { senderRole: "owner", tainted: true }]) {
      const w = world({ origin: { [A]: origin } });
      await w.put(A, "c1", "hello");
      const c = w.ctx();
      await w.tools.call(c, "fetch_file", { id: A }, w.io);
      expect(w.taints(), JSON.stringify(origin)).toBe(1); expect(c.tainted).toBe(true);
    }
  });
  it("the same 'no such file' for a missing id, a bad id, and a file of a conversation the agent is no longer in", async () => {
    const w = world();
    await w.put(A, "c2", "other room");
    for (const id of [A, B, "../../etc/passwd"]) await expect(w.tools.call(w.ctx(), "fetch_file", { id }, w.io)).rejects.toThrow("no such file");
    w.members.add("ada|c2");
    await expect(w.tools.call(w.ctx(), "fetch_file", { id: A }, w.io)).resolves.toMatch(/Saved/);
    w.members.delete("ada|c2"); // removed from the room: checked again on the next call
    await expect(w.tools.call(w.ctx(), "fetch_file", { id: A }, w.io)).rejects.toThrow("no such file");
    expect(w.pushed).toHaveLength(1);
  });
  it("at most 2 GB served per agent in any 24 hours, a rolling window", async () => {
    const w = world();
    const big = Math.floor(FETCH_BYTES_PER_24H * 0.6);
    await w.put(A, "c1", "x", big); await w.put(B, "c1", "y", big);
    await w.tools.call(w.ctx(), "fetch_file", { id: A }, w.io);
    w.advance(12 * 3600_000);
    await expect(w.tools.call(w.ctx(), "fetch_file", { id: B }, w.io)).rejects.toThrow(/2 GB/);
    expect(w.audits.at(-1)).toMatchObject({ kind: "file.refused", detail: "fetchBytesPer24h" });
    w.advance(12 * 3600_000 + 1000); // 24 h after the first fetch
    await expect(w.tools.call(w.ctx(), "fetch_file", { id: B }, w.io)).resolves.toMatch(/Saved/);
  });
});

describe("share_file", () => {
  it("posts the file into the turn's conversation with its caption, stored under a new id", async () => {
    const w = world();
    w.shared.set("/data/report.txt", "quarterly numbers");
    const out = await w.tools.call(w.ctx(), "share_file", { path: "/data/report.txt", caption: "the report" }, w.io);
    expect(out).toMatch(/^Shared report\.txt \(17 bytes\) as f_[A-Za-z0-9_-]{22}$/);
    expect(w.posts).toHaveLength(1);
    expect(w.posts[0]).toMatchObject({ text: "the report", cid: "c1" });
    expect(w.files.get(w.posts[0]!.fileId)).toMatchObject({ conversationId: "c1", name: "report.txt", contentType: "text/plain; charset=utf-8", size: 17 });
    expect(w.audits.at(-1)).toMatchObject({ kind: "file.shared" });
  });
  it("refused in a tainted turn", async () => {
    const w = world();
    w.shared.set("/data/a.txt", "x");
    await expect(w.tools.call(w.ctx({ tainted: true }), "share_file", { path: "/data/a.txt" }, w.io)).rejects.toThrow(/untrusted/);
    expect(w.posts).toHaveLength(0);
  });
  it("D102: allowed in a tainted turn in relaxed mode", async () => {
    const w = world();
    w.shared.set("/data/a.txt", "x");
    await expect(w.tools.call(w.ctx({ tainted: true, relaxed: true }), "share_file", { path: "/data/a.txt" }, w.io)).resolves.toMatch(/^Shared a\.txt/);
    expect(w.posts).toHaveLength(1);
  });
  it("never shares a file or a caption holding a vault password, and keeps nothing of it", async () => {
    const w = world();
    w.shared.set("/data/env.txt", "PASSWORD=hunter2-secret\n");
    w.shared.set("/data/ok.txt", "fine");
    await expect(w.tools.call(w.ctx(), "share_file", { path: "/data/env.txt" }, w.io)).rejects.toThrow(/password or a token/);
    await expect(w.tools.call(w.ctx(), "share_file", { path: "/data/ok.txt", caption: "pw is hunter2-secret" }, w.io)).rejects.toThrow(/password or a token/);
    expect(w.posts).toHaveLength(0); expect(w.files.size).toBe(0);
    expect(w.audits.filter((a) => a.detail === "secret")).toHaveLength(2);
  });
  it("at most 10 a minute", async () => {
    const w = world();
    w.shared.set("/data/a.txt", "x");
    for (let i = 0; i < 10; i++) await w.tools.call(w.ctx(), "share_file", { path: "/data/a.txt" }, w.io);
    await expect(w.tools.call(w.ctx(), "share_file", { path: "/data/a.txt" }, w.io)).rejects.toThrow(/10 files a minute/);
    w.advance(61_000);
    await expect(w.tools.call(w.ctx(), "share_file", { path: "/data/a.txt" }, w.io)).resolves.toMatch(/Shared/);
  });
  it("without a file channel (an agent with no container) both tools say so", async () => {
    const w = world();
    await expect(w.tools.call(w.ctx(), "share_file", { path: "/data/a.txt" }, undefined)).rejects.toThrow(/not available/);
  });
});

// QA on D63: the check the server really uses (server.ts builds it with platformSecretCheck), not a stand-in.
describe("what share_file refuses, as the server builds it", () => {
  const AGENT_TOKEN = "a".repeat(20) + "OWNTOKEN" + "b".repeat(20);
  const check = platformSecretCheck({
    vaultSecrets: () => [{ secret: "hunter2-secret" }, { secret: "abc" }],
    containsLiveToken: (t) => t.includes("orx_live"),
    agentToken: (id) => (id === "ada" ? AGENT_TOKEN : undefined),
  });
  it("refuses the agent's own container token, any vault secret and a live external token", () => {
    expect(check("ada", `AGENT_TOKEN=${AGENT_TOKEN}\n`)).toBe(true);
    expect(check("ada", "pw hunter2-secret")).toBe(true);
    expect(check("ada", "key orx_live_123")).toBe(true);
  });
  it("lets ordinary text through; a secret shorter than 4 characters is not matched", () => {
    expect(check("ada", "abc quarterly numbers")).toBe(false);
    expect(check("bob", `AGENT_TOKEN=${AGENT_TOKEN}`), "another agent's token is caught by the owner of that token's check, not this one").toBe(false);
  });
  it("a file holding the token is refused end to end and nothing is kept", async () => {
    const w = world();
    const tools = createFileTools({
      clock: { now: () => new Date() }, audit: { record: () => undefined, recent: () => [] } as never, disk: openFileDisk(dir),
      store: { file: () => undefined, addFile: () => { throw new Error("must not store"); }, agentFileBytes: () => 0 },
      isMember: () => true, uploads: uploadBudget(1e9, () => 0), holdsSecret: check, post: () => { throw new Error("must not post"); },
    });
    w.shared.set("/data/env.txt", `AGENT_TOKEN=${AGENT_TOKEN}`);
    await expect(tools.call(w.ctx(), "share_file", { path: "/data/env.txt" }, w.io)).rejects.toThrow(/password or a token/);
  });
});
