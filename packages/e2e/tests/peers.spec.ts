import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { expect, test } from "@playwright/test";
import {
  PAIRING_CODE_PREFIX, PEER_LIMITS, allowedPeerHost, decodePairingCode, encodePairingCode, fromBase64Url, instanceIdFor, isLoopbackHost, pairingFingerprint,
  type CodeStateView, type PairingCodeCreated, type PeerListenerView, type PeerView, type PeersView,
} from "@orcie/contract";
import { CSRF, PORT, serviceToken } from "./helpers";

// C2, direct peer pairing (D44, docs/design/cloud-connect.md C2, the route comments in packages/contract/src/peers.ts).
// Black box over HTTP between two real Orcie processes:
//   A is the suite's shared e2e server (UI port ORCIE_PORT, peer listener 127.0.0.1:ORCIE_PEER_PORT, 7793 in the config);
//   B and C are started here from the built server (packages/server/dist/main.js, as dev:local runs it) with their own free
//   UI and peer ports, a temporary data folder and HOME, and the external listener off; they are stopped and removed after.
// What this leaves on A: no pending code, no listed pairing (the cut rows stay in A's audit log and store by design), the
// listener closed again, and A's test clock untouched (the expiry case moves only B's and C's clocks).
// Pairing accepts are kept under PEER_LIMITS.acceptsPerMinute per instance.

const ROOT = path.resolve(__dirname, "../../..");
const A_PEER_PORT = Number(process.env.ORCIE_PEER_PORT ?? "7793");
const FP = /^[0-9a-f]{4}( [0-9a-f]{4}){5}$/;
const freePort = () => new Promise<number>((res, rej) => { const s = net.createServer(); s.once("error", rej); s.listen(0, "127.0.0.1", () => { const p = (s.address() as net.AddressInfo).port; s.close(() => res(p)); }); });

