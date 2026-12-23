// #358 (owner C2): an owner is shown by name in shared rooms, not "Owner".
// - host room.msg carries the owner's own Orcie name (ownerLabel), not the stored "Owner" placeholder;
// - guest room.post carries the guest owner's D105 name when set, otherwise their own Orcie name;
// - never an email address or its local part; "Owner" stays only when nobody has signed in yet (no name at all).
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { openSqlitePeople, OWNER_ID } from "../../src/adapters/sqlite-people.js";
import { ownerSession } from "../../test-support/browser-auth.js";

let dirs: string[] = []; let servers: RunningServer[] = [];
const j = (r: Response) => r.json() as Promise<any>;
type Who = { name?: string; email: string };
async function instance(name: string, who?: Who) {
  const dir = mkdtempSync(join(tmpdir(), "orcie-c4n-")); dirs.push(dir);
  if (who) { const p = openSqlitePeople(dir, "default", new Date()); p.setSub(OWNER_ID, `sub-${name}`, who.email, who.name); }
  const srv = await startServer({ port: 0, dataDir: dir, testLogin: true, instanceName: name, peerTimers: false, peer: { host: "127.0.0.1", port: 0 } });
  servers.push(srv);
  const { cookie, csrf } = await ownerSession(srv.url, dir, true);
  const call = (method: string, path: string, body?: unknown) =>
    fetch(`${srv.url}${path}`, { method, headers: { "content-type": "application/json", cookie, "x-csrf-token": csrf }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  const get = async (path: string) => j(await call("GET", path));
  return { srv, call, get };
}
type I = Awaited<ReturnType<typeof instance>>;
beforeEach(() => { dirs = []; servers = []; });
afterEach(async () => { for (const s of servers) await s.stop(); for (const d of dirs) rmSync(d, { recursive: true, force: true }); });
const until = async (f: () => Promise<boolean> | boolean, ms = 5000) => { const end = Date.now() + ms; while (Date.now() < end) { if (await f()) return; await new Promise((r) => setTimeout(r, 25)); } throw new Error("timed out"); };
const peersOf = async (x: I) => (await x.get("/api/peers")).peers as any[];
async function pair(a: I, b: I) {
  const code = await j(await a.call("POST", "/api/peers/codes", {}));
  expect((await b.call("POST", "/api/peers/accept", { code: code.code })).status).toBe(200);
  await until(async () => (await peersOf(a)).length === 1 && (await peersOf(a))[0].connected === true);
  const pa = (await peersOf(a))[0], pb = (await peersOf(b))[0];
  await a.call("POST", `/api/peers/${pa.id}/confirm`, { fingerprint: pa.fingerprint });
  await b.call("POST", `/api/peers/${pb.id}/confirm`, { fingerprint: pb.fingerprint });
  await until(async () => (await peersOf(a))[0].state === "active" && (await peersOf(b))[0].state === "active");
  return { aToB: pa.id as string };
}
async function room(x: I) {
  const agents = (await x.get("/api/agents")).agents as any[];
  const r = await x.call("POST", "/api/rooms", { title: "Design", agentIds: agents.length ? [agents[0].id] : [] });
  return (await j(r)).id as string;
}
const messagesOf = async (x: I, cid: string) => ((await x.get(`/api/conversations/${cid}/messages`)).messages ?? []) as any[];
const mirrorsOf = async (x: I) => ((await x.get("/api/conversations")).conversations as any[]).filter((c) => c.mirror);

describe("#358 an owner is shown by name in shared rooms", () => {
  it("host room.msg carries the owner's own Orcie name; guest room.post carries the guest owner's name; no email or '@' in either", async () => {
    const a = await instance("Alpha", { name: "Dana Lee", email: "dana.lee@example.com" });
    const b = await instance("Beta", { name: "Ben Guest", email: "ben.guest@example.com" });
    const { aToB } = await pair(a, b);
    const rid = await room(a);
    expect((await a.call("POST", `/api/conversations/${rid}/peers`, { peerId: aToB })).status).toBe(200);
    { const G = b; await until(async () => ((await G.get("/api/peers/rooms/pending")).pending as any[]).length === 1); expect((await G.call("POST", `/api/peers/rooms/pending/${((await G.get("/api/peers/rooms/pending")).pending as any[])[0].id}/answer`, { accept: true })).status).toBe(200); }
    await until(async () => (await mirrorsOf(b)).length === 1);
    const mid = (await mirrorsOf(b))[0].id as string;
    // Host owner posts in the shared room: stored here as "Owner", forwarded as the owner's own name.
    await a.call("POST", `/api/conversations/${rid}/messages`, { text: "hello from the host", clientMessageId: "h1" });
    await until(async () => (await messagesOf(b, mid)).some((m) => m.text === "hello from the host"));
    const hostLine = (await messagesOf(b, mid)).find((m) => m.text === "hello from the host");
    expect(hostLine.senderName).toBe("Dana Lee");
    expect(hostLine.senderName).not.toContain("@");
    expect(JSON.stringify(hostLine)).not.toContain("dana.lee@");
    // Guest owner posts in the mirror: room.post carries the guest owner's own name; the host shows it.
    await b.call("POST", `/api/conversations/${mid}/messages`, { text: "hello from the guest", clientMessageId: "g1" });
    await until(async () => (await messagesOf(a, rid)).some((m) => m.text === "hello from the guest"));
    const guestLine = (await messagesOf(a, rid)).find((m) => m.text === "hello from the guest");
    expect(guestLine).toMatchObject({ senderRole: "member", senderName: "Ben Guest" });
    expect(guestLine.senderName).not.toContain("@");
    // D105 keeps overriding it when the guest owner sets one.
    expect((await b.call("PUT", "/api/settings/room-name", { name: "Ben Shared" })).status).toBe(200);
    await b.call("POST", `/api/conversations/${mid}/messages`, { text: "with my shared name", clientMessageId: "g2" });
    await until(async () => (await messagesOf(a, rid)).some((m) => m.text === "with my shared name"));
    expect((await messagesOf(a, rid)).find((m) => m.text === "with my shared name").senderName).toBe("Ben Shared");
  });

  it("never sends an email address or its local part: an install with only an address and no name still shows 'Owner'", async () => {
    const a = await instance("Alpha", { email: "dana.lee@example.com" });
    const b = await instance("Beta", { email: "ben.guest@example.com" });
    const { aToB } = await pair(a, b);
    const rid = await room(a);
    expect((await a.call("POST", `/api/conversations/${rid}/peers`, { peerId: aToB })).status).toBe(200);
    { const G = b; await until(async () => ((await G.get("/api/peers/rooms/pending")).pending as any[]).length === 1); expect((await G.call("POST", `/api/peers/rooms/pending/${((await G.get("/api/peers/rooms/pending")).pending as any[])[0].id}/answer`, { accept: true })).status).toBe(200); }
    await until(async () => (await mirrorsOf(b)).length === 1);
    const mid = (await mirrorsOf(b))[0].id as string;
    await a.call("POST", `/api/conversations/${rid}/messages`, { text: "no name here", clientMessageId: "h1" });
    await until(async () => (await messagesOf(b, mid)).some((m) => m.text === "no name here"));
    // The guest store marks a peer person called "Owner" with " (peer)" (cleanPeerName); the name crossed the link was "Owner".
    const hostLine = (await messagesOf(b, mid)).find((m) => m.text === "no name here");
    expect(hostLine.senderName).toMatch(/^Owner( \(peer\))?$/);
    await b.call("POST", `/api/conversations/${mid}/messages`, { text: "guest no name", clientMessageId: "g1" });
    await until(async () => (await messagesOf(a, rid)).some((m) => m.text === "guest no name"));
    const line = (await messagesOf(a, rid)).find((m) => m.text === "guest no name");
    expect(line.senderName).toBe("Owner");
    // What crossed the link carries neither address nor its local part.
    const crossed = JSON.stringify(hostLine) + JSON.stringify(line);
    expect(crossed).not.toContain("dana.lee");
    expect(crossed).not.toContain("ben.guest");
    expect(crossed).not.toContain("@example.com");
  });
});
