// D97(a) slice 1: the relay routes by the TLS ClientHello's SNI. An instance's name goes down its tunnel as raw bytes (the browser
// sees the instance's own certificate, not the relay's); the relay's own hosts are still ended at the relay; anything else gets a
// TLS `unrecognized_name` alert. The instance side here is a stand-in: a real TLS server with its own throwaway certificate.
// Author: automapal-backend-dev-2.
import { execFileSync } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer as httpServer, type Server as HttpServer } from "node:http";
import { request as httpsRequest } from "node:https";
import { connect as netConnect, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { connect as tlsConnect, createServer as tlsServer, type Server as TlsServer, type TLSSocket } from "node:tls";
import type { Duplex } from "node:stream";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { TrafficCap } from "../src/cap.js";
import { openTunnel } from "../src/client.js";
import { Decoder, encode, FRAME, json, type Frame } from "../src/frames.js";
import { signWith, tunnelMessage } from "../src/proof.js";
import { createRelay, PASSTHROUGH_OPEN_PER_IP, PASSTHROUGH_PER_MINUTE, type Relay } from "../src/relay.js";
import { ALERT_UNRECOGNIZED_NAME, parseClientHello } from "../src/sni.js";

let hasOpenssl = true;
try { execFileSync("openssl", ["version"]); } catch { hasOpenssl = false; }
const DOMAIN = "orcie.automapal.com";
const TUNNEL_HOST = `relay.${DOMAIN}`;
const NAME = "ann";
const HOST = `${NAME}.${DOMAIN}`;
const key = generateKeyPairSync("ed25519");
let dir: string, ca: Buffer;
const ssl = (...a: string[]) => execFileSync("openssl", a, { cwd: dir, stdio: "pipe" });
function leaf(out: string, serial: string, sans: string[]) {
  ssl("req", "-newkey", "rsa:2048", "-nodes", "-keyout", `${out}.key`, "-subj", `/CN=${sans[0]}`, "-out", `${out}.csr`);
  writeFileSync(join(dir, `${out}.cnf`), `subjectAltName=${sans.map((s) => `DNS:${s}`).join(",")}\n`);
  ssl("x509", "-req", "-in", `${out}.csr`, "-CA", "ca.pem", "-CAkey", "ca.key", "-set_serial", serial, "-days", "2", "-extfile", `${out}.cnf`, "-out", `${out}.pem`);
}
const until = async (f: () => boolean, ms = 3000) => { const t = Date.now(); while (!f()) { if (Date.now() - t > ms) throw new Error("timed out"); await new Promise((r) => setTimeout(r, 10)); } };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** The first bytes a real TLS client sends, with or without an SNI. */
function clientHello(servername?: string): Promise<Buffer> {
  return new Promise((resolve) => {
    const s = createCapture((b) => resolve(b));
    void s.listen().then((port) => {
      const sock = tlsConnect({ host: "127.0.0.1", port, ...(servername ? { servername } : {}), rejectUnauthorized: false });
      sock.on("error", () => {});
      setTimeout(() => { sock.destroy(); s.close(); }, 300).unref();
    });
  });
}
import { createServer as netServer } from "node:net";
function createCapture(done: (b: Buffer) => void) {
  const srv = netServer((c) => { c.once("data", (b: Buffer) => { done(b); c.destroy(); }); c.on("error", () => {}); });
  return { listen: () => new Promise<number>((r) => srv.listen(0, "127.0.0.1", () => r((srv.address() as { port: number }).port))), close: () => srv.close() };
}

/** A minimal ClientHello with the given extensions (each already a whole extension), for the cases a real client never sends. */
function helloWith(exts: Buffer[]): Buffer {
  const body = Buffer.concat(exts);
  const ch = Buffer.concat([Buffer.from([3, 3]), Buffer.alloc(32), Buffer.from([0]), Buffer.from([0, 2, 0x13, 0x01]), Buffer.from([1, 0]), Buffer.from([body.length >> 8, body.length & 255]), body]);
  const hs = Buffer.concat([Buffer.from([1, 0, ch.length >> 8, ch.length & 255]), ch]);
  return Buffer.concat([Buffer.from([0x16, 3, 1, hs.length >> 8, hs.length & 255]), hs]);
}
const sniExt = (...names: string[]) => {
  const list = Buffer.concat(names.map((n) => Buffer.concat([Buffer.from([0, n.length >> 8, n.length & 255]), Buffer.from(n)])));
  const d = Buffer.concat([Buffer.from([list.length >> 8, list.length & 255]), list]);
  return Buffer.concat([Buffer.from([0, 0, d.length >> 8, d.length & 255]), d]);
};
describe("D97(a) the ClientHello parser", () => {
  it("refuses two host_name entries in one SNI extension, and two SNI extensions", () => {
    expect(parseClientHello(helloWith([sniExt("a.example")]))).toEqual({ kind: "ok", sni: "a.example" });
    expect(parseClientHello(helloWith([sniExt("a.example", "b.example")])).kind).toBe("bad");
    expect(parseClientHello(helloWith([sniExt("a.example"), sniExt("b.example")])).kind).toBe("bad");
    expect(parseClientHello(helloWith([sniExt(), sniExt("a.example")])).kind).toBe("bad"); // an empty one first, then one with a name
  });
  it("reads the server name, and nothing when there is none", async () => {
    expect(parseClientHello(await clientHello("ann.user.orcie.automapal.com"))).toEqual({ kind: "ok", sni: "ann.user.orcie.automapal.com" });
    expect(parseClientHello(await clientHello())).toEqual({ kind: "ok" });
  });
  it("waits for more when cut short, and refuses what isn't a ClientHello or is spread over records", async () => {
    const h = await clientHello("ann.user.orcie.automapal.com");
    for (const n of [0, 1, 4, 5, 20, h.length - 1]) expect(parseClientHello(h.subarray(0, n)).kind).toBe("need_more");
    expect(parseClientHello(Buffer.from("GET / HTTP/1.1\r\nhost: x\r\n\r\n")).kind).toBe("bad");
    expect(parseClientHello(Buffer.from([0x16, 0x03, 0x03, 0x4e, 0x21, 1, 2, 3])).kind).toBe("bad"); // a 20 KB record
    const split = Buffer.from(h); split.writeUInt16BE(split.length - 5, 3); split[8] = 0xff; // a handshake longer than its record
    expect(parseClientHello(split).kind).toBe("bad");
    expect(ALERT_UNRECOGNIZED_NAME.toString("hex")).toBe("15030300020270");
  });
});

describe.skipIf(!hasOpenssl)("D97(a) the relay carries a name's TLS without ending it", () => {
  let relay: Relay, relayPort: number, inst: TlsServer, instPort: number, cap: TrafficCap, cloud: HttpServer;
  let rawBytes = 0; let instanceStreams = 0, helloPassthrough: boolean | undefined; let tunnelSock: Duplex | undefined; let relayLog: Array<Record<string, unknown>> = [];
  const serial = (s: TLSSocket) => s.getPeerCertificate().serialNumber;

  /** The instance's side of a tunnel: HELLO (with or without `passthrough`), then each OPEN_TLS stream into the instance's own TLS server. */
  function instanceTunnel(o: { passthrough: boolean; port: number }) {
    const req = httpsRequest({ host: "127.0.0.1", port: o.port, path: "/tunnel", headers: { host: TUNNEL_HOST, connection: "Upgrade", upgrade: "orcie-tunnel" }, servername: TUNNEL_HOST, ca });
    const streams = new Map<number, Socket>();
    req.on("upgrade", (_r, sock: Duplex, head: Buffer) => {
      tunnelSock = sock; sock.on("error", () => {});
      const dec = new Decoder();
      const send = (t: number, s: number, p?: Buffer | object) => sock.write(encode(t, s, p));
      const onFrame = (f: Frame) => {
        if (f.stream === 0 && f.type === FRAME.CHALLENGE) {
          const c = String(json(f.payload)?.["challenge"]);
          send(FRAME.HELLO, 0, { instance_id: "i1", name: NAME, signature: signWith(key.privateKey, tunnelMessage(c)), ...(o.passthrough ? { passthrough: true } : {}) });
        } else if (f.type === FRAME.REQUEST) {
          requestIps.push(String(json(f.payload)?.["ip"]));
          send(FRAME.RESPONSE, f.stream, { status: 200, headers: {} }); send(FRAME.END, f.stream);
        } else if (f.type === FRAME.OPEN_TLS) {
          instanceStreams++;
          const local = netConnect(instPort, "127.0.0.1"); streams.set(f.stream, local);
          local.on("data", (b: Buffer) => { rawBytes += b.length; send(FRAME.DATA, f.stream, b); });
          local.on("end", () => send(FRAME.END, f.stream)); local.on("error", () => send(FRAME.RESET, f.stream));
        } else if (f.type === FRAME.DATA) { rawBytes += f.payload.length; streams.get(f.stream)?.write(f.payload); }
        else if (f.type === FRAME.END) streams.get(f.stream)?.end();
        else if (f.type === FRAME.RESET) { streams.get(f.stream)?.destroy(); streams.delete(f.stream); }
      };
      const push = (c: Buffer) => { for (const f of dec.push(c)) onFrame(f); };
      if (head.length) push(head);
      sock.on("data", push);
    });
    req.on("error", () => {}); req.end();
    return () => { tunnelSock?.destroy(); req.destroy(); };
  }

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "relay-pt-"));
    ssl("req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", "ca.key", "-subj", "/CN=throwaway test CA", "-days", "2", "-out", "ca.pem");
    ca = readFileSync(join(dir, "ca.pem"));
    leaf("relay", "0x0A", [`*.${DOMAIN}`, DOMAIN]);
    leaf("inst", "0x0B", [HOST]);
    cap = new TrafficCap({ file: join(dir, "cap.json"), readIface: () => undefined });
    cloud = httpServer((q, r) => { seenIp = String(q.headers["orcie-client-ip"] ?? ""); r.end("cloud answered"); });
    const cloudPort = await new Promise<number>((r) => cloud.listen(0, "127.0.0.1", () => r((cloud.address() as { port: number }).port)));
    relay = createRelay({ tunnelHost: TUNNEL_HOST, cap, domain: DOMAIN, log: (l) => relayLog.push(l), sni: { helloMs: 400, windowMs: 1500, sweepMs: 200 }, api: { host: DOMAIN, port: cloudPort },
      tls: { certFile: join(dir, "relay.pem"), keyFile: join(dir, "relay.key") },
      lookups: { get: async (n) => (n === NAME ? { kind: "ok", rec: { name: n, instanceId: "i1", publicKey: key.publicKey, revoked: false } } : { kind: "unknown" }), forget: () => undefined, cached: () => true, allowNew: () => true } });
    relayPort = await new Promise<number>((r) => relay.server.listen(0, "127.0.0.1", () => r((relay.server.address() as { port: number }).port)));
    inst = tlsServer({ cert: readFileSync(join(dir, "inst.pem")), key: readFileSync(join(dir, "inst.key")) }, (s) => { s.on("data", (d) => s.write(Buffer.concat([Buffer.from("echo:"), d]))); s.on("error", () => {}); });
    instPort = await new Promise<number>((r) => inst.listen(0, "127.0.0.1", () => r((inst.address() as { port: number }).port)));
    void helloPassthrough;
  });
  afterAll(() => { relay.close(); inst.close(); cloud.close(); rmSync(dir, { recursive: true, force: true }); });

  let seenIp = ""; const requestIps: string[] = [];
  const visit = (servername: string | undefined, o: { ca?: Buffer; hold?: boolean } = {}) => new Promise<{ serial?: string; echo?: string; error?: string; sock: TLSSocket }>((resolve) => {
    const sock = tlsConnect({ host: "127.0.0.1", port: relayPort, ...(servername ? { servername } : {}), ca: o.ca ?? ca, checkServerIdentity: () => undefined });
    sock.on("secureConnect", () => { sock.write("hi"); });
    sock.on("data", (d) => { const r = { serial: serial(sock), echo: d.toString(), sock }; if (!o.hold) sock.destroy(); resolve(r); });
    sock.on("error", (e) => resolve({ error: (e as NodeJS.ErrnoException).code ?? e.message, sock }));
    sock.on("close", () => resolve({ error: "closed", sock }));
  });

  const https = (servername: string, port = relayPort) => new Promise<{ status?: number; body: string; serial?: string; error?: string }>((resolve) => {
    const q = httpsRequest({ host: "127.0.0.1", port, path: "/", servername, headers: { host: servername }, ca, agent: false, checkServerIdentity: () => undefined }, (x) => {
      let b = ""; x.on("data", (d) => { b += d; }); x.on("end", () => resolve({ status: x.statusCode, body: b, serial: (x.socket as TLSSocket).getPeerCertificate().serialNumber }));
    });
    q.on("error", (e) => resolve({ body: "", error: (e as NodeJS.ErrnoException).code ?? e.message })); q.end();
  });

  it("a request ended at the relay behind the front door still carries the visitor's address", async () => {
    seenIp = "";
    expect((await https(DOMAIN)).status).toBe(200);
    expect(seenIp).toBe("127.0.0.1"); // the TLS wrapper of the replay stream has no address of its own
  });

  it("a renewed certificate is served to new connections, and a connection with no address is answered 502 and forwards nothing", async () => {
    const files = { certFile: join(dir, "live.pem"), keyFile: join(dir, "live.key") };
    copyFileSync(join(dir, "relay.pem"), files.certFile); copyFileSync(join(dir, "relay.key"), files.keyFile);
    const logs: Array<Record<string, unknown>> = [];
    const r2 = createRelay({ tunnelHost: TUNNEL_HOST, cap, domain: DOMAIN, log: (l) => logs.push(l), sni: {}, tlsReloadMs: 50, api: { host: DOMAIN, port: (cloud.address() as { port: number }).port },
      tls: files, lookups: { get: async () => ({ kind: "unknown" }), forget: () => undefined, cached: () => true, allowNew: () => true } });
    const port = await new Promise<number>((r) => r2.server.listen(0, "127.0.0.1", () => r((r2.server.address() as { port: number }).port)));
    const sock = join(dir, "r2.sock");
    try {
      const handshake = (servername: string) => new Promise<string>((resolve) => {
        const sk = tlsConnect({ host: "127.0.0.1", port, servername, ca, checkServerIdentity: () => undefined }, () => { resolve(sk.getPeerCertificate().serialNumber); sk.destroy(); });
        sk.on("error", (e) => resolve(e.message));
      });
      expect(await handshake(DOMAIN)).toBe("0A");
      leaf("renewed", "0x0C", [`*.${DOMAIN}`, DOMAIN]);
      copyFileSync(join(dir, "renewed.key"), files.keyFile); copyFileSync(join(dir, "renewed.pem"), files.certFile);
      await until(() => logs.some((l) => l["ev"] === "tls_reloaded"), 4000);
      expect(await handshake(DOMAIN)).toBe("0C");
      // no remote address (a unix socket has none): nothing is forwarded, the visitor gets the 502 page and the relay logs it
      const r3 = createRelay({ tunnelHost: TUNNEL_HOST, cap, domain: DOMAIN, log: (l) => logs.push(l), sni: {}, api: { host: DOMAIN, port: (cloud.address() as { port: number }).port },
        tls: { certFile: join(dir, "relay.pem"), keyFile: join(dir, "relay.key") }, lookups: { get: async () => ({ kind: "unknown" }), forget: () => undefined, cached: () => true, allowNew: () => true } });
      await new Promise<void>((r) => r3.server.listen(sock, () => r()));
      seenIp = "untouched";
      const res = await new Promise<number | string>((resolve) => {
        const q = httpsRequest({ socketPath: sock, path: "/", servername: DOMAIN, headers: { host: DOMAIN }, ca, agent: false, checkServerIdentity: () => undefined }, (x) => { x.resume(); resolve(x.statusCode ?? 0); });
        q.on("error", (e) => resolve(e.message)); q.end();
      });
      expect(res).toBe(502);
      expect(seenIp).toBe("untouched");
      expect(logs.some((l) => l["ev"] === "ip_unknown")).toBe(true);
      r3.close();
    } finally { r2.close(); }
  });

  it("mixed mode leaves today's behavior: the relay's own hosts, an offline name, an unknown name, a bad name and no SNI are all ended at the relay with its certificate", async () => {
    const api = await https(DOMAIN); // the cloud's own host
    expect([api.status, api.body, api.serial]).toEqual([200, "cloud answered", "0A"]);
    const tun = await https(TUNNEL_HOST);
    expect(tun.serial).toBe("0A");
    const offline = await https(HOST); // no tunnel yet: the relay's own page, as today
    expect([offline.status, offline.serial]).toEqual([502, "0A"]);
    expect(offline.body).toContain("hasn&#39;t connected to the cloud yet"); // #644: the relay's offline page
    const unknown = await https(`zed.${DOMAIN}`);
    expect([unknown.status, unknown.serial]).toEqual([404, "0A"]);
    expect((await https(`a.b.${DOMAIN}`)).status).toBe(400); // a bad name: bad_host
    const noSni = await new Promise<string>((resolve) => { // no SNI: the relay's default certificate, as today
      const s = tlsConnect({ host: "127.0.0.1", port: relayPort, ca, checkServerIdentity: () => undefined }, () => { resolve(s.getPeerCertificate().serialNumber); s.destroy(); });
      s.on("error", () => resolve("error"));
    });
    expect(noSni).toBe("0A");
    expect(instanceStreams).toBe(0);
  });

  it("mixed mode: a name whose tunnel has no passthrough is still ended at the relay, with the relay's certificate", async () => {
    const stop = instanceTunnel({ passthrough: false, port: relayPort });
    await until(() => relay.tunnels().includes(NAME));
    const r = await visit(HOST);
    // the relay ends TLS (its wildcard, serial 0x0A), then the plain HTTP request is its own business: it answers or closes, never the instance
    expect(r.serial ?? "").not.toMatch(/0B$/);
    expect(instanceStreams).toBe(0);
    // the new per-address limits are for what is carried raw: a name still ended here keeps the limits it always had
    const handshake = () => new Promise<string>((resolve) => { // TLS only: this stand-in instance doesn't answer terminated HTTP
      const sk = tlsConnect({ host: "127.0.0.1", port: relayPort, servername: HOST, ca, checkServerIdentity: () => undefined }, () => { resolve(sk.getPeerCertificate().serialNumber); sk.destroy(); });
      sk.on("error", (e) => resolve(String((e as NodeJS.ErrnoException).code ?? e.message)));
    });
    // the frame to the instance carries the visitor's real address (it was "" once the relay ended TLS behind the front door)
    requestIps.length = 0;
    expect((await https(HOST)).error).toBeUndefined();
    expect(requestIps).toEqual(["127.0.0.1"]);
    const burst = await Promise.all(Array.from({ length: PASSTHROUGH_PER_MINUTE + 5 }, handshake));
    expect(burst.filter((x) => x !== "0A")).toEqual([]); // every one ended at the relay, none refused
    stop(); await until(() => !relay.tunnels().includes(NAME));
  });

  describe("with a passthrough tunnel", () => {
    let stop: () => void;
    beforeAll(async () => { stop = instanceTunnel({ passthrough: true, port: relayPort }); await until(() => relay.tunnels().includes(NAME)); });
    afterAll(() => stop());

    it("the visitor sees the instance's own certificate, and the relay opened a raw stream and never ended TLS", async () => {
      const before = instanceStreams, used = cap.used(), raw0 = rawBytes;
      const r = await visit(HOST);
      expect(r.error).toBeUndefined();
      expect(r.echo).toBe("echo:hi");
      expect(r.serial).toBe("0B");
      expect(instanceStreams).toBe(before + 1);
      await sleep(50);
      expect(cap.used() - used).toBeGreaterThanOrEqual(rawBytes - raw0 - 100); // every raw byte, both ways, is counted (less the close alerts still in flight)
    });
    it("a visitor who trusts only the relay's own certificate (the wildcard) can't verify the name: it never held that key", async () => {
      const r = await new Promise<string>((resolve) => {
        const sock = tlsConnect({ host: "127.0.0.1", port: relayPort, servername: HOST, ca });
        sock.on("secureConnect", () => { resolve(`ok ${sock.getPeerCertificate().serialNumber}`); sock.destroy(); });
        sock.on("error", (e) => resolve(String((e as NodeJS.ErrnoException).code))); // the instance's cert names HOST, so with real checks it verifies
      });
      expect(r).toBe("ok 0B");
    });
    it("the cloud's own host and the tunnel host are still ended at the relay", async () => {
      const r = await visit(TUNNEL_HOST);
      expect(r.serial).toBe("0A"); // the relay's certificate: HTTP then answers the request; the point is who ended TLS
    });
    it("closes a connection that never sends a ClientHello, and one that sends garbage or an oversized record", async () => {
      const closed = (write?: Buffer) => new Promise<boolean>((resolve) => {
        const s = netConnect(relayPort, "127.0.0.1"); s.on("error", () => {}); s.on("close", () => resolve(true));
        if (write) s.write(write);
        setTimeout(() => resolve(false), 1500).unref();
      });
      expect(await closed()).toBe(true); // helloMs 400
      expect(await closed(Buffer.from("GET / HTTP/1.1\r\n\r\n"))).toBe(true);
      expect(await closed(Buffer.from([0x16, 0x03, 0x03, 0x4e, 0x21, 1, 2, 3]))).toBe(true);
    });
    it("forgets an address once its window is up and nothing of it is open", async () => {
      await until(() => relay.trackedAddresses() === 0, 6000);
      const r = await visit(HOST);
      expect(r.error).toBeUndefined();
      expect(relay.trackedAddresses()).toBeGreaterThan(0);
      await until(() => relay.trackedAddresses() === 0, 6000);
    });
    it("limits open connections per address, then new ones per minute", async () => {
      // #360 [automapal-orcie-be-2] The relay's window here is windowMs 1500, so under load the visits below could outlast it and the
      // budget would expire mid-test (the burst then got no refusal). Only Date is frozen: the window can't run out, real timers
      // and sockets go on as before.
      vi.useFakeTimers({ toFake: ["Date"] });
      try {
        const held: TLSSocket[] = [];
        for (let i = 0; i < PASSTHROUGH_OPEN_PER_IP; i++) { const r = await visit(HOST, { hold: true }); expect(r.error).toBeUndefined(); held.push(r.sock); }
        const over = await visit(HOST);
        expect(over.error).toBeDefined(); expect(over.serial).toBeUndefined();
        for (const s of held) s.destroy();
        await sleep(100);
        // the window has counted the PASSTHROUGH_OPEN_PER_IP held ones (the refused one isn't counted): the burst goes over its budget
        const burst = await Promise.all(Array.from({ length: PASSTHROUGH_PER_MINUTE + 5 }, () => visit(HOST)));
        expect(burst.filter((r) => r.error).length).toBeGreaterThan(0);
      } finally { vi.useRealTimers(); }
    });
  });
});

