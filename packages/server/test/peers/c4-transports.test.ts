// C4 test 13 [automapal-orcie-be-3]: a shared room works the same over a direct link and through the relay (D80). One scenario,
// run once per transport: the host's room lines reach the guest as room.msg, the guest's agent joins, and its reply is stored
// on the host as a tainted peer line stamped with the guest's org.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createRelay, rawKey, TrafficCap, type Lookup, type Relay } from "@orcie/relay";
import { decodePairingCode } from "@orcie/contract";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { base32Decode, codeAt } from "../../src/domain/totp.js";

const DOMAIN = "user.orcie.automapal.com", TUNNEL = "relay.orcie.automapal.com";
interface Node { dir: string; srv: RunningServer; call: (method: string, path: string, body?: unknown) => Promise<Response> }
let nodes: Node[] = [], relay: Relay | undefined, relayPort = 0;
afterEach(async () => {
  for (const n of nodes) { await n.srv.stop(); rmSync(n.dir, { recursive: true, force: true }); }
  nodes = []; relay?.close(); relay = undefined;
});
const j = (r: Response) => r.json() as Promise<any>;
const until = async (f: () => Promise<boolean> | boolean, ms = 15_000) => { const t = Date.now(); while (!(await f())) { if (Date.now() - t > ms) throw new Error("timed out"); await new Promise((r) => setTimeout(r, 25)); } };

async function startRelay() {
  const lookups = { get: async (name: string): Promise<Lookup> => {
    for (const n of nodes) {
      const r = n.srv.testCloudNames?.lookup(name);
      const key = r ? rawKey(r.publicKey) : undefined;
      if (r && key && !r.revoked) return { kind: "ok", rec: { name, instanceId: r.instanceId, publicKey: key, revoked: false } };
    }
    return { kind: "unknown" };
  }, forget: () => undefined, cached: () => true, allowNew: () => true };
  relay = createRelay({ tunnelHost: TUNNEL, lookups, cap: new TrafficCap({ file: join(mkdtempSync(join(tmpdir(), "c4t13-cap-")), "cap.json"), readIface: () => undefined }), domain: DOMAIN, log: () => undefined, recheckMs: 100 });
  relayPort = await new Promise<number>((r) => (relay!.server as Server).listen(0, "127.0.0.1", () => r((relay!.server.address() as { port: number }).port)));
}

