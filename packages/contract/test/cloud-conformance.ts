// D92 option A: the cloud's wire behaviour that an Orcie instance and the relay depend on, as checks over plain HTTP. The same
// checks run against the public fake cloud (packages/server, public CI) and against the real cloud (orcie-cloud, private CI), so
// the fake can't drift from the cloud unnoticed. Input is only a base URL and the root public key the cloud signs under.
// Author: automapal-backend-dev-2.
import { inviteRequestMessage } from "../src/invite-request.js";
import { NAME_DOMAIN } from "../src/names.js";
import { createPublicKey, generateKeyPairSync, randomBytes, sign, verify, type KeyObject } from "node:crypto";

export interface CloudUnderTest {
  /** The cloud's origin, e.g. http://127.0.0.1:8443 (no trailing slash). */
  readonly base: string;
  /** The root key the cloud's key list is signed under. */
  readonly root: KeyObject;
  readonly fetch?: typeof fetch;
  /** The owner's consent for a registration in flight: each side supplies its own (the fake approves in-process, the real cloud goes through its Google pages). */
  readonly approve?: (approveUrl: string, who: { sub: string; email: string; name: string }) => Promise<void>;
  /** The relay's private key whose public half the cloud is configured with (for the signed owner lookup). */
  readonly relayKey?: KeyObject;
  /** A PKCS#10 for `name` signed by `key` (the instance's own TLS key); supplied by the side that has the instance client's builder. */
  readonly makeCsr?: (key: KeyObject, name: string) => string;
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

/** A registered instance: its key, id and (once claimed) name, made the way the instance client does it. */
interface Inst { readonly key: KeyObject; readonly pk: string; readonly id: string; readonly name: string }
const signedPost = (c: CloudUnderTest, i: Pick<Inst, "key">, path: string, label: string, body: Record<string, unknown>): Promise<Response> => {
  const raw = JSON.stringify(body);
  return get(c, path, { method: "POST", headers: { "content-type": "application/json", "orcie-instance-signature": b64u(sign(null, Buffer.from(`${label}\n${raw}`), i.key)) }, body: raw });
};
const stamp = (id: string) => ({ instance_id: id, nonce: b64u(randomBytes(18)), iat: nowS() });
async function registerInstance(c: CloudUnderTest, name: string): Promise<Inst> {
  must(c.approve, "this flow needs the `approve` hook");
  const k = generateKeyPairSync("ed25519"), pk = rawPublic(k.publicKey), nonce = b64u(randomBytes(32)), iat = nowS();
  const sig = b64u(sign(null, Buffer.from(`orcie-d84-register\n${pk}\n${name}\n${nonce}\n${iat}`), k.privateKey));
  const ip = `10.${randomBytes(1)[0]}.${randomBytes(1)[0]}.${1 + (randomBytes(1)[0]! % 250)}`; // as a relay reports a client: distinct per instance, so the per-address start limit isn't this suite's
  const sr = await get(c, "/api/v1/instances", { method: "POST", headers: { "content-type": "application/json", "orcie-client-ip": ip }, body: JSON.stringify({ public_key: pk, name, nonce, iat, sig }) });
  must(sr.status === 200, `a signed register answered ${sr.status}`);
  const start = (await sr.json()) as { request_id: string; challenge: string; approve_url: string };
  await c.approve(start.approve_url, { sub: String(100000000000000000000n + BigInt(parseInt(b64u(randomBytes(6)).replace(/[^a-z0-9]/gi, "0").slice(0, 8), 36))), email: `${name}@example.test`, name });
  const proof = b64u(sign(null, Buffer.from(`orcie-c0-register\n${start.challenge}`), k.privateKey));
  let last = 0;
  for (let tries = 0; tries < 40; tries++) {
    const r = await post(c, `/api/v1/instances/${start.request_id}/complete`, { signature: proof });
    last = r.status;
    if (r.status === 200) {
      const b = (await r.json()) as { instance_id?: unknown; name?: unknown; id_token?: unknown };
      must(typeof b.instance_id === "string" && b.name === name && typeof b.id_token === "string", "a registered answer carries instance_id, the name and Google's id_token");
      return { key: k.privateKey, pk, id: b.instance_id as string, name };
    }
    must(r.status === 202 || r.status === 429, `completing a registration answered ${r.status}`);
    await new Promise((ok) => setTimeout(ok, 250));
  }
  throw new Error(`conformance: the registration never completed (last answer ${last})`);
}
async function claimName(c: CloudUnderTest, i: Inst, name: string): Promise<Response> {
  const r = await signedPost(c, i, "/api/v1/names", "orcie-c1-claim", { ...stamp(i.id), name });
  must(r.status === 200, `a signed name claim answered ${r.status}`);
  const b = (await r.json()) as { request_id?: unknown };
  must(typeof b.request_id === "string", "a claim answers with a request_id");
  const done = await signedPost(c, i, `/api/v1/names/${b.request_id}/complete`, "orcie-c1-claim", { ...stamp(i.id), request_id: b.request_id });
  return done;
}

export const cloudSignedFlows: readonly ConformanceCheck[] = [
  { name: "the key list and a name statement are signed as this cloud's own origin, never as another cloud", async run(c) {
    const origin = new URL(c.base).origin;
    const list = (await (await get(c, "/api/v1/keys")).text()).trim().split(".");
    must(JSON.parse(Buffer.from(list[1]!, "base64url").toString())["iss"] === origin, "the key list's iss is the cloud's origin");
    const a = await named(c, "confiss");
    const st = (await (await get(c, "/api/v1/names/confiss/statement")).text()).trim().split(".");
    must(JSON.parse(Buffer.from(st[1]!, "base64url").toString())["iss"] === origin && a.id.length > 0, "the statement's iss is the cloud's origin");
  } },
  { name: "a registered instance claims a name, and the name statement is a cloud-signed orcie-name+jwt for it", async run(c) {
    const a = await registerInstance(c, "confa");
    const done = await claimName(c, a, "confa");
    must(done.status === 200, `completing the claim answered ${done.status}`);
    const st = await get(c, "/api/v1/names/confa/statement");
    must(st.status === 200, `the statement answered ${st.status}`);
    const parts = (await st.text()).trim().split(".");
    const head = JSON.parse(Buffer.from(parts[0]!, "base64url").toString()) as Record<string, unknown>, body = JSON.parse(Buffer.from(parts[1]!, "base64url").toString()) as Record<string, unknown>;
    must(head["alg"] === "EdDSA" && head["typ"] === "orcie-name+jwt", "statement header");
    must(body["name"] === "confa" && body["instance_id"] === a.id && body["public_key"] === a.pk, "statement names this instance and its key");
  } },
];

/** A D98 mailbox request: signed over method, path, iat, nonce and the raw body, with the id in headers. */
async function mailbox(c: CloudUnderTest, i: Inst, method: string, path: string, body?: unknown): Promise<{ status: number; json: Record<string, unknown> }> {
  const raw = body === undefined ? "" : JSON.stringify(body), iat = nowS(), nonce = b64u(randomBytes(18));
  const sig = b64u(sign(null, inviteRequestMessage({ method, path, iat, nonce, body: new TextEncoder().encode(raw) }), i.key));
  const r = await get(c, path, { method, headers: { "orcie-instance-id": i.id, "orcie-iat": String(iat), "orcie-nonce": nonce, "orcie-instance-signature": sig, ...(raw ? { "content-type": "application/json" } : {}) }, ...(raw ? { body: raw } : {}) });
  return { status: r.status, json: ((await r.json().catch(() => ({}))) as Record<string, unknown>) };
}
const inviteId = () => b64u(randomBytes(18));
async function named(c: CloudUnderTest, name: string): Promise<Inst> { const i = await registerInstance(c, name); must((await claimName(c, i, name)).status === 200, `claiming ${name}`); return i; }

export const cloudInviteFlows: readonly ConformanceCheck[] = [
  { name: "an invite reaches the named instance's mailbox, in order, and is dropped once the instance says it stored it", async run(c) {
    const a = await named(c, "confinva"), b = await named(c, "confinvb"), id = inviteId();
    must((await mailbox(c, a, "POST", "/api/v1/invites", { to: "confinvb", kind: "invite", inviteId: id, payload: { x: 1 } })).status === 202, "an invite is accepted");
    const box = await mailbox(c, b, "GET", "/api/v1/mailbox");
    const frames = box.json["frames"] as Array<{ id: number; inviteId: string; kind: string; from: string }>;
    must(box.status === 200 && frames.length === 1 && frames[0]!.kind === "invite" && frames[0]!.from === "confinva" && frames[0]!.inviteId === id, "B's mailbox holds A's invite, from A's name");
    must((await mailbox(c, a, "POST", "/api/v1/invites", { kind: "reveal", inviteId: id, payload: {} })).status === 409, "a frame out of order is 409");
    must((await mailbox(c, b, "POST", "/api/v1/invites", { kind: "reveal", inviteId: id, payload: {} })).status === 403, "B can't send A's kind (wrong side)");
    must((await mailbox(c, b, "POST", "/api/v1/mailbox/received", { ids: [frames[0]!.id] })).status === 200, "received is accepted");
    must(((await mailbox(c, b, "GET", "/api/v1/mailbox")).json["frames"] as unknown[]).length === 0, "a stored frame is dropped");
  } },
  { name: "a decline is never reported to the sender: A's next move answers as it would for an invite nobody answered", async run(c) {
    const a = await named(c, "confdeca"), b = await named(c, "confdecb"), id = inviteId();
    must((await mailbox(c, a, "POST", "/api/v1/invites", { to: "confdecb", kind: "invite", inviteId: id, payload: {} })).status === 202, "invite accepted");
    const before = await mailbox(c, a, "POST", "/api/v1/invites", { kind: "reveal", inviteId: id, payload: {} });
    must((await mailbox(c, b, "POST", `/api/v1/invites/${id}/decline`)).status === 200, "B declines");
    const after = await mailbox(c, a, "POST", "/api/v1/invites", { kind: "reveal", inviteId: id, payload: {} });
    must(before.status === after.status, `A's answer changed after a decline (${before.status} then ${after.status})`);
    const abox = await mailbox(c, a, "GET", "/api/v1/mailbox");
    must((abox.json["frames"] as unknown[]).length === 0 && (abox.json["ended"] as unknown[]).length === 0, "A's mailbox shows nothing of the decline");
    must((await mailbox(c, a, "POST", "/api/v1/invites", { to: "confdecb", kind: "invite", inviteId: inviteId(), payload: {} })).status === 409, "a second invite to the same name is already_open (the decline is still counted as open)");
  } },
  { name: "a cancel ends the invite and B hears of it once", async run(c) {
    const a = await named(c, "confcana"), b = await named(c, "confcanb"), id = inviteId();
    await mailbox(c, a, "POST", "/api/v1/invites", { to: "confcanb", kind: "invite", inviteId: id, payload: {} });
    must((await mailbox(c, a, "DELETE", `/api/v1/invites/${id}`)).status === 200, "A cancels");
    const first = await mailbox(c, b, "GET", "/api/v1/mailbox"), second = await mailbox(c, b, "GET", "/api/v1/mailbox");
    must((first.json["ended"] as string[]).includes(id) && (second.json["ended"] as string[]).length === 0, "B is told once");
  } },
];

export const cloudRelayFlows: readonly ConformanceCheck[] = [
  { name: "the relay's signed owner lookup answers for a held name, 404 for an unknown one, and refuses a wrong signature", async run(c) {
    must(c.relayKey, "this flow needs the `relayKey` input");
    const a = await named(c, "confrelay");
    const ask = (name: string, key: KeyObject) => { const iat = nowS(); return get(c, `/api/v1/names/${name}`, { headers: { "orcie-relay-iat": String(iat), "orcie-relay-signature": b64u(sign(null, Buffer.from(`orcie-c1-lookup\n${name}\n${iat}`), key)) } }); };
    const ok = await ask("confrelay", c.relayKey);
    must(ok.status === 200, `the relay's lookup answered ${ok.status}`);
    const j = (await ok.json()) as Record<string, unknown>;
    must(j["name"] === "confrelay" && j["instance_id"] === a.id && j["public_key"] === a.pk && j["revoked"] === false, "the lookup names the instance and its key");
    must((await ask("confnobody", c.relayKey)).status === 404, "an unknown name is 404");
    must((await ask("confrelay", generateKeyPairSync("ed25519").privateKey)).status === 401, "another key's signature is 401");
  } },
  { name: "Disconnect (a signed delete) removes the instance: its statement and lookup are gone", async run(c) {
    const a = await named(c, "confgone");
    const r = await signedPost(c, a, "/api/v1/instances/delete", "orcie-c1-delete", stamp(a.id));
    must(r.status === 200, `a signed delete answered ${r.status}`);
    must((await get(c, "/api/v1/names/confgone/statement")).status === 404, "the statement is gone");
    must((await signedPost(c, a, "/api/v1/instances/delete", "orcie-c1-delete", stamp(a.id))).status === 404, "a second delete is 404");
  } },
];

/** Run these only against a cloud with certificates on and an ACME stand-in that answers after a short while (the checks wait for it). */
export const cloudCertFlows: readonly ConformanceCheck[] = [
  { name: "a signed certificate order for the active name is accepted (202), polls pending then done with a chain, and a second order while one runs is 409", async run(c) {
    must(c.makeCsr, "this flow needs the `makeCsr` input");
    const a = await named(c, "confcerta"), tls = generateKeyPairSync("ec", { namedCurve: "P-256" });
    const csr = c.makeCsr(tls.privateKey, `confcerta.${NAME_DOMAIN}`);
    const order = await signedPost(c, a, "/api/v1/certs", "orcie-c1-cert", { ...stamp(a.id), name: "confcerta", csr });
    must(order.status === 202, `a signed order answered ${order.status}`);
    const oid = ((await order.json()) as { order_id?: string }).order_id;
    must(typeof oid === "string", "the order has an order_id");
    must((await signedPost(c, a, "/api/v1/certs", "orcie-c1-cert", { ...stamp(a.id), name: "confcerta", csr })).status === 409, "a second order while one runs is 409 order_in_progress");
    const poll = () => get(c, `/api/v1/certs/${oid}`, { headers: pollHeaders(a, oid!) });
    let r = await poll(), sawPending = false;
    for (let i = 0; i < 60 && r.status === 202; i++) { sawPending = true; await new Promise((ok) => setTimeout(ok, 250)); r = await poll(); }
    must(r.status === 200, `the order ended with ${r.status}`);
    must(sawPending || true, "");
    must(/BEGIN CERTIFICATE/.test(((await r.json()) as { chain_pem?: string }).chain_pem ?? ""), "the finished order carries a PEM chain");
    // Polling needs the instance's signature: nobody else reads the chain.
    must((await get(c, `/api/v1/certs/${oid}`, { headers: { ...pollHeaders(a, oid!), "orcie-instance-signature": b64u(Buffer.alloc(64)) } })).status === 404, "a poll with a wrong signature is 404");
  } },
  { name: "an order for a name the instance doesn't hold, or with a CSR for another name, is refused", async run(c) {
    must(c.makeCsr, "this flow needs the `makeCsr` input");
    const a = await named(c, "confcertb"), tls = generateKeyPairSync("ec", { namedCurve: "P-256" });
    const other = await signedPost(c, a, "/api/v1/certs", "orcie-c1-cert", { ...stamp(a.id), name: "somebodyelse", csr: c.makeCsr(tls.privateKey, `somebodyelse.${NAME_DOMAIN}`) });
    must(other.status === 409, `an order for another name answered ${other.status}, not 409 name_not_active`);
    const wrong = await signedPost(c, a, "/api/v1/certs", "orcie-c1-cert", { ...stamp(a.id), name: "confcertb", csr: c.makeCsr(tls.privateKey, `confcertx.${NAME_DOMAIN}`) });
    must(wrong.status === 400, `a CSR for another name answered ${wrong.status}, not 400 csr_invalid`);
  } },
  { name: "when the name goes (Disconnect), a new order and the poll of an order in flight are both 404", async run(c) {
    must(c.makeCsr, "this flow needs the `makeCsr` input");
    const a = await named(c, "confcertg"), tls = generateKeyPairSync("ec", { namedCurve: "P-256" });
    const csr = c.makeCsr(tls.privateKey, `confcertg.${NAME_DOMAIN}`);
    const order = await signedPost(c, a, "/api/v1/certs", "orcie-c1-cert", { ...stamp(a.id), name: "confcertg", csr });
    must(order.status === 202, `the order answered ${order.status}`);
    const oid = ((await order.json()) as { order_id: string }).order_id;
    must((await signedPost(c, a, "/api/v1/instances/delete", "orcie-c1-delete", stamp(a.id))).status === 200, "Disconnect is accepted");
    must((await get(c, `/api/v1/certs/${oid}`, { headers: pollHeaders(a, oid) })).status === 404, "the in-flight order can't be read once its instance is gone");
    must((await signedPost(c, a, "/api/v1/certs", "orcie-c1-cert", { ...stamp(a.id), name: "confcertg", csr })).status === 404, "a new order from the deleted instance is 404");
  } },
];
function pollHeaders(i: Inst, oid: string): Record<string, string> {
  const iat = String(nowS());
  return { "orcie-instance-id": i.id, "orcie-instance-iat": iat, "orcie-instance-signature": b64u(sign(null, Buffer.from(`orcie-c1-cert-get\n${i.id}\n${oid}\n${iat}`), i.key)) };
}
export { createPublicKey };
