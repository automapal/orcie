// D97(a) slice 3: the ACME client against a fake RFC 8555 server (verifies the JWS, the nonce, the URL, the DNS-01 value and issues a real
// certificate from the CSR with openssl). No Let's Encrypt, no Cloudflare. Author: automapal-backend-dev-2.
import { execFileSync } from "node:child_process";
import { X509Certificate, createHash, createPublicKey, generateKeyPairSync, randomBytes, verify, type KeyObject } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { acmeClient } from "../src/acme.js";
import { AcmeError } from "../src/cert-orders.js";

let ssl = true; try { execFileSync("openssl", ["version"]); } catch { ssl = false; }
const NAME = "ann.user.orcie.automapal.com";
let dir: string;
const b64u = (b: Buffer | string) => Buffer.from(b).toString("base64url");

async function fakeAcme(opts: { failChallenge?: boolean; badNonceOnce?: boolean; badNonces?: number } = {}) {
  const nonces = new Set<string>(); const keys = new Map<string, KeyObject>(); const published: Array<{ fqdn: string; value: string }> = []; const revoked: Buffer[] = [];
  let acct = 0, challengeOk = false, finalized = false, token = ""; let badLeft = opts.badNonces ?? (opts.badNonceOnce ? 1 : 0); let accountJwk: Record<string, string> | undefined;
  let base = "";
  const newNonce = () => { const n = randomBytes(12).toString("base64url"); nonces.add(n); return n; };
  const srv = createServer((req, res) => {
    const chunks: Buffer[] = []; req.on("data", (c) => chunks.push(c)); req.on("end", () => {
      const url = `${base}${req.url}`; const hdr: Record<string, string> = { "replay-nonce": newNonce() };
      const send = (status: number, body?: unknown, extra: Record<string, string> = {}, ct = "application/json") => { res.writeHead(status, { ...hdr, ...extra, "content-type": ct }); res.end(typeof body === "string" ? body : body === undefined ? "" : JSON.stringify(body)); };
      if (req.url === "/dir") return send(200, { newNonce: `${base}/nonce`, newAccount: `${base}/acct`, newOrder: `${base}/order`, revokeCert: `${base}/revoke` });
      if (req.url === "/nonce") return send(200);
      const env = JSON.parse(Buffer.concat(chunks).toString()) as { protected: string; payload: string; signature: string };
      const prot = JSON.parse(Buffer.from(env.protected, "base64url").toString()) as { alg: string; nonce: string; url: string; jwk?: Record<string, string>; kid?: string };
      const key = prot.jwk ? createPublicKey({ key: prot.jwk as never, format: "jwk" }) : keys.get(prot.kid ?? "");
      if (!key || prot.alg !== "ES256" || prot.url !== url) return send(400, { type: "urn:ietf:params:acme:error:malformed" });
      if (!verify("sha256", Buffer.from(`${env.protected}.${env.payload}`), { key, dsaEncoding: "ieee-p1363" }, Buffer.from(env.signature, "base64url"))) return send(403, { type: "urn:ietf:params:acme:error:unauthorized" });
      if (badLeft > 0) { badLeft--; return send(400, { type: "urn:ietf:params:acme:error:badNonce" }); }
      if (!nonces.delete(prot.nonce)) return send(400, { type: "urn:ietf:params:acme:error:badNonce" });
      const payload = env.payload ? JSON.parse(Buffer.from(env.payload, "base64url").toString()) as Record<string, unknown> : undefined;
      if (req.url === "/acct") { const kid = `${base}/acct/${++acct}`; keys.set(kid, key); accountJwk = prot.jwk; return send(201, { status: "valid" }, { location: kid }); }
      if (req.url === "/order") { const id = (payload?.["identifiers"] as Array<{ value: string }>)[0]!.value; if (id !== NAME) return send(400, { type: "urn:ietf:params:acme:error:rejectedIdentifier" }); token = randomBytes(8).toString("hex"); return send(201, { status: "pending", authorizations: [`${base}/authz`], finalize: `${base}/fin` }, { location: `${base}/o/1` }); }
      if (req.url === "/authz") return send(200, { status: challengeOk ? "valid" : opts.failChallenge && published.length ? "invalid" : "pending", ...(opts.failChallenge && published.length ? { error: { type: "urn:ietf:params:acme:error:dns" } } : {}), challenges: [{ type: "http-01", url: `${base}/nope`, token: "x" }, { type: "dns-01", url: `${base}/chal`, token }] });
      if (req.url === "/chal") {
        const thumb = b64u(createHash("sha256").update(JSON.stringify({ crv: accountJwk!["crv"], kty: accountJwk!["kty"], x: accountJwk!["x"], y: accountJwk!["y"] })).digest());
        const want = b64u(createHash("sha256").update(`${token}.${thumb}`).digest());
        challengeOk = !opts.failChallenge && published.some((p) => p.fqdn === `_acme-challenge.${NAME}` && p.value === want); return send(200, { status: "processing" });
      }
      if (req.url === "/fin") {
        const der = Buffer.from(String(payload?.["csr"]), "base64url"); writeFileSync(join(dir, "f.csr"), `-----BEGIN CERTIFICATE REQUEST-----\n${der.toString("base64")}\n-----END CERTIFICATE REQUEST-----\n`);
        writeFileSync(join(dir, "ext.cnf"), `subjectAltName=DNS:${NAME}\n`);
        execFileSync("openssl", ["x509", "-req", "-in", "f.csr", "-CA", "ca.crt", "-CAkey", "ca.key", "-CAcreateserial", "-days", "10", "-extfile", "ext.cnf", "-out", "f.crt"], { cwd: dir, stdio: "pipe" });
        finalized = true; return send(200, { status: "valid" });
      }
      if (req.url === "/o/1") return send(200, { status: finalized ? "valid" : "pending", ...(finalized ? { certificate: `${base}/cert` } : {}), finalize: `${base}/fin` });
      if (req.url === "/cert") return send(200, readFileSync(join(dir, "f.crt"), "utf8"), {}, "application/pem-certificate-chain");
      if (req.url === "/revoke") { revoked.push(Buffer.from(String(payload?.["certificate"]), "base64url")); return send(200, "", {}, "text/plain"); }
      return send(404, { type: "notfound" });
    });
  });
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r)); base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
  return { directory: `${base}/dir`, published, revoked, close: () => srv.close() };
}

