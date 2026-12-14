// D97(a) slice 2, piece 1: the instance says `passthrough` in HELLO only while it has an active certificate. The relay side here is a
// stand-in that sends the CHALLENGE and records the HELLO. Author: automapal-backend-dev-2.
import { execFileSync } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer, type Server } from "node:http";
import type { Duplex } from "node:stream";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { openTunnel } from "../src/client.js";
import { Decoder, encode, FRAME, json } from "../src/frames.js";

const key = generateKeyPairSync("ed25519");
let dir: string; let good: { cert: string; key: string };
const ssl = (...a: string[]) => execFileSync("openssl", a, { cwd: dir, stdio: "pipe" });
function leaf(out: string, days: string) {
  ssl("req", "-newkey", "rsa:2048", "-nodes", "-keyout", `${out}.key`, "-subj", "/CN=ann.orcie.automapal.com", "-out", `${out}.csr`);
  writeFileSync(join(dir, `${out}.cnf`), "subjectAltName=DNS:ann.orcie.automapal.com\n");
  ssl("x509", "-req", "-in", `${out}.csr`, "-CA", "ca.pem", "-CAkey", "ca.key", "-set_serial", "0x0B", "-days", days, "-extfile", `${out}.cnf`, "-out", `${out}.pem`);
  return { cert: readFileSync(join(dir, `${out}.pem`), "utf8"), key: readFileSync(join(dir, `${out}.key`), "utf8") };
}
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "relay-hello-"));
  ssl("req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", "ca.key", "-subj", "/CN=throwaway test CA", "-days", "2", "-out", "ca.pem");
  good = leaf("good", "2");
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let srv: Server | undefined; let stop: (() => void) | undefined;
afterEach(() => { stop?.(); srv?.close(); srv = undefined; });

async function hello(passthrough?: () => { cert: string; key: string } | undefined, onOpenTls?: (s: number, ip: string | undefined) => void, certCheckMs?: number, onState?: (k: string) => void, now?: () => number): Promise<{ hello: Record<string, unknown>; frames: number[] }> {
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
    ...(passthrough ? { passthrough } : {}), ...(onOpenTls ? { onOpenTls } : {}), ...(certCheckMs ? { certCheckMs } : {}), ...(now ? { now } : {}), ...(onState ? { onState: (x) => onState(x.kind + (x.kind === "closed" ? `:${x.why}` : "")) } : {}) });
  stop = () => { t.close(); sock?.destroy(); };
  return got;
}

describe("HELLO and passthrough", () => {
  it("has no passthrough when there is no certificate option, or the certificate isn't active", async () => {
    expect((await hello()).hello).not.toHaveProperty("passthrough");
    stop?.(); srv?.close();
    expect((await hello(() => undefined)).hello).not.toHaveProperty("passthrough");
    stop?.(); srv?.close();
    // a certificate past its notAfter is no certificate: the client's clock is set 5 days on (no openssl "-days 0": newer OpenSSL refuses it)
    expect((await hello(() => good, undefined, undefined, undefined, () => Date.now() + 5 * 86_400_000)).hello).not.toHaveProperty("passthrough");
  });
  it("says passthrough when a certificate is active, and each OPEN_TLS is reported", async () => {
    const seen: Array<[number, string | undefined]> = [];
    const r = await hello(() => good, (s, ip) => seen.push([s, ip]));
    expect(r.hello["passthrough"]).toBe(true);
    await new Promise((res) => setTimeout(res, 100));
    expect(seen).toEqual([[7, "203.0.113.9"]]);
  });
  it("when the certificate goes away while the tunnel is up, the tunnel closes (so the next HELLO has no passthrough)", async () => {
    let have = true; const states: string[] = [];
    await hello(() => (have ? good : undefined), undefined, 40, (k) => states.push(k));
    for (let i = 0; i < 200 && !states.includes("ready"); i++) await new Promise((r) => setTimeout(r, 10));
    expect(states).toContain("ready");
    have = false;
    await new Promise<void>((r) => { const t = Date.now(); const i = setInterval(() => { if (states.some((x) => x.startsWith("closed")) || Date.now() - t > 3000) { clearInterval(i); r(); } }, 20); });
    expect(states).toContain("closed:certificate_gone");
  });
});
