// D101 gate e2e (owner #98, option o3): one local cloud that several own-servers share. The real `packages/cloud` server (names,
// invites, keys, registry) and the real relay run in this worker on loopback, with a stand-in for Google passed in code (the
// cloud has no switch for one). An instance reaches them through ORCIE_TEST_LOCAL_CLOUD, which it honours only with test login.
//
//   const lc = await startLocalCloud();
//   const a = ownServer("d101-a", lc.env()); await a.setup();
//   await lc.link(a, "alpha");       // any time: register, Google, claim, tunnel up
//   lc.journal();                    // the relay's log lines (tunnel_up and so on)
//   await lc.stop();
import { createHash, generateKeyPairSync, randomBytes } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { request as httpsRequest } from "node:https";
import { createServer as createNetServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, type APIRequestContext } from "@playwright/test";
import { NAME_DOMAIN } from "@orcie/contract";
import { createGoogleClient } from "../../cloud/src/google.js";
import { KeyStore } from "../../cloud/src/keystore.js";
import { Names } from "../../cloud/src/names.js";
import { Invites } from "../../cloud/src/invites.js";
import { Registry } from "../../cloud/src/registry.js";
import { CertOrders } from "../../cloud/src/cert-orders.js";
import { createCloudServer } from "../../cloud/src/server.js";
import { FLOW_COOKIE } from "../../cloud/src/web.js";
import { newWrappingKey, wrappingPublicFromRaw } from "../../cloud/src/seal.js";
import { makeFakeGoogle } from "../../cloud/test/fake-google.js";
import { macKey, makeRoot } from "../../cloud/test/helpers.js";
import { createRelay } from "../../relay/src/relay.js";
import { createLookups } from "../../relay/src/lookup.js";
import { TrafficCap } from "../../relay/src/cap.js";
import { GOOGLE_CLIENT_ID } from "../../server/src/domain/google-idtoken.js";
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

/**
 * `ratePerMinute`: the cloud's per-address limit. Every instance here shares 127.0.0.1, so the production 60 a minute would be
 * spent by a few instances polling; the default, 100000, is never reached here. A spec that tests the limit itself passes its own.
 */
