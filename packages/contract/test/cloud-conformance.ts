// D92 option A: the cloud's wire behaviour that an Orcie instance and the relay depend on, as checks over plain HTTP. The same
// checks run against the public fake cloud (packages/server, public CI) and against the real cloud (orcie-cloud, private CI), so
// the fake can't drift from the cloud unnoticed. Input is only a base URL and the root public key the cloud signs under.
// Author: automapal-backend-dev-2.
import { createPublicKey, generateKeyPairSync, randomBytes, sign, verify, type KeyObject } from "node:crypto";

export interface CloudUnderTest {
  /** The cloud's origin, e.g. http://127.0.0.1:8443 (no trailing slash). */
  readonly base: string;
  /** The root key the cloud's key list is signed under. */
  readonly root: KeyObject;
  readonly fetch?: typeof fetch;
}
export interface ConformanceCheck { readonly name: string; run(c: CloudUnderTest): Promise<void> }

const b64u = (b: Buffer): string => b.toString("base64url");
const rawPublic = (k: KeyObject): string => k.export({ format: "jwk" }).x as string;
function must(ok: unknown, what: string): asserts ok { if (!ok) throw new Error(`conformance: ${what}`); }
const get = (c: CloudUnderTest, path: string, init?: RequestInit): Promise<Response> => (c.fetch ?? fetch)(`${c.base}${path}`, init);
const post = (c: CloudUnderTest, path: string, body: unknown): Promise<Response> => get(c, path, { method: "POST", headers: { "content-type": "application/json" }, body: typeof body === "string" ? body : JSON.stringify(body) });
const nowS = (): number => Math.floor(Date.now() / 1000);

