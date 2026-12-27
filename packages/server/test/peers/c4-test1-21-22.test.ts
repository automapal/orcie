// C4 design §9 tests 1, 21 and 22 over real pairings and real HTTP (#198) [automapal-orcie-be-2].
// Test 1: "Invite by identifier and accept; apply and approve; decline leaves nothing; an unanswered invite or application expires
// after 7 days; neither side alone, nor the cloud, joins an Orcie."
// Test 21: "Invite to an already-paired Orcie: matching statement → no fingerprint screen; different key → "this name now belongs to
// a different Orcie" and the pairing unchanged; no statement → refused."
// Test 22: "After a room invite is accepted, the peer reaches that room and nothing else: a frame for another room, or of a type
// outside §2, is refused and audited (C3 visibility is tested in C3). A failed statement fetch for a paired peer refuses the invite
// and never falls back to the stored name. The host's members see "Shared with <org>"; `sender.displayName` never carries an email
// or its local part."
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { generateKeyPairSync } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { loadPeerIdentity } from "../../src/adapters/peer-identity.js";
import { nameHeldBy } from "../../src/adapters/name-statement.js";
import { openSqlitePeople, OWNER_ID } from "../../src/adapters/sqlite-people.js";
import { ownerSession } from "../../test-support/browser-auth.js";

