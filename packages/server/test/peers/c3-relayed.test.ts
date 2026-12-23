// docs/design/c3-shared-agents.md §13: the same shared-agent checks over a direct link and over a relayed one (D80). Two real
// instances, a real pairing; the relayed run puts a real relay and each instance's in-process cloud in between. B's side is driven
// through its peer link (the frames), A's side through its API. Author: automapal-orcie-be.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import { createRelay, rawKey, TrafficCap, type Lookup, type Relay } from "@orcie/relay";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { openSqliteSharedAgents } from "../../src/adapters/sqlite-shared-agents.js";
import { utcDay } from "../../src/domain/budget.js";
import { ownerSession } from "../../test-support/browser-auth.js";

type Mode = "direct" | "relayed";
interface Node { dir: string; srv: RunningServer; call: (m: string, p: string, b?: unknown) => Promise<Response>; get: (p: string) => Promise<any>; ctl: (p: string, b: unknown) => Promise<Response>; turns: () => Promise<any[]> }
let nodes: Node[] = [], relay: Relay | undefined;
afterEach(async () => { for (const n of nodes) { await n.srv.stop(); rmSync(n.dir, { recursive: true, force: true }); } nodes = []; relay?.close(); relay = undefined; });
const j = (r: Response) => r.json() as Promise<any>;
const until = async (f: () => Promise<boolean> | boolean, ms = 15_000) => { const end = Date.now() + ms; while (Date.now() < end) { if (await f()) return; await new Promise((r) => setTimeout(r, 25)); } throw new Error("timed out"); };

async function startRelay() {
  const lookups = { get: async (name: string): Promise<Lookup> => {
    for (const n of nodes) {
      const r = n.srv.testCloudNames?.lookup(name), key = r ? rawKey(r.publicKey) : undefined;
      if (r && key && !r.revoked) return { kind: "ok", rec: { name, instanceId: r.instanceId, publicKey: key, revoked: false } };
    }
    return { kind: "unknown" };
  }, forget: () => undefined, cached: () => true, allowNew: () => true };
  relay = createRelay({ tunnelHost: "relay.orcie.automapal.com", lookups, cap: new TrafficCap({ file: join(mkdtempSync(join(tmpdir(), "c3rel-cap-")), "cap.json"), readIface: () => undefined }), domain: "user.orcie.automapal.com", log: () => undefined });
  return await new Promise<number>((r) => (relay!.server as Server).listen(0, "127.0.0.1", () => r((relay!.server.address() as { port: number }).port)));
}

