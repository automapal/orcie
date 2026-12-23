// C4 design §9 test 20 over a real pairing and real HTTP, plus the 51st-overall limit on the inbound side [automapal-orcie-be-3].
// "Before accept, a session from an unpaired Orcie can't send anything but invite, apply and answer; the 6th pending invite from one
// identifier in a day and the 51st overall are refused; an application for a room that doesn't exist or wasn't offered gets the same
// answer as any other refusal; an identifier with another suffix is refused before any fetch."
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ROOM_LIMITS } from "@orcie/contract";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { openSqliteNetRooms } from "../../src/adapters/sqlite-netrooms.js";
import { createRoomPending } from "../../src/domain/room-pending.js";
import { ownerSession } from "../../test-support/browser-auth.js";

let dirs: string[] = []; let servers: RunningServer[] = [];
const j = (r: Response) => r.json() as Promise<any>;
async function instance(name: string) {
  const dir = mkdtempSync(join(process.env["TMPDIR"] ?? tmpdir(), "orcie-c4t20-")); dirs.push(dir);
  const srv = await startServer({ port: 0, dataDir: dir, testLogin: true, instanceName: name, peerTimers: false, peer: { host: "127.0.0.1", port: 0 } });
  servers.push(srv);
  const { cookie, csrf } = await ownerSession(srv.url, dir, true);
  const call = (method: string, path: string, body?: unknown) =>
    fetch(`${srv.url}${path}`, { method, headers: { "content-type": "application/json", cookie, "x-csrf-token": csrf }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  const get = async (p: string) => j(await call("GET", p));
  const audit = async (kind: string) => ((await get(`/api/audit?kind=${kind}`)).entries as any[]).map((e) => e.detail as string);
  return { srv, call, get, audit };
}
type I = Awaited<ReturnType<typeof instance>>;
beforeEach(() => { dirs = []; servers = []; });
afterEach(async () => { for (const s of servers) await s.stop(); for (const d of dirs) rmSync(d, { recursive: true, force: true }); });
const until = async (f: () => Promise<boolean> | boolean, ms = 5000) => { const end = Date.now() + ms; while (Date.now() < end) { if (await f()) return; await new Promise((r) => setTimeout(r, 25)); } throw new Error("timeout"); };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const peersOf = async (x: I) => (await x.get("/api/peers")).peers as any[];
async function pair(a: I, b: I) {
  const code = await j(await a.call("POST", "/api/peers/codes", {}));
  await b.call("POST", "/api/peers/accept", { code: code.code });
  await until(async () => (await peersOf(a)).length === 1 && (await peersOf(a))[0].connected === true);
  const pa = (await peersOf(a))[0], pb = (await peersOf(b))[0];
  await a.call("POST", `/api/peers/${pa.id}/confirm`, { fingerprint: pa.fingerprint });
  await b.call("POST", `/api/peers/${pb.id}/confirm`, { fingerprint: pb.fingerprint });
  await until(async () => (await peersOf(a))[0].state === "active" && (await peersOf(b))[0].state === "active");
  return { aToB: pa.id as string, bToA: pb.id as string };
}
const pending = async (x: I) => (await x.get("/api/peers/rooms/pending")).pending as any[];
const mirrors = async (x: I) => ((await x.get("/api/conversations")).conversations as any[]).filter((c) => c.mirror);
const ALPHA = "alpha.user.orcie.automapal.com";

describe("C4 test 20: before accept [automapal-orcie-be-3]", () => {
  it("a paired Orcie the room is not shared with gets every frame but invite/apply/answer refused; nothing lands; then an apply waits as the one Needs-you item", async () => {
    const a = await instance("Alpha"), b = await instance("Beta");
    const { bToA } = await pair(a, b);
    const rid = (await j(await a.call("POST", "/api/rooms", { title: "Design", agentIds: [] }))).id as string;
    const before = (await a.get(`/api/conversations/${rid}/messages`));
    const frames: [string, Record<string, unknown>][] = [
      ["room.msg", { roomId: rid, roomSeq: 1, sender: { org: "Beta", displayName: "Bo", kind: "person" }, text: "hi", wake: [] }],
      ["room.reply", { roomId: rid, agentId: "ag1", text: "hello", inReplyTo: 1 }],
      ["room.post", { roomId: rid, postId: "p1", text: "posted" }],
      ["room.post_result", { roomId: rid, postId: "p1", result: "accepted" }],
      ["room.agents", { roomId: rid, add: [{ agentId: "ag1", displayName: "Spy" }] }],
      ["room.ack", { roomId: rid, upTo: 1 }],
      ["room.slow", { roomId: rid }],
      ["room.orgs", { roomId: rid, orgs: ["Beta"] }],
      ["room.roster", { roomId: rid, roster: [{ org: "Beta", kind: "agent", name: "Spy" }] }],
      ["room.leave", { roomId: rid }],
      ["room.activity", { roomId: rid, agentId: "ag1", state: "working" }],
      ["room.file", { roomId: rid, fileId: "f1", result: "not_found" }],
      ["room.file_chunk", { roomId: rid, fileId: "f1", n: 0, data: "AAAA" }],
    ];
    for (const [t, body] of frames) expect(b.srv.peers.sendFrame(bToA, t, body)).toBe(true);
    await until(async () => { const r = await a.audit("room.refused"); return frames.every(([t]) => r.some((d) => d.includes(`${t} refused`))); });
    const refused = await a.audit("room.refused");
    for (const [t] of frames) expect(refused.some((d) => d.includes(`${t} refused`)), t).toBe(true);
    expect(await a.audit("room.agent_joined")).toEqual([]);
    expect((await a.get(`/api/conversations/${rid}/messages`))).toEqual(before);
    expect(await pending(a)).toEqual([]);
    expect(await mirrors(a)).toEqual([]);
    // The apply is the one frame that does something: one Needs-you item, nothing shared.
    expect(b.srv.peers.sendFrame(bToA, "room.apply", { roomId: rid })).toBe(true);
    await until(async () => (await pending(a)).length === 1);
    expect((await pending(a))[0]).toMatchObject({ kind: "apply", roomId: rid });
    expect(await a.audit("room.agent_joined")).toEqual([]);
  });

  it("the 6th pending invite from one identifier in a day is refused and audited; five wait and nothing is created", async () => {
    const a = await instance("Alpha"), b = await instance("Beta");
    const { bToA } = await pair(a, b);
    for (let i = 0; i < 6; i++) expect(b.srv.peers.sendFrame(bToA, "room.invite", { roomId: `rInv${i}`, roomName: `Plans ${i}`, orgs: ["Beta"] })).toBe(true);
    await until(async () => (await a.audit("room.refused")).some((d) => d.includes("room.invite refused: identifier_limit")));
    await sleep(200);
    expect((await pending(a)).map((p) => p.roomId).sort()).toEqual(["rInv0", "rInv1", "rInv2", "rInv3", "rInv4"]);
    expect(await mirrors(a)).toEqual([]);
  });

  it("an apply for a missing, archived or mirrored room gets the guest the same answer as one that waits: 200 {ok:true} and no frame back", async () => {
    const a = await instance("Alpha"), b = await instance("Beta");
    const { aToB, bToA } = await pair(a, b);
    const live = (await j(await a.call("POST", "/api/rooms", { title: "Live", agentIds: [] }))).id as string;
    const old = (await j(await a.call("POST", "/api/rooms", { title: "Old", agentIds: [] }))).id as string;
    expect((await a.call("PATCH", `/api/rooms/${old}`, { archived: true })).status).toBeLessThan(300);
    // A mirror on Alpha: Beta hosts a room and shares it with Alpha.
    const hostedByB = (await j(await b.call("POST", "/api/rooms", { title: "Theirs", agentIds: [] }))).id as string;
    expect((await b.call("POST", `/api/conversations/${hostedByB}/peers`, { peerId: bToA })).status).toBeLessThan(300);
    await until(async () => (await pending(a)).length === 1);
    expect((await a.call("POST", `/api/peers/rooms/pending/${(await pending(a))[0].id}/answer`, { accept: true })).status).toBe(200);
    await until(async () => (await mirrors(a)).length === 1);
    const answers: unknown[] = [];
    for (const roomId of ["noSuchRoom", old, hostedByB, live]) {
      const r = await b.call("POST", "/api/peers/rooms/apply", { identifier: ALPHA, roomId });
      answers.push({ status: r.status, body: await j(r) });
    }
    for (const x of answers) expect(x).toEqual(answers[3]);
    expect(answers[3]).toEqual({ status: 200, body: { ok: true } });
    await until(async () => (await pending(a)).length === 1);
    await sleep(200);
    expect((await pending(a)).map((p) => p.roomId)).toEqual([live]);
    // No answer and no invite came back to Beta for any of them.
    expect(await b.audit("room.answered")).toEqual([]);
    expect((await b.audit("room.refused")).filter((d) => d.includes("room.answer") || d.includes("room.invite"))).toEqual([]);
    expect(await pending(b)).toEqual([]);
    expect(await mirrors(b)).toEqual([]);
    const refused = await a.audit("room.refused");
    expect(refused.filter((d) => d.includes(`pairing ${aToB}: room.apply refused: not_offered`)).length).toBeGreaterThanOrEqual(1);
  });

  it("an identifier with another suffix is refused with 400 before any lookup, on apply and on invite", async () => {
    const a = await instance("Alpha");
    const rid = (await j(await a.call("POST", "/api/rooms", { title: "Design", agentIds: [] }))).id as string;
    for (const identifier of ["beta.user.orcie.example.com", "beta.automapal.com", "beta.user.orcie.automapal.com.evil.io"]) {
      const ap = await a.call("POST", "/api/peers/rooms/apply", { identifier, roomId: "r1" });
      expect(ap.status, identifier).toBe(400); expect((await j(ap)).code).toBe("bad_identifier");
      const iv = await a.call("POST", `/api/conversations/${rid}/orcies`, { identifier });
      expect(iv.status, identifier).toBe(400); expect((await j(iv)).code).toBe("bad_identifier");
    }
    expect(await peersOf(a)).toEqual([]);
    expect(await pending(a)).toEqual([]);
  });
});

describe("C4 test 20: the 51st pending item overall is refused on the inbound side [automapal-orcie-be-3]", () => {
  const make = () => {
    const store = openSqliteNetRooms(mkdtempSync(join(process.env["TMPDIR"] ?? tmpdir(), "rp20-")), "w");
    const now = new Date("2026-12-22T10:00:00Z");
    const audit: string[] = [];
    const rp = createRoomPending({
      store, now: () => now,
      peerByName: (n) => (n.startsWith("org") ? `p${n.slice(3)}` : undefined),
      nameOf: (id) => (id.startsWith("p") ? `org${id.slice(1)}` : undefined),
      hosted: (r) => r.startsWith("host"),
      sendApply: () => true, sendAnswer: () => true, share: () => true, inviteOut: () => "sent", sendLeave: () => true,
      adopt: () => {}, audit: (k, d) => audit.push(`${k}: ${d}`), changed: () => {}, roomChanged: () => {},
      startPairing: async () => true, nameHolds: async () => true, notify: (i) => `h${i.id}`, settle: () => {},
    });
    return { rp, audit };
  };
  const inv = (roomId: string, org: string) => ({ org, roomId, roomName: "Plans", orgs: [org] });
  it("50 from 50 Orcies wait; the 51st invite and the 51st apply are refused total_limit and audited", () => {
    const { rp, audit } = make();
    expect(ROOM_LIMITS.pendingTotal).toBe(50);
    for (let i = 0; i < 25; i++) expect(rp.inboundInvite(`p${i}`, inv(`rI${i}`, `org${i}`))).toBe("held");
    for (let i = 25; i < 50; i++) rp.inboundApply(`p${i}`, `host${i}`);
    expect(rp.list()).toHaveLength(50);
    expect(rp.inboundInvite("p50", inv("rI50", "org50"))).toBe("refused");
    rp.inboundApply("p51", "host51");
    expect(rp.list()).toHaveLength(50);
    expect(audit).toContain("room.refused: pairing p50: room.invite refused: total_limit");
    expect(audit).toContain("room.refused: pairing p51: room.apply refused: total_limit");
  });
});