/** A minimal owner client: cookie jar, CSRF only when asked, Origin on writes. */
class Client {
  cookie = ""; csrf = "";
  constructor(readonly port: number) {}
  get base() { return `http://127.0.0.1:${this.port}`; }
  async req(method: string, route: string, body?: unknown, opts: { csrf?: boolean; headers?: Record<string, string> } = {}) {
    const headers: Record<string, string> = { ...(opts.headers ?? {}) };
    if (this.cookie) headers.cookie = this.cookie;
    if (method !== "GET") { headers.origin = this.base; if (this.csrf && opts.csrf !== false) headers[CSRF] = this.csrf; }
    if (body !== undefined) headers["content-type"] = "application/json";
    const r = await fetch(this.base + route, { method, headers, redirect: "manual", ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
    const set = r.headers.getSetCookie();
    if (set.length) this.cookie = set.map((c) => c.split(";")[0]).join("; ");
    const text = await r.text(); let json: any; try { json = JSON.parse(text); } catch { json = undefined; }
    return { status: r.status, json, text };
  }
  async signIn(token: string, as: Record<string, string> = { as: "owner" }) {
    const l = await this.req("POST", "/api/test/login", as, { headers: { authorization: `Bearer ${token}` } });
    expect(l.status, l.text).toBe(200);
    const s = await this.req("GET", "/api/session");
    expect(s.status).toBe(200);
    this.csrf = s.json.csrfToken;
    return this;
  }
  peers = async () => (await this.req("GET", "/api/peers")).json as PeersView;
  listener = async () => ((await this.req("GET", "/api/peers/listener")).json as PeerListenerView).listener;
  peer = async (id: string) => (await this.peers()).peers.find((p) => p.id === id);
  createCode = async (label = "") => {
    const r = await this.req("POST", "/api/peers/codes", label ? { label } : {});
    expect(r.status, r.text).toBe(201);
    return r.json as PairingCodeCreated;
  };
  accept = (code: string) => this.req("POST", "/api/peers/accept", { code });
}

/** One extra instance from the built server: its own data, HOME, UI and peer ports, test clock and name. */
function instance(name: string, workspace: string) {
  const h = { dir: "", home: "", port: 0, peerPort: 0, server: undefined as ChildProcess | undefined };
  const token = () => fs.readFileSync(path.join(h.dir, "service-token"), "utf8").trim();
  return {
    h, token,
    async start() {
      h.dir = fs.mkdtempSync(path.join(os.tmpdir(), "orcie-peer-e2e-")); h.home = fs.mkdtempSync(path.join(os.tmpdir(), "orcie-peer-e2e-home-"));
      h.port = await freePort(); h.peerPort = await freePort();
      // The server's own output goes to a file, so a start that never answers says why (a full run once timed out here, 20 s,
      // and passed alone: the cause was invisible with stdio ignored).
      const log = fs.openSync(path.join(h.home, "server.log"), "a");
      h.server = spawn(process.execPath, ["--no-warnings", "packages/server/dist/main.js"], {
        cwd: ROOT, stdio: ["ignore", log, log],
        env: { PATH: process.env.PATH, HOME: h.home, XDG_CONFIG_HOME: path.join(h.home, ".config"), ORCIE_TEST_LOGIN: "1", ORCIE_DATA_DIR: h.dir, ORCIE_PORT: String(h.port),
          ORCIE_HOST: "127.0.0.1", ORCIE_WEB_DIR: "apps/web/dist", ORCIE_WORKSPACE: workspace, ORCIE_INSTANCE_NAME: name,
          ORCIE_PEER_HOST: "127.0.0.1", ORCIE_PEER_PORT: String(h.peerPort), ORCIE_EXTERNAL_HOST: "off" },
      });
      fs.closeSync(log);
      const tail = () => { try { return fs.readFileSync(path.join(h.home, "server.log"), "utf8").split("\n").slice(-15).join("\n"); } catch { return "(no log)"; } };
      try {
        await expect.poll(async () => (await fetch(`http://127.0.0.1:${h.port}/api/health`).catch(() => undefined))?.status, { timeout: 20_000 }).toBe(200);
      } catch (e) {
        throw new Error(`peer instance ${name} (port ${h.port}, exit ${h.server?.exitCode ?? "none"}) never answered /api/health; its log:\n${tail()}`, { cause: e });
      }
      await expect.poll(() => fs.existsSync(path.join(h.dir, "service-token"))).toBe(true);
    },
    async advance(ms: number) {
      const r = await fetch(`http://127.0.0.1:${h.port}/api/test/clock`, { method: "POST", headers: { authorization: `Bearer ${token()}`, "content-type": "application/json" }, body: JSON.stringify({ advanceMs: ms }) });
      expect(r.status).toBe(200);
    },
    async stop() {
      const s = h.server; h.server = undefined;
      if (s && s.exitCode === null) { const gone = new Promise((r) => s.once("exit", r)); s.kill("SIGTERM"); await gone; }
      for (const d of [h.dir, h.home]) if (d) fs.rmSync(d, { recursive: true, force: true });
    },
  };
}

/** Starts the built server with a peer host and returns its exit code and stderr; null if it was still up after 20 s. */
async function startupWith(peerHost: string): Promise<{ code: number | null; err: string }> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "orcie-peer-bind-")), home = fs.mkdtempSync(path.join(os.tmpdir(), "orcie-peer-bind-home-"));
  const s = spawn(process.execPath, ["--no-warnings", "packages/server/dist/main.js"], {
    cwd: ROOT, stdio: ["ignore", "ignore", "pipe"],
    env: { PATH: process.env.PATH, HOME: home, ORCIE_TEST_LOGIN: "1", ORCIE_DATA_DIR: dir, ORCIE_PORT: String(await freePort()), ORCIE_HOST: "127.0.0.1",
      ORCIE_WORKSPACE: "qa-peer-bind", ORCIE_PEER_HOST: peerHost, ORCIE_PEER_PORT: String(await freePort()), ORCIE_EXTERNAL_HOST: "off" },
  });
  let err = ""; s.stderr!.on("data", (c) => (err += c));
  const code = await new Promise<number | null>((res) => {
    const t = setTimeout(() => { s.kill("SIGKILL"); res(null); }, 20_000);
    // "close", not "exit": exit can come before the last of stderr is read, which left `err` empty once under load.
    s.once("close", (c) => { clearTimeout(t); res(c); });
  });
  for (const d of [dir, home]) fs.rmSync(d, { recursive: true, force: true });
  return { code, err };
}