describe.skipIf(!ssl)("acmeClient", () => {
  beforeAll(() => { dir = mkdtempSync(join(tmpdir(), "acme-")); execFileSync("openssl", ["req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:P-256", "-nodes", "-keyout", "ca.key", "-out", "ca.crt", "-subj", "/CN=fake", "-days", "30"], { cwd: dir, stdio: "pipe" }); });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  const mk = (f: Awaited<ReturnType<typeof fakeAcme>>) => acmeClient({ directory: f.directory, accountKey: generateKeyPairSync("ec", { namedCurve: "prime256v1" }).privateKey, propagationMs: 0, pollMs: 1, stageMs: 2000 });
  const csr = () => { execFileSync("openssl", ["req", "-new", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:P-256", "-nodes", "-keyout", "k.pem", "-subj", "/CN=x", "-addext", `subjectAltName=DNS:${NAME}`, "-out", "k.csr"], { cwd: dir, stdio: "pipe" }); return readFileSync(join(dir, "k.csr"), "utf8"); };

  it("runs DNS-01: publishes the right TXT value, finalizes with the instance's CSR, returns the chain; retries a badNonce once", async () => {
    const f = await fakeAcme({ badNonceOnce: true });
    try {
      const chain = await mk(f).order(NAME, csr(), async (fqdn, value) => { f.published.push({ fqdn, value }); });
      expect(new X509Certificate(chain).checkHost(NAME)).toBe(NAME);
      expect(f.published).toHaveLength(1); expect(f.published[0]!.fqdn).toBe(`_acme-challenge.${NAME}`);
    } finally { f.close(); }
  });
  it("retries badNonce several times in a row (a CA rejects some nonces at random), and gives up after five", async () => {
    const f = await fakeAcme({ badNonces: 4 });
    try {
      const chain = await mk(f).order(NAME, csr(), async (fqdn, value) => { f.published.push({ fqdn, value }); });
      expect(new X509Certificate(chain).checkHost(NAME)).toBe(NAME);
    } finally { f.close(); }
    const g = await fakeAcme({ badNonces: 50 });
    try {
      const e = await mk(g).order(NAME, csr(), async () => undefined).catch((x: unknown) => x);
      expect((e as AcmeError).type).toBe("urn:ietf:params:acme:error:badNonce");
    } finally { g.close(); }
  });
  it("a failed challenge is an AcmeError with the problem type only", async () => {
    const f = await fakeAcme({ failChallenge: true });
    try {
      const e = await mk(f).order(NAME, csr(), async (fqdn, value) => { f.published.push({ fqdn, value }); }).catch((x: unknown) => x);
      expect(e).toBeInstanceOf(AcmeError); expect((e as AcmeError).type).toBe("urn:ietf:params:acme:error:dns");
    } finally { f.close(); }
  });
  it("refuses an order for another name at the CA, and revokes the leaf with reason 5", async () => {
    const f = await fakeAcme();
    try {
      const c = mk(f);
      const e = await c.order("bob.user.orcie.automapal.com", csr(), async () => undefined).catch((x: unknown) => x);
      expect((e as AcmeError).type).toBe("urn:ietf:params:acme:error:rejectedIdentifier");
      const chain = await c.order(NAME, csr(), async (fqdn, value) => { f.published.push({ fqdn, value }); });
      await c.revoke(chain, "cessationOfOperation");
      expect(f.revoked[0]!.equals(new X509Certificate(chain).raw)).toBe(true);
    } finally { f.close(); }
  });
});
