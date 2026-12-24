import { request } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { keyPath, ownerSession } from "../../test-support/browser-auth.js";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Duplex } from "node:stream";
import { afterEach, describe, expect, it, vi } from "vitest";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import type { AgentContainers } from "../../src/domain/agent-containers.js";
import type { BrowserLiveStream } from "../../src/ports.js";
import { RfbClientFilter, RfbRefused } from "../../src/domain/rfb-filter.js";
import { RFB_ALLOWED_ENCODINGS, RFB_CLIENT_TYPES, RFB_FALLBACK_ENCODING } from "@orcie/contract";

// The live view (agent-browser B3): the server checks everything, VNC checks nothing, and input passes only while the owner
// holds control.

const HS = Buffer.concat([Buffer.from("RFB 003.008\n"), Buffer.from([1]), Buffer.from([1])]); // version, security None, ClientInit
const KEY = Buffer.from([4, 1, 0, 0, 0, 0, 0, 0x61]);
const PTR = Buffer.from([5, 1, 0, 10, 0, 10]);
const CUT = Buffer.concat([Buffer.from([6, 0, 0, 0, 0, 0, 0, 3]), Buffer.from("abc")]);
const FUR = Buffer.from([3, 0, 0, 0, 0, 0, 4, 0, 3, 0]);

describe("RfbClientFilter", () => {
  it("passes the handshake and view messages; drops key, pointer and clipboard unless the owner holds control", () => {
    let owner = false;
    const f = new RfbClientFilter(() => owner);
    expect(f.push(HS)).toEqual(HS);
    expect(f.push(Buffer.concat([KEY, FUR, PTR, CUT]))).toEqual(FUR);
    owner = true;
    expect(f.push(Buffer.concat([KEY, PTR]))).toEqual(Buffer.concat([KEY, PTR]));
    // Split across chunks, reassembled.
    expect(f.push(CUT.subarray(0, 5))).toEqual(Buffer.alloc(0));
    expect(f.push(CUT.subarray(5))).toEqual(CUT);
  });
  it("ends the connection on a bad version, a security type other than None, an unknown message or a huge clipboard", () => {
    expect(() => new RfbClientFilter(() => true).push(Buffer.from("RFB 004.000\n"))).toThrow(RfbRefused);
    expect(() => new RfbClientFilter(() => true).push(Buffer.concat([Buffer.from("RFB 003.008\n"), Buffer.from([2])]))).toThrow(/None/);
    const f = () => { const x = new RfbClientFilter(() => true); x.push(HS); return x; };
    expect(() => f().push(Buffer.from([7, 0, 0, 0]))).toThrow(/type 7/);
    expect(() => f().push(Buffer.from([6, 0, 0, 0, 0x10, 0, 0, 0]))).toThrow(/clipboard/);
    expect(() => f().push(Buffer.from([6, 0, 0, 0, 0xff, 0xff, 0xff, 0xff]))).toThrow(/clipboard/); // extended clipboard
  });
});

let dir = ""; let srv: RunningServer | undefined;
afterEach(async () => { await srv?.stop(); srv = undefined; if (dir) rmSync(dir, { recursive: true, force: true }); });

function fakes() {
  const st = { down: false, holder: "agent" as "agent" | "human", received: [] as Buffer[], opened: 0, closed: 0, removed: 0, ensured: 0, pipes: [] as Array<(d: Buffer) => void> };
  const containers = {
    useBrowser: () => undefined, useProvider: () => undefined, useLimits: () => undefined, ensure: async () => { st.ensured++; }, stopBrowser: async () => undefined,
    removeBrowser: async () => { st.removed++; }, // [automapal-orcie-be-2] the browser switch resets the sidecar through it
    browserControl: async (_id: string, c: Record<string, unknown>) => {
      if (st.down) return undefined;
      if (c["cmd"] === "take") st.holder = "human";
      if (c["cmd"] === "release") st.holder = "agent";
      return { running: true, control: { holder: st.holder, since: 1, pending: false }, session: 1 };
    },
    browserLive: async (): Promise<BrowserLiveStream> => {
      st.opened++;
      let end = () => {};
      return {
        write: (d) => { st.received.push(Buffer.from(d)); },
        onData: (fn) => { st.pipes.push(fn); fn(Buffer.from("RFB 003.008\n")); },
        onEnd: (fn) => { end = fn; },
        close: () => { st.closed++; end(); },
      };
    },
    egressHold: async () => true,
  } as unknown as AgentContainers;
  return { st, containers };
}

