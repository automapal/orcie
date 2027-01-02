// #2038 §5 (Q150b) [automapal-orcie-fe-3]: the cloud's push down an instance's tunnel. The real push listener, the real relay
// and the real tunnel client on loopback; a raw-frame instance for a passthrough tunnel and for answers the client never gives;
// a raw-frame relay for a PUSH_DONE that never comes.
import { generateKeyPairSync, randomBytes, type KeyObject } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, request, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Duplex } from "node:stream";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { TrafficCap, type CapConfig } from "../src/cap.js";
import { openTunnel, type PushAnswer, type TunnelClientOptions } from "../src/client.js";
import { Decoder, encode, FRAME, json, MAX_FRAME, type Frame } from "../src/frames.js";
import type { Lookup, Lookups } from "../src/lookup.js";
import { LABEL_PUSH, signWith, tunnelMessage } from "../src/proof.js";
import { createPushListener, PUSH_REQUEST_MAX } from "../src/push.js";
import { createRelay, PUSH_BODY_MAX, type Relay } from "../src/relay.js";

const DOMAIN = "orcie.automapal.com";
const TUNNEL_HOST = "relay.orcie.automapal.com";
const kp = () => generateKeyPairSync("ed25519");
const listen = (s: Server) => new Promise<number>((r) => s.listen(0, "127.0.0.1", () => r((s.address() as { port: number }).port)));
const until = async (f: () => boolean, ms = 3000) => { const t = Date.now(); while (!f()) { if (Date.now() - t > ms) throw new Error("timed out"); await new Promise((r) => setTimeout(r, 10)); } };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const ENVELOPE = "env.v1.test-envelope";

interface Ctx { relay: Relay; port: number; pushPort: number; listener: Server; dir: string; cap: TrafficCap; cloud: { publicKey: KeyObject; privateKey: KeyObject };
  inst: { publicKey: KeyObject; privateKey: KeyObject }; names: Map<string, Lookup>; closers: (() => void)[]; relayLog: Record<string, unknown>[]; pushLog: Record<string, unknown>[] }
let c: Ctx;

async function setup(o: { cap?: Partial<CapConfig>; pushAckMs?: number } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "relay-push-"));
  const names = new Map<string, Lookup>();
  const lookups: Lookups = { get: async (n) => names.get(n) ?? { kind: "unknown" }, forget: () => undefined, cached: () => true, allowNew: () => true };
  const cap = new TrafficCap({ file: join(dir, "cap.json"), readIface: () => undefined, cfg: { globalBytes: 900e6, perNameBytes: 300e6, unauthNameBytes: 50e6, unauthPerMinute: 30, unauthResponseBytes: 256 * 1024, ...o.cap } });
  const relayLog: Record<string, unknown>[] = [], pushLog: Record<string, unknown>[] = [];
  const relay = createRelay({ tunnelHost: TUNNEL_HOST, lookups, cap, domain: DOMAIN, log: (l) => relayLog.push(l), ...(o.pushAckMs ? { pushAckMs: o.pushAckMs } : {}) });
  const port = await listen(relay.server);
  const cloud = kp();
  const listener = createPushListener({ key: cloud.publicKey, push: relay.push, log: (l) => pushLog.push(l) });
  const pushPort = await listen(listener);
  c = { relay, port, pushPort, listener, dir, cap, cloud, inst: kp(), names, closers: [], relayLog, pushLog };
}
afterEach(() => { for (const f of c.closers) f(); c.relay.close(); c.listener.close(); c.listener.closeAllConnections(); rmSync(c.dir, { recursive: true, force: true }); });

function claim(name: string) { c.names.set(name, { kind: "ok", rec: { name, instanceId: "inst_1", publicKey: c.inst.publicKey, revoked: false } }); }
async function tunnel(name: string, o: Partial<TunnelClientOptions> = {}) {
  claim(name);
  const t = openTunnel({ relay: `http://127.0.0.1:${c.port}`, tunnelHost: TUNNEL_HOST, name, instanceId: "inst_1", key: c.inst.privateKey,
    target: { host: "127.0.0.1", port: 9 }, publicHost: `${name}.${DOMAIN}`, ...o });
  c.closers.push(t.close);
  await until(() => c.relay.tunnels().includes(name));
  return t;
}

