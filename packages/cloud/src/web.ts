// C0's browser side on orcie.automapal.com (docs/design/cloud-connect.md, "C0 endpoints"):
//   GET  /signin?instance=&purpose=signin|link&state=&nonce=&redirect_uri=   start a sign-in for a registered instance
//   GET  /approve?request=<id>[&purpose=name]                                 the owner approves a registration or a name
//   GET  /auth/google/callback?code=&state=                                    Google sends the browser back here
//   POST /approve                                                              the owner's answer (form, with its CSRF token)
//   POST /signin/confirm                                                       the person's answer to the public-name page (form, CSRF)
//   POST /api/v1/signin/exchange                                               the instance trades the one-time code, signed
//
// Every flow is bound to the browser that started it by a `__Host-` cookie (Secure, HttpOnly, SameSite=Lax) holding a random
// flow id; Google's `state` is another random value checked against that flow, so a callback can't be replayed into someone
// else's browser (login CSRF). PKCE S256 and a per-flow Google nonce on every Google step. Flows last 10 minutes and are used
// once. Codes are 32 random bytes, single-use, valid 60 s, bound to the instance, purpose and nonce; only their hash is kept.
//
// A sign-in that returns to a public name gets a confirmation page after Google and before any code exists, every time (Google
// skips its own consent screen on a repeat sign-in, so this page is the only thing the person sees): it names the address and
// the account it will see, Cancel comes first, and only a same-origin form post with the flow's CSRF token issues the code.
// The code always goes to the redirect address stored with the flow, never to anything from the form. Loopback goes straight on.
import { createHash, createHmac, randomBytes, sign, timingSafeEqual, verify } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { ed25519FromRaw, type Registry } from "./registry.js";
import type { Names } from "./names.js";
import type { KeyStore } from "./keystore.js";
import { CLOUD_ISSUER } from "./keystore.js";
import { pkceChallenge, type GoogleClient, type GoogleIdentity } from "./google.js";

export const SIGN_EXCHANGE = "orcie-c0-exchange\n";
export const FLOW_COOKIE = "__Host-orcie-flow";
export const FLOW_TTL_MS = 10 * 60_000;
export const CODE_TTL_MS = 60_000;
export const ASSERTION_TTL_S = 120;
const DRIFT_S = 30;
const MAX_FLOWS = 10_000;
/** Flows one client address may hold at once: a flood from some addresses can't push out everyone else's (orcie-backend-dev). */
const MAX_FLOWS_PER_ADDR = 20;
const MAX_CODES = 10_000;
const TOKEN = /^[A-Za-z0-9_-]{16,128}$/;
const INSTANCE = /^[A-Za-z0-9_-]{1,64}$/;
const REG_REQUEST = /^[A-Za-z0-9_-]{22}$/;

type Purpose = "signin" | "link";
type Flow =
  | { kind: "signin"; instanceId: string; purpose: Purpose; state: string; nonce: string; redirectUri: string }
  | { kind: "approve"; what: "register" | "name"; request: string };
type Held = Flow & { addr: string; created: number; googleState: string; googleNonce: string; verifier: string; who?: GoogleIdentity; csrf?: string };
interface Code { instanceId: string; purpose: Purpose; nonce: string; who: { sub: string; email: string; name: string }; exp: number }

export interface WebOptions {
  readonly google: GoogleClient;
  readonly registry: Registry;
  readonly store: KeyStore;
  readonly names?: Names;
  /** The cloud's origin, e.g. https://orcie.automapal.com: Google's redirect address and the only Origin a form post may carry. */
  readonly origin: string;
  /** The domain instance names live under, e.g. user.orcie.automapal.com. */
  readonly nameDomain: string;
  /** The cloud-only secret the per-instance `sub` is keyed with. */
  readonly subSecret: Buffer;
  readonly nowMs: () => number;
}

export interface WebHelpers {
  send(res: ServerResponse, status: number, body: string, type?: string, extra?: Record<string, string>): void;
  json(res: ServerResponse, status: number, v: unknown, extra?: Record<string, string>): void;
  readBody(req: IncomingMessage, max?: number): Promise<Buffer | undefined>;
  /** The client address the rate limits use (server.ts clientAddress). */
  address(req: IncomingMessage): string;
}