async function boot(enroll = true) {
  dir = mkdtempSync(join(tmpdir(), "orcie-live-"));
  const f = fakes();
  srv = await startServer({ port: 0, dataDir: dir, testLogin: true, containers: f.containers, browserAvailable: true, serverKeyPath: keyPath() });
  const { cookie, csrf } = await ownerSession(srv.url, dir, enroll);
  const call = (method: string, path: string, body?: unknown) => fetch(`${srv!.url}${path}`, { method, headers: { "content-type": "application/json", cookie, "x-csrf-token": csrf }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  await call("POST", "/api/agents", { name: "Cy", providerId: "fake", web: true, browser: true });
  return { ...f, cookie, call, host: new URL(srv.url).host };
}

type Client = { status: number; sock?: Duplex; frames: Buffer[]; closeCode?: number; send(d: Buffer): void };
function open(url: string, headers: Record<string, string>): Promise<Client> {
  return new Promise((resolve) => {
    const c: Client = { status: 0, frames: [], send() {} };
    const req = request(url, { headers: { connection: "Upgrade", upgrade: "websocket", "sec-websocket-version": "13", "sec-websocket-key": "dGhlIHNhbXBsZSBub25jZQ==", "sec-websocket-protocol": "binary", ...headers } });
    req.on("response", (r) => { c.status = r.statusCode ?? 0; r.resume(); resolve(c); });
    req.on("upgrade", (r, sock, head: Buffer) => {
      c.status = r.statusCode ?? 0; c.sock = sock;
      let buf = Buffer.alloc(0);
      const feed = (d: Buffer) => {
        buf = Buffer.concat([buf, d]);
        while (buf.length >= 2) {
          const len = buf[1]! & 0x7f; if (len > 125 || buf.length < 2 + len) break;
          const op = buf[0]! & 0x0f, p = buf.subarray(2, 2 + len); buf = buf.subarray(2 + len);
          if (op === 8) c.closeCode = p.length >= 2 ? p.readUInt16BE(0) : 1005; else c.frames.push(Buffer.from(p));
        }
      };
      sock.on("data", feed);
      if (head.length) feed(head);
      c.send = (d) => { const k = Buffer.from([1, 2, 3, 4]); const m = Buffer.from(d); for (let i = 0; i < m.length; i++) m[i]! ^= k[i & 3]!; sock.write(Buffer.concat([Buffer.from([0x82, 0x80 | d.length]), k, m])); };
      resolve(c);
    });
    req.on("error", () => resolve(c));
    req.end();
  });
}
const tick = (ms = 80) => new Promise((r) => setTimeout(r, ms));

describe("RfbClientFilter: the encoding and message-type allow-lists (lead and QA on #71)", () => {
  const setEnc = (encs: number[]) => { const m = Buffer.alloc(4 + 4 * encs.length); m[0] = 2; m.writeUInt16BE(encs.length, 2); encs.forEach((e, i) => m.writeInt32BE(e, 4 + 4 * i)); return m; };
  const readEnc = (m: Buffer) => Array.from({ length: m.readUInt16BE(2) }, (_, i) => m.readInt32BE(4 + 4 * i));
  const after = (m: Buffer) => { const f = new RfbClientFilter(() => false); f.push(HS); return f.push(m); };
  it("noVNC 1.7's exact list (_sendEncodings, 24-bit, quality 6, compression 2) gives exactly the allowed subset, in order", () => {
    const novnc17 = [1, 7, -260, 16, 21, 5, 2, 6, 0, -32 + 6, -256 + 2, -223, -224, -258, -261, -308, -309, -312, -313, -307, 0xc0a1e5ce | 0, -316, 0x574d5664, -239];
    expect(readEnc(after(setEnc(novnc17)))).toEqual([1, 16, 5, 2, 6, 0, -254, -223, -224, -308, -313, -307, -239]);
    // with H.264 (WebCodecs) first, as noVNC sends it where the browser can decode it
    expect(readEnc(after(setEnc([1, 50, ...novnc17.slice(1)])))).not.toContain(50);
  });
  it("drops Tight, TightPNG, JPEG, H.264, every quality level and every pseudo-encoding not on the list, and any number not seen yet", () => {
    const out = new Set<number>();
    for (const e of [7, -260, 21, 50, -258, -261, -309, -312, -316, 0xc0a1e5ce | 0, 0x574d5664, 3, 4, 8, 15, 17, 20, 22, 99, -1, -222, -225, -246, -257, -306, -314, 0x7fffffff, -0x80000000]) {
      for (const x of readEnc(after(setEnc([0, e])))) out.add(x);
    }
    for (let q = -32; q <= -23; q++) for (const x of readEnc(after(setEnc([0, q])))) out.add(x);
    for (let q = -512; q <= -412; q++) for (const x of readEnc(after(setEnc([0, q])))) out.add(x);
    for (let q = -768; q <= -763; q++) for (const x of readEnc(after(setEnc([0, q])))) out.add(x);
    expect([...out]).toEqual([0]);
  });
  it("every allowed encoding passes, and a list that is all allowed passes through as the same bytes", () => {
    expect(readEnc(after(setEnc([...RFB_ALLOWED_ENCODINGS])))).toEqual([...RFB_ALLOWED_ENCODINGS]);
    const plain = setEnc([0, 1, 16, -223]);
    expect(after(plain).equals(plain)).toBe(true);
  });
  it("a list with nothing allowed in it still leaves Raw, so the view never has zero encodings", () => {
    expect(readEnc(after(setEnc([7, -260, 21, -26])))).toEqual([RFB_FALLBACK_ENCODING]);
    expect(RFB_FALLBACK_ENCODING).toBe(0);
  });
  it("a SetEncodings split across pushes is filtered once it is whole; the next message is untouched", () => {
    const f = new RfbClientFilter(() => false); f.push(HS);
    const m = Buffer.concat([setEnc([7, -26, 16, 0]), FUR]);
    const a = f.push(m.subarray(0, 9)), b = f.push(m.subarray(9));
    const all = Buffer.concat([a, b]);
    expect(readEnc(all)).toEqual([16, 0]);
    expect(all.subarray(4 + 8).equals(FUR)).toBe(true);
  });
  it("only the client types on RFB_CLIENT_TYPES pass; any other ends the connection whoever holds control", () => {
    expect([...RFB_CLIENT_TYPES]).toEqual([0, 2, 3, 4, 5, 6, 150]);
    for (const allowed of [false, true]) {
      for (const t of [1, 7, 8, 150 - 1, 248, 250, 251, 252, 255]) {
        const f = new RfbClientFilter(() => allowed); f.push(HS);
        expect(() => f.push(Buffer.from([t, 0, 0, 0, 0, 0, 0, 0, 0, 0])), `type ${t}`).toThrow(RfbRefused);
      }
    }
    const f = new RfbClientFilter(() => true); f.push(HS);
    expect(f.push(Buffer.from([150, 1, 0, 0, 0, 0, 0, 10, 0, 10])).length).toBe(10); // EnableContinuousUpdates
  });
  it("an extended (7-byte) PointerEvent ends the connection, with input dropped or allowed, so the framing can never slip", () => {
    for (const allowed of [false, true]) {
      const f = new RfbClientFilter(() => allowed); f.push(HS);
      expect(() => f.push(Buffer.from([5, 0x81, 0, 10, 0, 10, 1]))).toThrow(RfbRefused);
    }
    const f = new RfbClientFilter(() => true); f.push(HS);
    expect(f.push(Buffer.from([5, 0x7f, 0, 10, 0, 10])).length).toBe(6); // the plain form, with every button bit noVNC sends
  });
});

describe("the live view over WebSocket (B3)", () => {
  it("refuses without a session, with a wrong Origin, for an unknown agent or a browser that is off", async () => {
    const { cookie, host, call, st } = await boot();
    const url = `${srv!.url}/api/agents/cy/browser/live`;
    expect((await open(url, { origin: `http://${host}` })).status).toBe(401);
    expect((await open(url, { cookie, origin: "http://evil.example" })).status).toBe(403);
    expect((await open(url, { cookie })).status).toBe(403); // no Origin at all
    expect((await open(`${srv!.url}/api/agents/nobody/browser/live`, { cookie, origin: `http://${host}` })).status).toBe(404);
    expect((await open(url, { cookie, origin: `http://${host}`, "sec-websocket-protocol": "chat" })).status).toBe(400);
    expect((await call("GET", "/api/agents/cy/browser/live")).status).toBe(426);
    const ensuredBefore = st.ensured;
    await call("PATCH", "/api/agents/cy", { browser: false });
    // [automapal-orcie-be-2] the switch resets the sidecar, then recreates the container (a failed reset skipped it and logged).
    await vi.waitFor(() => { expect(st.removed).toBe(1); expect(st.ensured).toBe(ensuredBefore + 1); });
    expect((await open(url, { cookie, origin: `http://${host}` })).status).toBe(409);
  });

  it("relays RFB both ways, drops input until the owner takes control, and a second view replaces the first (4001)", async () => {
    const { cookie, host, call, st } = await boot();
    const url = `${srv!.url}/api/agents/cy/browser/live`;
    const a = await open(url, { cookie, origin: `http://${host}` });
    expect(a.status).toBe(101);
    await expect.poll(() => a.frames.map(String)).toEqual(["RFB 003.008\n"]); // the sidecar's bytes reach the page
    a.send(HS); a.send(Buffer.concat([KEY, PTR, FUR]));
    await expect.poll(() => Buffer.concat(st.received)).toEqual(Buffer.concat([HS, FUR])); // input dropped while the agent holds control
    await call("POST", "/api/agents/cy/browser/take", {});
    st.received.length = 0;
    a.send(KEY);
    await expect.poll(() => Buffer.concat(st.received)).toEqual(KEY);
    await call("POST", "/api/agents/cy/browser/release", {});
    st.received.length = 0;
    a.send(PTR); await tick();
    expect(st.received).toEqual([]);
    const b = await open(url, { cookie, origin: `http://${host}` });
    expect(b.status).toBe(101);
    await expect.poll(() => a.closeCode).toBe(4001);
    expect(st.closed).toBeGreaterThanOrEqual(1);
    // A message type the filter doesn't know ends the view.
    b.send(HS); b.send(Buffer.from([9, 9, 9]));
    await expect.poll(() => b.closeCode).toBe(1008);
  });

  it("D94: an owner session with no code set up opens the live view (no gate after sign-in)", async () => {
    const { cookie, host } = await boot(false);
    expect((await open(`${srv!.url}/api/agents/cy/browser/live`, { cookie, origin: `http://${host}` })).status).toBe(101);
  });

  it("fails closed: when the sidecar stops answering, input is dropped even if the owner held control", async () => {
    const { cookie, host, call, st } = await boot();
    const a = await open(`${srv!.url}/api/agents/cy/browser/live`, { cookie, origin: `http://${host}` });
    a.send(HS);
    await call("POST", "/api/agents/cy/browser/take", {});
    st.received.length = 0;
    a.send(KEY);
    await expect.poll(() => Buffer.concat(st.received)).toEqual(KEY);
    st.down = true; st.received.length = 0;
    await tick(1700); // the view's 1.5 s check gets no answer
    a.send(PTR); await tick();
    expect(st.received.filter((b) => b[0] === 5 && b[1] !== 0)).toEqual([]); // the owner's pointer is dropped
  });

  it("lets go of held keys and buttons when control goes back to the agent, from any tab (QA on ba5f01c)", async () => {
    const { cookie, host, call, st } = await boot();
    const a = await open(`${srv!.url}/api/agents/cy/browser/live`, { cookie, origin: `http://${host}` });
    a.send(HS);
    await call("POST", "/api/agents/cy/browser/take", {});
    const ctrlDown = Buffer.from([4, 1, 0, 0, 0, 0, 0xff, 0xe3]); // Control_L down
    const btnDown = Buffer.from([5, 1, 0, 20, 0, 30]);
    a.send(Buffer.concat([ctrlDown, btnDown])); await tick();
    st.received.length = 0;
    await call("POST", "/api/agents/cy/browser/release", {}); // over HTTP, not from the view's own code
    await expect.poll(() => Buffer.concat(st.received)).toEqual(Buffer.concat([Buffer.from([4, 0, 0, 0, 0, 0, 0xff, 0xe3]), Buffer.from([5, 0, 0, 20, 0, 30])]));
    // Nothing left to release a second time.
    st.received.length = 0;
    await call("POST", "/api/agents/cy/browser/take", {}); await call("POST", "/api/agents/cy/browser/release", {}); await tick();
    expect(st.received).toEqual([]);
  });

  it("an unknown message type ends the view (1008), lets go of held keys and is audited with the filter's own reason only (lead on #71)", async () => {
    const { cookie, host, call, st } = await boot();
    const a = await open(`${srv!.url}/api/agents/cy/browser/live`, { cookie, origin: `http://${host}` });
    await tick();
    expect((await call("POST", "/api/agents/cy/browser/take", {})).status).toBe(200);
    a.send(HS); a.send(KEY); // the owner holds "a" down
    await expect.poll(() => Buffer.concat(st.received).includes(KEY)).toBe(true);
    st.received.length = 0;
    a.send(Buffer.from([255, 0, 0, 0, 0, 0, 0, 0x61, 0x3c, 0x62, 0x3e])); // a QEMU key event, then junk
    await expect.poll(() => a.closeCode).toBe(1008);
    await expect.poll(() => Buffer.concat(st.received).length).toBeGreaterThanOrEqual(8);
    const sent = Buffer.concat(st.received);
    expect(sent.includes(Buffer.from([255]))).toBe(false); // nothing of the refused message reached the sidecar
    expect(sent).toEqual(Buffer.from([4, 0, 0, 0, 0, 0, 0, 0x61])); // only the key-up for the held key
    const audit = (await (await call("GET", "/api/audit?kind=browser.live_refused")).json()) as { entries: Array<{ detail: string }> };
    expect(audit.entries.map((e) => e.detail)).toEqual(["message type 255"]);
  });

  it("ends the view when the owner signs out", async () => {
    const { cookie, host, call } = await boot();
    const a = await open(`${srv!.url}/api/agents/cy/browser/live`, { cookie, origin: `http://${host}` });
    expect(a.status).toBe(101);
    await call("POST", "/api/session/logout", {});
    await expect.poll(() => a.closeCode).toBe(1008);
  });
});