/** The instance's side, frame by frame: HELLO (with `passthrough` if asked), then every frame after READY goes to `onFrame`. */
async function rawInstance(name: string, o: { passthrough?: boolean; onFrame: (f: Frame, send: (t: number, s: number, p?: Buffer | object) => void) => void }) {
  claim(name);
  let sock: Duplex | undefined;
  const req = request({ host: "127.0.0.1", port: c.port, path: "/tunnel", headers: { host: TUNNEL_HOST, connection: "Upgrade", upgrade: "orcie-tunnel" } });
  req.on("upgrade", (_r, s: Duplex, head: Buffer) => {
    sock = s; s.on("error", () => {});
    const dec = new Decoder();
    const send = (t: number, st: number, p?: Buffer | object) => { if (!s.destroyed) s.write(encode(t, st, p)); };
    const feed = (b: Buffer) => { for (const f of dec.push(b)) {
      if (f.stream === 0 && f.type === FRAME.CHALLENGE) send(FRAME.HELLO, 0, { instance_id: "inst_1", name, signature: signWith(c.inst.privateKey, tunnelMessage(String(json(f.payload)?.["challenge"]))), ...(o.passthrough ? { passthrough: true } : {}) });
      else if (f.stream !== 0) o.onFrame(f, send);
    } };
    if (head.length) feed(head);
    s.on("data", feed);
  });
  req.on("error", () => {}); req.end();
  c.closers.push(() => { sock?.destroy(); req.destroy(); });
  await until(() => c.relay.tunnels().includes(name));
  return () => sock?.destroy();
}

/** The cloud's POST, signed over `orcie-c1-push\n` + the exact bytes sent (unless `sig` says otherwise). */
function post(payload: unknown, o: { sig?: string | null; key?: KeyObject; method?: string; raw?: Buffer } = {}) {
  const raw = o.raw ?? Buffer.from(JSON.stringify(payload) ?? "");
  const sig = o.sig === undefined ? signWith(o.key ?? c.cloud.privateKey, Buffer.concat([Buffer.from(LABEL_PUSH), raw])) : o.sig;
  return new Promise<{ status: number; body: Record<string, unknown> }>((resolve) => {
    const req = request({ host: "127.0.0.1", port: c.pushPort, path: "/v1/push", method: o.method ?? "POST", headers: { "content-type": "application/json", ...(sig === null ? {} : { "orcie-cloud-signature": sig }) } }, (res) => {
      let b = ""; res.setEncoding("utf8"); res.on("data", (d) => { b += d; });
      res.on("end", () => { let j: Record<string, unknown> = {}; try { j = JSON.parse(b) as Record<string, unknown>; } catch { /* not JSON */ } resolve({ status: res.statusCode!, body: j }); });
    });
    req.on("error", () => resolve({ status: 0, body: {} }));
    if (o.method === "GET") req.end(); else req.end(raw);
  });
}
const push = (name: string, body: Buffer = Buffer.from("{\"type\":\"MESSAGE\"}"), envelope = ENVELOPE) => post({ name, envelope, body: body.toString("base64url") });

