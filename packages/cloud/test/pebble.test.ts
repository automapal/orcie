// D97(a) slice 3: the cloud's certificate order against Pebble (Let's Encrypt's test CA) with pebble-challtestsrv standing in for Cloudflare, end to
// end: an instance-style CSR, order, DNS-01 through the DNS provider interface, the chain, a renewal, and revoke (Pebble reports the serial revoked).
// Programs: github.com/letsencrypt/pebble releases (v2.10.3: pebble-<os>-<arch>.tar.gz and pebble-challtestsrv-<os>-<arch>.tar.gz).
// Skipped unless both programs are found: set ORCIE_PEBBLE_BIN and ORCIE_CHALLTESTSRV_BIN to them, or have `pebble` and `pebble-challtestsrv` on PATH.
// Author: automapal-backend-dev-2.
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { X509Certificate, generateKeyPairSync } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { request } from "node:https";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { acmeClient } from "../src/acme.js";
import { CertOrders, type DnsProvider } from "../src/cert-orders.js";

const which = (n: string): string | undefined => { try { return execFileSync("which", [n], { stdio: "pipe" }).toString().trim() || undefined; } catch { return undefined; } };
const PEBBLE = process.env["ORCIE_PEBBLE_BIN"] ?? which("pebble"), CHALL = process.env["ORCIE_CHALLTESTSRV_BIN"] ?? which("pebble-challtestsrv");
let ssl = true; try { execFileSync("openssl", ["version"]); } catch { ssl = false; }
const NAME = "ann.user.orcie.automapal.com";
const free = () => new Promise<number>((r) => { const s = createServer(); s.listen(0, "127.0.0.1", () => { const p = (s.address() as { port: number }).port; s.close(() => r(p)); }); });

