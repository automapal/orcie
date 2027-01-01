// #505 acceptance audit [automapal-orcie-be-3]: a guest's agent added to the mirror of a shared room (C4, D105) sees that room in
// list_rooms and reads it, though a mirror has no room_members rows (its agents are only in net_mirror_agents). Fixed in 41664b08b (#508).
// Over a real pairing of two instances; the agent's tools run through the real handler with the fake provider, read back from
// /api/test/turns. One test per acceptance criterion; a criterion that doesn't hold yet is an it.fails with the reason.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openFileDisk } from "../../src/adapters/file-disk.js";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { openSqliteDelivery } from "../../src/adapters/sqlite-delivery.js";
import { openSqliteMirrors } from "../../src/adapters/sqlite-mirrors.js";
import { createFileTools } from "../../src/domain/file-tools.js";
import { uploadBudget } from "../../src/domain/files.js";
import type { FileIO } from "../../src/ports.js";

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });
let dirs: string[] = []; let servers: RunningServer[] = [];
const j = (r: Response) => r.json() as Promise<any>;
async function instance(name: string) {
  const dir = mkdtempSync(join(tmpdir(), "orcie-505-")); dirs.push(dir);
  const srv = await startServer({ port: 0, dataDir: dir, testLogin: true, instanceName: name, peerTimers: false, peer: { host: "127.0.0.1", port: 0 } });
  servers.push(srv);
  const service = { "content-type": "application/json", authorization: `Bearer ${readFileSync(join(dir, "service-token"), "utf8").trim()}` };
  const r = await fetch(`${srv.url}/api/test/login`, { method: "POST", headers: service, body: JSON.stringify({ as: "owner" }) });
  const cookie = (r.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
  const csrf = (await j(await fetch(`${srv.url}/api/session`, { headers: { cookie } }))).csrfToken as string;
  const call = (method: string, path: string, body?: unknown) => fetch(`${srv.url}${path}`, { method, headers: { "content-type": "application/json", cookie, "x-csrf-token": csrf }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  const get = async (path: string) => j(await call("GET", path));
  const upload = async (conversationId: string, bytes: Buffer, name: string) => j(await fetch(`${srv.url}/api/files?conversationId=${conversationId}`, { method: "POST", headers: { cookie, "x-csrf-token": csrf, "x-orcie-file-name": name, "content-type": "application/octet-stream" }, body: new Uint8Array(bytes) }));
  const script = (replies: unknown[]) => fetch(`${srv.url}/api/test/script`, { method: "POST", headers: service, body: JSON.stringify({ replies }) });
  const turns = async () => (await j(await fetch(`${srv.url}/api/test/turns`, { headers: service }))).turns as Array<{ prompt: string; toolResults: Array<{ name: string; ok: boolean; out: string }> }>;
  return { srv, dir, call, get, upload, script, turns };
}
type I = Awaited<ReturnType<typeof instance>>;
beforeEach(() => { dirs = []; servers = []; });
afterEach(async () => { for (const s of servers) await s.stop(); for (const d of dirs) rmSync(d, { recursive: true, force: true }); });
const until = async (f: () => Promise<boolean> | boolean, ms = 15_000) => { const end = Date.now() + ms; for (let wait = 25; Date.now() < end; wait = Math.min(wait * 2, 200)) { if (await f()) return; await new Promise((r) => setTimeout(r, wait)); } if (await f()) return; throw new Error("timed out"); };
const src = () => readFileSync(new URL("../../src/adapters/http/server.ts", import.meta.url), "utf8");
const peersOf = async (x: I) => (await x.get("/api/peers")).peers as any[];

/** Alpha shares its room "Plan" with Beta, Beta's owner accepts; returns the mirror and Beta's built-in agent (not yet in the mirror). */
async function shared() {
  const a = await instance("Alpha"), b = await instance("Beta");
  const code = await j(await a.call("POST", "/api/peers/codes", {}));
  expect((await b.call("POST", "/api/peers/accept", { code: code.code })).status).toBe(200);
  await until(async () => { const p = await peersOf(a); return p.length === 1 && p[0].connected === true; });
  const pa = (await peersOf(a))[0], pb = (await peersOf(b))[0];
  await a.call("POST", `/api/peers/${pa.id}/confirm`, { fingerprint: pa.fingerprint });
  await b.call("POST", `/api/peers/${pb.id}/confirm`, { fingerprint: pb.fingerprint });
  await until(async () => (await peersOf(a))[0].state === "active" && (await peersOf(b))[0].state === "active");
  const host = a.srv.store.agents()[0]!;
  const r = a.srv.store.createRoom({ title: "Plan", agentIds: [host.id] }); if (r === "no-agent") throw new Error("room");
  const rid = r.id;
  expect((await a.call("POST", `/api/conversations/${rid}/peers`, { peerId: pa.id })).status).toBe(200);
  await until(async () => ((await b.get("/api/peers/rooms/pending")).pending as any[]).length === 1);
  const pend = ((await b.get("/api/peers/rooms/pending")).pending as any[])[0];
  expect((await b.call("POST", `/api/peers/rooms/pending/${pend.id}/answer`, { accept: true })).status).toBe(200);
  const mirrorOf = async () => ((await b.get("/api/conversations")).conversations as any[]).find((c) => c.mirror);
  await until(async () => !!(await mirrorOf()));
  const mirror = (await mirrorOf()).id as string;
  const agent = b.srv.store.agents()[0]!;
  // The host posts before the agent is added, so no room wake of the guest agent can take a scripted reply.
  expect((await a.call("POST", `/api/conversations/${rid}/messages`, { text: "hello from alpha", clientMessageId: "h1" })).status).toBe(201);
  await until(async () => ((await b.get(`/api/conversations/${mirror}/messages`)).messages as any[]).some((m) => m.text === "hello from alpha"));
  const add = async () => {
    expect((await b.call("PATCH", `/api/agents/${agent.id}`, { sharedRooms: true })).status).toBe(200);
    expect((await b.call("POST", `/api/conversations/${mirror}/mirror/agents`, { agentId: agent.id })).status).toBe(200);
    await b.srv.idle();
  };
  /** Beta's owner writes to the agent; its turn makes these tool calls. Returns their results, in order. */
  let n = 0;
  const tools = async (...calls: Array<{ name: string; args: unknown }>) => {
    await b.srv.idle();
    const text = `please check ${++n}`;
    expect((await b.script([{ text: "ok", tools: calls }])).status).toBeLessThan(300);
    expect((await b.call("POST", `/api/conversations/dm-${agent.id}/messages`, { text, clientMessageId: `o${n}` })).status).toBe(201);
    await b.srv.idle();
    const t = (await b.turns()).filter((x) => x.prompt.includes(text)).pop();
    if (!t) throw new Error(`no turn for ${text}`);
    return t.toolResults;
  };
  return { a, b, rid, aToB: pa.id as string, mirror, agent, add, tools };
}

describe("#505 acceptance audit [automapal-orcie-be-3]", () => {
  it("1. list_rooms lists the mirror an agent was added to, once, as shared from the host's org and read-only, with that agent", async () => {
    const { mirror, agent, add, tools } = await shared();
    await add();
    const [list] = await tools({ name: "list_rooms", args: {} });
    expect(list).toMatchObject({ name: "list_rooms", ok: true });
    const lines = list!.out.split("\n").filter((l) => l.includes(`(id ${mirror})`));
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/^- #Plan \(id \S+\): agents .*\| shared from .+, read-only$/);
    expect(lines[0]).toContain(agent.name);
  });

  it("2. read_room reads the mirror, by its name and by its id", async () => {
    // A read that shows the host's line taints the agent's session (#505), and read_room is gated, so each read gets its own pairing.
    {
      const { add, tools } = await shared();
      await add();
      const [byName, after] = await tools({ name: "read_room", args: { room: "#Plan" } }, { name: "read_room", args: { room: "#Plan" } });
      expect(byName).toMatchObject({ ok: true });
      expect(byName!.out).toContain("hello from alpha");
      expect(after).toMatchObject({ ok: false });
      expect(after!.out).toContain("not available while handling untrusted input");
    }
    for (const s of servers.splice(0)) await s.stop();
    {
      const { mirror, add, tools } = await shared();
      await add();
      const [byId] = await tools({ name: "read_room", args: { conversationId: mirror } });
      expect(byId).toMatchObject({ ok: true });
      expect(byId!.out).toContain("hello from alpha");
    }
  });

  it("3. an agent not added to the mirror doesn't see it and gets the not-yours answer from read_room", async () => {
    const { mirror, tools } = await shared();
    const [list, read] = await tools({ name: "list_rooms", args: {} }, { name: "read_room", args: { conversationId: mirror } });
    expect(list).toMatchObject({ ok: true });
    expect(list!.out).not.toContain(mirror);
    expect(read).toMatchObject({ ok: false });
    expect(read!.out).toContain("not a conversation you are part of");
  });

  it("4. once the agent is taken out, or the host stops sharing, the mirror is neither listed nor readable", async () => {
    const { a, b, rid, aToB, mirror, agent, add, tools } = await shared();
    const gone = async () => {
      // list_rooms first: a read of the mirror would taint the turn (#505), and a tainted turn is refused every gated tool.
      const [list, read] = await tools({ name: "list_rooms", args: {} }, { name: "read_room", args: { conversationId: mirror } });
      expect(list).toMatchObject({ ok: true });
      expect(list!.out).not.toContain(mirror);
      expect(read).toMatchObject({ ok: false });
      expect(read!.out).toContain("not a conversation you are part of");
    };
    const listed = async () => { const [list] = await tools({ name: "list_rooms", args: {} }); expect(list).toMatchObject({ ok: true }); expect(list!.out).toContain(`(id ${mirror})`); };
    await add();
    await listed();
    // Taken out by Beta's owner.
    expect((await b.call("DELETE", `/api/conversations/${mirror}/mirror/agents/${agent.id}`)).status).toBe(200);
    await gone();
    // Added back, then the host ends the share: the mirror ends.
    await add();
    await listed();
    expect((await a.call("DELETE", `/api/conversations/${rid}/peers/${aToB}`)).status).toBeLessThan(300);
    await until(async () => ((await b.get("/api/conversations")).conversations as any[]).find((c) => c.id === mirror)?.mirror?.state !== "active");
    await gone();
  });

  it("5. the mirror stays read-only: send_message to it is refused, and recall doesn't search it", async () => {
    const { mirror, add, tools } = await shared();
    await add();
    const [byId, byName, recall] = await tools({ name: "send_message", args: { conversationId: mirror, text: "hi" } }, { name: "send_message", args: { room: "#Plan", text: "hi" } }, { name: "recall", args: { query: "alpha" } });
    expect(byId).toMatchObject({ ok: false });
    expect(byId!.out).toContain("not a conversation you are part of");
    expect(byName).toMatchObject({ ok: false });
    expect(recall).toMatchObject({ ok: true });
    expect(recall!.out).not.toContain("hello from alpha");
  });

  /** A real mirrored post with a file, then Beta's file tools built with the isMember and canRead that server.ts wires, over Beta's
   * real store, disk, delivery and mirrors (the fake provider gives its tool calls no FileIO: "files are not available for this agent").
   * `withCanRead: false` builds them as before the fix, room_members only. */
  const mirroredFetch = async (withCanRead = true) => {
    const { a, b, rid, mirror, agent, add } = await shared();
    await add();
    const up = await a.upload(rid, Buffer.from("%PDF-1.4\nhello from alpha\n", "latin1"), "plan.pdf");
    expect((await a.call("POST", `/api/conversations/${rid}/messages`, { text: "see file", clientMessageId: "f1", attachmentIds: [up.id] })).status).toBe(201);
    const att = async () => ((await b.get(`/api/conversations/${mirror}/messages`)).messages as any[]).find((x) => x.text === "see file")?.attachments?.[0];
    await until(async () => { const x = await att(); return !!x && (x.state ?? "ready") === "ready" && x.url !== ""; });
    const id = ((await att()).url as string).split("/").pop()!;
    expect(b.srv.store.file(id)).toMatchObject({ conversationId: mirror });
    const delivery = openSqliteDelivery(b.dir, "default");
    const mirrors = openSqliteMirrors(b.dir, "default");
    const inMirror = (agentId: string, cid: string) => mirrors.byConversation(cid)?.state === "active" && mirrors.hasAgent(cid, agentId);
    try {
      const tools = createFileTools({
        clock: { now: () => new Date() }, audit: { record: () => {}, recent: () => [] } as never, disk: openFileDisk(b.dir), store: b.srv.store as never,
        uploads: uploadBudget(5 * 1024 ** 3, () => 0), holdsSecret: () => false, post: () => true,
        isMember: (agentId, cid) => delivery.members(cid).some((x) => x.id === agentId), // as server.ts fileTools, pinned by 6a
        ...(withCanRead ? { canRead: (agentId: string, cid: string) => inMirror(agentId, cid) } : {}),
      });
      const pushed: string[] = [];
      const io: FileIO = { async push(_id, name) { pushed.push(name); return `/data/files/${name}`; }, async pull() { throw new Error("unused"); } };
      const out = await tools.call({ agentId: agent.id, conversationId: `dm-${agent.id}`, tainted: false, taint: () => {} }, "fetch_file", { id }, io).then((o) => ({ ok: true, out: o }), (e: Error) => ({ ok: false, out: e.message }));
      return { ...out, pushed };
    } finally { delivery.close(); mirrors.close(); }
  };

  // Not a criterion: pins 6 to server.ts. 6 copies the server's fileTools isMember and canRead (and server.ts's inMirror), so when
  // the wiring changes this goes red and 6 must follow. Without canRead (membership is room_members only) the file stays out of reach.
  it("6a. server.ts fetch_file wiring: room_members, or an active mirror the agent was added to", async () => {
    expect(src()).toContain("isMember: (agentId, cid) => delivery.members(cid).some((a) => a.id === agentId),");
    expect(src()).toContain("canRead: (agentId, cid) => inMirror(agentId, cid),");
    expect(src()).toContain('const inMirror = (agentId: string, cid: string) => mirrors.byConversation(cid)?.state === "active" && mirrors.hasAgent(cid, agentId);');
    expect(await mirroredFetch(false)).toMatchObject({ ok: false, out: "no such file", pushed: [] });
  });

  // Met (Q112): fetch_file also accepts the mirror's agents (server.ts fileTools canRead), so the #484 file on a mirrored post reaches
  // the agent. share_file still needs room_members, so the mirror stays read-only (5).
  it("6. #484: a file on a mirrored post reaches the agent with fetch_file", async () => {
    const got = await mirroredFetch();
    expect(got).toMatchObject({ ok: true, pushed: ["plan.pdf"] });
    expect(got.out).toContain("plan.pdf");
  });
});
