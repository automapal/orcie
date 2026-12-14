// D97(a) slice 2, piece 1: the instance says `passthrough` in HELLO only while it has an active certificate. The relay side here is a
// stand-in that sends the CHALLENGE and records the HELLO. Author: automapal-backend-dev-2.
import { generateKeyPairSync } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { Duplex } from "node:stream";
import { afterEach, describe, expect, it } from "vitest";
import { openTunnel } from "../src/client.js";
import { Decoder, encode, FRAME, json } from "../src/frames.js";

const key = generateKeyPairSync("ed25519");
let srv: Server | undefined; let stop: (() => void) | undefined;
afterEach(() => { stop?.(); srv?.close(); srv = undefined; });

async function hello(passthrough?: () => { cert: string; key: string } | undefined, onOpenTls?: (s: number, ip: string | undefined) => void): Promise<{ hello: Record<string, unknown>; frames: number[] }> {
  let sock: Duplex | undefined;
  const got = new Promise<{ hello: Record<string, unknown>; frames: number[] }>((resolve) => {
    srv = createServer();
    srv.on("upgrade", (_q, s: Duplex) => {
      sock = s; s.on("error", () => {}); s.write("HTTP/1.1 101 Switching Protocols\r\nconnection: Upgrade\r\nupgrade: orcie-tunnel\r\n\r\n");
      const d = new Decoder(); const frames: number[] = [];
      s.write(encode(FRAME.CHALLENGE, 0, { challenge: "c1" }));
      s.on("data", (c: Buffer) => { for (const f of d.push(c)) { frames.push(f.type); if (f.type === FRAME.HELLO) { s.write(encode(FRAME.READY, 0)); s.write(encode(FRAME.OPEN_TLS, 7, { ip: "203.0.113.9" })); resolve({ hello: json(f.payload) ?? {}, frames }); } } });
    });
  });
  const port = await new Promise<number>((r) => srv!.listen(0, "127.0.0.1", () => r((srv!.address() as { port: number }).port)));
  const t = openTunnel({ relay: `http://127.0.0.1:${port}`, name: "ann", instanceId: "i1", key: key.privateKey, target: { host: "127.0.0.1", port: 1 }, publicHost: "ann.orcie.automapal.com",
    ...(passthrough ? { passthrough } : {}), ...(onOpenTls ? { onOpenTls } : {}) });
  stop = () => { t.close(); sock?.destroy(); };
  return got;
}

describe("HELLO and passthrough", () => {
  it("has no passthrough when there is no certificate option, or the certificate isn't active", async () => {
    expect((await hello()).hello).not.toHaveProperty("passthrough");
    stop?.(); srv?.close();
    expect((await hello(() => undefined)).hello).not.toHaveProperty("passthrough");
  });
  it("says passthrough when a certificate is active, and an OPEN_TLS is not carried yet: it is reset", async () => {
    const seen: Array<[number, string | undefined]> = [];
    const r = await hello(() => ({ cert: "c", key: "k" }), (s, ip) => seen.push([s, ip]));
    expect(r.hello["passthrough"]).toBe(true);
    await new Promise((res) => setTimeout(res, 100));
    expect(seen).toEqual([[7, "203.0.113.9"]]);
  });
});
