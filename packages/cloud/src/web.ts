// C0's browser side on orcie.automapal.com (docs/design/cloud-connect.md, "C0 endpoints"):
//   GET  /signin?instance=&purpose=signin|link&state=&nonce=&redirect_uri=   start a sign-in for a registered instance
//   GET  /approve?request=<id>[&purpose=name]                                 the owner approves a registration or a name
//   GET  /auth/google/callback?code=&state=                                    Google sends the browser back here
//   POST /approve                                                              the owner's answer (form, with its CSRF token)
//   POST /signin/confirm                                                       the person's answer to the public-name page (form, CSRF)
//   POST /api/v1/signin/exchange                                               the instance trades the one-time code, signed
//   GET  /link, POST /link {code}                                              D84 headless: the owner types the terminal's code
//   GET  /signin/google, GET /signin/email, POST /auth/email {action,email,password,csrf}, GET|POST /auth/email/action, GET /signin/confirm
//        D137: with email sign-in configured, /signin offers Google or email; the email form talks to Google only (the password
//        never reaches this server) and hands back the ID token, checked by idp.ts.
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
import { GOOGLE_G, pageHtml } from "./pageLook.js";
import { ACCOUNT_CSP, accountHtml } from "./account-page.js";
import type { IncomingMessage, ServerResponse } from "node:http";
import { ed25519FromRaw, type Registry } from "./registry.js";
import type { Names } from "./names.js";
import type { KeyStore } from "./keystore.js";
import { pkceChallenge, type GoogleClient, type GoogleIdentity } from "./google.js";
import type { IdpIdentity } from "./idp.js";
import { createLimiter, type IdpApi } from "./idp-api.js";
import { EMAIL_MESSAGES, langOf, tr, type Lang } from "./i18n.js";

export const SIGN_EXCHANGE = "orcie-c0-exchange\n";
export const FLOW_COOKIE = "__Host-orcie-flow";
export const FLOW_TTL_MS = 10 * 60_000;
export const CODE_TTL_MS = 60_000;
export const ASSERTION_TTL_S = 120;
const DRIFT_S = 30;
/** D143: the refusal when email sign-in meets a flow whose stranger check is Google's nonce. */
const EMAIL_NOT_HERE = "Email sign-in isn't available for this request. Use Continue with Google.";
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
  | { kind: "approve"; what: "register" | "name"; request: string; via?: "link" }
  | { kind: "admin" }
  | { kind: "account" };
/** Who signed in: a Google identity, or (D137, `idp`) an Identity Platform email account whose `sub` is its uid. */
type Who = GoogleIdentity & { readonly idp?: true };
type Held = Flow & { addr: string; created: number; googleState: string; googleNonce: string; verifier: string; who?: Who; csrf?: string };
interface Code { instanceId: string; purpose: Purpose; nonce: string; who: { sub: string; email: string; name: string }; exp: number; idToken?: string; idp?: true; /** #3242: the cloud account behind `who.sub`. */ owner: string }

export interface WebOptions {
  readonly google: GoogleClient;
  readonly registry: Registry;
  readonly store: KeyStore;
  readonly names?: Names;
  /** The cloud's origin, e.g. https://orcie.automapal.com: Google's redirect address and the only Origin a form post may carry. */
  readonly origin: string;
  /** The domain instance names live under, e.g. user.orcie.automapal.com. */
  readonly nameDomain: string;
  /** #184 (D144): the domain home-network names live under, e.g. lan.orcie.automapal.com. Unset: no home-network callback is accepted. */
  readonly lanDomain?: string;
  /** The cloud-only secret the per-instance `sub` is keyed with. */
  readonly subSecret: Buffer;
  readonly nowMs: () => number;
  /** D135: the owner's growth page. Only this Google `sub` (not an email) opens it; every other request for it gets the bare 404. Unset: no such page. */
  readonly admin?: { readonly sub: string; summary(): unknown };
  /** One operational line (the /link lockout starting); default stderr. */
  readonly log?: (line: string) => void;
  /**
   * D137: email and password sign-in through Identity Platform. `check` is idp.ts's createIdpChecker; `api` is idp-api.ts's
   * client, holding the web key (from cloud config, never committed, never sent to a browser: D139(a)). Unset: the email path is off.
   */
  readonly idp?: { readonly check: (idToken: string) => Promise<IdpIdentity | undefined>; readonly api: IdpApi };
}

/** D84 /link: wrong codes one client address may enter per LINK_ADDR_WINDOW_MS; the next entry is refused even if right. */
export const LINK_WRONG_PER_ADDR = 5;
export const LINK_ADDR_WINDOW_MS = 10 * 60_000;
/** D84 /link: wrong codes across all addresses in one clock hour after which every code is refused for the rest of the hour. */
export const LINK_WRONG_GLOBAL = 200;
const LINK_COOKIE = "__Host-orcie-link";
/** D86: the sign-in's own flow token, set when its link (/link?f=…) is opened and kept out of the address bar. */
const LINK_FLOW_COOKIE = "__Host-orcie-link-flow";
const FLOW_TOKEN = /^[A-Za-z0-9_-]{43}$/;
const MAX_LINK_ADDRS = 50_000;

export interface WebHelpers {
  send(res: ServerResponse, status: number, body: string, type?: string, extra?: Record<string, string>): void;
  json(res: ServerResponse, status: number, v: unknown, extra?: Record<string, string>): void;
  readBody(req: IncomingMessage, max?: number): Promise<Buffer | undefined>;
  /** The client address the rate limits use (server.ts clientAddress). */
  address(req: IncomingMessage): string;
}

const esc = (s: string): string => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

/**
 * D140: the page parts that carry a value from a request, an account or the registry, in either language. Every value is
 * escaped here, never by the caller (QA-2 on 6ca99d41: an email account's address is chosen by whoever signs up). Tests feed
 * each one markup in every field.
 */
export const pageParts = {
  confirm: (lang: Lang, where: string, email: string): string =>
    `<p>${tr(lang, "Sign in to {where} as {email}?", { where: `<b>${esc(where)}</b>`, email: `<b>${esc(email)}</b>` })}</p><p>${tr(lang, "It will see your email and name.")}</p>`,
  register: (lang: Lang, v: { email?: string | undefined; name?: string | undefined; nameDomain: string; fingerprint: string; warn?: "link" | "connect" | undefined }): string =>
    // #201 (GAPS §4, D84 step 3): the account that will own the Orcie stands on its own line before Approve, so someone who
    // types a code they were talked into sees whose Orcie it becomes.
    (v.email !== undefined ? `<p class="owner">${tr(lang, "This Orcie will be owned by {email}.", { email: `<b>${esc(v.email)}</b>` })}</p>` : "")
    + `<p>${tr(lang, "An Orcie instance asks to be registered to your account{name}.", {
      name: v.name ? tr(lang, " with the address {url}", { url: `<b>https://${esc(v.name)}.${esc(v.nameDomain)}</b>` }) : "",
    })}</p><p>${tr(lang, "Its key begins with {fp}; check that your Orcie shows the same.", { fp: `<code>${esc(v.fingerprint)}</code>` })}</p>`
    + (v.warn === undefined ? "" : `<p>${tr(lang, v.warn === "link" ? "<b>Only continue if you just ran <code>orcie setup</code> yourself.</b> If you didn't, press Cancel." : "<b>Only continue if you just started Connect on your own Orcie.</b> If you didn't, press Cancel.")}</p>`),
  name: (lang: Lang, v: { instanceId: string; key: string; name: string; nameDomain: string }): string =>
    `<p>${tr(lang, "Your Orcie {id} (key {key}) asks for the address", { id: `<code>${esc(v.instanceId)}</code>`, key: `<code>${esc(v.key)}</code>` })}</p><p><b>https://${esc(v.name)}.${esc(v.nameDomain)}</b></p><p>${tr(lang, "Anyone can reach its sign-in page there.")}</p>`,
  nameApproved: (lang: Lang, name: string, nameDomain: string): string =>
    `<p>${tr(lang, "The address {url} is approved. Your Orcie picks it up in a moment.", { url: `<b>https://${esc(name)}.${esc(nameDomain)}</b>` })}</p>`,
};
const hashCode = (c: string): string => createHash("sha256").update(c).digest("base64url");
const same = (a: string, b: string): boolean => { const x = Buffer.from(a), y = Buffer.from(b); return x.length === y.length && timingSafeEqual(x, y); };
const rand = (n: number): string => randomBytes(n).toString("base64url");