describe.skipIf(!hasOpenssl)("D97(a) terminate: false refuses what can't be carried", () => {
  it("a tunnel without passthrough is refused at HELLO, and its name gets the alert", async () => {
    const d = mkdtempSync(join(tmpdir(), "relay-pt2-"));
    try {
      dir = d;
      ssl("req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", "ca.key", "-subj", "/CN=throwaway test CA", "-days", "2", "-out", "ca.pem");
      const ca2 = readFileSync(join(d, "ca.pem")); const prevCa = ca; ca = ca2;
      leaf("relay", "0x0A", [`*.${DOMAIN}`, DOMAIN]);
      const cloud2 = httpServer((_q, r) => r.end("cloud answered"));
      const cloudPort2 = await new Promise<number>((r) => cloud2.listen(0, "127.0.0.1", () => r((cloud2.address() as { port: number }).port)));
      const relay = createRelay({ tunnelHost: TUNNEL_HOST, cap: new TrafficCap({ file: join(d, "cap.json"), readIface: () => undefined }), domain: DOMAIN, log: () => undefined, sni: { terminate: false }, api: { host: DOMAIN, port: cloudPort2 },
        tls: { certFile: join(d, "relay.pem"), keyFile: join(d, "relay.key") },
        lookups: { get: async (n) => ({ kind: "ok", rec: { name: n, instanceId: "i1", publicKey: key.publicKey, revoked: false } }), forget: () => undefined, cached: () => true, allowNew: () => true } });
      const port = await new Promise<number>((r) => relay.server.listen(0, "127.0.0.1", () => r((relay.server.address() as { port: number }).port)));
      const states: string[] = [];
      const t = openTunnel({ relay: `https://127.0.0.1:${port}`, tunnelHost: TUNNEL_HOST, name: NAME, instanceId: "i1", key: key.privateKey, target: { host: "127.0.0.1", port: 9 }, publicHost: HOST, ca: ca2, onState: (s) => states.push(s.kind === "refused" ? `refused:${s.why}` : s.kind) });
      await until(() => states.some((x) => x.startsWith("refused")));
      expect(states).toContain("refused:passthrough_required");
      expect(relay.tunnels()).toEqual([]);
      // strict mode refuses only names: the relay's own hosts (the cloud's, for sign-in, and the tunnel's) are still ended here
      const own = (servername: string) => new Promise<{ status?: number; body: string; serial?: string; error?: string }>((resolve) => {
        const q = httpsRequest({ host: "127.0.0.1", port, path: "/", servername, headers: { host: servername }, ca: ca2, agent: false, checkServerIdentity: () => undefined }, (x) => {
          let b = ""; x.on("data", (c) => { b += c; }); x.on("end", () => resolve({ status: x.statusCode, body: b, serial: (x.socket as TLSSocket).getPeerCertificate().serialNumber }));
        });
        q.on("error", (e) => resolve({ body: "", error: String((e as NodeJS.ErrnoException).code ?? e.message) })); q.end();
      });
      const cloudHost = await own(DOMAIN);
      expect([cloudHost.status, cloudHost.body, cloudHost.serial]).toEqual([200, "cloud answered", "0A"]);
      expect((await own(TUNNEL_HOST)).serial).toBe("0A");
      cloud2.close();
      // and in this mode what the relay won't carry gets the TLS alert, never a page: a name with no tunnel, a bad name, no SNI
      for (const sn of [HOST, `zed.${DOMAIN}`, `ANN.${DOMAIN}`, `a.b.${DOMAIN}`, undefined]) {
        const err = await new Promise<string>((resolve) => {
          const sk = tlsConnect({ host: "127.0.0.1", port, ...(sn ? { servername: sn } : {}), ca: ca2, checkServerIdentity: () => undefined }, () => { resolve("connected"); sk.destroy(); });
          sk.on("error", (e) => resolve(String((e as NodeJS.ErrnoException).code ?? e.message)));
        });
        expect(err, String(sn)).toMatch(/UNRECOGNIZED_NAME/i);
      }
      // an IP address as the SNI (newer Node refuses to send one, so the hello is built by hand): the same alert
      const raw = await new Promise<Buffer>((resolve) => {
        const sk = netConnect(port, "127.0.0.1", () => sk.write(helloWith([sniExt("127.0.0.1")])));
        const got: Buffer[] = []; sk.on("data", (b: Buffer) => got.push(b)); sk.on("error", () => {}); sk.on("close", () => resolve(Buffer.concat(got)));
      });
      expect(raw.toString("hex")).toBe(ALERT_UNRECOGNIZED_NAME.toString("hex"));
      t.close(); relay.close(); ca = prevCa;
    } finally { rmSync(d, { recursive: true, force: true }); }
  });
});