/** Reads a server's test clock without moving it (advanceMs 0). */
const clockOf = async (port: number, token: string) => {
  const r = await fetch(`http://127.0.0.1:${port}/api/test/clock`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify({ advanceMs: 0 }) });
  expect(r.status).toBe(200);
  return Date.parse(((await r.json()) as { now: string }).now);
};

const leaksNothing = (json: unknown, code: string, secret: string) => {
  const s = JSON.stringify(json);
  expect(s).not.toContain(code);
  expect(s).not.toContain(secret);
  expect(s).not.toContain(PAIRING_CODE_PREFIX);
};

test.describe("C2: direct peer pairing between two instances", () => {
  test.describe.configure({ mode: "serial" });
  const B = instance("QA Peer B", "qa-peer-b");
  let a: Client, b: Client;

  test.beforeAll(async () => {
    test.setTimeout(60_000);
    await B.start();
    // Earlier specs move the shared server's test clock forward (hours, in a full run). Peer frames more than
    // PEER_LIMITS.clockSkewMs (5 min) off the receiver's clock end the connection, so bring B's clock level with A's first;
    // otherwise every pairing below would be refused for the skew, not for the reason each test is about.
    const ahead = (await clockOf(Number(PORT), serviceToken())) - (await clockOf(B.h.port, B.token()));
    if (ahead > 0) await B.advance(ahead);
    expect(Math.abs((await clockOf(Number(PORT), serviceToken())) - (await clockOf(B.h.port, B.token())))).toBeLessThan(5_000);
  });
  test.afterAll(async () => {
    // Leave A as found: no waiting code, no listed pairing.
    if (a) {
      const v = await a.peers();
      for (const c of v.codes) await a.req("DELETE", `/api/peers/codes/${c.id}`);
      for (const p of v.peers) await a.req("DELETE", `/api/peers/${p.id}`);
    }
    await B.stop();
  });
  test.beforeEach(async () => {
    a = await new Client(Number(PORT)).signIn(serviceToken());
    b = await new Client(B.h.port).signIn(B.token());
  });

  test("owner routes: signed out, a person, or no CSRF token is refused, and nothing is created", async () => {
    const before = await a.peers();
    expect(before.codes).toEqual([]);
    expect(before.peers).toEqual([]);
    expect(await a.listener()).toBeNull();

    const out = new Client(Number(PORT));
    for (const [m, r, body] of [["GET", "/api/peers"], ["GET", "/api/peers/listener"], ["POST", "/api/peers/codes", {}], ["POST", "/api/peers/accept", { code: "x" }],
      ["GET", "/api/peers/codes/code_0000000000000000"], ["DELETE", "/api/peers/codes/code_0000000000000000"], ["POST", "/api/peers/peer_x/confirm", { fingerprint: "x" }],
      ["POST", "/api/peers/peer_x/reject", {}], ["DELETE", "/api/peers/peer_x"]] as const) {
      expect([401, 403], `${m} ${r} signed out`).toContain((await out.req(m, r, body)).status);
    }
    // A signed-in person who is not the owner (on B, so the shared server gets no new person).
    const person = await new Client(B.h.port).signIn(B.token(), { as: "person", email: "peer-person@example.com" });
    expect([401, 403]).toContain((await person.req("POST", "/api/peers/codes", {})).status);
    expect([401, 403]).toContain((await person.req("GET", "/api/peers")).status);
    expect([401, 403]).toContain((await person.req("GET", "/api/peers/listener")).status);
    // The owner without the CSRF header: every write is refused.
    expect((await a.req("POST", "/api/peers/codes", { label: "no csrf" }, { csrf: false })).status).toBe(403);
    expect((await a.req("POST", "/api/peers/accept", { code: "x" }, { csrf: false })).status).toBe(403);
    expect((await b.req("POST", "/api/peers/codes", {}, { csrf: false })).status).toBe(403);

    // Nothing was created on either side, and no listener opened.
    for (const c of [a, b]) {
      const v = await c.peers();
      expect(v.codes).toEqual([]);
      expect(v.peers).toEqual([]);
      expect(await c.listener()).toBeNull();
    }
    const audit = JSON.stringify((await a.req("GET", "/api/audit?limit=500")).json);
    expect(audit).not.toContain("no csrf");
  });

  test("a pairing code is shown once: its state, the list and the audit never carry it; DELETE cancels it", async () => {
    const created = await a.createCode("for B (shown once)");
    expect(created.code.startsWith(PAIRING_CODE_PREFIX)).toBe(true);
    const body = decodePairingCode(created.code)!;
    expect(body).toBeDefined();
    expect(body.c).toBe(created.id);
    expect(body.e).toBe(created.expiresAt);
    expect(fromBase64Url(body.s)!.length).toBe(32);
    expect(await instanceIdFor(fromBase64Url(body.k)!)).toBe(body.i);
    // Against A's own clock: earlier specs move the shared server's test clock forward. advanceMs 0 reads it without moving it.
    const aNow = await fetch(`http://127.0.0.1:${PORT}/api/test/clock`, { method: "POST", headers: { authorization: `Bearer ${serviceToken()}`, "content-type": "application/json" }, body: JSON.stringify({ advanceMs: 0 }) });
    expect(aNow.status).toBe(200);
    const ttl = Date.parse(created.expiresAt) - Date.parse(((await aNow.json()) as { now: string }).now);
    expect(ttl).toBeGreaterThan(PEER_LIMITS.codeTtlMs - 60_000);
    expect(ttl).toBeLessThanOrEqual(PEER_LIMITS.codeTtlMs + 5_000);

    const st = await a.req("GET", `/api/peers/codes/${created.id}`);
    expect(st.status).toBe(200);
    expect(st.json).toEqual({ state: "waiting", expiresAt: created.expiresAt } satisfies CodeStateView);
    leaksNothing(st.json, created.code, body.s);
    const list = await a.peers();
    expect(list.codes).toEqual([{ id: created.id, label: "for B (shown once)", expiresAt: created.expiresAt }]);
    leaksNothing(list, created.code, body.s);
    leaksNothing(await a.listener(), created.code, body.s);
    const audit = (await a.req("GET", "/api/audit?limit=500")).json;
    expect(JSON.stringify(audit)).toContain(created.id);
    leaksNothing(audit, created.code, body.s);

    // A second code keeps A's listener open, so B reaches it and hears the cancelled code refused.
    const keeper = await a.createCode("keeps the listener open");
    // Cancel: 204, then the state says so, it leaves the list, a second cancel is 404, and B cannot use it.
    expect((await a.req("DELETE", `/api/peers/codes/${created.id}`)).status).toBe(204);
    expect((await a.req("GET", `/api/peers/codes/${created.id}`)).json).toMatchObject({ state: "cancelled" });
    expect((await a.peers()).codes.map((c) => c.id)).toEqual([keeper.id]);
    expect((await a.req("DELETE", `/api/peers/codes/${created.id}`)).status).toBe(404);
    const late = await b.accept(created.code);
    expect(late.status, late.text).toBe(403);
    expect(late.json.code).toBe("peer_refused");
    // And refused for the right reason: A's audit names the cancelled code, not a frame or clock problem.
    const refusals = ((await a.req("GET", "/api/audit?limit=50")).json.entries as { kind: string; detail: string }[]).filter((e) => e.kind === "peer.refused");
    expect(refusals[0]?.detail).toBe("a pairing attempt with a code that is cancelled");
    // With the last code cancelled the listener closes (open only while a code waits or a pairing exists), so the same
    // code now gets the one answer for anything unreachable.
    expect((await a.req("DELETE", `/api/peers/codes/${keeper.id}`)).status).toBe(204);
    await expect.poll(() => a.listener()).toBeNull();
    const closed = await b.accept(created.code);
    expect(closed.status, closed.text).toBe(502);
    expect(closed.json.code).toBe("peer_unreachable");
    expect((await b.peers()).peers).toEqual([]);
    expect((await a.peers()).peers).toEqual([]);
    expect((await a.peers()).codes).toEqual([]);
  });

  test("a wrong fingerprint on confirm is refused and nothing activates; reject cuts it on both sides; the code then works no more", async () => {
    const created = await a.createCode("reject case");
    const acc = await b.accept(created.code);
    expect(acc.status, acc.text).toBe(200);
    const pb = acc.json.peer as PeerView;
    expect(pb.state).toBe("pending_confirm");
    expect(pb.fingerprint).toMatch(FP);
    await expect.poll(async () => (await a.peers()).peers.length).toBe(1);
    const pa = (await a.peers()).peers[0]!;
    expect((await a.req("GET", `/api/peers/codes/${created.id}`)).json).toMatchObject({ state: "accepted", peerId: pa.id });

    // A fingerprint other than the one this side computed: 409, and the pairing stays unconfirmed on both sides.
    const wrong = pb.fingerprint.replace(/^./, (ch) => (ch === "0" ? "1" : "0"));
    for (const fp of [wrong, "0000 0000 0000 0000 0000 0000", ""]) {
      const r = await b.req("POST", `/api/peers/${pb.id}/confirm`, { fingerprint: fp });
      expect(r.status, `${fp}: ${r.text}`).toBe(409);
      expect(r.json.code).toBe("fingerprint_mismatch");
    }
    // Without CSRF the right fingerprint is refused too.
    expect((await b.req("POST", `/api/peers/${pb.id}/confirm`, { fingerprint: pb.fingerprint }, { csrf: false })).status).toBe(403);
    expect(await b.peer(pb.id)).toMatchObject({ state: "pending_confirm", confirmedByMe: false });
    expect(await a.peer(pa.id)).toMatchObject({ state: "pending_confirm", confirmedByPeer: false });

    // Reject: state "cut" in the reply, gone from both lists (A hears the cut over the session).
    const rej = await b.req("POST", `/api/peers/${pb.id}/reject`, {});
    expect(rej.status, rej.text).toBe(200);
    expect(rej.json.peer.state).toBe("cut");
    expect((await b.peers()).peers).toEqual([]);
    await expect.poll(async () => (await a.peers()).peers.length).toBe(0);
    expect((await b.req("POST", `/api/peers/${pb.id}/confirm`, { fingerprint: pb.fingerprint })).status).toBe(409);

    // Single use: the same code again, now that B is no longer paired with A, is refused by A as used. A second waiting code
    // keeps A's listener open (it closed with the cut), so the refusal comes from A rather than from a closed port.
    const keeper = await a.createCode("keeps the listener open");
    const again = await b.accept(created.code);
    expect(again.status, again.text).toBe(403);
    expect(again.json.code).toBe("peer_refused");
    expect((await a.req("GET", `/api/peers/codes/${created.id}`)).json).toMatchObject({ state: "accepted", peerId: pa.id });
    expect((await a.req("DELETE", `/api/peers/codes/${keeper.id}`)).status).toBe(204);
    expect((await b.peers()).peers).toEqual([]);
    expect((await a.peers()).peers).toEqual([]);
  });

  test("accept on B with A's code, confirm the same fingerprint on both sides: both list the peer as active", async () => {
    // B's key, from a code of its own (cancelled at once), so the test computes the fingerprint itself.
    const bCode = await b.createCode();
    const bBody = decodePairingCode(bCode.code)!;
    expect((await b.req("DELETE", `/api/peers/codes/${bCode.id}`)).status).toBe(204);
    expect(bBody.n).toBe("QA Peer B");

    const created = await a.createCode("for B");
    const aBody = decodePairingCode(created.code)!;
    const keyA = fromBase64Url(aBody.k)!, keyB = fromBase64Url(bBody.k)!;
    const expected = await pairingFingerprint(keyA, keyB);
    expect(expected).toBe(await pairingFingerprint(keyB, keyA));

    const acc = await b.accept(created.code);
    expect(acc.status, acc.text).toBe(200);
    const pb = acc.json.peer as PeerView;
    expect(pb).toMatchObject({ instanceId: aBody.i, fingerprint: expected, state: "pending_confirm", confirmedByMe: false, confirmedByPeer: false, via: "direct", address: aBody.a });
    // A calls itself "Orcie", a reserved name, so B shows it with " (peer)" (spec 04 section 5).
    expect(aBody.n).toBe("Orcie");
    expect(pb.name).toBe("Orcie (peer)");
    await expect.poll(async () => (await a.peers()).peers.length).toBe(1);
    const pa = (await a.peers()).peers[0]!;
    expect(pa).toMatchObject({ instanceId: bBody.i, name: "QA Peer B", fingerprint: expected, state: "pending_confirm", via: "direct", address: "" });
    expect((await a.peers()).codes).toEqual([]);
    expect((await a.req("GET", `/api/peers/codes/${created.id}`)).json).toMatchObject({ state: "accepted", peerId: pa.id });

    // Already paired: B accepting another code from A is refused before anything is made.
    const second = await a.createCode("second");
    const dup = await b.accept(second.code);
    expect(dup.status, dup.text).toBe(409);
    expect(dup.json.code).toBe("already_paired");
    expect((await a.req("DELETE", `/api/peers/codes/${second.id}`)).status).toBe(204);

    // A confirms: still pending until B confirms too; B hears that A confirmed.
    const ca = await a.req("POST", `/api/peers/${pa.id}/confirm`, { fingerprint: expected });
    expect(ca.status, ca.text).toBe(200);
    expect(ca.json.peer).toMatchObject({ state: "pending_confirm", confirmedByMe: true, confirmedByPeer: false });
    await expect.poll(async () => (await b.peer(pb.id))?.confirmedByPeer).toBe(true);
    expect((await b.peer(pb.id))!.state).toBe("pending_confirm");

    const cb = await b.req("POST", `/api/peers/${pb.id}/confirm`, { fingerprint: expected });
    expect(cb.status, cb.text).toBe(200);
    expect(cb.json.peer).toMatchObject({ state: "active", confirmedByMe: true, confirmedByPeer: true });
    await expect.poll(async () => (await a.peer(pa.id))?.state).toBe("active");
    for (const [c, id, other] of [[a, pa.id, bBody.i], [b, pb.id, aBody.i]] as const) {
      const list = (await c.peers()).peers;
      expect(list).toHaveLength(1);
      expect(list[0]).toMatchObject({ id, instanceId: other, fingerprint: expected, state: "active", confirmedByMe: true, confirmedByPeer: true, connected: true });
    }
  });

  test("unpair: DELETE /api/peers/:id needs CSRF, removes the peer on this side, and the other side is told", async () => {
    const pa = (await a.peers()).peers[0];
    expect(pa, "the previous test leaves one active pairing").toBeDefined();
    const pb = (await b.peers()).peers[0]!;
    expect((await a.req("DELETE", `/api/peers/${pa!.id}`, undefined, { csrf: false })).status).toBe(403);
    expect((await a.peer(pa!.id))?.state).toBe("active");

    expect((await a.req("DELETE", `/api/peers/${pa!.id}`)).status).toBe(204);
    expect((await a.peers()).peers).toEqual([]);
    expect((await a.req("POST", `/api/peers/${pa!.id}/confirm`, { fingerprint: pa!.fingerprint })).status).toBe(409);
    // The other side learns over the peer link; under CI load (two jobs on one machine) that took over the default 5 s once.
    await expect.poll(async () => (await b.peers()).peers.length, { timeout: 20_000 }).toBe(0);
    // B redialing now finds nothing to dial and makes nothing; A still lists nothing.
    const re = await fetch(`http://127.0.0.1:${B.h.port}/api/test/peers/reconnect`, { method: "POST", headers: { authorization: `Bearer ${B.token()}` } });
    expect(re.status).toBe(200);
    expect((await b.peer(pb.id))).toBeUndefined();
    expect((await a.peers()).peers).toEqual([]);
    expect((await a.req("DELETE", "/api/peers/peer_doesnotexist")).status).toBe(404);
    // Nothing waits and nothing is paired: A's listener is closed again.
    await expect.poll(() => a.listener()).toBeNull();
  });

  test("the code expires after 10 minutes: refused by the creating side, and by the accepting side once its own clock says so", async () => {
    // B and a third instance C only, so the shared server's clock never moves. The two clocks stay within the
    // ±5-minute frame window (PEER_LIMITS.clockSkewMs) so the refusal comes from B's expiry check, not from the skew check.
    const C = instance("QA Peer C", "qa-peer-c");
    await C.start();
    try {
      // C starts on the real clock; B may already be level with the shared server's (moved) clock. Bring C level with B.
      const behind = (await clockOf(B.h.port, B.token())) - (await clockOf(C.h.port, C.token()));
      if (behind > 0) await C.advance(behind);
      const c = await new Client(C.h.port).signIn(C.token());
      const created = await b.createCode("expires");
      await C.advance(PEER_LIMITS.codeTtlMs - 2 * 60_000); // C: T+8 min, the code still looks valid to C
      await B.advance(PEER_LIMITS.codeTtlMs + 60_000);     // B: T+11 min, past its expiry
      expect((await b.req("GET", `/api/peers/codes/${created.id}`)).json).toMatchObject({ state: "expired", expiresAt: created.expiresAt });
      expect((await b.peers()).codes).toEqual([]);
      // B re-checks its listener every 30 s (syncListener). With no live code left it may close the port just before C dials:
      // then C cannot reach B (502) rather than being told the code expired (410). Both are a refusal; when B answered, its
      // audit must say the code was expired, so a 410 cannot come from anywhere else.
      const r = await c.accept(created.code);
      expect([410, 502], r.text).toContain(r.status);
      if (r.status === 410) {
        expect(r.json.code).toBe("code_expired");
        const refusals = ((await b.req("GET", "/api/audit?limit=50")).json.entries as { kind: string; detail: string }[]).filter((e) => e.kind === "peer.refused");
        expect(refusals.map((e) => e.detail)).toContain("a pairing attempt with a code that is expired");
      } else {
        expect(r.json.code).toBe("peer_unreachable");
        expect(await b.listener()).toBeNull();
      }
      await C.advance(3 * 60_000); // C: T+11 min, its own check refuses without dialing
      const r2 = await c.accept(created.code);
      expect(r2.status, r2.text).toBe(410);
      expect(r2.json.code).toBe("code_expired");
      expect((await b.req("DELETE", `/api/peers/codes/${created.id}`)).status).toBe(404);
      expect((await b.peers()).peers).toEqual([]);
      expect((await c.peers()).peers).toEqual([]);
    } finally {
      await C.stop();
    }
  });

  test("the peer listener binds loopback or private addresses only, and only while a code waits or a pairing exists", async () => {
    expect(await a.listener()).toBeNull();
    const created = await a.createCode("listener");
    const l = await a.listener();
    expect(l).toEqual({ host: "127.0.0.1", port: A_PEER_PORT });
    expect(allowedPeerHost(l!.host)).toBe(true);
    expect(isLoopbackHost(l!.host)).toBe(true);
    expect(l!.port).not.toBe(Number(PORT));
    expect(decodePairingCode(created.code)!.a).toBe(`${l!.host}:${l!.port}`);
    // Not reachable on this machine's other addresses.
    const others = Object.values(os.networkInterfaces()).flat().filter((i) => i && !i.internal && i.family === "IPv4").map((i) => i!.address);
    for (const ip of others) {
      const reached = await new Promise<boolean>((res) => {
        const s = net.connect({ host: ip, port: l!.port }); s.setTimeout(2000);
        s.once("connect", () => { s.destroy(); res(true); }); s.once("error", () => res(false)); s.once("timeout", () => { s.destroy(); res(false); });
      });
      expect(reached, `peer listener reachable on ${ip}`).toBe(false);
    }
    expect((await a.req("DELETE", `/api/peers/codes/${created.id}`)).status).toBe(204);
    await expect.poll(() => a.listener()).toBeNull();

    // A pasted code that points at a public, link-local or unspecified address is refused as bad_code, without dialing.
    const body = decodePairingCode((await b.createCode("template")).code)!;
    for (const addr of ["8.8.8.8:7792", "169.254.1.1:7792", "0.0.0.0:7792", "[::]:7792", "127.0.0.1:0"]) {
      const r = await a.accept(encodePairingCode({ ...body, a: addr }));
      expect(r.status, `${addr}: ${r.text}`).toBe(400);
      expect(r.json.code).toBe("bad_code");
    }
    expect((await a.accept("not a pairing code")).json.code).toBe("bad_code");
    for (const cd of (await b.peers()).codes) expect((await b.req("DELETE", `/api/peers/codes/${cd.id}`)).status).toBe(204);
    expect((await a.peers()).peers).toEqual([]);

    // Start-up refuses a peer host that is unspecified, public or link-local (D44 (2)).
    const results = await Promise.all(["0.0.0.0", "::", "8.8.8.8", "169.254.1.1"].map(async (h) => [h, await startupWith(h)] as const));
    for (const [h, r] of results) {
      expect(r.code, `ORCIE_PEER_HOST=${h} should stop start-up`).not.toBe(null);
      expect(r.code, `ORCIE_PEER_HOST=${h}`).not.toBe(0);
      expect(r.err).toContain(`peer listener: refusing to bind ${h}`);
    }
  });
});