type NameHeld = (n: string, k: Uint8Array) => Promise<boolean>;
type NameKey = { name: string; publicKey: Uint8Array; instanceId: string };
let dirs: string[] = []; let servers: RunningServer[] = [];
const j = (r: Response) => r.json() as Promise<any>;
async function instance(name: string, o: { nameHeld?: NameHeld; email?: string } = {}) {
  const dir = mkdtempSync(join(process.env["TMPDIR"] ?? tmpdir(), "orcie-c4t1-")); dirs.push(dir);
  if (o.email) { const p = openSqlitePeople(dir, "default", new Date()); p.setSub(OWNER_ID, `sub-${name}`, o.email); }
  const srv = await startServer({ port: 0, dataDir: dir, testLogin: true, instanceName: name, peerTimers: false, pendingSweepMs: 100, ...(o.nameHeld ? { nameHeld: o.nameHeld } : {}), peer: { host: "127.0.0.1", port: 0 } });
  servers.push(srv);
  const { cookie, csrf } = await ownerSession(srv.url, dir, true);
  const call = (method: string, path: string, body?: unknown) =>
    fetch(`${srv.url}${path}`, { method, headers: { "content-type": "application/json", cookie, "x-csrf-token": csrf }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  const get = async (p: string) => j(await call("GET", p));
  const audit = async (kind: string) => ((await get(`/api/audit?kind=${kind}`)).entries as any[]).map((e) => e.detail as string);
  const token = () => readFileSync(join(dir, "service-token"), "utf8").trim();
  const advance = async (advanceMs: number) => {
    const r = await fetch(`${srv.url}/api/test/clock`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token()}` }, body: JSON.stringify({ advanceMs }) });
    expect(r.status).toBeLessThan(300);
  };
  return { srv, dir, call, get, audit, advance };
}
type I = Awaited<ReturnType<typeof instance>>;
beforeEach(() => { dirs = []; servers = []; });
afterEach(async () => { for (const s of servers) await s.stop(); for (const d of dirs) rmSync(d, { recursive: true, force: true }); });
const until = async (f: () => Promise<boolean> | boolean, ms = 8000) => { const end = Date.now() + ms; while (Date.now() < end) { if (await f()) return; await new Promise((r) => setTimeout(r, 25)); } throw new Error("timeout"); };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const peersOf = async (x: I) => (await x.get("/api/peers")).peers as any[];
async function pair(a: I, b: I) {
  const code = await j(await a.call("POST", "/api/peers/codes", {}));
  expect((await b.call("POST", "/api/peers/accept", { code: code.code })).status).toBe(200);
  await until(async () => (await peersOf(a)).length === 1 && (await peersOf(a))[0].connected === true);
  const pa = (await peersOf(a))[0], pb = (await peersOf(b))[0];
  await a.call("POST", `/api/peers/${pa.id}/confirm`, { fingerprint: pa.fingerprint });
  await b.call("POST", `/api/peers/${pb.id}/confirm`, { fingerprint: pb.fingerprint });
  await until(async () => (await peersOf(a))[0].state === "active" && (await peersOf(b))[0].state === "active");
  return { aToB: pa.id as string, bToA: pb.id as string };
}
const pending = async (x: I) => (await x.get("/api/peers/rooms/pending")).pending as any[];
const mirrors = async (x: I) => ((await x.get("/api/conversations")).conversations as any[]).filter((c) => c.mirror);
const messagesOf = async (x: I, cid: string) => ((await x.get(`/api/conversations/${cid}/messages`)).messages ?? []) as any[];
const room = async (x: I, title: string) => (await j(await x.call("POST", "/api/rooms", { title, agentIds: [] }))).id as string;
const answer = (x: I, id: number, accept: boolean) => x.call("POST", `/api/peers/rooms/pending/${id}/answer`, { accept });
const waitOne = async (x: I, kind: "invite" | "apply") => { await until(async () => (await pending(x)).some((p) => p.kind === kind)); return (await pending(x)).find((p) => p.kind === kind)!; };
/** §3 step 4: the host room's "<org> joined" system lines [automapal-orcie-be-2]. */
const orgJoined = async (x: I, cid: string, org = "Beta") => (await messagesOf(x, cid)).filter((m) => m.senderRole === "system" && m.text === `${org} joined the room.`);
const ALPHA = "alpha.user.orcie.automapal.com";
const BETA = "beta.user.orcie.automapal.com";
const DAY = 86_400_000;
const yes: NameHeld = async () => true;

describe("C4 test 1: invite, apply, decline, 7-day expiry [automapal-orcie-be-2]", () => {
  it("invite by identifier waits for the guest's owner; nothing joins before; accept makes the mirror and the host shows Shared with Beta", async () => {
    const a = await instance("Alpha", { nameHeld: yes }), b = await instance("Beta");
    const { aToB } = await pair(a, b);
    const rid = await room(a, "Design");
    expect((await a.call("POST", `/api/conversations/${rid}/orcies`, { identifier: BETA })).status).toBe(200);
    // The host's act and the cloud's yes alone make no member: Beta has only a Needs-you item, no mirror.
    const item = await waitOne(b, "invite");
    expect(item).toMatchObject({ kind: "invite", roomId: rid, title: "Design", paired: true });
    await sleep(200);
    expect(await mirrors(b)).toEqual([]);
    expect(await a.audit("room.agent_joined")).toEqual([]);
    expect(await orgJoined(a, rid)).toEqual([]);
    expect((await answer(b, item.id, true)).status).toBe(200);
    await until(async () => (await mirrors(b)).length === 1);
    expect((await mirrors(b))[0].title).toBe("Design");
    // §3 step 4: on accept the host posts "<org> joined" (a system line with its reason, the org from the pairing record), once.
    await until(async () => (await orgJoined(a, rid)).length === 1);
    expect((await orgJoined(a, rid))[0]).toMatchObject({ tainted: true, noticeReason: "room.org_joined", noticeParams: { org: "Beta" } });
    expect(await a.audit("room.org_joined")).toHaveLength(1);
    // The guest's first agent is not a second acceptance: no second line.
    const mirror = (await mirrors(b))[0];
    const bAgent = ((await b.get("/api/agents")).agents as any[])[0];
    expect((await b.call("POST", `/api/conversations/${mirror.id}/mirror/agents`, { agentId: bAgent.id })).status).toBe(200);
    await until(async () => (await a.audit("room.agent_joined")).length === 1);
    expect(await orgJoined(a, rid)).toHaveLength(1);
    // The guest's copy never gets the host's system line.
    expect((await messagesOf(b, mirror.id)).some((m) => m.text === "Beta joined the room.")).toBe(false);
    expect(await pending(b)).toEqual([]);
    expect((await a.get(`/api/conversations/${rid}`)).sharedWith).toEqual([{ peerId: aToB, org: "Beta" }]);
    expect((await b.audit("room.pending_answered")).some((d) => d.includes(`invite from`) && d.includes("accepted"))).toBe(true);
    // A second answer finds nothing.
    expect((await answer(b, item.id, true)).status).toBe(404);
  });

  it("apply and approve: the host's owner approves, the room is shared and the applicant gets the mirror", async () => {
    const a = await instance("Alpha"), b = await instance("Beta");
    const { aToB } = await pair(a, b);
    const rid = await room(a, "Plans");
    expect((await b.call("POST", "/api/peers/rooms/apply", { identifier: ALPHA, roomId: rid })).status).toBe(200);
    const item = await waitOne(a, "apply");
    expect(item).toMatchObject({ kind: "apply", roomId: rid });
    await sleep(200);
    expect(await mirrors(b)).toEqual([]);
    expect((await a.get(`/api/conversations/${rid}`)).sharedWith ?? []).toEqual([]);
    expect((await answer(a, item.id, true)).status).toBe(200);
    await until(async () => (await mirrors(b)).length === 1);
    expect((await mirrors(b))[0].title).toBe("Plans");
    expect((await a.get(`/api/conversations/${rid}`)).sharedWith).toEqual([{ peerId: aToB, org: "Beta" }]);
    expect(await pending(a)).toEqual([]);
    // §3 step 4: the approved applicant's copy exists, so the host room shows "Beta joined the room." once.
    await until(async () => (await orgJoined(a, rid)).length === 1);
    await sleep(200);
    expect(await orgJoined(a, rid)).toHaveLength(1);
  });

  it("decline leaves nothing: a declined invite tells the host (room.leave), a declined application shares nothing", async () => {
    const a = await instance("Alpha", { nameHeld: yes }), b = await instance("Beta");
    await pair(a, b);
    const invited = await room(a, "Invited");
    expect((await a.call("POST", `/api/conversations/${invited}/orcies`, { identifier: BETA })).status).toBe(200);
    const inv = await waitOne(b, "invite");
    expect((await answer(b, inv.id, false)).status).toBe(200);
    await until(async () => ((await a.get(`/api/conversations/${invited}`)).sharedWith ?? []).length === 0);
    expect(await pending(b)).toEqual([]);
    expect(await mirrors(b)).toEqual([]);
    expect((await b.audit("room.pending_answered")).some((d) => d.includes("declined"))).toBe(true);

    const applied = await room(a, "Applied");
    expect((await b.call("POST", "/api/peers/rooms/apply", { identifier: ALPHA, roomId: applied })).status).toBe(200);
    const ap = await waitOne(a, "apply");
    expect((await answer(a, ap.id, false)).status).toBe(200);
    await until(async () => (await b.audit("room.answered")).some((d) => d.includes(`declined our application (${applied})`)));
    expect(await pending(a)).toEqual([]);
    expect((await a.get(`/api/conversations/${applied}`)).sharedWith ?? []).toEqual([]);
    await sleep(200);
    expect(await mirrors(b)).toEqual([]);
    expect(await a.audit("room.agent_joined")).toEqual([]);
    // Neither declined share posted "Beta joined".
    expect(await orgJoined(a, invited)).toEqual([]);
    expect(await orgJoined(a, applied)).toEqual([]);
    expect(await a.audit("room.org_joined")).toEqual([]);
  });

  it("an unanswered invite and an unanswered application expire after 7 days: gone from Needs you, the answer is 404, no mirror", async () => {
    const a = await instance("Alpha", { nameHeld: yes }), b = await instance("Beta");
    await pair(a, b);
    const rid = await room(a, "Design");
    expect((await a.call("POST", `/api/conversations/${rid}/orcies`, { identifier: BETA })).status).toBe(200);
    const inv = await waitOne(b, "invite");
    const other = await room(a, "Other");
    expect((await b.call("POST", "/api/peers/rooms/apply", { identifier: ALPHA, roomId: other })).status).toBe(200);
    const ap = await waitOne(a, "apply");
    // Just under 7 days both still wait.
    await b.advance(7 * DAY - 60_000); await a.advance(7 * DAY - 60_000);
    await sleep(300);
    expect((await pending(b)).map((p) => p.id)).toEqual([inv.id]);
    expect((await pending(a)).map((p) => p.id)).toEqual([ap.id]);
    // Past 7 days the sweep drops them.
    await b.advance(2 * 60_000); await a.advance(2 * 60_000);
    await until(async () => (await pending(b)).length === 0 && (await pending(a)).length === 0);
    expect((await answer(b, inv.id, true)).status).toBe(404);
    expect((await answer(a, ap.id, true)).status).toBe(404);
    expect(await mirrors(b)).toEqual([]);
    expect((await a.get(`/api/conversations/${other}`)).sharedWith ?? []).toEqual([]);
    expect(await orgJoined(a, rid)).toEqual([]);
    expect(await orgJoined(a, other)).toEqual([]);
  });
});

describe("C4 test 21: an invite to an already-paired Orcie [automapal-orcie-be-2]", () => {
  it("a statement that still matches the pinned key: 200 and the same single pairing; a changed key: 409 name_changed, audited, pairing kept", async () => {
    const table = new Map<string, NameKey>();
    const a = await instance("Alpha", { nameHeld: (n, k) => nameHeldBy(async (x) => table.get(x), n, k) }), b = await instance("Beta");
    const { aToB, bToA } = await pair(a, b);
    const before = await peersOf(a);
    const betaKey = loadPeerIdentity(b.dir).publicKey;
    table.set("beta", { name: "beta", publicKey: betaKey, instanceId: "i-beta" });
    const rid = await room(a, "Design");
    expect((await a.call("POST", `/api/conversations/${rid}/orcies`, { identifier: BETA })).status).toBe(200);
    expect(await peersOf(a)).toHaveLength(1);
    expect((await peersOf(a))[0]).toMatchObject({ id: aToB, fingerprint: before[0].fingerprint, state: "active" });
    // The guest sees the pinned fingerprint of the host on the invite, the same as on its pairing.
    const item = await waitOne(b, "invite");
    expect(item.fingerprint).toBe((await peersOf(b)).find((p) => p.id === bToA).fingerprint);
    expect(await peersOf(b)).toHaveLength(1);

    // The name now points at another key: refused before anything is sent, the pairing is untouched.
    const other = new Uint8Array(generateKeyPairSync("ed25519").publicKey.export({ format: "der", type: "spki" }).subarray(-32));
    table.set("beta", { name: "beta", publicKey: other, instanceId: "i-other" });
    const r2 = await room(a, "Second");
    const r = await a.call("POST", `/api/conversations/${r2}/orcies`, { identifier: BETA });
    expect(r.status).toBe(409); expect((await j(r)).code).toBe("name_changed");
    expect((await a.audit("room.refused")).some((d) => d === `invite to ${BETA} refused: this name now belongs to a different Orcie`)).toBe(true);
    expect((await a.get(`/api/conversations/${r2}`)).sharedWith ?? []).toEqual([]);
    expect(await peersOf(a)).toHaveLength(1);
    expect((await peersOf(a))[0]).toMatchObject({ id: aToB, fingerprint: before[0].fingerprint, state: "active" });
    // No statement at all is refused the same way.
    table.delete("beta");
    const none = await a.call("POST", `/api/conversations/${r2}/orcies`, { identifier: BETA });
    expect(none.status).toBe(409); expect((await j(none)).code).toBe("name_changed");
    await sleep(200);
    expect((await pending(b)).map((p) => p.roomId)).toEqual([rid]);
  });

  it("nameHeldBy: no statement or another key is false, the same key is true", async () => {
    const k = new Uint8Array(32).fill(7), k2 = new Uint8Array(32).fill(8);
    const st: NameKey = { name: "beta", publicKey: k, instanceId: "i" };
    expect(await nameHeldBy(async () => undefined, "beta", k)).toBe(false);
    expect(await nameHeldBy(async () => st, "beta", k2)).toBe(false);
    expect(await nameHeldBy(async () => st, "beta", Uint8Array.from(k))).toBe(true);
  });
});

describe("C4 test 22: the peer reaches only that room [automapal-orcie-be-2]", () => {
  it("frames for another room of the host are refused not_shared and audited; a type outside §2 is refused and audited", async () => {
    const a = await instance("Alpha", { nameHeld: yes }), b = await instance("Beta");
    const { aToB, bToA } = await pair(a, b);
    const rid = await room(a, "Shared");
    const hidden = await room(a, "Hidden");
    expect((await a.call("POST", `/api/conversations/${rid}/orcies`, { identifier: BETA })).status).toBe(200);
    expect((await answer(b, (await waitOne(b, "invite")).id, true)).status).toBe(200);
    await until(async () => (await mirrors(b)).length === 1);
    expect((await a.get(`/api/conversations/${rid}`)).sharedWith).toEqual([{ peerId: aToB, org: "Beta" }]);
    expect((await a.get(`/api/conversations/${hidden}`)).sharedWith ?? []).toEqual([]);
    const before = await messagesOf(a, hidden);

    // The shared room works: a post lands.
    expect(b.srv.peers.sendFrame(bToA, "room.post", { roomId: rid, postId: "ok1", text: "in the shared room" })).toBe(true);
    await until(async () => (await messagesOf(a, rid)).some((m) => m.text === "in the shared room"));
    // The other room does not.
    expect(b.srv.peers.sendFrame(bToA, "room.post", { roomId: hidden, postId: "x1", text: "sneaking in" })).toBe(true);
    expect(b.srv.peers.sendFrame(bToA, "room.agents", { roomId: hidden, add: [{ agentId: "ag1", displayName: "Spy" }] })).toBe(true);
    expect(b.srv.peers.sendFrame(bToA, "room.activity", { roomId: hidden, agentId: "ag1", state: "working" })).toBe(true);
    await until(async () => { const r = await a.audit("room.refused"); return ["room.post", "room.agents", "room.activity"].every((t) => r.some((d) => d.includes(`${t} refused`))); });
    const refused = await a.audit("room.refused");
    expect(refused.some((d) => d.includes("room.post refused: not_shared"))).toBe(true);
    expect(await messagesOf(a, hidden)).toEqual(before);
    expect(await a.audit("room.agent_joined")).toEqual([]);

    // A type outside §2.
    expect(b.srv.peers.sendFrame(bToA, "room.bogus", { roomId: rid })).toBe(true);
    await until(async () => (await a.audit("peer.refused")).some((d) => d.includes(`a frame of an unknown type "room.bogus"`)));
    expect((await peersOf(a))[0]).toMatchObject({ id: aToB, state: "active" });
  });

  it("a failed statement fetch for a paired peer refuses the invite (409 name_unchecked) and never falls back to the stored name", async () => {
    const a = await instance("Alpha", { nameHeld: async () => { throw new Error("cloud down"); } }), b = await instance("Beta");
    const { aToB } = await pair(a, b);
    const rid = await room(a, "Design");
    const r = await a.call("POST", `/api/conversations/${rid}/orcies`, { identifier: BETA });
    expect(r.status).toBe(409); expect((await j(r)).code).toBe("name_unchecked");
    expect((await a.audit("room.refused")).some((d) => d === `invite to ${BETA} refused: name not checked`)).toBe(true);
    expect((await a.get(`/api/conversations/${rid}`)).sharedWith ?? []).toEqual([]);
    await sleep(200);
    expect(await pending(b)).toEqual([]);
    expect((await peersOf(a))[0]).toMatchObject({ id: aToB, state: "active" });
  });

  it("an email-only host owner: the guest sees no email and no local part in the sender's name", async () => {
    const a = await instance("Alpha", { nameHeld: yes, email: "dana.lee@example.com" }), b = await instance("Beta");
    await pair(a, b);
    const rid = await room(a, "Design");
    expect((await a.call("POST", `/api/conversations/${rid}/orcies`, { identifier: BETA })).status).toBe(200);
    expect((await answer(b, (await waitOne(b, "invite")).id, true)).status).toBe(200);
    await until(async () => (await mirrors(b)).length === 1);
    const mid = (await mirrors(b))[0].id as string;
    expect((await a.call("POST", `/api/conversations/${rid}/messages`, { text: "from an email-only owner", clientMessageId: "e1" })).status).toBeLessThan(300);
    await until(async () => (await messagesOf(b, mid)).some((m) => m.text === "from an email-only owner"));
    const line = (await messagesOf(b, mid)).find((m) => m.text === "from an email-only owner");
    expect(line.senderName).not.toContain("@");
    expect(JSON.stringify(line)).not.toContain("dana.lee");
    expect(JSON.stringify(line)).not.toContain("example.com");
  });
});