async function node(mode: Mode, name: string, relayPort: number): Promise<Node> {
  const dir = mkdtempSync(join(tmpdir(), `orcie-c3rel-${name}-`));
  const srv = await startServer({ port: 0, dataDir: dir, testLogin: true, enforceDailyLimits: false, instanceName: name, peerTimers: false,
    ...(mode === "relayed" ? { relay: { url: `http://127.0.0.1:${relayPort}`, tunnelHost: "relay.orcie.automapal.com" } } : { peer: { host: "127.0.0.1", port: 0 } }) });
  const svc = { authorization: `Bearer ${readFileSync(join(dir, "service-token"), "utf8").trim()}` };
  let { cookie, csrf } = await ownerSession(srv.url, dir, true);
  const call = (method: string, path: string, body?: unknown) =>
    fetch(`${srv.url}${path}`, { method, headers: { "content-type": "application/json", cookie, "x-csrf-token": csrf }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  const n: Node = { dir, srv, call, get: async (p) => j(await call("GET", p)), ctl: (p, b) => fetch(`${srv.url}${p}`, { method: "POST", headers: { "content-type": "application/json", ...svc }, body: JSON.stringify(b) }),
    turns: async () => (await j(await fetch(`${srv.url}/api/test/turns`, { headers: svc }))).turns };
  nodes.push(n);
  if (mode === "relayed") {
    expect((await fetch(`${srv.url}/api/test/cloud/register`, { method: "POST", headers: svc })).status).toBe(200);
    expect((await call("POST", "/api/cloud/name", { name })).status).toBe(200);
    expect((await call("PUT", "/api/cloud/access", { on: true })).status).toBe(200);
    await until(async () => (await n.get("/api/cloud")).tunnel === "ready");
  }
  return n;
}

async function setup(mode: Mode) {
  const relayPort = mode === "relayed" ? await startRelay() : 0;
  const a = await node(mode, "alpha", relayPort), b = await node(mode, "bravo", relayPort);
  const peersOf = async (x: Node) => (await x.get("/api/peers")).peers as any[];
  const code = await j(await a.call("POST", "/api/peers/codes", {}));
  expect((await b.call("POST", "/api/peers/accept", { code: code.code })).status).toBe(200);
  await until(async () => (await peersOf(a)).length === 1 && (await peersOf(b)).length === 1);
  const pa = (await peersOf(a))[0], pb = (await peersOf(b))[0];
  await a.call("POST", `/api/peers/${pa.id}/confirm`, { fingerprint: pa.fingerprint });
  await b.call("POST", `/api/peers/${pb.id}/confirm`, { fingerprint: pb.fingerprint });
  await until(async () => (await peersOf(a))[0].state === "active" && (await peersOf(b))[0].state === "active" && (await peersOf(b))[0].connected === true);
  const aToB = pa.id as string, bToA = pb.id as string;
  if (mode === "relayed") expect((await peersOf(b))[0].via).toBe("tunnel");
  const ada = (await j(await a.call("POST", "/api/agents", { name: "Ada", providerId: "fake", profile: { role: "Researcher" } }))).id as string;
  expect((await a.call("PUT", `/api/peers/${aToB}/shared-agents/${ada}`, {})).status).toBe(200);
  const s = openSqliteSharedAgents(a.dir, "default"); const ref = s.share(aToB, ada)!.ref; s.close();
  const got: { t: string; dmId: string; text?: string; reason?: string }[] = [];
  for (const t of ["agent.reply", "agent.refused"]) b.srv.peers.register(t, (ctx) => { got.push({ t, ...(ctx.frame as any) }); });
  const dm = (text: string) => { const dmId = randomUUID(); expect(b.srv.peers.sendFrame(bToA, "agent.dm", { ref, dmId, text })).toBe(true); return dmId; };
  const answer = async (dmId: string) => { await until(() => got.some((g) => g.dmId === dmId)); return got.find((g) => g.dmId === dmId)!; };
  const seed = (tokens: number, actions: number) => { const s2 = openSqliteSharedAgents(a.dir, "default"); s2.addPeerUsage(ada, aToB, utcDay(new Date()), tokens, actions); s2.close(); };
  return { a, b, aToB, bToA, ada, got, dm, answer, seed };
}

describe.each<Mode>(["direct", "relayed"])("C3 shared agents over a %s link", (mode) => {
  it("a DM to a shared agent is answered with one agent.reply", async () => {
    const { dm, answer, got } = await setup(mode);
    const id = dm("hello Ada");
    expect(await answer(id)).toMatchObject({ t: "agent.reply" });
    expect(got.filter((g) => g.dmId === id).length).toBe(1);
  }, 40_000);

  it("the pairing's budget cap refuses with the fixed 'unavailable'", async () => {
    const { dm, answer, seed } = await setup(mode);
    seed(50_000_000, 100_000);
    expect(await answer(dm("over the share"))).toMatchObject({ t: "agent.refused", reason: "unavailable" });
  }, 40_000);

  it("an unshare during a running turn sends no agent.reply", async () => {
    const { a, aToB, ada, dm, got } = await setup(mode);
    await a.ctl("/api/test/block", {});
    const id = dm("take your time");
    await until(async () => (await a.turns()).some((t) => t.agentId === ada)); // the turn has started, so it is the running turn that gets cancelled
    expect((await a.call("DELETE", `/api/peers/${aToB}/shared-agents/${ada}`)).status).toBe(204);
    await a.ctl("/api/test/release", {});
    await a.srv.idle();
    await new Promise((r) => setTimeout(r, 300));
    expect(got.some((g) => g.t === "agent.reply" && g.dmId === id)).toBe(false);
  }, 40_000);

  it("cutting the pairing during a running turn sends no agent.reply", async () => {
    const { a, aToB, bToA, b, ada, dm, got } = await setup(mode);
    await a.ctl("/api/test/block", {});
    const id = dm("take your time");
    await until(async () => (await a.turns()).some((t) => t.agentId === ada)); // the turn has started, so it is the running turn that gets cancelled
    expect((await a.call("DELETE", `/api/peers/${aToB}`)).status).toBe(204);
    await a.ctl("/api/test/release", {});
    await a.srv.idle();
    await new Promise((r) => setTimeout(r, 300));
    expect(got.some((g) => g.t === "agent.reply" && g.dmId === id)).toBe(false);
    await until(async () => ((await b.get("/api/peers")).peers as any[]).every((p) => p.id !== bToA || p.state !== "active"));
  }, 40_000);

  it("the owner's own turn still runs after a peer cap is hit", async () => {
    const { a, ada, dm, answer, seed } = await setup(mode);
    seed(50_000_000, 100_000);
    expect(await answer(dm("over"))).toMatchObject({ t: "agent.refused", reason: "unavailable" });
    const room = (await j(await a.call("POST", "/api/rooms", { title: "own", agentIds: [ada] }))).id as string;
    expect((await a.call("POST", `/api/conversations/${room}/messages`, { text: "ada: hello from the owner", clientMessageId: randomUUID() })).status).toBeLessThan(300);
    await until(async () => ((await a.get(`/api/conversations/${room}/messages`)).messages as any[]).some((m) => m.senderId === ada));
  }, 40_000);
});