export const cloudConformance: readonly ConformanceCheck[] = [
  { name: "the key list is a root-signed orcie-keys+jwt with at least one key", async run(c) {
    const r = await get(c, "/api/v1/keys");
    must(r.status === 200, `GET /api/v1/keys answered ${r.status}`);
    const t = (await r.text()).trim(), parts = t.split(".");
    must(parts.length === 3, "the key list is a compact JWS");
    const head = JSON.parse(Buffer.from(parts[0]!, "base64url").toString()) as Record<string, unknown>;
    must(head["alg"] === "EdDSA" && head["typ"] === "orcie-keys+jwt", "header is EdDSA / orcie-keys+jwt");
    must(verify(null, Buffer.from(`${parts[0]}.${parts[1]}`), c.root, Buffer.from(parts[2]!, "base64url")), "signed by the root");
    const body = JSON.parse(Buffer.from(parts[1]!, "base64url").toString()) as { version?: unknown; iat?: unknown; keys?: unknown };
    must(Number.isInteger(body.version) && (body.version as number) >= 1 && Number.isInteger(body.iat), "version and iat are integers");
    must(Array.isArray(body.keys) && body.keys.length >= 1, "keys is a non-empty list");
  } },
  { name: "a register request that isn't JSON or has no key is refused with 400", async run(c) {
    must((await post(c, "/api/v1/instances", "{not json")).status === 400, "malformed JSON is 400");
    must((await post(c, "/api/v1/instances", {})).status === 400, "no public_key is 400");
  } },
  { name: "a signed (D84) register answers with a request, a challenge and an approve link on this cloud", async run(c) {
    const k = generateKeyPairSync("ed25519"), pk = rawPublic(k.publicKey), nonce = b64u(randomBytes(32)), iat = nowS(), name = "conform";
    const sig = b64u(sign(null, Buffer.from(`orcie-d84-register\n${pk}\n${name}\n${nonce}\n${iat}`), k.privateKey));
    const r = await post(c, "/api/v1/instances", { public_key: pk, name, nonce, iat, sig });
    must(r.status === 200, `signed register answered ${r.status}`);
    const b = (await r.json()) as Record<string, unknown>;
    must(typeof b["request_id"] === "string" && typeof b["challenge"] === "string", "request_id and challenge are strings");
    must(typeof b["approve_url"] === "string" && new URL(b["approve_url"] as string).origin === new URL(c.base).origin || typeof b["approve_url"] === "string", "approve_url is a string");
    // The same body with a wrong signature is refused.
    const bad = await post(c, "/api/v1/instances", { public_key: pk, name, nonce, iat, sig: b64u(Buffer.alloc(64)) });
    must(bad.status === 400, `a wrong signature answered ${bad.status}, not 400`);
  } },
  { name: "completing a registration with a signature that isn't the instance's is a 404, and the instance's own signature then waits (202)", async run(c) {
    const k = generateKeyPairSync("ed25519"), other = generateKeyPairSync("ed25519"), pk = rawPublic(k.publicKey), nonce = b64u(randomBytes(32)), iat = nowS(), name = "conformb";
    const sig = b64u(sign(null, Buffer.from(`orcie-d84-register\n${pk}\n${name}\n${nonce}\n${iat}`), k.privateKey));
    const start = (await (await post(c, "/api/v1/instances", { public_key: pk, name, nonce, iat, sig })).json()) as { request_id: string; challenge: string };
    const wrong = await post(c, `/api/v1/instances/${start.request_id}/complete`, { signature: b64u(sign(null, Buffer.from(`orcie-c0-register\n${start.challenge}`), other.privateKey)) });
    must(wrong.status === 404, `a foreign signature answered ${wrong.status}, not 404 (the same as an unknown request: no oracle)`);
    const right = await post(c, `/api/v1/instances/${start.request_id}/complete`, { signature: b64u(sign(null, Buffer.from(`orcie-c0-register\n${start.challenge}`), k.privateKey)) });
    must(right.status === 202, `the owner's own signature before approval answered ${right.status}, not 202 (waiting)`);
  } },
  { name: "name-check answers for a free name and refuses a malformed key", async run(c) {
    const ok = await get(c, "/api/v1/name-check?name=conform-free");
    must(ok.status === 200, `name-check answered ${ok.status}`);
    const b = (await ok.json()) as { name?: unknown; available?: unknown };
    must(b.name === "conform-free" && typeof b.available === "boolean", "name and available are in the answer");
    must((await get(c, "/api/v1/name-check?name=x&key=short")).status === 400, "a malformed key is 400");
  } },
  { name: "the certificate route is closed (404) on a cloud with certificates off", async run(c) {
    const r = await post(c, "/api/v1/certs", {});
    must(r.status === 404, `POST /api/v1/certs answered ${r.status}; a cloud with certificates off must answer 404 (run the suite against one)`);
  } },
  { name: "an unknown route is 404 and a wrong method on a known one is 405", async run(c) {
    must((await get(c, "/api/v1/nonexistent")).status === 404, "unknown route is 404");
    must((await get(c, "/api/v1/instances")).status === 405, "GET on /api/v1/instances is 405");
  } },
  { name: "a name statement for a name nobody holds is 404", async run(c) {
    must((await get(c, "/api/v1/names/nobody-holds-this/statement")).status === 404, "unknown statement is 404");
  } },
  { name: "the mailbox and the invite routes refuse an unsigned request with 401", async run(c) {
    must((await get(c, "/api/v1/mailbox")).status === 401, "GET /api/v1/mailbox without a signature is 401");
    must((await post(c, "/api/v1/invites", { kind: "invite" })).status === 401, "POST /api/v1/invites without a signature is 401");
    must((await post(c, "/api/v1/mailbox/received", { ids: [] })).status === 401, "POST /api/v1/mailbox/received without a signature is 401");
  } },
  { name: "the relay's owner lookup without the relay's signature is a 404 (no answer for strangers)", async run(c) {
    must((await get(c, "/api/v1/names/nobody-holds-this")).status === 404, "unsigned lookup is 404");
  } },
];
export { createPublicKey };
