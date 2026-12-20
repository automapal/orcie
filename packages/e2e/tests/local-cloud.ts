// D101 gate e2e (owner #98, option o3): one local cloud that several own-servers share. D92: the public fake cloud (the in-process
// test cloud served over HTTP, checked against the real cloud by the shared conformance suite) and the real relay run in this worker
// on loopback, with Google's consent taken as given by the fake. An instance reaches them through ORCIE_TEST_LOCAL_CLOUD, which it honours only with test login.
//
//   const lc = await startLocalCloud();
//   const a = ownServer("d101-a", lc.env()); await a.setup();
//   await lc.link(a, "alpha");       // any time: register, Google, claim, tunnel up
//   lc.journal();                    // the relay's log lines (tunnel_up and so on)
//   await lc.stop();
import { createHash, generateKeyPairSync } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { request as httpsRequest } from "node:https";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, type APIRequestContext } from "@playwright/test";
import { NAME_DOMAIN } from "@orcie/contract";
import { startHttpTestCloud } from "../../server/src/adapters/test-cloud-http.js";
import { createRelay } from "../../relay/src/relay.js";
import { createLookups } from "../../relay/src/lookup.js";
import { TrafficCap } from "../../relay/src/cap.js";
import type { OwnServer } from "./own-server";

const DAY = 86_400;
const TUNNEL_HOST = "relay.orcie.automapal.com";
const nowS = () => Math.floor(Date.now() / 1000);
const listen = (s: Server) => new Promise<number>((r) => s.listen(0, "127.0.0.1", () => r((s.address() as AddressInfo).port)));
const rawX = (k: import("node:crypto").KeyObject) => k.export({ format: "jwk" }).x as string;

export interface LocalCloud {
  /** The cloud's origin (http://127.0.0.1:<port>). */
  readonly base: string;
  /** ORCIE_TEST_LOCAL_CLOUD for an own-server: `ownServer(ws, lc.env())`. */
  env(): Record<string, string>;
  /**
   * Links `srv` to this cloud under `name`: Connect, Google's consent, the first-name claim; waits for the name and the tunnel.
   * Pass `session` (an `srv.owner()` result the spec already holds) to reuse it: `owner()` moves the test clock 30 s for a fresh
   * 2FA step, and a link needs no fresh step of its own.
   */
  link(srv: OwnServer, name: string, account?: { sub?: string; email?: string }, session?: { request: APIRequestContext; csrf: string }): Promise<void>;
  /** A visitor's HTTPS request to `<name>` through the relay's TLS front door (the production entry point), as a stranger would send it. */
  visit(name: string, path?: string): Promise<{ status: number; body: string; serial: string }>;
  /** The relay's log lines so far (each a parsed JSON line). */
  journal(): readonly Record<string, unknown>[];
  stop(): Promise<void>;
}

/**
 * D97(a): a throwaway CA and one certificate for the relay's own hosts and every name under the name domain, so the e2e relay runs
 * the way production does: TLS with the SNI front door, no plain HTTP. The first deploy of that front lost the visitor's address
 * and no test noticed, because this relay used to run without TLS. Needs `openssl` (the CI image and the dev machines have it).
 */
function throwawayRelayCert(dir: string): { ca: string; certFile: string; keyFile: string } {
  const run = (...a: string[]) => execFileSync("openssl", a, { cwd: dir, stdio: "pipe" });
  run("req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", "ca.key", "-subj", "/CN=orcie e2e throwaway CA", "-days", "2", "-out", "ca.pem");
  run("req", "-newkey", "rsa:2048", "-nodes", "-keyout", "relay.key", "-subj", `/CN=*.${NAME_DOMAIN}`, "-out", "relay.csr");
  writeFileSync(join(dir, "relay.cnf"), `subjectAltName=DNS:${TUNNEL_HOST},DNS:${NAME_DOMAIN},DNS:*.${NAME_DOMAIN}\n`);
  run("x509", "-req", "-in", "relay.csr", "-CA", "ca.pem", "-CAkey", "ca.key", "-set_serial", "0x0A", "-days", "2", "-extfile", "relay.cnf", "-out", "relay.pem");
  return { ca: readFileSync(join(dir, "ca.pem"), "utf8"), certFile: join(dir, "relay.pem"), keyFile: join(dir, "relay.key") };
}

