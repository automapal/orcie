// #484 acceptance audit [automapal-orcie-be-3]: a file on a post in a room shared with another Orcie (C4) reaches the guest's mirror.
// Over a real pairing of two instances (a crafted host frame where a bad name or a ref the host must refuse is needed), plus the
// host's file server on its own for the cap and the rate. One test per acceptance criterion; a gap is an it.fails with its reason.
// Gaps:
// - 3: a guest agent can't fetch_file the mirrored file: server.ts checks membership with delivery.members (room_members rows),
//   and a mirror's agents are only in net_mirror_agents, so it answers "no such file" (the same gap as #505 test 6).
// - 5: fixed (Q99 [automapal-orcie-fe], base b622e74c2): MirrorBar shows mirror.textOnly under the mirror composer.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ROOM_LIMITS } from "@orcie/contract";
import { openFileDisk } from "../../src/adapters/file-disk.js";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { openSqliteDelivery } from "../../src/adapters/sqlite-delivery.js";
import { openSqliteMirrors } from "../../src/adapters/sqlite-mirrors.js";
import { createFileTools } from "../../src/domain/file-tools.js";
import { uploadBudget } from "../../src/domain/files.js";
import { createRoomFiles } from "../../src/domain/room-files.js";
import type { FileIO, StoredFile } from "../../src/ports.js";

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });
let dirs: string[] = []; let servers: RunningServer[] = [];
const j = (r: Response) => r.json() as Promise<any>;
async function instance(name: string) {
  const dir = mkdtempSync(join(tmpdir(), "orcie-484a-")); dirs.push(dir);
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

const auditOf = async (x: I, kind: string) => ((await x.get(`/api/audit?kind=${kind}`)).entries as any[]).map((e) => e.detail as string);
const web = (p: string) => readFileSync(new URL(`../../../../apps/web/${p}`, import.meta.url), "utf8");
const PDF = (s: string) => Buffer.from(`%PDF-1.4\n${s}\n`, "latin1");
/** The mirrored post with `text` on Beta, once it has arrived. */
const postOn = async (b: I, mirror: string, text: string) => ((await b.get(`/api/conversations/${mirror}/messages`)).messages as any[]).find((x) => x.text === text);
const settled = async (b: I, mirror: string, text: string) => {
  await until(async () => { const s = (await postOn(b, mirror, text))?.attachments?.[0]?.state; return s !== undefined ? s !== "fetching" : (await postOn(b, mirror, text))?.attachments?.[0]?.url > ""; });
  return (await postOn(b, mirror, text)).attachments[0];
};
/** A room.msg straight from Alpha's link, as Alpha's room would send it, at a roomSeq past every real post. */
let seq = 10_000;
const craft = (x: Awaited<ReturnType<typeof shared>>, text: string, files: Array<{ fileId: string; name: string; size: number; contentType: string }>) =>
  x.a.srv.roomsForTest!.link().sendMsg(x.aToB, { roomId: x.rid, roomSeq: ++seq, sender: { org: "Alpha", displayName: "Ann", kind: "person" }, text, wake: [], files });

describe("#484 acceptance audit [automapal-orcie-be-3]", () => {
  it("1. a mirrored post carries only the file's metadata (id, name, size, content type), the name cleaned", async () => {
    const x = await shared(); const { a, b, rid, mirror } = x;
    const seen: any[] = []; const g = b.srv.roomsForTest!.guest; const orig = g.msg;
    g.msg = (r) => { seen.push(r); return orig(r); };
    const bytes = PDF("body-only-on-the-host-484");
    const up = await a.upload(rid, bytes, "plan.pdf");
    expect((await a.call("POST", `/api/conversations/${rid}/messages`, { text: "see file", clientMessageId: "f1", attachmentIds: [up.id] })).status).toBe(201);
    await until(() => seen.some((r) => r.text === "see file"));
    const r = seen.find((m) => m.text === "see file");
    expect(r.files).toEqual([{ fileId: up.id, name: "plan.pdf", size: bytes.length, contentType: "application/pdf" }]);
    expect(Object.keys(r.files[0]).sort()).toEqual(["contentType", "fileId", "name", "size"]);
    expect(JSON.stringify(r)).not.toContain("body-only-on-the-host-484");
    // A name with a bidi override and a control character reaches the guest cleaned, on the frame and on the mirror's card.
    craft(x, "odd name", [{ fileId: up.id, name: "\u202Egpj.exe\u0007.pdf", size: bytes.length, contentType: "application/pdf" }]);
    await until(() => seen.some((m) => m.text === "odd name"));
    expect(seen.find((m) => m.text === "odd name").files[0].name).toBe("gpj.exe.pdf");
    expect((await settled(b, mirror, "odd name")).name).toBe("gpj.exe.pdf");
  });

  it("2. the host serves only a file on a post of the room shared with that pairing, audits each fetch, refuses and audits the rest", async () => {
    const x = await shared(); const { a, b, rid, mirror } = x;
    const posted = await a.upload(rid, PDF("posted"), "posted.pdf");
    expect((await a.call("POST", `/api/conversations/${rid}/messages`, { text: "see file", clientMessageId: "f1", attachmentIds: [posted.id] })).status).toBe(201);
    expect(await settled(b, mirror, "see file")).toMatchObject({ name: "posted.pdf" });
    await until(async () => (await auditOf(a, "room.file_served")).some((d) => d.includes(`file ${posted.id} in room ${rid}, `)));
    // Uploaded to the shared room but never posted, and posted in a room that isn't shared: both refused, not_found.
    const loose = await a.upload(rid, PDF("loose"), "loose.pdf");
    const host = a.srv.store.agents()[0]!;
    const other = a.srv.store.createRoom({ title: "Other", agentIds: [host.id] }); if (other === "no-agent") throw new Error("room");
    const elsewhere = await a.upload(other.id, PDF("elsewhere"), "elsewhere.pdf");
    expect((await a.call("POST", `/api/conversations/${other.id}/messages`, { text: "not shared", clientMessageId: "f2", attachmentIds: [elsewhere.id] })).status).toBe(201);
    for (const [text, f] of [["loose", loose], ["elsewhere", elsewhere]] as const) {
      craft(x, text, [{ fileId: f.id, name: `${text}.pdf`, size: f.size, contentType: "application/pdf" }]);
      expect(await settled(b, mirror, text)).toMatchObject({ state: "unavailable", url: "" });
      expect(await auditOf(a, "room.file_refused")).toContainEqual(expect.stringContaining(`file ${f.id} in room ${rid}: not_found`));
      expect(await auditOf(a, "room.file_served")).not.toContainEqual(expect.stringContaining(f.id));
    }
  });

  it("2b. the host keeps the 25 MB cap and a per-pairing rate, refusing and auditing past them, and answers no pairing that isn't active", async () => {
    const audits: string[] = []; const sent: Array<[string, any]> = []; let state = "active";
    const row = (id: string, size: number) => ({ id, conversationId: "r1", name: `${id}.pdf`, contentType: "application/pdf", size, createdAt: "t", messageSeq: 3 }) as StoredFile;
    const files: Record<string, StoredFile> = { big: row("big", ROOM_LIMITS.fileMaxBytes + 1), ok: row("ok", 5) };
    const host = createRoomFiles({ peer: () => ({ state, name: "Beta" }), audit: (k, d) => { audits.push(`${k} ${d}`); }, now: () => new Date(0),
      send: (_p, t, b) => { sent.push([t, b]); return true; }, sharedWith: () => ["p1"], file: (id) => files[id],
      disk: { open: () => ({ stream: Readable.from([Buffer.alloc(5, 1)]), size: 5 }) } as any,
      store: { addFile() {}, setFileState() {} }, newId: () => "x", budget: () => ({ take: () => true, release() {} }), changed() {} });
    expect(ROOM_LIMITS.fileMaxBytes).toBe(25 * 1024 * 1024);
    await host.get("p1", { roomId: "r1", fileId: "big" });
    expect(sent.pop()).toEqual(["room.file", { roomId: "r1", fileId: "big", result: "too_large" }]);
    expect(audits.pop()).toBe("room.file_refused pairing p1: file big in room r1: too_large");
    for (let i = 1; i < ROOM_LIMITS.fileGetsPerMinute; i++) await host.get("p1", { roomId: "r1", fileId: "ok" });
    expect(audits.filter((d) => d === "room.file_served pairing p1: file ok in room r1, 5 bytes")).toHaveLength(ROOM_LIMITS.fileGetsPerMinute - 1);
    sent.length = 0;
    await host.get("p1", { roomId: "r1", fileId: "ok" });
    expect(sent).toEqual([["room.file", { roomId: "r1", fileId: "ok", result: "rate" }]]);
    expect(audits.pop()).toBe("room.file_refused pairing p1: file ok in room r1: rate");
    state = "cut"; sent.length = 0;
    await host.get("p1", { roomId: "r1", fileId: "ok" });
    expect(sent).toEqual([]);
    expect(audits.pop()).toBe("room.file_refused pairing p1: file ok: pairing_not_active");
  });

  it("3. the guest stores the file on the mirrored post, the owner downloads it, and it counts as untrusted (not the owner's)", async () => {
    const { a, b, rid, mirror, agent, add } = await shared();
    await add();
    const bytes = PDF("hello from alpha");
    const up = await a.upload(rid, bytes, "plan.pdf");
    expect((await a.call("POST", `/api/conversations/${rid}/messages`, { text: "see file", clientMessageId: "f1", attachmentIds: [up.id] })).status).toBe(201);
    const att = await settled(b, mirror, "see file");
    expect(att).toMatchObject({ name: "plan.pdf" });
    const id = (att.url as string).split("/").pop()!;
    const post = await postOn(b, mirror, "see file");
    expect(b.srv.store.file(id)).toMatchObject({ conversationId: mirror, remoteId: up.id, messageSeq: post.seq });
    const res = await b.call("GET", att.url);
    expect(res.status).toBe(200);
    expect(Buffer.from(await res.arrayBuffer()).equals(bytes)).toBe(true);
    // file-tools taints a turn that fetches a file whose post isn't the owner's or is tainted: this one isn't the owner's.
    expect(b.srv.store.fileOrigin!(id)?.senderRole).not.toBe("owner");
    expect(b.srv.roomsForTest!.tainting(mirror, agent.id).tainted).toBe(true);
  });

  /** The #505 rig: a real mirrored file, then Beta's file tools built with the isMember and canRead that server.ts wires, over Beta's
   * real store, disk, delivery and mirrors (the fake provider gives its tool calls no FileIO). `withCanRead: false` is the wiring
   * before Q112, room_members only. */
  const mirroredFetch = async (withCanRead = true) => {
    const { a, b, rid, mirror, agent, add } = await shared();
    await add();
    const up = await a.upload(rid, PDF("hello from alpha"), "plan.pdf");
    expect((await a.call("POST", `/api/conversations/${rid}/messages`, { text: "see file", clientMessageId: "f1", attachmentIds: [up.id] })).status).toBe(201);
    const id = ((await settled(b, mirror, "see file")).url as string).split("/").pop()!;
    const delivery = openSqliteDelivery(b.dir, "default");
    const mirrors = openSqliteMirrors(b.dir, "default");
    const inMirror = (agentId: string, cid: string) => mirrors.byConversation(cid)?.state === "active" && mirrors.hasAgent(cid, agentId);
    try {
      const tools = createFileTools({
        clock: { now: () => new Date() }, audit: { record: () => {}, recent: () => [] } as never, disk: openFileDisk(b.dir), store: b.srv.store as never,
        uploads: uploadBudget(5 * 1024 ** 3, () => 0), holdsSecret: () => false, post: () => true,
        isMember: (agentId, cid) => delivery.members(cid).some((x) => x.id === agentId), // as server.ts fileTools, pinned by 3a
        ...(withCanRead ? { canRead: (agentId: string, cid: string) => inMirror(agentId, cid) } : {}),
      });
      const pushed: string[] = []; let tainted = false;
      const io: FileIO = { async push(_id, name) { pushed.push(name); return `/data/files/${name}`; }, async pull() { throw new Error("unused"); } };
      const out = await tools.call({ agentId: agent.id, conversationId: `dm-${agent.id}`, tainted: false, taint: () => { tainted = true; } }, "fetch_file", { id }, io)
        .then((o) => ({ ok: true, out: o }), (e: Error) => ({ ok: false, out: e.message }));
      return { ...out, pushed, tainted };
    } finally { delivery.close(); mirrors.close(); }
  };

  // Not a criterion: pins 3b to server.ts. 3b copies the server's fileTools isMember and canRead (and its inMirror), so when the
  // wiring changes this goes red and 3b must follow. Without canRead (room_members only) the guest agent's fetch_file answers "no such file".
  it("3a. server.ts fetch_file wiring: room_members, or an active mirror the agent was added to", async () => {
    expect(src()).toContain("isMember: (agentId, cid) => delivery.members(cid).some((a) => a.id === agentId),");
    expect(src()).toContain("canRead: (agentId, cid) => inMirror(agentId, cid),");
    expect(src()).toContain('const inMirror = (agentId: string, cid: string) => mirrors.byConversation(cid)?.state === "active" && mirrors.hasAgent(cid, agentId);');
    expect(await mirroredFetch(false)).toMatchObject({ ok: false, out: "no such file", pushed: [], tainted: false });
  });

  // Met (Q112): fetch_file also accepts the mirror's agents (server.ts fileTools canRead reads net_mirror_agents).
  it("3b. a guest agent in the mirror fetch_files the mirrored file, and the turn is tainted", async () => {
    expect(await mirroredFetch()).toMatchObject({ ok: true, pushed: ["plan.pdf"], tainted: true });
  });

  it("4. web: the mirror shows a file card with its state, \"couldn't get this file from <org>\" naming the host, in en and zh-CN", () => {
    const item = web("src/MessageItem.tsx");
    expect(item).toContain('tr("msg.file.unavailable", { org: hostOrg ?? tr("msg.file.otherOrg") })');
    expect(item).toContain('data-testid="attachment-state" data-state={state}');
    expect(web("src/App.tsx")).toContain("hostOrg={selected.mirror?.hostOrg}");
    const en = JSON.parse(web("src/i18n/en.json")), zh = JSON.parse(web("src/i18n/zh-CN.json"));
    for (const k of ["msg.file.fetching", "msg.file.unavailable", "msg.file.failed", "msg.file.otherOrg"]) { expect(en[k]).toBeTruthy(); expect(zh[k]).toBeTruthy(); }
    expect(en["msg.file.unavailable"]).toBe("Couldn't get this file from {org}");
    expect(zh["msg.file.unavailable"]).toContain("{org}");
    expect(web("test/browser/p484-mirror-file-card.test.tsx")).toContain("attachment-state");
  });

  const mirrorBox = () => { const app = web("src/App.tsx"); const at = app.indexOf('testIdPrefix="mirror-composer"'); return app.slice(app.lastIndexOf("<MessageBox", at), app.indexOf("/>", at)); };
  it("5. the guest's composer stays text only (D105): the mirror's MessageBox gets no onUpload", () => {
    expect(mirrorBox()).toContain("onSend=");
    expect(mirrorBox()).not.toContain("onUpload");
  });

  // Was a gap: fixed in Q99 [automapal-orcie-fe], base b622e74c2: mirror.textOnly, shown as mirror-text-only under the composer.
  it("5b. the UI says files can't be sent from the mirror", () => {
    const en = JSON.parse(web("src/i18n/en.json")) as Record<string, string>;
    expect(Object.entries(en).filter(([k, v]) => k.startsWith("mirror.") && /file|attach/i.test(v))).not.toEqual([]);
  });
});