describe("#2038 §5 a push down a terminated tunnel", () => {
  beforeEach(async () => { await setup(); });
  it("carries the envelope and the body (split over DATA frames past MAX_FRAME) and answers delivered once acked; PUSH_DONE reaches the instance", async () => {
    const got: Array<[string, Buffer]> = [], delivered: Array<[string, Buffer]> = [];
    await tunnel("ann", { onPush: (e, b) => { got.push([e, b]); return { ok: true }; }, onPushDelivered: (e, b) => delivered.push([e, b]) });
    const body = randomBytes(MAX_FRAME + 100_000);
    const before = c.cap.usedBy("ann");
    const r = await push("ann", body);
    expect(r).toEqual({ status: 200, body: { result: "delivered" } });
    expect(got).toHaveLength(1);
    expect(got[0]![0]).toBe(ENVELOPE);
    expect(got[0]![1].equals(body)).toBe(true);
    await until(() => delivered.length === 1);
    expect(delivered[0]![1].equals(body)).toBe(true);
    // the PUSH head, the body and the ack all count against the name's share
    expect(c.cap.usedBy("ann") - before).toBeGreaterThanOrEqual(body.length + ENVELOPE.length);
  });
  it("answers refused with the instance's code; no onPush is no_binding; a throwing or rejecting onPush is refused; nothing is delivered", async () => {
    let answer: () => PushAnswer | Promise<PushAnswer> = () => ({ code: "no_binding" });
    const delivered: string[] = [];
    await tunnel("ann", { onPush: () => answer(), onPushDelivered: (e) => delivered.push(e) });
    expect((await push("ann")).body).toEqual({ result: "refused", code: "no_binding" });
    answer = () => { throw new Error("boom"); };
    expect((await push("ann")).body).toEqual({ result: "refused", code: "refused" });
    answer = () => Promise.reject(new Error("boom"));
    expect((await push("ann")).body).toEqual({ result: "refused", code: "refused" });
    answer = () => ({ code: "Not A Code!" });
    expect((await push("ann")).body).toEqual({ result: "refused", code: "refused" });
    await tunnel("bob");
    expect((await push("bob")).body).toEqual({ result: "refused", code: "no_binding" });
    await sleep(50);
    expect(delivered).toEqual([]);
  });
  it("a tunnel that drops while the instance decides answers offline, and the instance delivers nothing", async () => {
    const delivered: string[] = [], dropped: string[] = [];
    const t = await tunnel("ann", { onPush: () => new Promise<PushAnswer>(() => undefined), onPushDelivered: (e) => delivered.push(e), onPushDropped: (_e, why) => dropped.push(why) });
    const r = push("ann");
    await sleep(100);
    t.close();
    expect((await r).body).toEqual({ result: "offline" });
    expect(delivered).toEqual([]);
    expect(dropped).toEqual([]); // not acked yet: nothing was held, so there is nothing to drop
  });
});

describe("#2038 §5 the 5 s ack window", () => {
  beforeEach(async () => { await setup({ pushAckMs: 150 }); });
  it("no ack in time: RESET to the instance and timeout to the cloud; the instance's late ok is dropped, never delivered", async () => {
    const delivered: string[] = [];
    let acked = false;
    await tunnel("ann", { onPush: async () => { await sleep(400); acked = true; return { ok: true }; }, onPushDelivered: (e) => delivered.push(e) });
    expect((await push("ann")).body).toEqual({ result: "timeout" });
    await sleep(500);
    expect(acked).toBe(true);
    expect(delivered).toEqual([]);
  });
  it("a raw instance that never acks gets RESET; an ack after it finds no push", async () => {
    const seen: number[] = [];
    let stream = 0;
    await rawInstance("ann", { onFrame: (f) => { seen.push(f.type); if (f.type === FRAME.PUSH) stream = f.stream; } });
    expect((await push("ann")).body).toEqual({ result: "timeout" });
    await until(() => seen.includes(FRAME.RESET));
    expect(seen.filter((t) => t === FRAME.PUSH_DONE)).toEqual([]);
    expect(stream).toBeGreaterThan(0);
  });
});

describe("#2038 §5 a passthrough tunnel, and acks the client never sends", () => {
  beforeEach(async () => { await setup(); });
  it("a passthrough tunnel carries the push the same way: PUSH, DATA, END, then PUSH_DONE after the ack", async () => {
    const seen: number[] = [];
    let body = Buffer.alloc(0), envelope: unknown;
    await rawInstance("ann", { passthrough: true, onFrame: (f, send) => {
      seen.push(f.type);
      if (f.type === FRAME.PUSH) envelope = json(f.payload)?.["envelope"];
      else if (f.type === FRAME.DATA) body = Buffer.concat([body, f.payload]);
      else if (f.type === FRAME.END) send(FRAME.PUSH_ACK, f.stream, { ok: true });
    } });
    const sent = randomBytes(1000);
    expect((await push("ann", sent)).body).toEqual({ result: "delivered" });
    await until(() => seen.includes(FRAME.PUSH_DONE));
    expect(envelope).toBe(ENVELOPE);
    expect(body.equals(sent)).toBe(true);
    expect(seen[0]).toBe(FRAME.PUSH);
  });
  it("an ack that is neither ok nor a code gets RESET and answers offline; a RESET from the instance answers offline", async () => {
    let mode: "bad" | "reset" = "bad";
    const seen: number[] = [];
    await rawInstance("ann", { onFrame: (f, send) => {
      seen.push(f.type);
      if (f.type === FRAME.END) { if (mode === "bad") send(FRAME.PUSH_ACK, f.stream, { ok: "yes" }); else send(FRAME.RESET, f.stream); }
    } });
    expect((await push("ann")).body).toEqual({ result: "offline" });
    await until(() => seen.includes(FRAME.RESET));
    expect(c.relayLog.some((l) => l["ev"] === "push_bad_ack")).toBe(true);
    mode = "reset";
    expect((await push("ann")).body).toEqual({ result: "offline" });
    expect(seen.includes(FRAME.PUSH_DONE)).toBe(false);
  });
});

