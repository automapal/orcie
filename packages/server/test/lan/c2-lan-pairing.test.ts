// #223 (C2, D44 over D144): two Orcie instances in one process, separate data dirs, both with the home network's https listener on.
// Each owner signs in over their own LAN https listener (a one-time link, the TLS cookie) and does the whole pairing from there:
// code, accept, fingerprint confirm, share an agent, message the other side's shared agent both ways, and cut. The Orcie-to-Orcie
// link itself is the C2 peer listener (pinned Ed25519, TLS 1.3), here on loopback; on two machines it is the LAN address set with
// ORCIE_PEER_HOST. Certificates are self-signed with openssl and interfaces faked, as d144-lan-tls.test.ts. [automapal-orcie-be-3]
import { execFileSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import type { AddressInfo } from "node:net";
import { request as httpsRequest } from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import type { Ifaces } from "../../src/domain/lan-net.js";
import { keyPath } from "../../test-support/browser-auth.js";

let dirs: string[] = []; let servers: RunningServer[] = [];
afterEach(async () => { for (const s of servers) await s.stop(); for (const d of dirs) rmSync(d, { recursive: true, force: true }); servers = []; dirs = []; });
const tmp = (p: string) => { const d = mkdtempSync(join(tmpdir(), p)); dirs.push(d); return d; };
const freePort = () => new Promise<number>((ok) => { const s = createServer(); s.listen(0, "127.0.0.1", () => { const p = (s.address() as AddressInfo).port; s.close(() => ok(p)); }); });
const until = async (f: () => Promise<boolean>, ms = 8000) => { const end = Date.now() + ms; while (Date.now() < end) { if (await f()) return; await new Promise((r) => setTimeout(r, 25)); } throw new Error("timed out"); };

interface Res { status: number; headers: Record<string, string | string[] | undefined>; body: string }

/** One instance with LAN https on at `name` (a self-signed certificate for it), and its owner signed in over that listener. */
async function instance(label: string, ip: string, name: string) {
  const dir = tmp("orcie-c2lan-"), tlsDir = tmp("orcie-c2lan-pem-");
  const key = join(tlsDir, "k.key"), cert = join(tlsDir, "k.crt");
  execFileSync("openssl", ["req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1", "-nodes", "-keyout", key, "-out", cert, "-subj", `/CN=${name}`, "-addext", `subjectAltName=DNS:${name}`, "-days", "2"], { stdio: "ignore" });
  chmodSync(key, 0o600);
  const port = await freePort();
  const ifaces: Ifaces = { eth0: [{ address: ip, netmask: "255.255.255.0", family: "IPv4", internal: false, cidr: `${ip}/24` }] };
  const srv = await startServer({
    port: 0, dataDir: dir, serverKeyPath: keyPath(), testLogin: true, instanceName: label, peerTimers: false, sharedAgents: true,
    peer: { host: "127.0.0.1", port: 0 },
    lan: { on: true, port, test: { ifaces: () => ifaces as never, listenOn: () => "127.0.0.1", sourceCheck: () => ({ ok: true }) }, tls: { name, keyFile: key, certFile: cert } },
  });
  servers.push(srv);
  const host = `${name}:${port}`;
  const send = (method: string, path: string, headers: Array<[string, string]>, body?: string): Promise<Res> => new Promise((ok, bad) => {
    const r = httpsRequest({ host: "127.0.0.1", port, method, path, setHost: false, rejectUnauthorized: false, servername: name }, (res) => {
      let b = ""; res.setEncoding("utf8"); res.on("data", (d: string) => { b += d; }); res.on("end", () => ok({ status: res.statusCode ?? 0, headers: res.headers, body: b }));
    });
    r.on("error", bad);
    r.appendHeader("Host", host);
    for (const [k, v] of headers) r.appendHeader(k, v);
    if (body !== undefined) { r.setHeader("Content-Length", Buffer.byteLength(body)); r.end(body); } else r.end();
  });
  // The one-time link (`orcie lan link`), minted on this machine and opened over the TLS listener.
  const token = readFileSync(join(dir, "service-token"), "utf8").trim();
  const link = (await (await fetch(`${srv.url}/api/local-signin/new?lan=1`, { method: "POST", headers: { authorization: `Bearer ${token}` } })).json() as { link: string }).link;
  expect(link.startsWith(`https://${host}/`)).toBe(true);
  const u = new URL(link);
  const signin = await send("GET", u.pathname + u.search, []);
  const cookie = String([signin.headers["set-cookie"]].flat().find((x) => String(x).startsWith("orcie_lan_tls_sid=")) ?? "").split(";")[0]!;
  expect(cookie).toMatch(/^orcie_lan_tls_sid=./);
  const sres = await send("GET", "/api/session", [["Cookie", cookie]]);
  expect(sres.status, sres.body).toBe(200);
  const session = JSON.parse(sres.body) as { csrfToken: string; via: string };
  expect(session.via).toBe("public"); // the encrypted home address
  /** An owner call over this instance's LAN https listener. */
  const call = async (method: string, path: string, body?: unknown): Promise<{ status: number; json: any }> => {
    const r = await send(method, path, [["Cookie", cookie], ["Origin", `https://${host}`], ["x-csrf-token", session.csrfToken], ["content-type", "application/json"]], body === undefined ? undefined : JSON.stringify(body));
    let json: any; try { json = r.body ? JSON.parse(r.body) : undefined; } catch { json = { raw: r.body.slice(0, 200) }; }
    return { status: r.status, json };
  };
  const get = async (path: string) => { const r = await call("GET", path); expect(r.status, `GET ${path} ${JSON.stringify(r.json)}`).toBe(200); return r.json; };
  const audit = async (kind: string) => (await get(`/api/audit?kind=${kind}`)).entries as any[];
  return { srv, call, get, audit };
}
type I = Awaited<ReturnType<typeof instance>>;
const peersOf = async (x: I) => (await x.get("/api/peers")).peers as any[];

/** Hires an echo agent and shares it with the pairing; returns its ref as the other side lists it over the link. */
async function share(owner: I, ownerPeer: string, other: I, otherPeer: string, name: string): Promise<string> {
  const made = await owner.call("POST", "/api/agents", { name, providerId: "fake", profile: { role: "Researcher" } });
  expect(made.status, JSON.stringify(made.json)).toBeLessThan(300);
  expect((await owner.call("PUT", `/api/peers/${ownerPeer}/shared-agents/${made.json.id}`, {})).status).toBe(200);
  let ref = "";
  await until(async () => { const l = (await other.get(`/api/peers/${otherPeer}/agents`)).agents as any[]; ref = l.find((x) => x.name === name)?.ref ?? ""; return ref !== ""; });
  return ref;
}
/** Sends `text` to the other side's shared agent and waits for its echo. */
async function ask(x: I, peer: string, ref: string, text: string) {
  const url = `/api/peers/${peer}/agents/${ref}/messages`;
  const r = await x.call("POST", url, { text });
  expect(r.status, JSON.stringify(r.json)).toBe(202);
  await until(async () => ((await x.get(url)).messages as any[]).some((m) => m.dmId === r.json.dmId && m.from === "agent"));
  return ((await x.get(url)).messages as any[]).filter((m) => m.dmId === r.json.dmId).map((m) => [m.from, m.text]);
}

describe("#223 C2 direct pairing between two instances with LAN https on", () => {
  it("pairs from each owner's LAN https page, carries a message both ways, and a cut stops it on both sides", async () => {
    const a = await instance("Alpha", "192.168.1.20", "h4k2xq.lan.orcie.automapal.com");
    const b = await instance("Beta", "192.168.1.21", "p7m3zr.lan.orcie.automapal.com");

    // Pair: A makes a code, B pastes it, both see the same fingerprint and confirm it.
    const code = await a.call("POST", "/api/peers/codes", { label: "for Beta" });
    expect(code.status).toBe(201);
    const acc = await b.call("POST", "/api/peers/accept", { code: code.json.code });
    expect(acc.status, JSON.stringify(acc.json)).toBe(200);
    await until(async () => (await peersOf(a)).length === 1 && (await peersOf(a))[0].connected === true);
    const pa = (await peersOf(a))[0], pb = (await peersOf(b))[0];
    expect(pa.fingerprint).toBe(pb.fingerprint);
    expect([pa.state, pb.state]).toEqual(["pending_confirm", "pending_confirm"]);
    expect((await a.call("POST", `/api/peers/${pa.id}/confirm`, { fingerprint: pa.fingerprint })).status).toBe(200);
    expect((await b.call("POST", `/api/peers/${pb.id}/confirm`, { fingerprint: pb.fingerprint })).status).toBe(200);
    await until(async () => (await peersOf(a))[0]?.state === "active" && (await peersOf(b))[0]?.state === "active");

    // A message crosses both ways: B asks A's shared agent, A asks B's.
    const ada = await share(a, pa.id, b, pb.id, "Ada");
    const bea = await share(b, pb.id, a, pa.id, "Bea");
    expect(await ask(b, pb.id, ada, "hello Ada")).toEqual([["me", "hello Ada"], ["agent", "echo: hello Ada"]]);
    expect(await ask(a, pa.id, bea, "hello Bea")).toEqual([["me", "hello Bea"], ["agent", "echo: hello Bea"]]);

    // A cuts from its LAN page: the pairing leaves both lists, and neither side can send any more.
    expect((await a.call("DELETE", `/api/peers/${pa.id}`)).status).toBe(204);
    await until(async () => (await peersOf(b)).length === 0);
    expect(await peersOf(a)).toEqual([]);
    expect((await b.call("POST", `/api/peers/${pb.id}/agents/${ada}/messages`, { text: "still there?" })).status).toBe(404);
    expect((await a.call("POST", `/api/peers/${pa.id}/agents/${bea}/messages`, { text: "still there?" })).status).toBe(404);
    await b.srv.peersForTest!.reconnectNow(); // B does not dial a cut pairing back up
    expect(await peersOf(a)).toEqual([]);
    expect((await b.call("GET", `/api/peers/${pb.id}/agents`)).status).toBe(404);
    expect(await a.audit("peer.refused")).toEqual([]);
    expect(await b.audit("peer.cut")).toHaveLength(1);
    // Nothing above was refused as a home-network request.
    for (const x of [a, b]) expect(await x.audit("lan.refused")).toEqual([]);
  });
});