/** One fake cloud, one relay with its TLS front, and a stand-in for Google's key list, all on loopback; see the header. */
export async function startLocalCloud(o: { /** Slice 3: the cloud orders certificates for names, from the throwaway CA, with no DNS or ACME server; instances are told to order. */ certs?: boolean | { /** The ACME stand-in answers this much later (a spec that needs the instance to serve before its cert exists). */ delayMs: number } } = {}): Promise<LocalCloud> {
  const dir = mkdtempSync(join(tmpdir(), "orcie-d101-cloud-"));
  const relayKey = generateKeyPairSync("ed25519");
  const certs = throwawayRelayCert(dir);
  const certDelay = typeof o.certs === "object" ? o.certs.delayMs : 0;
  let n = 0;
  const fake = await startHttpTestCloud(nowS, {
    uniqueIds: true, relayPublic: relayKey.publicKey,
    ...(o.certs ? { certs: { issue: async (name, csr) => {
      // The ACME stand-in: signs the instance's CSR with the throwaway CA, for exactly the name asked (a random serial: the relay's own certificate is 0A).
      if (certDelay) await new Promise((r) => setTimeout(r, certDelay));
      const f = `o${++n}`;
      writeFileSync(join(dir, `${f}.csr`), csr); writeFileSync(join(dir, `${f}.cnf`), `subjectAltName=DNS:${name}\n`);
      execFileSync("openssl", ["x509", "-req", "-in", `${f}.csr`, "-CA", "ca.pem", "-CAkey", "ca.key", "-CAcreateserial", "-days", "2", "-extfile", `${f}.cnf`, "-out", `${f}.pem`], { cwd: dir, stdio: "pipe" });
      return readFileSync(join(dir, `${f}.pem`), "utf8");
    } } } : {}),
  });
  const base = fake.base;
  // Google's key list, for the instances' own check of Google's token (D94).
  const certsHttp = createServer((req, res) => {
    if (req.url !== "/certs") { res.writeHead(404).end(); return; }
    res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(fake.cloud.googleJwks()));
  });
  const certsPort = await listen(certsHttp);

  const lines: Record<string, unknown>[] = [];
  const relay = createRelay({
    tunnelHost: TUNNEL_HOST, domain: NAME_DOMAIN, recheckMs: 1_000,
    tls: { certFile: certs.certFile, keyFile: certs.keyFile }, sni: {},
    lookups: createLookups({ cloud: base, key: relayKey.privateKey }),
    cap: new TrafficCap({ file: join(dir, "traffic.json"), readIface: () => undefined }),
    log: (l) => { lines.push({ t: new Date().toISOString(), ...l }); },
  });
  const relayPort = await listen(relay.server as Server);

  const env = { ...(o.certs ? { ORCIE_INSTANCE_CERTS: "1" } : {}), ORCIE_TEST_LOCAL_CLOUD: JSON.stringify({ cloud: base, root: rawX(fake.cloud.cloud.rootPublic), relay: `https://127.0.0.1:${relayPort}`, relayCa: certs.ca, googleCerts: `http://127.0.0.1:${certsPort}/certs` }) };

  return {
    base,
    env: () => ({ ...env }),
    journal: () => lines.slice(),
    visit: (name, path = "/") => new Promise((resolve, reject) => {
      const host = `${name}.${NAME_DOMAIN}`;
      const q = httpsRequest({ host: "127.0.0.1", port: relayPort, path, servername: host, headers: { host }, ca: certs.ca, agent: false }, (x) => {
        let b = ""; x.on("data", (d) => { b += d; }); x.on("end", () => resolve({ status: x.statusCode ?? 0, body: b, serial: (x.socket as import("node:tls").TLSSocket).getPeerCertificate().serialNumber ?? "" }));
      });
      q.on("error", reject); q.end();
    }),
    async link(srv, name, account = {}, session) {
      const { request, csrf } = session ?? await srv.owner();
      const r = await request.post("/api/cloud/register", { data: { name }, headers: { "x-csrf-token": csrf } });
      expect(r.status(), await r.text()).toBe(200);
      const approveUrl = ((await r.json()) as { approveUrl: string }).approveUrl;
      expect(approveUrl.startsWith(`${base}/`), approveUrl).toBe(true);
      // The owner's consent at Google, taken as given by the fake (the real cloud's consent pages are checked in its own repo).
      const sub = account.sub ?? String(100000000000000000000n + BigInt(parseInt(createHash("sha256").update(name).digest("hex").slice(0, 12), 16)));
      expect(fake.cloud.names.approveConnect({ sub, email: account.email ?? `${name}@example.test` })).toBe(true);
      // The instance polls the cloud, checks Google's token, claims the name; then its tunnel comes up at the relay.
      await expect.poll(async () => {
        const c = (await (await request.get("/api/cloud")).json()) as { registered?: boolean; nameState?: string; tunnel?: string };
        return `${c.registered}/${c.nameState}/${c.tunnel}`;
      }, { timeout: 30_000 }).toBe("true/active/ready");
      // #388: the cloud address is off until the owner turns it on, and with it off the tunnel refuses a peer's stream too. These
      // tests use the address (peers, visits), so the owner's switch goes on here.
      const on = await request.put("/api/cloud/access", { data: { on: true }, headers: { "x-csrf-token": csrf } });
      expect(on.status(), await on.text()).toBe(200);
    },
    async stop() {
      relay.close();
      await fake.close();
      await new Promise((r) => certsHttp.close(r));
      rmSync(dir, { recursive: true, force: true });
    },
  };
}