describe("#2038 §5 the push listener", () => {
  beforeEach(async () => { await setup({ cap: { perNameBytes: 10_000 } }); });
  it("refuses a missing signature, one by another key, and one over other bytes (401), before reading the request", async () => {
    await tunnel("ann", { onPush: () => ({ ok: true }) });
    const payload = { name: "ann", envelope: ENVELOPE, body: "" };
    expect(await post(payload, { sig: null })).toEqual({ status: 401, body: { error: "bad_signature" } });
    expect(await post(payload, { key: kp().privateKey })).toEqual({ status: 401, body: { error: "bad_signature" } });
    const other = signWith(c.cloud.privateKey, Buffer.concat([Buffer.from(LABEL_PUSH), Buffer.from(JSON.stringify({ ...payload, name: "bob" }))]));
    expect(await post(payload, { sig: other })).toEqual({ status: 401, body: { error: "bad_signature" } });
    // signed without the label: a signature made for another purpose
    expect(await post(payload, { sig: signWith(c.cloud.privateKey, Buffer.from(JSON.stringify(payload))) })).toEqual({ status: 401, body: { error: "bad_signature" } });
    expect(c.pushLog.filter((l) => l["ev"] === "push_refused")).toHaveLength(4);
    expect(await post(payload)).toEqual({ status: 200, body: { result: "delivered" } });
  });
  it("404 no_tunnel at once for a name without a tunnel; 405 for anything but POST; 400 for a bad name, envelope or body", async () => {
    const t = Date.now();
    expect(await push("zed")).toEqual({ status: 404, body: { error: "no_tunnel" } });
    expect(Date.now() - t).toBeLessThan(1000);
    expect((await post(undefined, { method: "GET" })).status).toBe(405);
    for (const bad of [{ name: "ann", envelope: "", body: "" }, { name: "ann", envelope: "x".repeat(8 * 1024 + 1), body: "" }, { name: "ann", envelope: ENVELOPE, body: "a+b/" },
      { name: "Bad Name!", envelope: ENVELOPE, body: "" }, { name: 7, envelope: ENVELOPE, body: "" }, { envelope: ENVELOPE, body: "" }, [1, 2]])
      expect((await post(bad)).status, JSON.stringify(bad).slice(0, 60)).toBe(400);
    expect((await post(undefined, { raw: Buffer.from("{not json") })).status).toBe(400);
  });
  it("413 for a body over 1 MB, and for a request over PUSH_REQUEST_MAX", async () => {
    expect((await push("ann", Buffer.alloc(PUSH_BODY_MAX + 1))).status).toBe(413);
    expect((await post(undefined, { raw: Buffer.alloc(PUSH_REQUEST_MAX + 10, 32) })).status).toBe(413);
  });
  it("a push that uses up the name's share closes its tunnel like any traffic, so the next one is no_tunnel", async () => {
    let asked = 0;
    await tunnel("ann", { onPush: () => (asked++, { ok: true }) });
    expect((await push("ann", randomBytes(6000))).body).toEqual({ result: "delivered" });
    expect((await push("ann", randomBytes(6000))).body).toEqual({ result: "delivered" }); // the share runs out during this one
    await until(() => !c.relay.tunnels().includes("ann"));
    expect(await push("ann")).toEqual({ status: 404, body: { error: "no_tunnel" } });
    expect(asked).toBe(2);
  });
  it("answers cap_reached, without a frame down the tunnel, when the share is used up but the tunnel is still open", async () => {
    let asked = 0;
    await tunnel("ann", { onPush: () => (asked++, { ok: true }) });
    c.cap.add("ann", 20_000, true); // counted outside the relay, so nothing has closed the tunnel yet
    expect(await push("ann")).toEqual({ status: 200, body: { result: "cap_reached" } });
    expect(asked).toBe(0);
  });
});