describe.skipIf(!PEBBLE || !CHALL || !ssl)("CertOrders against Pebble", () => {
  let dir: string; const procs: ChildProcess[] = []; let dirUrl = "", mgmtPort = 0, mgmtApi = 0, ca = "";
  const sh = (...a: string[]) => execFileSync("openssl", a, { cwd: dir, stdio: "pipe" });
  /** fetch pinned to Pebble's own certificate (its TLS certificate is self-signed). */
  const pinned: typeof fetch = (input, init) => new Promise((resolve, reject) => {
    const u = new URL(String(input instanceof Request ? input.url : input));
    const req = request({ host: u.hostname, port: u.port, path: u.pathname + u.search, method: init?.method ?? "GET", headers: { "user-agent": "orcie-cloud-test", ...(init?.headers as Record<string, string>) }, ca }, (res) => {
      const parts: Buffer[] = []; res.on("data", (c) => parts.push(c)); res.on("end", () => {
        const h = new Headers(); for (const [k, v] of Object.entries(res.headers)) if (typeof v === "string") h.set(k, v);
        const status = res.statusCode ?? 0; resolve(new Response([204, 304].includes(status) || init?.method === "HEAD" ? null : Buffer.concat(parts), { status, headers: h }));
      });
    });
    req.on("error", reject); if (init?.body) req.write(init.body as string); req.end();
  });
  const csr = (): string => { sh("req", "-new", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:P-256", "-nodes", "-keyout", "k.pem", "-subj", "/CN=x", "-addext", `subjectAltName=DNS:${NAME}`, "-out", "k.csr"); return readFileSync(join(dir, "k.csr"), "utf8"); };
  /** challtestsrv has no record ids: this adapter hands out its own and clears exactly that record's host. */
  const dns = (): DnsProvider & { live: Map<string, string> } => {
    const live = new Map<string, string>(); let n = 0;
    const call = async (path: string, body: object) => { const r = await fetch(`http://127.0.0.1:${mgmtApi}${path}`, { method: "POST", body: JSON.stringify(body) }); if (!r.ok) throw new Error(`challtestsrv ${r.status}`); };
    return {
      live,
      async addTxt(fqdn, value) { const id = `r${++n}`; live.set(id, fqdn); await call("/set-txt", { host: `${fqdn}.`, value }); return id; },
      async removeRecord(id) { const h = live.get(id); if (!h) return; live.delete(id); await call("/clear-txt", { host: `${h}.` }); },
    };
  };
  const wait = async (f: () => Promise<boolean>, what: string) => { for (let i = 0; i < 150; i++) { if (await f().catch(() => false)) return; await new Promise((r) => setTimeout(r, 100)); } throw new Error(`timed out: ${what}`); };

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "pebble-"));
    sh("req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:P-256", "-nodes", "-keyout", "key.pem", "-out", "cert.pem", "-subj", "/CN=localhost", "-days", "2", "-addext", "subjectAltName=DNS:localhost,IP:127.0.0.1");
    ca = readFileSync(join(dir, "cert.pem"), "utf8");
    const [acmePort, mport, dnsPort, apiPort, http, tls] = [await free(), await free(), await free(), await free(), await free(), await free()];
    mgmtPort = mport; mgmtApi = apiPort; dirUrl = `https://localhost:${acmePort}/dir`;
    writeFileSync(join(dir, "cfg.json"), JSON.stringify({ pebble: { listenAddress: `127.0.0.1:${acmePort}`, managementListenAddress: `127.0.0.1:${mport}`, certificate: join(dir, "cert.pem"), privateKey: join(dir, "key.pem"), httpPort: http, tlsPort: tls, ocspResponderURL: "", externalAccountBindingRequired: false, domainBlocklist: [], retryAfter: { authz: 1, order: 1 }, profiles: { default: { description: "d", validityPeriod: 7776000 } } } }));
    procs.push(spawn(CHALL!, ["-http01", "", "-https01", "", "-tlsalpn01", "", "-doh", "", "-dnsserver", `127.0.0.1:${dnsPort}`, "-management", `127.0.0.1:${apiPort}`], { stdio: "ignore" }));
    procs.push(spawn(PEBBLE!, ["-config", join(dir, "cfg.json"), "-dnsserver", `127.0.0.1:${dnsPort}`], { stdio: "ignore", env: { PATH: process.env["PATH"], PEBBLE_VA_NOSLEEP: "1" } }));
    await wait(async () => (await pinned(dirUrl)).status === 200, "pebble directory");
    await wait(async () => (await fetch(`http://127.0.0.1:${apiPort}/clear-txt`, { method: "POST", body: JSON.stringify({ host: "ready.test." }) })).ok, "challtestsrv");
  }, 30_000);
  afterAll(() => { for (const p of procs) p.kill(); if (dir) rmSync(dir, { recursive: true, force: true }); });

  const done = async (o: CertOrders, id: string, who: string) => {
    let r: ReturnType<CertOrders["get"]>;
    await wait(async () => { r = o.get(who, id); return r?.status !== "pending"; }, "order");
    return r!;
  };

  it("orders a certificate for the instance's CSR, renews it, and revokes every chain at Pebble when the name goes", async () => {
    const d = dns();
    const o = new CertOrders({ dns: d, acme: acmeClient({ directory: dirUrl, accountKey: generateKeyPairSync("ec", { namedCurve: "prime256v1" }).privateKey, fetch: pinned, propagationMs: 0, pollMs: 200, stageMs: 20_000 }) });
    const a = o.start("i1", NAME, csr()); if (!a.ok) throw new Error(JSON.stringify(a));
    const first = await done(o, a.orderId, "i1");
    expect(first).toMatchObject({ status: "done" });
    const x1 = new X509Certificate(first.chain!);
    expect(x1.checkHost(NAME)).toBe(NAME); expect(x1.subjectAltName).toBe(`DNS:${NAME}`);
    expect(d.live.size).toBe(0); // the TXT record was removed by its own id
    const b = o.start("i1", NAME, csr()); if (!b.ok) throw new Error(JSON.stringify(b)); // the renewal
    const second = await done(o, b.orderId, "i1");
    expect(second).toMatchObject({ status: "done" });
    const x2 = new X509Certificate(second.chain!);
    expect(x2.serialNumber).not.toBe(x1.serialNumber);
    await o.revokeName(NAME);
    for (const x of [x1, x2]) {
      // Pebble's status is read a moment after the revoke answered; it was once seen still "Valid" (1 run in ~25, not reproduced), so give it a short moment.
      let status = "";
      for (let i = 0; i < 20 && status !== "Revoked"; i++) { status = (await pinned(`https://localhost:${mgmtPort}/cert-status-by-serial/${x.serialNumber.toLowerCase()}`, {}).then((r) => r.json() as Promise<{ Status?: string }>)).Status ?? ""; if (status !== "Revoked") await new Promise((r) => setTimeout(r, 100)); }
      expect(status, x.serialNumber).toBe("Revoked");
    }
  }, 60_000);
});