export async function startLocalCloud(o: { ratePerMinute?: number; /** Slice 3: the cloud orders certificates for names, from the throwaway CA, with no DNS or ACME server; instances are told to order. */ certs?: boolean | { /** The stand-in CA answers this long after the order, so a spec can see the tunnel up (without a certificate) first. */ delayMs: number } } = {}): Promise<LocalCloud> {
  const dir = mkdtempSync(join(tmpdir(), "orcie-d101-cloud-"));
  const db = join(dir, "cloud.db");
  // Keys: a root, a sealed signing key under it, and the relay's own key the cloud checks lookups with.
  const root = makeRoot();
  const wrap = newWrappingKey();
  const store = new KeyStore({ dbPath: db, wrappingPrivatePem: wrap.privatePem, root: root.publicKey });
  const k = macKey(wrappingPublicFromRaw(wrap.publicRaw)!, "k1", nowS() + 6 * DAY);
  const run = store.importRun({ wrapping_key_id: wrap.id, keys: [k], lists: [root.signList({ version: nowS() * 100, iat: nowS() - 60, keys: [{ kid: "k1", x: k.x, exp: k.exp }] })] });
  if (!("ok" in run) || !run.ok) throw new Error(`local cloud: key import refused: ${JSON.stringify(run)}`);
  const relayKey = generateKeyPairSync("ed25519");
  const registry = new Registry({ dbPath: db });

  // The approve links carry the cloud's origin, so its port is chosen before the server is built.
  const cloudPort = await new Promise<number>((r) => { const t = createNetServer(); t.listen(0, "127.0.0.1", () => { const p = (t.address() as AddressInfo).port; t.close(() => r(p)); }); });
  const base = `http://127.0.0.1:${cloudPort}`;
  let certOrders: CertOrders | undefined;
  const certs = throwawayRelayCert(dir);
  if (o.certs) {
    let n = 0; const certDelay = typeof o.certs === "object" ? o.certs.delayMs : 0;
    certOrders = new CertOrders({
      dns: { addTxt: async () => "rec", removeRecord: async () => undefined },
      // The ACME stand-in: signs the instance's CSR with the throwaway CA, for exactly the name asked (a random serial: the relay's own certificate is 0A).
      acme: {
        order: async (name, csr) => {
          if (certDelay) await new Promise((r) => setTimeout(r, certDelay));
          const f = `o${++n}`;
          writeFileSync(join(dir, `${f}.csr`), csr); writeFileSync(join(dir, `${f}.cnf`), `subjectAltName=DNS:${name}\n`);
          execFileSync("openssl", ["x509", "-req", "-in", `${f}.csr`, "-CA", "ca.pem", "-CAkey", "ca.key", "-CAcreateserial", "-days", "2", "-extfile", `${f}.cnf`, "-out", `${f}.pem`], { cwd: dir, stdio: "pipe" });
          return readFileSync(join(dir, `${f}.pem`), "utf8");
        },
        revoke: async () => undefined,
      },
    });
  }
  const names = new Names({ dbPath: db, registry, origin: base, nameDomain: NAME_DOMAIN, relayPublic: relayKey.publicKey, onNameGone: (n) => { void certOrders?.revokeName(`${n}.${NAME_DOMAIN}`); } });
  const invites = new Invites({ dbPath: db, registry, names });
  const secret = randomBytes(16).toString("hex");
  const g = makeFakeGoogle({ clientId: GOOGLE_CLIENT_ID, secret, nowS });
  const { server: cloudServer } = createCloudServer({ store, registry, names, invites, ...(certOrders ? { certs: certOrders } : {}), google: createGoogleClient({ clientId: GOOGLE_CLIENT_ID, clientSecret: () => secret, doFetch: g.doFetch }), subSecret: randomBytes(32), publicOrigin: base, nameDomain: NAME_DOMAIN, ratePerMinute: o.ratePerMinute ?? 100_000 });
  const cloudHttp = cloudServer as Server;
  await new Promise<void>((r) => cloudHttp.listen(cloudPort, "127.0.0.1", r));

  // Google's key list, for the instances' own check of Google's token (D94).
  const certsHttp = createServer((req, res) => {
    if (req.url !== "/certs") { res.writeHead(404).end(); return; }
    res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ keys: [{ ...g.publicKey.export({ format: "jwk" }), kid: g.kid, kty: "RSA", alg: "RS256" }] }));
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

  const env = { ...(o.certs ? { ORCIE_INSTANCE_CERTS: "1" } : {}), ORCIE_TEST_LOCAL_CLOUD: JSON.stringify({ cloud: base, root: rawX(root.publicKey), relay: `https://127.0.0.1:${relayPort}`, relayCa: certs.ca, googleCerts: `http://127.0.0.1:${certsPort}/certs` }) };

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
      // The owner's browser: the cloud's link, Google's consent, back to the cloud (D94: it registers right after Google).
      const start = await fetch(approveUrl, { redirect: "manual" });
      expect(start.status).toBe(302);
      const cookie = new RegExp(`${FLOW_COOKIE}=([^;]+)`).exec(start.headers.get("set-cookie") ?? "")?.[1];
      expect(cookie, "the cloud set its flow cookie").toBeTruthy();
      const claims = { sub: account.sub ?? String(100000000000000000000n + BigInt(parseInt(createHash("sha256").update(name).digest("hex").slice(0, 12), 16))), email: account.email ?? `${name}@example.test`, name };
      const back = await fetch(`${base}/auth/google/callback?${new URLSearchParams(g.consent(start.headers.get("location")!, claims))}`, { headers: { cookie: `${FLOW_COOKIE}=${cookie}` } });
      expect(back.status, await back.clone().text()).toBe(200);
      // The instance polls the cloud, checks Google's token, claims the name; then its tunnel comes up at the relay.
      await expect.poll(async () => {
        const c = (await (await request.get("/api/cloud")).json()) as { registered?: boolean; nameState?: string; tunnel?: string };
        return `${c.registered}/${c.nameState}/${c.tunnel}`;
      }, { timeout: 30_000 }).toBe("true/active/ready");
    },
    async stop() {
      relay.close();
      await new Promise((r) => cloudHttp.close(r));
      await new Promise((r) => certsHttp.close(r));
      invites.close(); names.close(); registry.close(); store.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}