describe("#2038 §5 the instance delivers only on PUSH_DONE", () => {
  let srv: Server | undefined;
  afterEach(() => { srv?.close(); srv?.closeAllConnections(); srv = undefined; });
  beforeEach(async () => { await setup(); });
  /** A stand-in relay: READY, then one push; `after` decides what follows the instance's ack. */
  async function fakeRelay(after: "nothing" | "reset" | "drop" | "done") {
    const acks: Record<string, unknown>[] = [];
    let sock: Duplex | undefined;
    srv = createServer();
    srv.on("upgrade", (_q, s: Duplex) => {
      sock = s; s.on("error", () => {});
      s.write("HTTP/1.1 101 Switching Protocols\r\nconnection: Upgrade\r\nupgrade: orcie-tunnel\r\n\r\n");
      s.write(encode(FRAME.CHALLENGE, 0, { challenge: "c1" }));
      const d = new Decoder();
      s.on("data", (b: Buffer) => { for (const f of d.push(b)) {
        if (f.type === FRAME.HELLO) { s.write(encode(FRAME.READY, 0)); s.write(encode(FRAME.PUSH, 3, { envelope: ENVELOPE })); s.write(encode(FRAME.DATA, 3, Buffer.from("hi"))); s.write(encode(FRAME.END, 3)); }
        else if (f.type === FRAME.PUSH_ACK) {
          acks.push(json(f.payload) ?? {});
          if (after === "reset") s.write(encode(FRAME.RESET, 3));
          else if (after === "drop") s.destroy();
          else if (after === "done") s.write(encode(FRAME.PUSH_DONE, 3));
        }
      } });
    });
    const port = await listen(srv);
    const delivered: string[] = [], dropped: string[] = [];
    const t = openTunnel({ relay: `http://127.0.0.1:${port}`, name: "ann", instanceId: "inst_1", key: c.inst.privateKey, target: { host: "127.0.0.1", port: 9 }, publicHost: `ann.${DOMAIN}`,
      pushDoneMs: 150, onPush: () => ({ ok: true }), onPushDelivered: (e, b) => delivered.push(`${e}:${b.toString()}`), onPushDropped: (_e, why) => dropped.push(why) });
    c.closers.push(() => { t.close(); sock?.destroy(); });
    await until(() => acks.length === 1);
    return { acks, delivered, dropped };
  }
  it("PUSH_DONE after the ack: delivered, once", async () => {
    const r = await fakeRelay("done");
    await until(() => r.delivered.length === 1);
    await sleep(250);
    expect(r).toMatchObject({ acks: [{ ok: true }], delivered: [`${ENVELOPE}:hi`], dropped: [] });
  });
  it("no PUSH_DONE within pushDoneMs: dropped (no_done)", async () => {
    const r = await fakeRelay("nothing");
    await until(() => r.dropped.length === 1);
    expect(r.dropped).toEqual(["no_done"]);
    expect(r.delivered).toEqual([]);
  });
  it("RESET after the ack: dropped (reset)", async () => {
    const r = await fakeRelay("reset");
    await until(() => r.dropped.length === 1);
    expect(r.dropped).toEqual(["reset"]);
    await sleep(250);
    expect(r.delivered).toEqual([]);
    expect(r.dropped).toEqual(["reset"]);
  });
  it("the tunnel drops after the ack: dropped (closed)", async () => {
    const r = await fakeRelay("drop");
    await until(() => r.dropped.length === 1);
    expect(r.dropped).toEqual(["closed"]);
    expect(r.delivered).toEqual([]);
  });
});