/** The per-instance subject: an HMAC of Google's `sub` and the instance id, so two instances can't match up the same person. */
export const instanceSub = (secret: Buffer, googleSub: string, instanceId: string): string =>
  createHmac("sha256", secret).update(`orcie-c0-sub\n${googleSub}\n${instanceId}`).digest("base64url");

/** The cloud account an identity is: `google:<sub>`, or (D137) `idp:<uid>`. Never compared by email. */
export const ownerOf = (who: Who): string => (who.idp ? `idp:${who.sub}` : `google:${who.sub}`);
/** The subject instanceSub hashes: Google's sub as before, `idp:<uid>` for an email account, so the two can never collide. */
const subjectOf = (who: Who): string => (who.idp ? `idp:${who.sub}` : who.sub);

/**
 * D137/D139(a): the email page's one script (its CSP allows exactly this script by hash). It talks to this server only: the
 * cloud makes the Identity Platform calls itself, so a browser where Google is blocked (China) can still sign in. The
 * fields have no `name` and the page's form-action is 'none', so the form itself can never submit them anywhere.
 */
export const EMAIL_SCRIPT = `(()=>{const f=document.getElementById("f"),m=document.getElementById("m"),c=f.dataset.csrf;`
  + `const say=t=>{m.textContent=t};`
  // D140: both languages' messages; the page's own lang attribute picks one.
  + `const A=${JSON.stringify(EMAIL_MESSAGES)},T=A[document.documentElement.lang]||A.en;`
  + `f.addEventListener("submit",async e=>{e.preventDefault();const a=e.submitter?e.submitter.value:"signin",email=document.getElementById("e").value,password=a==="reset"?"":document.getElementById("p").value;`
  + `say("");let r,j={};try{r=await fetch("/auth/email",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({action:a,email,password,csrf:c})});j=await r.json().catch(()=>({}))}catch(x){}`
  + `if(r&&r.ok&&typeof j.next==="string"){location.assign(j.next);return}`
  + `const k=j.message||j.error;say(typeof k==="string"&&Object.prototype.hasOwnProperty.call(T,k)?T[k]:T.failed)})})();`;
