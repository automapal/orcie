// D97(a) slice 3: a small RFC 8555 client for DNS-01. One account key (ES256), one order per call: newOrder, the dns-01 challenge (the caller
// publishes the TXT value), finalize with the instance's own CSR, download the chain. The cloud never holds the certificate's private key.
// Errors carry only the ACME problem type. Author: automapal-backend-dev-2.
import { X509Certificate, createHash, createPublicKey, sign, type KeyObject } from "node:crypto";
import { AcmeError, type AcmeClient } from "./cert-orders.js";

const b64u = (b: Buffer | string): string => Buffer.from(b).toString("base64url");
const pemBody = (pem: string): Buffer => Buffer.from(pem.replace(/-----[A-Z ]+-----|\s/g, ""), "base64");

export function acmeClient(o: {
  directory: string;
  /** The account's ES256 (P-256) private key. */
  accountKey: KeyObject;
  contact?: string;
  fetch?: typeof fetch;
  /** Wait after publishing the TXT value before telling the CA to check (DNS propagation). Default 15 s. */
  propagationMs?: number;
  pollMs?: number;
  /** How long to poll each stage before giving up (the order's own 15-minute limit sits above this). */
  stageMs?: number;
  sleep?: (ms: number) => Promise<void>;
}): AcmeClient {
  const f = o.fetch ?? fetch, sleep = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const propagationMs = o.propagationMs ?? 15_000, pollMs = o.pollMs ?? 3_000, stageMs = o.stageMs ?? 5 * 60_000;
  const jwk = createPublicKey(o.accountKey).export({ format: "jwk" }) as { kty: string; crv: string; x: string; y: string };
  const thumb = b64u(createHash("sha256").update(JSON.stringify({ crv: jwk.crv, kty: jwk.kty, x: jwk.x, y: jwk.y })).digest()); // RFC 7638 member order
  let dir: Record<string, string> | undefined, nonce: string | undefined, kid: string | undefined;

  const problem = async (r: Response): Promise<never> => {
    let type = "unknown"; try { const j = JSON.parse((await r.text()).slice(0, 65_536)) as { type?: unknown }; if (typeof j.type === "string") type = j.type.slice(0, 120); } catch { /* not json */ }
    throw new AcmeError(type);
  };
  const getDir = async (): Promise<Record<string, string>> => {
    if (dir) return dir;
    const r = await f(o.directory, { redirect: "manual", signal: AbortSignal.timeout(15_000) });
    if (r.status !== 200) throw new AcmeError("directory");
    return (dir = await r.json() as Record<string, string>);
  };
  /** A signed POST (empty `payload` string means POST-as-GET). Retries on badNonce (up to 5 tries, each with the fresh nonce the error carries): CAs hand these out now and then. */
  const post = async (url: string, payload: unknown | "", useJwk = false): Promise<{ res: Response; json?: Record<string, unknown> }> => {
    for (let attempt = 0; ; attempt++) {
      if (!nonce) {
        const nr = await f((await getDir())["newNonce"]!, { method: "HEAD", redirect: "manual", signal: AbortSignal.timeout(15_000) });
        nonce = nr.headers.get("replay-nonce") ?? undefined; if (!nonce) throw new AcmeError("no_nonce");
      }
      const prot = b64u(JSON.stringify({ alg: "ES256", nonce, url, ...(useJwk ? { jwk } : { kid }) }));
      const body = payload === "" ? "" : b64u(JSON.stringify(payload));
      const sig = b64u(sign("sha256", Buffer.from(`${prot}.${body}`), { key: o.accountKey, dsaEncoding: "ieee-p1363" }));
      const res = await f(url, { method: "POST", redirect: "manual", signal: AbortSignal.timeout(30_000), headers: { "content-type": "application/jose+json" }, body: JSON.stringify({ protected: prot, payload: body, signature: sig }) });
      nonce = res.headers.get("replay-nonce") ?? undefined;
      if (res.status >= 400) {
        if (attempt < 4 && res.status === 400) { const t = await res.clone().json().then((j: { type?: string }) => j.type).catch(() => undefined); if (t === "urn:ietf:params:acme:error:badNonce") { nonce = res.headers.get("replay-nonce") ?? undefined; continue; } }
        return problem(res);
      }
      const ct = res.headers.get("content-type") ?? "";
      return { res, ...(ct.includes("json") ? { json: await res.json() as Record<string, unknown> } : {}) };
    }
  };
  const account = async (): Promise<void> => {
    if (kid) return;
    const r = await post((await getDir())["newAccount"]!, { termsOfServiceAgreed: true, ...(o.contact ? { contact: [o.contact] } : {}) }, true);
    kid = r.res.headers.get("location") ?? undefined; if (!kid) throw new AcmeError("no_account");
  };
  const until = async (url: string, done: (j: Record<string, unknown>) => boolean): Promise<Record<string, unknown>> => {
    const end = Date.now() + stageMs;
    for (;;) {
      const j = (await post(url, "")).json ?? {};
      if (j["status"] === "invalid") throw new AcmeError(typeof (j["error"] as { type?: unknown } | undefined)?.type === "string" ? String((j["error"] as { type: string }).type).slice(0, 120) : "invalid");
      if (done(j)) return j;
      if (Date.now() > end) throw new AcmeError("timeout");
      await sleep(pollMs);
    }
  };

  return {
    async order(name, csrPem, publish) {
      await account();
      const d = await getDir();
      const ord = await post(d["newOrder"]!, { identifiers: [{ type: "dns", value: name }] });
      const orderUrl = ord.res.headers.get("location"); const authzs = ord.json?.["authorizations"], finalize = ord.json?.["finalize"];
      if (!orderUrl || !Array.isArray(authzs) || authzs.length !== 1 || typeof finalize !== "string") throw new AcmeError("bad_order");
      const az = (await post(String(authzs[0]), "")).json as { status?: string; challenges?: Array<{ type: string; url: string; token: string }> } | undefined;
      if (az?.status !== "valid") {
        const ch = az?.challenges?.find((c) => c.type === "dns-01");
        if (!ch) throw new AcmeError("no_dns01");
        const value = b64u(createHash("sha256").update(`${ch.token}.${thumb}`).digest());
        await publish(`_acme-challenge.${name}`, value);
        await sleep(propagationMs);
        await post(ch.url, {});
        await until(String(authzs[0]), (j) => j["status"] === "valid");
      }
      await post(finalize, { csr: b64u(pemBody(csrPem)) });
      const done = await until(orderUrl, (j) => j["status"] === "valid" && typeof j["certificate"] === "string");
      const cert = await post(String(done["certificate"]), "");
      const chain = (await cert.res.text()).slice(0, 65_536);
      if (!/-----BEGIN CERTIFICATE-----/.test(chain)) throw new AcmeError("no_certificate");
      return chain;
    },
    async revoke(chainPem, reason) {
      await account();
      const leaf = new X509Certificate(chainPem.slice(chainPem.indexOf("-----BEGIN CERTIFICATE-----"))).raw;
      await post((await getDir())["revokeCert"]!, { certificate: b64u(leaf), reason: reason === "cessationOfOperation" ? 5 : 0 });
    },
  };
}