const esc = (s: string): string => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
const hashCode = (c: string): string => createHash("sha256").update(c).digest("base64url");
const same = (a: string, b: string): boolean => { const x = Buffer.from(a), y = Buffer.from(b); return x.length === y.length && timingSafeEqual(x, y); };
const rand = (n: number): string => randomBytes(n).toString("base64url");

/** The per-instance subject: an HMAC of Google's `sub` and the instance id, so two instances can't match up the same person. */
export const instanceSub = (secret: Buffer, googleSub: string, instanceId: string): string =>
  createHmac("sha256", secret).update(`orcie-c0-sub\n${googleSub}\n${instanceId}`).digest("base64url");

/** The cloud account a Google identity is: the owner recorded on instances it approves. */
export const ownerOf = (who: GoogleIdentity): string => `google:${who.sub}`;

const cookieOf = (req: IncomingMessage, name: string): string | undefined => {
  const raw = req.headers.cookie;
  if (typeof raw !== "string") return undefined;
  for (const part of raw.split(";")) {
    const i = part.indexOf("=");
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return undefined;
};

export function createWeb(o: WebOptions, h: WebHelpers) {
  const flows = new Map<string, Held>();
  const codes = new Map<string, Code>();
  const googleRedirect = `${o.origin}/auth/google/callback`;

  const sweep = (): void => {
    const now = o.nowMs();
    for (const [k, v] of flows) if (now - v.created > FLOW_TTL_MS) flows.delete(k);
    for (const [k, v] of codes) if (v.exp < now) codes.delete(k);
    while (flows.size >= MAX_FLOWS) flows.delete(flows.keys().next().value as string);
    while (codes.size >= MAX_CODES) codes.delete(codes.keys().next().value as string);
  };
  const setCookie = (id: string, maxAge: number): string => `${FLOW_COOKIE}=${id}; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=${maxAge}`;
  // The pages send Referrer-Policy same-origin, not the API's no-referrer: under no-referrer a browser's form post carries
  // `Origin: null`, which the posts' Origin check refuses (seen in Chromium). Redirects away (to Google, to the instance) keep
  // no-referrer on the redirect itself, so nothing of the cloud's addresses goes to another site.
  const PAGE_CSP = "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'";
  /**
   * The public-name confirmation page's CSP: PAGE_CSP, except that form-action also allows the one origin its post redirects to.
   * Browsers apply form-action to the redirect after a form post too, so with 'self' alone the 302 to the instance is blocked
   * (QA on db6d365). The origin comes from the redirect address stored with the flow, never from the request.
   */
  const confirmCsp = (redirectOrigin: string): string => PAGE_CSP.replace("form-action 'self'", `form-action 'self' ${redirectOrigin}`);
  const page = (res: ServerResponse, status: number, title: string, body: string, extra: Record<string, string> = {}): void =>
    h.send(res, status, `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title>`
      + `<style>body{font:16px/1.5 system-ui,sans-serif;max-width:32rem;margin:3rem auto;padding:0 1rem;color:#222}code{word-break:break-all}button{font:inherit;padding:.5rem 1rem;margin-right:.5rem}</style></head>`
      + `<body><h1>${esc(title)}</h1>${body}</body></html>`, "text/html; charset=utf-8", { "cache-control": "no-store", "content-security-policy": PAGE_CSP, "referrer-policy": "same-origin", ...extra });
  const refuse = (res: ServerResponse, status: number, text: string): void => page(res, status, "Orcie", `<p>${esc(text)}</p>`);

  /** Only the two kinds of address the spec allows, in their exact form: loopback on any port, or the instance's public name. */
  const redirectOk = (instanceId: string, uri: string): boolean => {
    let u: URL;
    try { u = new URL(uri); } catch { return false; }
    if (u.username || u.password || u.search || u.hash || u.pathname !== "/api/auth/cloud/callback") return false;
    if (u.protocol === "http:" && u.hostname === "127.0.0.1") return uri === `${u.origin}/api/auth/cloud/callback`;
    const name = o.names?.activeName(instanceId);
    return !!name && uri === `https://${name}.${o.nameDomain}/api/auth/cloud/callback`;
  };

  /** Starts the Google step for a flow: a new flow id in the cookie, PKCE and nonce for Google. */
  const toGoogle = (req: IncomingMessage, res: ServerResponse, f: Flow): void => {
    sweep();
    // An address over its share loses its own oldest flow, never someone else's.
    const addr = h.address(req);
    const mine = [...flows].filter(([, v]) => v.addr === addr);
    for (let i = 0; i <= mine.length - MAX_FLOWS_PER_ADDR; i++) flows.delete(mine[i]![0]);
    const id = rand(32), verifier = rand(48);
    // D84: a signed registration's Google step carries the instance's own nonce, so the ID token the instance gets back names it.
    const instanceNonce = f.kind === "approve" && f.what === "register" ? o.registry.nonceOf(f.request) : undefined;
    const held: Held = { ...f, addr, created: o.nowMs(), googleState: rand(24), googleNonce: instanceNonce ?? rand(24), verifier };
    flows.set(id, held);
    res.writeHead(302, { location: o.google.authorizeUrl({ state: held.googleState, nonce: held.googleNonce, codeChallenge: pkceChallenge(verifier), redirectUri: googleRedirect }), "content-length": 0, "cache-control": "no-store", "referrer-policy": "no-referrer", "set-cookie": setCookie(id, FLOW_TTL_MS / 1000) });
    res.end();
  };

  /** The flow this browser holds, if it is still live. */
  const held = (req: IncomingMessage): { id: string; f: Held } | undefined => {
    const id = cookieOf(req, FLOW_COOKIE);
    if (!id || !/^[A-Za-z0-9_-]{43}$/.test(id)) return undefined;
    const f = flows.get(id);
    if (!f) return undefined;
    if (o.nowMs() - f.created > FLOW_TTL_MS) { flows.delete(id); return undefined; }
    return { id, f };
  };

  const isLoopback = (uri: string): boolean => new URL(uri).hostname === "127.0.0.1";
  /** Issues the one-time code for a signed-in flow and sends the browser to the flow's stored redirect address. */
  const issueCode = (res: ServerResponse, f: Extract<Flow, { kind: "signin" }>, who: GoogleIdentity, extra: Record<string, string>): void => {
    sweep();
    const c = rand(32);
    codes.set(hashCode(c), { instanceId: f.instanceId, purpose: f.purpose, nonce: f.nonce, who: { sub: instanceSub(o.subSecret, who.sub, f.instanceId), email: who.email, name: who.name }, exp: o.nowMs() + CODE_TTL_MS });
    const to = new URL(f.redirectUri);
    to.searchParams.set("code", c);
    to.searchParams.set("state", f.state);
    res.writeHead(302, { location: to.toString(), "content-length": 0, "cache-control": "no-store", "referrer-policy": "no-referrer", ...extra });
    res.end();
  };

  /** What the owner is asked to approve, or why it can't be. */
  const describe = (f: Extract<Flow, { kind: "approve" }>, who: GoogleIdentity | undefined): { ok: true; html: string } | { ok: false; text: string } => {
    if (f.what === "register") {
      const p = o.registry.pending(f.request);
      if (!p) return { ok: false, text: "This request has expired or was already answered. Start again from your Orcie." };
      return { ok: true, html: `<p>An Orcie instance asks to be registered to your account${who ? ` (<b>${esc(who.email)}</b>)` : ""}${p.name ? ` with the address <b>https://${esc(p.name)}.${esc(o.nameDomain)}</b>` : ""}.</p><p>Its key begins with <code>${esc(p.fingerprint)}</code>; check that your Orcie shows the same.</p>${o.registry.nonceOf(f.request) ? "<p><b>Only continue if you just started Connect on your own Orcie.</b> If you didn't, press Cancel.</p>" : ""}` };
    }
    const r = o.names?.pending(f.request);
    if (!r) return { ok: false, text: "This request has expired or was already answered. Start again from your Orcie." };
    const inst = o.registry.instance(r.instanceId);
    if (!inst) return { ok: false, text: "This request has expired or was already answered. Start again from your Orcie." };
    if (who && inst.owner !== ownerOf(who)) return { ok: false, text: "This Orcie isn't registered to the account you signed in with." };
    return { ok: true, html: `<p>Your Orcie <code>${esc(r.instanceId)}</code> (key <code>${esc(inst.publicKey.slice(0, 8))}</code>) asks for the address</p><p><b>https://${esc(r.name)}.${esc(o.nameDomain)}</b></p><p>Anyone can reach its sign-in page there.</p>` };
  };

  return {
    /** Handles the C0 web routes; false for any other path. */
    async handle(req: IncomingMessage, res: ServerResponse, url: URL, m: string): Promise<boolean> {
      const path = url.pathname;
      const q = (k: string): string | undefined => { const v = url.searchParams.getAll(k); return v.length === 1 ? v[0] : undefined; };

      if (path === "/signin") {
        if (m !== "GET") { h.json(res, 405, { error: "method" }); return true; }
        const instanceId = q("instance"), purpose = q("purpose"), state = q("state"), nonce = q("nonce"), redirectUri = q("redirect_uri");
        // Anything wrong: 400 and no redirect, so /signin never sends a browser to an address the instance didn't register.
        if (!instanceId || !INSTANCE.test(instanceId) || (purpose !== "signin" && purpose !== "link") || !state || !TOKEN.test(state) || !nonce || !TOKEN.test(nonce) || !redirectUri || redirectUri.length > 512) {
          refuse(res, 400, "This sign-in link is not valid."); return true;
        }
        if (!o.registry.instance(instanceId) || !redirectOk(instanceId, redirectUri)) { refuse(res, 400, "This sign-in link is not valid."); return true; }
        toGoogle(req, res, { kind: "signin", instanceId, purpose, state, nonce, redirectUri });
        return true;
      }

      if (path === "/approve" && m === "GET") {
        // D84: the web Connect's link carries its own token (`t`), never the request id; it stands for one pending request.
        const t = q("t");
        const request = t !== undefined ? o.registry.byApproveToken(t) : q("request"), purpose = t !== undefined ? "register" : q("purpose") ?? "register";
        const what: "name" | "register" | undefined = purpose === "name" ? "name" : purpose === "register" ? "register" : undefined;
        if (!what || !request || !REG_REQUEST.test(request) || (what === "name" && !o.names)) { refuse(res, 404, "There is no such request."); return true; }
        const f = { kind: "approve" as const, what, request };
        const d = describe(f, undefined);
        if (!d.ok) { refuse(res, 404, d.text); return true; }
        toGoogle(req, res, f);
        return true;
      }

      if (path === "/auth/google/callback") {
        if (m !== "GET") { h.json(res, 405, { error: "method" }); return true; }
        const cur = held(req), state = q("state"), code = q("code");
        // The flow is used here whatever happens next: a second callback for it finds nothing.
        if (!cur || cur.f.who || !state || !same(state, cur.f.googleState)) { refuse(res, 400, "This sign-in has expired or was opened in another browser. Start again."); return true; }
        if (!code || code.length > 2048) { flows.delete(cur.id); refuse(res, 400, "Google sign-in was cancelled."); return true; }
        const who = await o.google.identify({ code, codeVerifier: cur.f.verifier, redirectUri: googleRedirect, nonce: cur.f.googleNonce, nowS: Math.floor(o.nowMs() / 1000) });
        const clear = { "set-cookie": setCookie("", 0) };
        if (!who) { flows.delete(cur.id); refuse(res, 400, "Google sign-in did not succeed. Start again."); return true; }
        const f = cur.f;
        if (f.kind === "signin") {
          if (!o.registry.instance(f.instanceId)) { flows.delete(cur.id); refuse(res, 400, "This Orcie is no longer registered."); return true; }
          if (isLoopback(f.redirectUri)) { flows.delete(cur.id); issueCode(res, f, who, clear); return true; }
          // A public name: no code yet. The person confirms on this page; the cookie stays for that post.
          cur.f.who = who;
          cur.f.csrf = rand(32);
          const where = new URL(f.redirectUri).origin;
          page(res, 200, "Sign in to this Orcie?",
            `<p>Sign in to <b>${esc(where)}</b> as <b>${esc(who.email)}</b>?</p><p>It will see your email and name.</p>`
            + `<form method="post" action="/signin/confirm"><input type="hidden" name="csrf" value="${cur.f.csrf}">`
            + `<button name="decision" value="cancel" autofocus>Cancel</button><button name="decision" value="continue">Sign in</button></form>`,
            { "x-frame-options": "DENY", "content-security-policy": confirmCsp(where) });
          return true;
        }
        const d = describe(f, who);
        if (!d.ok) { flows.delete(cur.id); page(res, 403, "Orcie", `<p>${esc(d.text)}</p>`, clear); return true; }
        // Signed in: the owner now answers with a form that carries this flow's CSRF token; the cookie stays for that post.
        cur.f.who = who;
        cur.f.csrf = rand(32);
        // D84: a signed registration's page puts Cancel first (and focused), so a stray Enter refuses.
        const d84 = f.what === "register" && !!o.registry.nonceOf(f.request);
        const form = `<form method="post" action="/approve"><input type="hidden" name="csrf" value="${cur.f.csrf}">`
          + (d84 ? `<button name="decision" value="deny" autofocus>Cancel</button><button name="decision" value="approve">Approve</button></form>`
            : `<button name="decision" value="approve">Approve</button><button name="decision" value="deny">Deny</button></form>`);
        page(res, 200, f.what === "name" ? "Approve this address?" : "Approve this Orcie?", d.html + form);
        return true;
      }

      if (path === "/approve" && m === "POST") {
        // A form post from this origin only (or a browser that sends no Origin); the CSRF token is checked either way.
        const origin = req.headers.origin;
        if (origin !== undefined && origin !== o.origin) { req.resume(); refuse(res, 403, "Refused."); return true; }
        const raw = await h.readBody(req, 2048);
        const cur = held(req);
        if (!raw || !cur || cur.f.kind !== "approve" || !cur.f.who || !cur.f.csrf) { refuse(res, 400, "This approval has expired. Start again from your Orcie."); return true; }
        const form = new URLSearchParams(raw.toString("utf8"));
        const csrf = form.get("csrf") ?? "", decision = form.get("decision");
        if (!same(csrf, cur.f.csrf) || (decision !== "approve" && decision !== "deny")) { refuse(res, 400, "This approval has expired. Start again from your Orcie."); return true; }
        flows.delete(cur.id);
        const clear = { "set-cookie": setCookie("", 0) };
        const f = cur.f, owner = ownerOf(cur.f.who);
        if (f.what === "register") {
          if (decision === "deny") { o.registry.deny(f.request); page(res, 200, "Denied", "<p>The Orcie was not registered.</p>", clear); return true; }
          const r = o.registry.approve(f.request, owner, cur.f.who.idToken);
          if (!r.ok) { page(res, r.code === "key_registered" ? 409 : 410, "Orcie", `<p>${r.code === "key_registered" ? "This Orcie's key is already registered to another account." : "This request has expired or was already answered."}</p>`, clear); return true; }
          page(res, 200, "Approved", "<p>Your Orcie is registered. You can close this page and go back to it.</p>", clear);
          return true;
        }
        // A name: checked again now (the owner of the instance, the request still pending).
        const d = describe(f, cur.f.who);
        if (!d.ok) { page(res, 403, "Orcie", `<p>${esc(d.text)}</p>`, clear); return true; }
        if (decision === "deny") {
          const ok = o.names!.deny(f.request);
          page(res, ok ? 200 : 410, ok ? "Denied" : "Orcie", `<p>${ok ? "The address was not given." : "This request has expired or was already answered."}</p>`, clear);
          return true;
        }
        const r = o.names!.approve(f.request, owner);
        const why: Record<string, string> = { name_taken: "Another Orcie has this address now.", name_held: "This address is held for its previous owner for 30 days.", not_owner: "This Orcie isn't registered to the account you signed in with.", revoked: "This Orcie is no longer registered." };
        if (!r.ok) { page(res, r.code === "not_owner" ? 403 : r.code === "name_taken" || r.code === "name_held" ? 409 : 410, "Orcie", `<p>${esc(why[r.code] ?? "This request has expired or was already answered.")}</p>`, clear); return true; }
        page(res, 200, "Approved", `<p>The address <b>https://${esc(r.name)}.${esc(o.nameDomain)}</b> is approved. Your Orcie picks it up in a moment.</p>`, clear);
        return true;
      }
      if (path === "/approve") { h.json(res, 405, { error: "method" }); return true; }

      if (path === "/signin/confirm") {
        if (m !== "POST") { h.json(res, 405, { error: "method" }); return true; }
        const origin = req.headers.origin;
        if (origin !== undefined && origin !== o.origin) { req.resume(); refuse(res, 403, "Refused."); return true; }
        const raw = await h.readBody(req, 2048);
        const cur = held(req);
        const expired = "This sign-in has expired. Start again from your Orcie.";
        if (!raw || !cur || cur.f.kind !== "signin" || !cur.f.who || !cur.f.csrf) { refuse(res, 400, expired); return true; }
        const form = new URLSearchParams(raw.toString("utf8"));
        const csrf = form.get("csrf") ?? "", decision = form.get("decision");
        if (!same(csrf, cur.f.csrf) || (decision !== "continue" && decision !== "cancel")) { refuse(res, 400, expired); return true; }
        flows.delete(cur.id);
        const clear = { "set-cookie": setCookie("", 0) };
        const f = cur.f;
        if (decision === "cancel") { page(res, 200, "Cancelled", "<p>You were not signed in. You can close this page.</p>", clear); return true; }
        // Checked again now: the instance still registered and the stored address still its name.
        if (!o.registry.instance(f.instanceId) || !redirectOk(f.instanceId, f.redirectUri)) { page(res, 400, "Orcie", `<p>${esc(expired)}</p>`, clear); return true; }
        issueCode(res, f, cur.f.who, clear);
        return true;
      }

      if (path === "/api/v1/signin/exchange") {
        if (m !== "POST") { h.json(res, 405, { error: "method" }); return true; }
        const raw = await h.readBody(req, 4096);
        if (!raw) { h.json(res, 413, { error: "too_large" }, { connection: "close" }); return true; }
        let b: Record<string, unknown>;
        try { const v: unknown = JSON.parse(raw.toString("utf8")); if (typeof v !== "object" || v === null || Array.isArray(v)) throw new Error(); b = v as Record<string, unknown>; } catch { h.json(res, 400, { error: "malformed" }); return true; }
        const id = b["instance_id"], code = b["code"], nonce = b["nonce"], iat = b["iat"];
        if (typeof id !== "string" || !INSTANCE.test(id) || typeof code !== "string" || code.length > 128 || typeof nonce !== "string" || !TOKEN.test(nonce) || typeof iat !== "number" || !Number.isSafeInteger(iat)) { h.json(res, 400, { error: "malformed" }); return true; }
        // The instance key over the label and the raw body; an unknown or revoked instance and a bad signature look the same.
        const inst = o.registry.instance(id);
        const pub = inst ? ed25519FromRaw(inst.publicKey) : undefined;
        const sig = req.headers["orcie-instance-signature"];
        let good = false;
        if (pub && typeof sig === "string" && /^[A-Za-z0-9_-]{86}$/.test(sig)) { try { good = verify(null, Buffer.concat([Buffer.from(SIGN_EXCHANGE), raw]), pub, Buffer.from(sig, "base64url")); } catch { good = false; } }
        if (!good) { h.json(res, 404, { error: "not_found" }); return true; }
        const nowS = Math.floor(o.nowMs() / 1000);
        if (Math.abs(iat - nowS) > DRIFT_S) { h.json(res, 400, { error: "stale" }); return true; }
        // Single use: a code presented once is gone, whoever presented it and whatever the answer.
        const k = hashCode(code);
        const c = codes.get(k);
        codes.delete(k);
        if (!c || c.exp < o.nowMs() || c.instanceId !== id || !same(c.nonce, nonce)) { h.json(res, 400, { error: "invalid_code" }); return true; }
        const key = o.store.signingKey(nowS);
        if (!key) { h.json(res, 503, { error: "no_signing_key" }); return true; }
        const enc = (v: unknown): string => Buffer.from(JSON.stringify(v)).toString("base64url");
        const head = enc({ alg: "EdDSA", typ: "orcie-signin+jwt", kid: key.kid });
        const body = enc({ iss: CLOUD_ISSUER, aud: id, purpose: c.purpose, nonce: c.nonce, jti: rand(18), iat: nowS, nbf: nowS, exp: nowS + ASSERTION_TTL_S, sub: c.who.sub, email: c.who.email, email_verified: true, name: c.who.name });
        const assertion = `${head}.${body}.${sign(null, Buffer.from(`${head}.${body}`), key.key).toString("base64url")}`;
        h.json(res, 200, { assertion });
        return true;
      }
      return false;
    },
    /** For tests: how many flows and codes are held. */
    sizes: () => ({ flows: flows.size, codes: codes.size }),
  };
}