export const EMAIL_SCRIPT_HASH = `sha256-${createHash("sha256").update(EMAIL_SCRIPT).digest("base64")}`;
/** The email page's CSP: that one script, connections back here only (never to Google), and no form submission at all. */
export const EMAIL_CSP = `default-src 'none'; script-src '${EMAIL_SCRIPT_HASH}'; connect-src 'self'; style-src 'unsafe-inline'; form-action 'none'; frame-ancestors 'none'; base-uri 'none'`;
/** D139(a): email sign-in tries per client address, and per email address, in each window (a guess at a password costs a try). */
export const EMAIL_ADDR_MAX = 30, EMAIL_ACCOUNT_MAX = 10, EMAIL_WINDOW_MS = 15 * 60_000;
const OOB = /^[A-Za-z0-9_-]{10,512}$/;
/** An email address as the page may send it: plain, short, one @, no spaces or control characters. */
const emailOk = (v: unknown): v is string => typeof v === "string" && v.length <= 254 && /^[^\s@\x00-\x1f\x7f]+@[^\s@\x00-\x1f\x7f]+\.[^\s@\x00-\x1f\x7f]+$/.test(v);
const passwordOk = (v: unknown): v is string => typeof v === "string" && v.length >= 6 && v.length <= 256;
/** The email_verified claim of a token Google just handed this server (for the page's message only, never for access). */
const unverifiedClaim = (t: string): boolean => {
  try { return (JSON.parse(Buffer.from(t.split(".")[1] ?? "", "base64url").toString("utf8")) as Record<string, unknown>)["email_verified"] === false; } catch { return false; }
};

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
  const log = o.log ?? ((l: string) => process.stderr.write(`${l}\n`));
  // D84 /link limits: wrong codes per address (times), and the wrong codes in the current clock hour across everyone.
  const wrongByAddr = new Map<string, number[]>();
  const global = { hour: -1, wrong: 0 };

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
  // D140: each page's language, from its request's Accept-Language (set as handle() starts).
  const langs = new WeakMap<ServerResponse, Lang>();
  const lang = (res: ServerResponse): Lang => langs.get(res) ?? "en";
  const L = (res: ServerResponse, en: string, vars?: Record<string, string>): string => tr(lang(res), en, vars);
  const page = (res: ServerResponse, status: number, title: string, body: string, extra: Record<string, string> = {}): void =>
    h.send(res, status, pageHtml(langs.get(res) ?? "en", esc(L(res, title)), body), "text/html; charset=utf-8", { "cache-control": "no-store", vary: "accept-language", "content-security-policy": PAGE_CSP, "referrer-policy": "same-origin", ...extra });
  /** The sign-in choice: Google as the main button with its mark, email as the second. */
  const signinChoice = (res: ServerResponse): string =>
    `<div class="actions"><a class="btn google" href="/signin/google">${GOOGLE_G}${L(res, "Continue with Google")}</a>`
    + `<p class="or">${L(res, "or")}</p><a class="btn" href="/signin/email">${L(res, "Sign in with email")}</a></div>`;
  const refuse = (res: ServerResponse, status: number, text: string): void => page(res, status, "Orcie", `<p>${esc(L(res, text))}</p>`);
  // D139(a): Google now sees every try from this one server, so the cloud limits them itself, per client and per account.
  const emailByAddr = createLimiter({ max: EMAIL_ADDR_MAX, windowMs: EMAIL_WINDOW_MS, nowMs: () => o.nowMs() });
  const emailByAccount = createLimiter({ max: EMAIL_ACCOUNT_MAX, windowMs: EMAIL_WINDOW_MS, nowMs: () => o.nowMs() });

  /** Only the kinds of address the spec allows, in their exact form: loopback on any port, the instance's public name, or (#184) its home-network name on a port. */
  const redirectOk = (instanceId: string, uri: string): boolean => {
    let u: URL;
    try { u = new URL(uri); } catch { return false; }
    if (u.username || u.password || u.search || u.hash || u.pathname !== "/api/auth/cloud/callback") return false;
    if (u.protocol === "http:" && u.hostname === "127.0.0.1") return uri === `${u.origin}/api/auth/cloud/callback`;
    const name = o.names?.activeName(instanceId);
    if (!name || u.protocol !== "https:") return false;
    if (uri === `https://${name}.${o.nameDomain}/api/auth/cloud/callback`) return true;
    // #184 (D144): the instance's own home-network name over https, on the port its TLS listener uses. Only this instance's
    // active name, never another's, and in the exact form the URL parser gives back (no default-port or leading-zero variants).
    return !!o.lanDomain && uri === `https://${name}.${o.lanDomain}${u.port ? `:${u.port}` : ""}/api/auth/cloud/callback`;
  };

  /** A new flow for this browser: its id (for the cookie) and what is held for it. */
  const newFlow = (req: IncomingMessage, f: Flow): { id: string; held: Held } => {
    sweep();
    // An address over its share loses its own oldest flow, never someone else's.
    const addr = h.address(req);
    const mine = [...flows].filter(([, v]) => v.addr === addr);
    for (let i = 0; i <= mine.length - MAX_FLOWS_PER_ADDR; i++) flows.delete(mine[i]![0]);
    const id = rand(32), verifier = rand(48);
    // D84: a signed registration's Google step carries the instance's own nonce, so the ID token the instance gets back names it.
    // D94: a sign-in's Google step carries the instance's own nonce too, so the instance can check Google's token for the owner.
    const instanceNonce = f.kind === "approve" && f.what === "register" ? o.registry.nonceOf(f.request) : f.kind === "signin" ? f.nonce : undefined;
    const held: Held = { ...f, addr, created: o.nowMs(), googleState: rand(24), googleNonce: instanceNonce ?? rand(24), verifier };
    flows.set(id, held);
    return { id, held };
  };
  /** Sends the browser to Google for a held flow. */
  const googleFor = (res: ServerResponse, held: Held, extra: Record<string, string> = {}): void => {
    res.writeHead(302, { location: o.google.authorizeUrl({ state: held.googleState, nonce: held.googleNonce, codeChallenge: pkceChallenge(held.verifier), redirectUri: googleRedirect }), "content-length": 0, "cache-control": "no-store", "referrer-policy": "no-referrer", ...extra });
    res.end();
  };
  /** Starts the Google step for a flow: a new flow id in the cookie, PKCE and nonce for Google. */
  const toGoogle = (req: IncomingMessage, res: ServerResponse, f: Flow): void => {
    const { id, held } = newFlow(req, f);
    googleFor(res, held, { "set-cookie": setCookie(id, FLOW_TTL_MS / 1000) });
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
  /** Makes the one-time code for a signed-in flow; the flow's stored redirect address with the code and the instance's state. */
  const codeUrl = (f: Extract<Flow, { kind: "signin" }>, who: Who): string => {
    sweep();
    const c = rand(32);
    codes.set(hashCode(c), { instanceId: f.instanceId, purpose: f.purpose, nonce: f.nonce, who: { sub: instanceSub(o.subSecret, subjectOf(who), f.instanceId), email: who.email, name: who.name }, owner: ownerOf(who), exp: o.nowMs() + CODE_TTL_MS, ...(who.idToken ? { idToken: who.idToken } : {}), ...(who.idp ? { idp: true as const } : {}) });
    const to = new URL(f.redirectUri);
    to.searchParams.set("code", c);
    to.searchParams.set("state", f.state);
    return to.toString();
  };
  const issueCode = (res: ServerResponse, f: Extract<Flow, { kind: "signin" }>, who: Who, extra: Record<string, string>): void => {
    res.writeHead(302, { location: codeUrl(f, who), "content-length": 0, "cache-control": "no-store", "referrer-policy": "no-referrer", ...extra });
    res.end();
  };
  /** The public-name confirmation page for a signed-in flow (after Google, or after the email step). */
  const confirmPage = (res: ServerResponse, cur: { f: Held & { kind: "signin" } }, who: Who): void => {
    cur.f.who = who;
    cur.f.csrf = rand(32);
    const where = new URL(cur.f.redirectUri).origin;
    page(res, 200, "Sign in to this Orcie?",
      pageParts.confirm(lang(res), where, who.email)
      + `<form method="post" action="/signin/confirm"><input type="hidden" name="csrf" value="${cur.f.csrf}">`
      + `<div class="actions"><button name="decision" value="cancel" autofocus>${L(res, "Cancel")}</button><button class="primary" name="decision" value="continue">${L(res, "Sign in")}</button></div></form>`,
      { "x-frame-options": "DENY", "content-security-policy": confirmCsp(where) });
  };

  /** Approves a registration for `owner` and answers the page; the name (D84) is checked again first. */
  const approveRegister = (res: ServerResponse, request: string, owner: string, idToken: string | undefined, clear: Record<string, string>, done: string): void => {
    // D84: the name is checked again now; taken or held by someone else ends the request (the instance hears name_taken).
    const want = o.registry.d84Name(request);
    if (want && o.names && !o.names.freeFor(want.name, want.publicKey, owner)) {
      o.registry.nameTaken(request);
      page(res, 409, "Orcie", `<p>${esc(L(res, "Another Orcie has this address now. Start again on your Orcie with another name."))}</p>`, clear);
      return;
    }
    const r = o.registry.approve(request, owner, idToken);
    const why: Record<string, string> = { key_registered: "This Orcie's key is already registered to another account.", name_taken: "Another Orcie has this address now. Start again on your Orcie with another name." };
    if (!r.ok) { page(res, r.code === "key_registered" || r.code === "name_taken" ? 409 : 410, "Orcie", `<p>${esc(L(res, why[r.code] ?? "This request has expired or was already answered."))}</p>`, clear); return; }
    page(res, 200, "Approved", `<p>${esc(L(res, done))}</p>`, clear);
  };

  /**
   * D143 (QA-2, QA-sec): D94's web Connect is registered straight after the sign-in, and its stranger check is the nonce in
   * Google's token, which only the owner session that pressed Connect holds. An Identity Platform token carries no nonce, so a
   * flow whose request holds one and isn't the typed-code path never takes email sign-in: whoever holds its approve link could
   * otherwise sign in with their own address and become the owner. Google only, as before D143.
   */
  const emailRefused = (f: Flow): boolean => f.kind === "approve" && f.what === "register" && f.via !== "link" && !!o.registry.nonceOf(f.request);
  /** What the owner is asked to approve, or why it can't be. */
  const describe = (res: ServerResponse, f: Extract<Flow, { kind: "approve" }>, who: GoogleIdentity | undefined): { ok: true; html: string } | { ok: false; text: string } => {
    if (f.what === "register") {
      const p = o.registry.pending(f.request);
      if (!p) return { ok: false, text: "This request has expired or was already answered. Start again from your Orcie." };
      return { ok: true, html: pageParts.register(lang(res), { email: who?.email, name: p.name, nameDomain: o.nameDomain, fingerprint: p.fingerprint, warn: !o.registry.nonceOf(f.request) ? undefined : f.via === "link" ? "link" : "connect" }) };
    }
    const r = o.names?.pending(f.request);
    if (!r) return { ok: false, text: "This request has expired or was already answered. Start again from your Orcie." };
    const inst = o.registry.instance(r.instanceId);
    if (!inst) return { ok: false, text: "This request has expired or was already answered. Start again from your Orcie." };
    if (who && inst.owner !== ownerOf(who)) return { ok: false, text: "This Orcie isn't registered to the account you signed in with." };
    return { ok: true, html: pageParts.name(lang(res), { instanceId: r.instanceId, key: inst.publicKey.slice(0, 8), name: r.name, nameDomain: o.nameDomain }) };
  };

  /** After the sign-in of an approve flow (Google's callback, or D143's email path): the approve page, or D94's direct register. */
  const approveStep = (res: ServerResponse, cur: { id: string; f: Held & { kind: "approve" } }, who: Who, clear: Record<string, string>): void => {
    const f = cur.f;
    const d = describe(res, f, who);
    if (!d.ok) { flows.delete(cur.id); page(res, 403, "Orcie", `<p>${esc(L(res, d.text))}</p>`, clear); return; }
    // D94: the web Connect's signed request (opened by its own one-time link, not a typed code) is registered right after
    // Google, with no approve page. The stranger check is the instance's: the token carries the nonce only the local owner
    // session that pressed Connect holds, and only that session collects it. The typed-code path (/link) keeps the page.
    if (f.what === "register" && f.via !== "link" && o.registry.nonceOf(f.request)) {
      flows.delete(cur.id);
      if (who.idp) { page(res, 403, "Orcie", `<p>${esc(L(res, EMAIL_NOT_HERE))}</p>`, clear); return; } // never: see emailRefused
      approveRegister(res, f.request, ownerOf(who), who.idToken, clear, "Your Orcie is connected. You can close this page and go back to it.");
      return;
    }
    // Signed in: the owner now answers with a form that carries this flow's CSRF token; the cookie stays for that post.
    cur.f.who = who;
    cur.f.csrf = rand(32);
    // D84: a signed registration's page puts Cancel first (and focused), so a stray Enter refuses.
    const d84 = f.what === "register" && !!o.registry.nonceOf(f.request);
    const form = `<form method="post" action="/approve"><input type="hidden" name="csrf" value="${cur.f.csrf}">`
      + (d84 ? `<div class="actions"><button name="decision" value="deny" autofocus>${L(res, "Cancel")}</button><button class="primary" name="decision" value="approve">${L(res, "Approve")}</button></div></form>`
        : `<div class="actions"><button class="primary" name="decision" value="approve">${L(res, "Approve")}</button><button name="decision" value="deny">${L(res, "Deny")}</button></div></form>`);
    page(res, 200, f.what === "name" ? "Approve this address?" : "Approve this Orcie?", d.html + form);
  };
  /** The code form; its CSRF value is also in a short cookie for this path (double submit) and posts must be same-origin. */
  const linkForm = (res: ServerResponse, status: number, note = "", at = "/link"): void => {
    const csrf = rand(32);
    page(res, status, "Connect your Orcie",
      `${note}<p>${L(res, "Enter the code your terminal shows.")}</p><form method="post" action="${at}"><input type="hidden" name="csrf" value="${csrf}">`
      + `<input name="code" aria-label="${L(res, "Code")}" placeholder="ABCD-EFGH" autocomplete="off" autocapitalize="characters" spellcheck="false" maxlength="16" required autofocus><div class="actions"><button class="primary">${L(res, "Continue")}</button></div></form>`,
      { "set-cookie": `${LINK_COOKIE}=${csrf}; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=600` });
  };
  /** Minutes left of a global lockout, or 0 when /link takes codes. */
  const lockedMinutes = (): number => {
    const now = o.nowMs(), hour = Math.floor(now / 3_600_000);
    if (global.hour !== hour) return 0;
    return global.wrong >= LINK_WRONG_GLOBAL ? Math.max(1, Math.ceil(((hour + 1) * 3_600_000 - now) / 60_000)) : 0;
  };
  const wrongFrom = (addr: string): number[] => {
    const now = o.nowMs();
    const w = (wrongByAddr.get(addr) ?? []).filter((t) => now - t < LINK_ADDR_WINDOW_MS);
    if (w.length) wrongByAddr.set(addr, w); else wrongByAddr.delete(addr);
    return w;
  };
  const countWrong = (addr: string): void => {
    const now = o.nowMs(), hour = Math.floor(now / 3_600_000);
    const mine = wrongFrom(addr);
    // Bounded memory: past the cap the oldest address goes (the global count still holds every wrong code).
    if (!mine.length && wrongByAddr.size >= MAX_LINK_ADDRS) wrongByAddr.delete(wrongByAddr.keys().next().value as string);
    wrongByAddr.delete(addr);
    wrongByAddr.set(addr, [...mine, now]);
    if (global.hour !== hour) { global.hour = hour; global.wrong = 0; }
    global.wrong++;
    if (global.wrong === LINK_WRONG_GLOBAL) log(`orcie-cloud: /link lockout started at ${new Date(now).toISOString()} after ${global.wrong} wrong codes this hour`);
  };
  const link = async (req: IncomingMessage, res: ServerResponse, m: string, url: URL): Promise<boolean> => {
    if (m === "GET") {
      // D86: the terminal's link carries the sign-in's flow token. It goes into a cookie and the browser is sent to plain /link, so
      // the token is not in the address bar, history or any Referer (this response says no-referrer).
      const f = url.searchParams.get("f");
      if (f !== null) {
        const hdr: Record<string, string> = { location: url.pathname, "content-length": "0", "cache-control": "no-store", "referrer-policy": "no-referrer" };
        if (FLOW_TOKEN.test(f)) hdr["set-cookie"] = `${LINK_FLOW_COOKIE}=${f}; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=600`;
        res.writeHead(302, hdr); res.end(); return true;
      }
      linkForm(res, 200, "", url.pathname); return true;
    }
    if (m !== "POST") { h.json(res, 405, { error: "method" }); return true; }
    const origin = req.headers.origin;
    if (origin !== undefined && origin !== o.origin) { req.resume(); refuse(res, 403, "Refused."); return true; }
    const raw = await h.readBody(req, 1024);
    const form = new URLSearchParams(raw?.toString("utf8") ?? "");
    const csrf = form.get("csrf") ?? "", cookie = cookieOf(req, LINK_COOKIE) ?? "";
    if (!raw || !csrf || !same(csrf, cookie)) { linkForm(res, 400, `<p>${L(res, "This page has expired. Enter the code again.")}</p>`, url.pathname); return true; }
    // D86: a code entered with its own sign-in's flow token is checked against that sign-in only, with its own small wrong-try limit
    // (the token ends at the fifth wrong code), so a flood of junk codes from elsewhere cannot lock the owner out. An unknown, used,
    // ended or expired token is treated as no token at all, so it learns nothing and gets today's limits.
    const flow = cookieOf(req, LINK_FLOW_COOKIE);
    if (flow) {
      const got = o.registry.takeUserCodeForFlow(flow, form.get("code") ?? "");
      // A wrong code was counted against the flow; it then takes the ordinary path too (it may be another sign-in's right code).
      if (got !== "unknown" && got !== "wrong") return approveRequest(req, res, got);
    }
    // Limits before the code is looked at: a right code is refused too, so trying codes past them tells nothing.
    const mins = lockedMinutes();
    if (mins > 0) { refuse(res, 429, tr(langs.get(res) ?? "en", mins === 1 ? "Too many attempts right now, try again in {n} minute." : "Too many attempts right now, try again in {n} minutes.", { n: String(mins) })); return true; }
    const addr = h.address(req);
    if (wrongFrom(addr).length >= LINK_WRONG_PER_ADDR) { refuse(res, 429, "Too many wrong codes from here. Wait 10 minutes and try again."); return true; }
    const request = o.registry.takeUserCode(form.get("code") ?? "");
    if (!request) { countWrong(addr); linkForm(res, 400, `<p>${L(res, "That code didn't work. Check it and try again; it is valid 10 minutes after your terminal shows it.")}</p>`, url.pathname); return true; }
    return approveRequest(req, res, request);
  };
  const approveRequest = (req: IncomingMessage, res: ServerResponse, request: string): boolean => {
    const f = { kind: "approve" as const, what: "register" as const, request, via: "link" as const };
    const d = describe(res, f, undefined);
    if (!d.ok) { refuse(res, 404, d.text); return true; }
    if (!o.idp) { toGoogle(req, res, f); return true; }
    // D143: email sign-in is on, so the owner picks, as at /signin; both choices continue this flow.
    const { id } = newFlow(req, f);
    page(res, 200, "Sign in", signinChoice(res), { "set-cookie": setCookie(id, FLOW_TTL_MS / 1000) });
    return true;
  };

  // D135 /admin: a stateless 30-minute session (expiry + HMAC under the cloud-only secret), Lax so the redirect back from Google carries it.
  const ADMIN_COOKIE = "__Host-orcie-admin", ADMIN_TTL_S = 1800;
  const adminMac = (exp: number): string => createHmac("sha256", o.subSecret).update(`orcie-admin\n${exp}`).digest("base64url");
  const adminOk = (req: IncomingMessage): boolean => {
    if (!o.admin) return false;
    const c = cookieOf(req, ADMIN_COOKIE), m = c ? /^(\d{1,12})\.([A-Za-z0-9_-]{43})$/.exec(c) : null;
    return !!m && Number(m[1]) * 1000 > o.nowMs() && same(m[2]!, adminMac(Number(m[1])));
  };
  // #387: the signed-in account's session: a stateless 30-minute cookie `exp.owner.email.mac` (owner and email base64url), and the
  // per-session CSRF token the list answer carries (an HMAC of the cookie), required with a same-origin Origin on every POST.
  const ACCT_COOKIE = "__Host-orcie-acct", ACCT_TTL_S = 1800;
  const acctMac = (body: string): string => createHmac("sha256", o.subSecret).update(`orcie-acct\n${body}`).digest("base64url");
  const acctCookie = (who: Who): string => {
    const body = `${Math.floor(o.nowMs() / 1000) + ACCT_TTL_S}.${Buffer.from(ownerOf(who)).toString("base64url")}.${Buffer.from(who.email ?? "").toString("base64url")}`;
    return `${ACCT_COOKIE}=${body}.${acctMac(body)}; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=${ACCT_TTL_S}`;
  };
  const acctOf = (req: IncomingMessage): { owner: string; email: string; csrf: string } | undefined => {
    const c = cookieOf(req, ACCT_COOKIE), m = c ? /^(\d{1,12})\.([A-Za-z0-9_-]{1,300})\.([A-Za-z0-9_-]{0,400})\.([A-Za-z0-9_-]{43})$/.exec(c) : null;
    if (!m || Number(m[1]) * 1000 <= o.nowMs() || !same(m[4]!, acctMac(`${m[1]}.${m[2]}.${m[3]}`))) return undefined;
    return { owner: Buffer.from(m[2]!, "base64url").toString("utf8"), email: Buffer.from(m[3]!, "base64url").toString("utf8"), csrf: createHmac("sha256", o.subSecret).update(`orcie-acct-csrf\n${c}`).digest("base64url") };
  };
  /** A tunnel the relay reported within this long counts as connected (the relay reports every 10 minutes). */
  const CONNECTED_S = 15 * 60;
  const iso = (s: number | null): string | null => (s === null ? null : new Date(s * 1000).toISOString());
  const acctHeaders = { "cache-control": "no-store", "x-robots-tag": "noindex", "referrer-policy": "no-referrer", "x-frame-options": "DENY" };
  /** /account/signin and /api/account/*; false for any other path. */
  const account = async (req: IncomingMessage, res: ServerResponse, path: string, m: string): Promise<boolean> => {
    const ok = (status: number, v: unknown, extra: Record<string, string> = {}): true => { h.json(res, status, v, { ...acctHeaders, ...extra }); return true; };
    if (path === "/account/signin") {
      if (m !== "GET") return ok(405, { error: "method" });
      if (!o.idp) { toGoogle(req, res, { kind: "account" }); return true; }
      const { id } = newFlow(req, { kind: "account" });
      page(res, 200, "Sign in", signinChoice(res), { "set-cookie": setCookie(id, FLOW_TTL_MS / 1000) });
      return true;
    }
    if (path === "/account") {
      if (m !== "GET" && m !== "HEAD") return ok(405, { error: "method" });
      if (!acctOf(req)) { res.writeHead(302, { location: "/account/signin", "content-length": 0, ...acctHeaders }); res.end(); return true; }
      const body = accountHtml(lang(res), esc(L(res, "Your Orcies")), esc(L(res, "Sign out")));
      h.send(res, 200, m === "HEAD" ? "" : body, "text/html; charset=utf-8", { ...acctHeaders, vary: "accept-language", "content-security-policy": ACCOUNT_CSP });
      return true;
    }
    if (!path.startsWith("/api/account/")) return false;
    const me = acctOf(req);
    if (path === "/api/account/instances" && m === "GET") {
      if (!me) return ok(401, { error: "signin" });
      const nowS = Math.floor(o.nowMs() / 1000);
      const instances: Array<Record<string, unknown>> = o.registry.listOwned(me.owner).map((r) => {
        const name = o.names?.activeName(r.instanceId) ?? null;
        return {
          instance_id: r.instanceId, name, ...(name ? { address: `https://${name}.${o.nameDomain}` } : {}),
          connected: r.tunnelSeen !== null && nowS - r.tunnelSeen <= CONNECTED_S,
          last_seen: iso(r.lastSeen === null && r.tunnelSeen === null ? null : Math.max(r.lastSeen ?? 0, r.tunnelSeen ?? 0)),
          version: r.version || null, linked_at: iso(r.created), role: "owner",
        };
      });
      // #3242: the spaces this account is a reported member of: only where to go and whether it's up, never the owner's details.
      // A space without an active name has no address to go to, so it isn't listed.
      for (const r of o.registry.listMember(me.owner)) {
        const name = o.names?.activeName(r.instanceId);
        if (!name) continue;
        instances.push({ instance_id: r.instanceId, name, address: `https://${name}.${o.nameDomain}`, connected: r.tunnelSeen !== null && nowS - r.tunnelSeen <= CONNECTED_S, role: "member" });
      }
      return ok(200, { account: { email: me.email }, csrf: me.csrf, instances });
    }
    const act = /^\/api\/account\/(?:instances\/([A-Za-z0-9_-]{1,64})\/(release|unlink)|(signout))$/.exec(path);
    if (!act) return ok(404, { error: "not_found" });
    if (m !== "POST") return ok(405, { error: "method" });
    // A same-origin fetch only (it always sends Origin on a POST), the session, and its CSRF token.
    if (req.headers.origin !== o.origin) { req.resume(); return ok(403, { error: "origin" }); }
    const raw = await h.readBody(req, 1024);
    if (!raw) return ok(413, { error: "too_large" });
    const tok = req.headers["x-orcie-csrf"];
    if (!me) return ok(401, { error: "signin" });
    if (typeof tok !== "string" || !same(tok, me.csrf)) return ok(403, { error: "csrf" });
    if (act[3]) return ok(200, { signed_out: true }, { "set-cookie": `${ACCT_COOKIE}=; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=0` });
    if (!o.names) return ok(404, { error: "not_found" });
    // Every refusal for an instance that isn't this account's is the same 404 as for one that doesn't exist.
    if (act[2] === "release") {
      const r = o.names.releaseFor(me.owner, act[1]!);
      return r.ok ? ok(200, { released: r.name }) : r.code === "no_name" ? ok(409, { error: "no_name" }) : ok(404, { error: "not_found" });
    }
    const r = o.names.unlinkFor(me.owner, act[1]!);
    return r.ok ? ok(200, { unlinked: true, ...(r.name ? { released: r.name } : {}) }) : ok(404, { error: "not_found" });
  };

  const notFound = (res: ServerResponse): void => h.json(res, 404, { error: "not_found" }, { "cache-control": "no-store", "x-robots-tag": "noindex" });
  const adminHeaders = { "cache-control": "no-store", "x-robots-tag": "noindex", "referrer-policy": "no-referrer", "x-frame-options": "DENY" };
  const cell = (v: number | null): string => v === null ? "&lt;5" : String(v);
  const adminPage = (res: ServerResponse): void => {
    const d = o.admin!.summary() as { generatedFor: string; linked: number | null; days: Array<{ day: string; newLinks: number | null; active1: number | null; active7: number | null; active30: number | null; folded: boolean }>; weeks: Array<{ week: string; newLinks: number | null }>; cohorts: Array<{ linkWeek: string; weekOffset: number; active: number | null; of: number | null }>; clients: Array<{ version: string; os: string; dayCount: number | null }> };
    const t = (head: string[], rows: string[][]) => `<table><thead><tr>${head.map((x) => `<th>${esc(x)}</th>`).join("")}</tr></thead><tbody>${rows.map((r) => `<tr>${r.map((x) => `<td>${x}</td>`).join("")}</tr>`).join("")}</tbody></table>`;
    const body = `<p>Linked Orcies now: <b>${cell(d.linked)}</b>. Counts under 5 show as &lt;5. As of ${esc(d.generatedFor)} (UTC).</p>`
      + `<h2>Per day (last 60)</h2>${t(["day", "new links", "active 1d", "active 7d", "active 30d"], d.days.slice().reverse().map((r) => [esc(r.day), cell(r.newLinks), r.folded ? cell(r.active1) : "-", r.folded ? cell(r.active7) : "-", r.folded ? cell(r.active30) : "-"]))}`
      + `<h2>New links per week</h2>${t(["week of", "new links"], d.weeks.slice().reverse().map((r) => [esc(r.week), cell(r.newLinks)]))}`
      + `<h2>Retention by week of first link</h2>${t(["linked week", "weeks later", "active", "of"], d.cohorts.map((r) => [esc(r.linkWeek), String(r.weekOffset), cell(r.active), cell(r.of)]))}`
      + `<h2>Version and OS (Orcie-days, last 7 days)</h2>${t(["version", "os", "n"], d.clients.map((r) => [esc(r.version), esc(r.os), cell(r.dayCount)]))}`;
    h.send(res, 200, `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="robots" content="noindex"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Growth</title>`
      + `<style>body{font:15px/1.4 system-ui,sans-serif;margin:1.5rem;color:#222}table{border-collapse:collapse;margin:.5rem 0 1.5rem}th,td{border:1px solid #ccc;padding:.2rem .6rem;text-align:right}th:first-child,td:first-child{text-align:left}</style></head><body><h1>Growth</h1>${body}</body></html>`,
      "text/html; charset=utf-8", { ...adminHeaders, "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'" });
  };

  return {
    /** Handles the C0 web routes; false for any other path. */
    async handle(req: IncomingMessage, res: ServerResponse, url: URL, m: string): Promise<boolean> {
      const path = url.pathname;
      langs.set(res, langOf(req.headers["accept-language"]));
      const q = (k: string): string | undefined => { const v = url.searchParams.getAll(k); return v.length === 1 ? v[0] : undefined; };

      if (path === "/account" || path === "/account/signin" || path.startsWith("/api/account/")) return account(req, res, path, m);
      if (path === "/admin" || path === "/admin/signin" || path === "/admin/data.json") {
        // D135: nothing here unless the owner's `sub` is configured, and a stranger gets the same 404 as any unknown path.
        if (!o.admin || m !== "GET") { notFound(res); return true; }
        if (path === "/admin/signin") { toGoogle(req, res, { kind: "admin" }); return true; }
        if (!adminOk(req)) { notFound(res); return true; }
        if (path === "/admin") { adminPage(res); return true; }
        h.send(res, 200, JSON.stringify(o.admin.summary()), "application/json; charset=utf-8", adminHeaders);
        return true;
      }

      if (path === "/signin") {
        if (m !== "GET") { h.json(res, 405, { error: "method" }); return true; }
        const instanceId = q("instance"), purpose = q("purpose"), state = q("state"), nonce = q("nonce"), redirectUri = q("redirect_uri");
        // Anything wrong: 400 and no redirect, so /signin never sends a browser to an address the instance didn't register.
        if (!instanceId || !INSTANCE.test(instanceId) || (purpose !== "signin" && purpose !== "link") || !state || !TOKEN.test(state) || !nonce || !TOKEN.test(nonce) || !redirectUri || redirectUri.length > 512) {
          refuse(res, 400, "This sign-in link is not valid."); return true;
        }
        if (!o.registry.instance(instanceId) || !redirectOk(instanceId, redirectUri)) { refuse(res, 400, "This sign-in link is not valid."); return true; }
        if (!o.idp) { toGoogle(req, res, { kind: "signin", instanceId, purpose, state, nonce, redirectUri }); return true; }
        // D137: email sign-in is on, so the person picks. Both choices continue this flow (the cookie is set now).
        const { id } = newFlow(req, { kind: "signin", instanceId, purpose, state, nonce, redirectUri });
        page(res, 200, "Sign in", signinChoice(res), { "set-cookie": setCookie(id, FLOW_TTL_MS / 1000) });
        return true;
      }

      if (path === "/signin/google" || path === "/signin/email" || path === "/auth/email") {
        const cur = held(req);
        const expired = "This sign-in has expired or was opened in another browser. Start again from your Orcie.";
        if (!o.idp) { h.json(res, 404, { error: "not_found" }); return true; }
        if (path === "/signin/google") {
          if (m !== "GET") { h.json(res, 405, { error: "method" }); return true; }
          if (!cur || (cur.f.kind !== "signin" && cur.f.kind !== "approve" && cur.f.kind !== "account") || cur.f.who) { refuse(res, 400, expired); return true; }
          googleFor(res, cur.f);
          return true;
        }
        if (path === "/signin/email") {
          if (m !== "GET") { h.json(res, 405, { error: "method" }); return true; }
          if (!cur || (cur.f.kind !== "signin" && cur.f.kind !== "approve" && cur.f.kind !== "account") || cur.f.who) { refuse(res, 400, expired); return true; }
          if (emailRefused(cur.f)) { refuse(res, 403, EMAIL_NOT_HERE); return true; }
          cur.f.csrf = rand(32);
          page(res, 200, "Sign in with email",
            `<form id="f" data-csrf="${cur.f.csrf}">`
            + `<p><label>${L(res, "Email")}<br><input id="e" type="email" autocomplete="username" required maxlength="254"></label></p>`
            + `<p><label>${L(res, "Password")}<br><input id="p" type="password" autocomplete="current-password" required minlength="6" maxlength="256"></label></p>`
            + `<div class="actions"><button class="primary" value="signin">${L(res, "Sign in")}</button><button value="create">${L(res, "Create account")}</button><button value="reset" formnovalidate>${L(res, "Forgot password")}</button></div></form>`
            + `<p id="m" role="status"></p><p class="note">${L(res, "Your password is passed on to Google (Identity Platform), which keeps it. Orcie never stores it.")}</p><script>${EMAIL_SCRIPT}</script>`,
            { "content-security-policy": EMAIL_CSP, "x-frame-options": "DENY" });
          return true;
        }
        // POST /auth/email {action, email, password, csrf}: the cloud makes the Identity Platform call (D139(a)). Same origin only
        // (fetch always sends Origin on a POST), the flow cookie and the CSRF token the email page carried.
        if (m !== "POST") { h.json(res, 405, { error: "method" }); return true; }
        if (req.headers.origin !== o.origin) { req.resume(); h.json(res, 403, { error: "origin" }); return true; }
        const raw = await h.readBody(req, 4096);
        let b: Record<string, unknown> | undefined;
        try { const v: unknown = JSON.parse(raw?.toString("utf8") ?? ""); b = v && typeof v === "object" && !Array.isArray(v) ? v as Record<string, unknown> : undefined; } catch { b = undefined; }
        const csrf = b?.["csrf"], action = b?.["action"], email = b?.["email"], password = b?.["password"];
        if (!cur || (cur.f.kind !== "signin" && cur.f.kind !== "approve" && cur.f.kind !== "account") || cur.f.who || !cur.f.csrf || typeof csrf !== "string" || !same(csrf, cur.f.csrf)) { h.json(res, 400, { error: "expired" }); return true; }
        if (emailRefused(cur.f)) { h.json(res, 403, { error: "email_unavailable" }); return true; }
        if ((action !== "signin" && action !== "create" && action !== "reset") || !emailOk(email) || (action !== "reset" && !passwordOk(password))) { h.json(res, 400, { error: "invalid" }); return true; }
        // Both limits count every try, so neither a spread of accounts nor a spread of addresses gets unlimited guesses.
        const okAddr = emailByAddr.take(h.address(req)), okAccount = emailByAccount.take(email.toLowerCase());
        if (!okAddr || !okAccount) { h.json(res, 429, { error: "slow_down" }); return true; }
        if (action === "reset") { await o.idp.api.sendReset(email, langs.get(res)); h.json(res, 200, { message: "reset_sent" }); return true; }
        if (action === "create") {
          const r = await o.idp.api.signUp(email, password as string);
          if (!r.ok) { h.json(res, 400, { error: "create_failed" }); return true; }
          await o.idp.api.sendVerify(r.idToken, langs.get(res));
          h.json(res, 200, { message: "verify_sent" });
          return true;
        }
        const idToken = await o.idp.api.signIn(email, password as string);
        if (!idToken) { h.json(res, 401, { error: "refused" }); return true; }
        const got = await o.idp.check(idToken);
        if (!got) {
          // Right password, address not yet verified: a new verify email (the limits above bound how many).
          if (unverifiedClaim(idToken)) { await o.idp.api.sendVerify(idToken, langs.get(res)); h.json(res, 403, { error: "unverified" }); return true; }
          // Any other refusal looks the same as a wrong password.
          h.json(res, 401, { error: "refused" }); return true;
        }
        // D143: the token goes with the identity, so the instance can check it itself (registration and the signin exchange).
        const who: Who = { sub: got.uid, email: got.email, name: got.name ?? got.email.split("@")[0]!, idp: true, idToken };
        if (cur.f.kind === "account") {
          flows.delete(cur.id);
          h.json(res, 200, { next: "/account" }, { "set-cookie": acctCookie(who) });
          return true;
        }
        if (cur.f.kind === "approve") {
          // The typed-code path: the same approve page as after Google, at GET /approve/continue.
          cur.f.who = who;
          h.json(res, 200, { next: "/approve/continue" });
          return true;
        }
        const f = cur.f as Held & { kind: "signin" };
        if (!o.registry.instance(f.instanceId) || !redirectOk(f.instanceId, f.redirectUri)) { flows.delete(cur.id); h.json(res, 400, { error: "expired" }); return true; }
        if (isLoopback(f.redirectUri)) { flows.delete(cur.id); h.json(res, 200, { next: codeUrl(f, who) }, { "set-cookie": setCookie("", 0) }); return true; }
        // A public name: the same confirmation page as after Google, at GET /signin/confirm.
        f.who = who;
        h.json(res, 200, { next: "/signin/confirm" });
        return true;
      }

      if (path === "/auth/email/action") {
        // D139(a): the verify and reset emails' links come here (the templates' action URL), not to Google's own page,
        // which China blocks. No flow is needed: the one-time code in the link is what Google checks.
        if (!o.idp) { h.json(res, 404, { error: "not_found" }); return true; }
        // The pages keep same-origin referrers (the code never leaves this site): no-referrer would make the form post Origin: null.
        if (m === "GET") {
          const mode = q("mode"), code = q("oobCode");
          if (!code || !OOB.test(code) || (mode !== "verifyEmail" && mode !== "resetPassword")) { page(res, 400, "Orcie", `<p>${L(res, "This link is not valid.")}</p>`); return true; }
          if (!emailByAddr.take(h.address(req))) { page(res, 429, "Orcie", `<p>${L(res, "Too many tries. Wait a few minutes, then try again.")}</p>`); return true; }
          // Both links only show a page: the code is spent by the POST its button sends, so a mail scanner that fetches the
          // link (QA-2 on 90b0c341) can't use it up before the person clicks.
          const hidden = `<input type="hidden" name="mode" value="${mode}"><input type="hidden" name="oobCode" value="${esc(code)}">`;
          if (mode === "verifyEmail") {
            page(res, 200, "Verify your email address", `<form method="post" action="/auth/email/action">${hidden}<div class="actions"><button class="primary">${L(res, "Verify my address")}</button></div></form>`);
            return true;
          }
          page(res, 200, "Choose a new password",
            `<form method="post" action="/auth/email/action">${hidden}`
            + `<p><label>${L(res, "New password")}<br><input name="password" type="password" autocomplete="new-password" required minlength="6" maxlength="256"></label></p>`
            + `<div class="actions"><button class="primary">${L(res, "Save")}</button></div></form>`);
          return true;
        }
        if (m !== "POST") { h.json(res, 405, { error: "method" }); return true; }
        const origin = req.headers.origin;
        if (origin !== undefined && origin !== o.origin) { req.resume(); refuse(res, 403, "Refused."); return true; }
        const raw = await h.readBody(req, 2048);
        const form = new URLSearchParams(raw?.toString("utf8") ?? "");
        const code = form.get("oobCode") ?? "", mode = form.get("mode"), pw = form.get("password");
        if (!OOB.test(code) || (mode !== "verifyEmail" && mode !== "resetPassword")) { page(res, 400, "Orcie", `<p>${L(res, "This link is not valid.")}</p>`); return true; }
        if (mode === "resetPassword" && !passwordOk(pw)) { page(res, 400, "Orcie", `<p>${L(res, "Use a password of at least 6 characters. Open the link in the email again to retry.")}</p>`); return true; }
        if (!emailByAddr.take(h.address(req))) { page(res, 429, "Orcie", `<p>${L(res, "Too many tries. Wait a few minutes, then try again.")}</p>`); return true; }
        if (mode === "verifyEmail") {
          const ok = await o.idp.api.applyVerify(code);
          page(res, ok ? 200 : 400, "Orcie", ok ? `<p>${L(res, "Your email address is verified. Go back to your Orcie and sign in again.")}</p>` : `<p>${L(res, "This link has expired or was already used.")}</p>`);
          return true;
        }
        const ok = await o.idp.api.resetPassword(code, pw as string);
        page(res, ok ? 200 : 400, "Orcie", ok ? `<p>${L(res, "Your password is changed. Go back to your Orcie and sign in.")}</p>` : `<p>${L(res, "This link has expired or was already used.")}</p>`);
        return true;
      }

      if (path === "/approve" && m === "GET") {
        // D84: the web Connect's link carries its own token (`t`), never the request id; it stands for one pending request.
        const t = q("t");
        // A signed (D84) request opens only through its token or its user code: its request id alone opens nothing.
        const request = t !== undefined ? o.registry.takeApproveToken(t) : q("request"), purpose = t !== undefined ? "register" : q("purpose") ?? "register";
        const what: "name" | "register" | undefined = purpose === "name" ? "name" : purpose === "register" ? "register" : undefined;
        if (!what || !request || !REG_REQUEST.test(request) || (what === "name" && !o.names) || (t === undefined && what === "register" && o.registry.nonceOf(request))) { refuse(res, 404, "There is no such request."); return true; }
        const f = { kind: "approve" as const, what, request };
        const d = describe(res, f, undefined);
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
        if (f.kind === "account") {
          flows.delete(cur.id);
          res.writeHead(302, { location: "/account", "set-cookie": acctCookie(who as Who), "content-length": 0, ...adminHeaders });
          res.end();
          return true;
        }
        if (f.kind === "admin") {
          flows.delete(cur.id);
          // Google accounts only: an email account's sub is an Identity Platform uid, never compared with the admin's Google sub.
          if (!o.admin || (who as Who).idp === true || !same(who.sub, o.admin.sub)) { notFound(res); return true; } // any other account: the bare 404
          const exp = Math.floor(o.nowMs() / 1000) + ADMIN_TTL_S;
          res.writeHead(302, { location: "/admin", "set-cookie": [setCookie("", 0), `${ADMIN_COOKIE}=${exp}.${adminMac(exp)}; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=${ADMIN_TTL_S}`], "content-length": 0, ...adminHeaders });
          res.end();
          return true;
        }
        if (f.kind === "signin") {
          if (!o.registry.instance(f.instanceId)) { flows.delete(cur.id); refuse(res, 400, "This Orcie is no longer registered."); return true; }
          if (isLoopback(f.redirectUri)) { flows.delete(cur.id); issueCode(res, f, who, clear); return true; }
          // A public name: no code yet. The person confirms on this page; the cookie stays for that post.
          confirmPage(res, { f: cur.f as Held & { kind: "signin" } }, who);
          return true;
        }
        approveStep(res, { id: cur.id, f: cur.f as Held & { kind: "approve" } }, who, clear);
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
          if (decision === "deny") { o.registry.deny(f.request); page(res, 200, "Denied", `<p>${L(res, "The Orcie was not registered.")}</p>`, clear); return true; }
          approveRegister(res, f.request, owner, cur.f.who.idToken, clear, "Your Orcie is registered. You can close this page and go back to it.");
          return true;
        }
        // A name: checked again now (the owner of the instance, the request still pending).
        const d = describe(res, f, cur.f.who);
        if (!d.ok) { page(res, 403, "Orcie", `<p>${esc(L(res, d.text))}</p>`, clear); return true; }
        if (decision === "deny") {
          const ok = o.names!.deny(f.request);
          page(res, ok ? 200 : 410, ok ? "Denied" : "Orcie", `<p>${esc(L(res, ok ? "The address was not given." : "This request has expired or was already answered."))}</p>`, clear);
          return true;
        }
        const r = o.names!.approve(f.request, owner);
        const why: Record<string, string> = { name_taken: "Another Orcie has this address now.", name_held: "This address is held for its previous owner for 30 days.", not_owner: "This Orcie isn't registered to the account you signed in with.", revoked: "This Orcie is no longer registered." };
        if (!r.ok) { page(res, r.code === "not_owner" ? 403 : r.code === "name_taken" || r.code === "name_held" ? 409 : 410, "Orcie", `<p>${esc(L(res, why[r.code] ?? "This request has expired or was already answered."))}</p>`, clear); return true; }
        page(res, 200, "Approved", pageParts.nameApproved(lang(res), r.name, o.nameDomain), clear);
        return true;
      }
      if (path === "/approve/continue") {
        // D143: after the email sign-in of a typed-code flow, the browser comes here for the approve page Google's callback shows.
        if (m !== "GET") { h.json(res, 405, { error: "method" }); return true; }
        const cur = held(req);
        if (!cur || cur.f.kind !== "approve" || !cur.f.who?.idp) { refuse(res, 400, "This approval has expired. Start again from your Orcie."); return true; }
        approveStep(res, { id: cur.id, f: cur.f as Held & { kind: "approve" } }, cur.f.who, { "set-cookie": setCookie("", 0) });
        return true;
      }
      if (path === "/approve") { h.json(res, 405, { error: "method" }); return true; }

      // D143: /device is the same page under the address the owner's setup prints; one handler, so one set of counters.
      if (path === "/link" || path === "/device") return link(req, res, m, url);

      if (path === "/signin/confirm") {
        if (m === "GET" && o.idp) {
          // D137: after the email step, the browser comes here for the same confirmation page Google's callback shows.
          const cur = held(req);
          if (!cur || cur.f.kind !== "signin" || !cur.f.who?.idp) { refuse(res, 400, "This sign-in has expired. Start again from your Orcie."); return true; }
          confirmPage(res, { f: cur.f as Held & { kind: "signin" } }, cur.f.who);
          return true;
        }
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
        if (decision === "cancel") { page(res, 200, "Cancelled", `<p>${L(res, "You were not signed in. You can close this page.")}</p>`, clear); return true; }
        // Checked again now: the instance still registered and the stored address still its name.
        if (!o.registry.instance(f.instanceId) || !redirectOk(f.instanceId, f.redirectUri)) { page(res, 400, "Orcie", `<p>${esc(L(res, expired))}</p>`, clear); return true; }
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
        const body = enc({ iss: o.origin, aud: id, purpose: c.purpose, nonce: c.nonce, jti: rand(18), iat: nowS, nbf: nowS, exp: nowS + ASSERTION_TTL_S, sub: c.who.sub, email: c.who.email, email_verified: true, name: c.who.name, ...(c.idp ? { idp: "password" } : {}) });
        const assertion = `${head}.${body}.${sign(null, Buffer.from(`${head}.${body}`), key.key).toString("base64url")}`;
        // #3242: the instance took this sign-in, so it may later report this sub as a member (docs/design/cloud-member-spaces.md).
        o.registry.recordSub(id, c.who.sub, c.owner);
        // D94 (d84-connect.md): Google's own ID token goes along, unchanged; the instance matches its owner only on that.
        h.json(res, 200, { assertion, ...(c.idToken ? { id_token: c.idToken } : {}) });
        return true;
      }
      return false;
    },
    /** For tests: how many flows and codes are held. */
    sizes: () => ({ flows: flows.size, codes: codes.size }),
  };
}