/** A logged-in server. Direct: it listens for peers on loopback. Relay: it is registered with its cloud, past two-step, its name claimed and its tunnel up. */
async function node(name: string, via: "direct" | "relay"): Promise<Node> {
  const dir = mkdtempSync(join(tmpdir(), `orcie-c4t13-${name}-`));
  const srv = await startServer({ port: 0, dataDir: dir, testLogin: true, peerTimers: false, instanceName: name,
    ...(via === "direct" ? { peer: { host: "127.0.0.1", port: 0 } } : { relay: { url: `http://127.0.0.1:${relayPort}`, tunnelHost: TUNNEL } }) });
  const token = readFileSync(join(dir, "service-token"), "utf8").trim();
  const l = await fetch(`${srv.url}/api/test/login`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body: JSON.stringify({ as: "owner" }) });
  let cookie = (l.headers.get("set-cookie") ?? "").split(";")[0]!;
  const csrfOf = async () => (await j(await fetch(`${srv.url}/api/session`, { headers: { cookie } }))).csrfToken as string;
  let csrf = await csrfOf();
  const call = (method: string, path: string, body?: unknown) => fetch(`${srv.url}${path}`, { method, headers: { "content-type": "application/json", cookie, "x-csrf-token": csrf }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  const n: Node = { dir, srv, call };
  nodes.push(n);
  if (via === "relay") {
    const e = await j(await call("POST", "/api/2fa/enroll", {}));
    const conf = await call("POST", "/api/2fa/confirm", { code: codeAt(base32Decode(e.secret), Math.floor(Date.now() / 30_000)) });
    expect(conf.status).toBe(200);
    cookie = (conf.headers.get("set-cookie") ?? "").split(";")[0] ?? cookie;
    csrf = await csrfOf();
    expect((await fetch(`${srv.url}/api/test/cloud/register`, { method: "POST", headers: { authorization: `Bearer ${token}` } })).status).toBe(200);
    expect((await call("POST", "/api/cloud/name", { name: name.toLowerCase() })).status).toBe(200);
    expect((await call("PUT", "/api/cloud/access", { on: true })).status).toBe(200); // the tunnel takes streams (peer ones too) only with cloud access on
    await until(async () => (await j(await call("GET", "/api/cloud"))).tunnel === "ready");
  }
  return n;
}
const peersOf = async (x: Node) => (await j(await x.call("GET", "/api/peers"))).peers as any[];

/** `a` makes a code, `b` accepts it, both owners confirm, both sides are active. Returns each side's id for the other. */
async function pair(a: Node, b: Node, via: "direct" | "relay") {
  const code = (await j(await a.call("POST", "/api/peers/codes", {}))).code as string;
  expect(decodePairingCode(code)?.a.startsWith("relay:")).toBe(via === "relay"); // the code really points at the transport under test
  const acc = await b.call("POST", "/api/peers/accept", { code });
  expect(acc.status, await acc.clone().text()).toBe(200);
  await until(async () => (await peersOf(a)).length === 1 && (await peersOf(a))[0].connected === true);
  const pa = (await peersOf(a))[0], pb = (await peersOf(b))[0];
  expect(pb.via === "tunnel").toBe(via === "relay");
  await a.call("POST", `/api/peers/${pa.id}/confirm`, { fingerprint: pa.fingerprint });
  await b.call("POST", `/api/peers/${pb.id}/confirm`, { fingerprint: pb.fingerprint });
  await until(async () => (await peersOf(a))[0].state === "active" && (await peersOf(b))[0].state === "active");
  return { aToB: pa.id as string, bToA: pb.id as string };
}

describe("C4 test 13 [automapal-orcie-be-3]: a shared room over each transport", () => {
  it.each(["direct", "relay"] as const)("over %s: the host's lines reach the guest, the guest's agent joins, its reply lands tainted with the guest's org", async (via) => {
    if (via === "relay") await startRelay();
    const a = await node("Alpha", via), b = await node("Beta", via);
    const { aToB, bToA } = await pair(a, b, via);
    const ag = a.srv.store.agents()[0]!;
    const r = a.srv.store.createRoom({ title: "Plan", agentIds: [ag.id] });
    if (r === "no-agent") throw new Error("room");
    const shared = r.id;
    const got: any[] = [];
    b.srv.roomsForTest!.guest.isMirror = (roomId, peerId) => peerId === bToA && roomId === shared;
    b.srv.roomsForTest!.guest.msg = (m: any) => { got.push(m); };
    a.srv.roomsForTest!.share(shared, aToB);
    // Host to guest: an owner line goes out as room.msg with the host's org.
    await a.call("POST", `/api/conversations/${shared}/messages`, { text: "hello there", clientMessageId: "m1" });
    await until(() => got.length >= 1);
    expect(got[0]).toMatchObject({ peerId: bToA, org: "Alpha", roomId: shared, text: "hello there", sender: { org: "Alpha", kind: "person" } });
    // Guest to host: its agent joins, then replies; the host stamps the org from the pairing and stores the line tainted.
    const link = b.srv.roomsForTest!.link();
    expect(link.sendAgents(bToA, shared, { add: [{ agentId: "scout", displayName: "Scout" }] })).toBe(true);
    await until(() => a.srv.roomsForTest!.members(shared).length === 1);
    expect(a.srv.roomsForTest!.members(shared)).toEqual([{ peerId: aToB, agentRef: "scout", name: "Scout" }]);
    link.sendReply(bToA, { roomId: shared, agentId: "scout", text: "from beta", inReplyTo: 1 });
    const msgs = async () => ((await j(await a.call("GET", `/api/conversations/${shared}/messages`))).messages ?? []) as any[];
    await until(async () => (await msgs()).some((m) => m.text === "from beta"));
    expect((await msgs()).find((m) => m.text === "from beta")).toMatchObject({ senderRole: "agent", senderName: "Scout", senderOrg: "Beta", tainted: true });
  }, 60_000);
});
