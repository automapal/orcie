// L2.5 public mode (QA's design in #automapal): a second listener for the tunnel, told apart by the socket it came in on, with
// an allow-list of browser routes, the exact public Host and https Origin, the relay's client address read only there, and
// two-step sign-in required (enrolling only on the local page).
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { M1_ROUTES } from "@orcie/contract";
import { PUBLIC_DENY, startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { createFakeIdp, type IdentityProvider } from "../../src/adapters/google-idp.js";
import { openSqlitePeople } from "../../src/adapters/sqlite-people.js";
import { openFileCredentials } from "../../src/adapters/file-credentials.js";
import { base32Decode, codeAt } from "../../src/domain/totp.js";

const HOST = "app.example.com";
const ORIGIN = `https://${HOST}`;
let dir: string, keyDir: string, srv: RunningServer | undefined;
beforeEach(() => { nextStep = 1; dir = mkdtempSync(join(tmpdir(), "orcie-pub-")); keyDir = mkdtempSync(join(tmpdir(), "orcie-pubkey-")); });
afterEach(async () => { await srv?.stop(); srv = undefined; rmSync(dir, { recursive: true, force: true }); rmSync(keyDir, { recursive: true, force: true }); });

const start = async () => {
  srv = await startServer({ port: 0, dataDir: dir, serverKeyPath: join(keyDir, "automapal-orcie", "server.key"), publicHost: HOST, publicPort: 0 });
  return srv;
};
const token = () => readFileSync(join(dir, "service-token"), "utf8").trim();

interface Res { status: number; headers: Record<string, string | string[] | undefined>; body: string }
/** A raw request, so the test controls Host (and can send it twice) and every other header. */
function raw(base: string, method: string, path: string, headers: Array<[string, string]>, body?: string): Promise<Res> {
  const u = new URL(base);
  return new Promise((ok, bad) => {
    const r = request({ host: u.hostname, port: Number(u.port), method, path, setHost: false }, (res) => {
      let b = ""; res.setEncoding("utf8"); res.on("data", (d: string) => { b += d; }); res.on("end", () => ok({ status: res.statusCode ?? 0, headers: res.headers, body: b }));
    });
    r.on("error", bad);
    for (const [k, v] of headers) r.appendHeader(k, v);
    // A body needs framing: Node does not add Content-Length to a DELETE, and the unframed bytes then corrupt the next request on a reused socket (Node 26).
    if (body !== undefined) { r.setHeader("Content-Length", Buffer.byteLength(body)); r.end(body); } else r.end();
  });
}
/** A request as the tunnel sends it: the public Host and the relay's client address (unless the test gives its own). */
const pub = (method: string, path: string, headers: Array<[string, string]> = [], body?: string) =>
  raw(srv!.publicListenUrl!, method, path, [["Host", HOST], ...(headers.some(([k]) => k.toLowerCase() === "cf-connecting-ip") ? [] : [["CF-Connecting-IP", "192.0.2.10"] as [string, string]]), ...headers], body);
/** Each code is used once (replay protection), so every verify takes the next 30-second step (one step of drift is accepted). */
let nextStep = 1;
const cookieOf = (r: Res) => String([r.headers["set-cookie"]].flat()[0] ?? "").split(";")[0]!;

/** The owner signs in on the local page with a one-time link, and enrols 2FA there; returns the 2FA secret. */
async function enrolLocally(s: RunningServer): Promise<Buffer> {
  const link = await (await fetch(`${s.url}/api/local-signin/new`, { method: "POST", headers: { authorization: `Bearer ${token()}` } })).json() as { link: string };
  const l = await fetch(link.link, { redirect: "manual" });
  let cookie = (l.headers.get("set-cookie") ?? "").split(";")[0]!;
  const csrf = (await (await fetch(`${s.url}/api/session`, { headers: { cookie } })).json() as { csrfToken: string }).csrfToken;
  const h = { "content-type": "application/json", cookie, "x-csrf-token": csrf };
  const e = await (await fetch(`${s.url}/api/2fa/enroll`, { method: "POST", headers: h, body: "{}" })).json() as { secret: string };
  const key = base32Decode(e.secret);
  const conf = await fetch(`${s.url}/api/2fa/confirm`, { method: "POST", headers: h, body: JSON.stringify({ code: codeAt(key, Math.floor(Date.now() / 30_000)) }) });
  expect(conf.status).toBe(200);
  cookie = (conf.headers.get("set-cookie") ?? "").split(";")[0] ?? cookie;
  return key;
}
const publicLink = async (s: RunningServer) =>
  (await (await fetch(`${s.url}/api/local-signin/new?public=1`, { method: "POST", headers: { authorization: `Bearer ${token()}` } })).json() as { link: string }).link;
/** Signs in on the public listener with a public link; with `key`, passes 2FA too. */
async function publicSession(s: RunningServer, key?: Buffer): Promise<{ cookie: string; csrf: string }> {
  const link = new URL(await publicLink(s));
  expect(link.origin).toBe(ORIGIN);
  const r = await pub("GET", link.pathname + link.search);
  expect(r.status).toBe(303);
  let cookie = cookieOf(r);
  expect(cookie.startsWith("__Host-sid=")).toBe(true);
  expect(String([r.headers["set-cookie"]].flat()[0])).toMatch(/; Secure/);
  let csrf = (JSON.parse((await pub("GET", "/api/session", [["Cookie", cookie]])).body) as { csrfToken: string }).csrfToken;
  if (key) {
    const v = await pub("POST", "/api/2fa/verify", [["Cookie", cookie], ["Origin", ORIGIN], ["x-csrf-token", csrf], ["content-type", "application/json"]],
      JSON.stringify({ code: codeAt(key, Math.floor(Date.now() / 30_000) + nextStep++) }));
    expect(v.status).toBe(204);
    cookie = cookieOf(v) || cookie;
    csrf = (JSON.parse((await pub("GET", "/api/session", [["Cookie", cookie]])).body) as { csrfToken: string }).csrfToken;
  }
  return { cookie, csrf };
}

describe("public mode start-up", () => {
  it("needs one DNS name and a port, and refuses test login", async () => {
    const base = { port: 0, dataDir: dir, serverKeyPath: join(keyDir, "k", "server.key") };
    await expect(startServer({ ...base, publicMode: true })).rejects.toThrow(/ORCIE_PUBLIC_HOST/);
    for (const h of ["127.0.0.1", "localhost", "a", "x_y.example.com", "app.example.com:443", "[::1]"]) {
      await expect(startServer({ ...base, publicHost: h, publicPort: 0 })).rejects.toThrow(/ORCIE_PUBLIC_HOST/);
    }
    await expect(startServer({ ...base, publicHost: HOST })).rejects.toThrow(/ORCIE_PUBLIC_PORT/);
    await expect(startServer({ ...base, publicHost: HOST, publicPort: 0, testLogin: true })).rejects.toThrow(/test login/);
  });
  it("without public mode there is no public listener", async () => {
    srv = await startServer({ port: 0, dataDir: dir, serverKeyPath: join(keyDir, "k", "server.key") });
    expect(srv.publicListenUrl).toBeUndefined();
    const r = await fetch(`${srv.url}/api/local-signin/new?public=1`, { method: "POST", headers: { authorization: `Bearer ${token()}` } });
    expect(r.status).toBe(409);
  });
});

describe("the public listener (scenario 18 on the public address)", () => {
  it("answers only to the public name: loopback names, a duplicate Host and absolute URIs are refused", async () => {
    await start();
    expect((await pub("GET", "/api/health")).status).toBe(200);
    for (const h of ["127.0.0.1", "localhost", `127.0.0.1:${new URL(srv!.publicListenUrl!).port}`, "evil.example.com", `${HOST}.evil.com`]) {
      expect((await raw(srv!.publicListenUrl!, "GET", "/api/health", [["Host", h]])).status).toBe(421);
    }
    expect((await raw(srv!.publicListenUrl!, "GET", "/api/health", [["Host", HOST], ["Host", HOST]])).status).toBe(421);
    expect((await raw(srv!.publicListenUrl!, "GET", `http://${HOST}/api/health`, [["Host", HOST]])).status).toBe(421);
    // The local listener does not answer to the public name either.
    expect((await raw(srv!.url, "GET", "/api/health", [["Host", HOST]])).status).toBe(421);
  });
  it("refuses everything that is not for a person in a browser", async () => {
    await start();
    const auth: Array<[string, string]> = [["Authorization", `Bearer ${token()}`], ["Origin", ORIGIN]];
    // One-time local links, minting links, the service-token routes and status: as if they did not exist (or no session).
    const local = await (await fetch(`${srv!.url}/api/local-signin/new`, { method: "POST", headers: { authorization: `Bearer ${token()}` } })).json() as { link: string };
    expect((await pub("GET", new URL(local.link).pathname + new URL(local.link).search)).status).not.toBe(303);
    expect((await pub("POST", "/api/local-signin/new", auth)).status).not.toBe(200);
    expect((await pub("GET", "/api/fleet", auth)).status).not.toBe(200);
    expect((await pub("POST", "/api/fleet/recreate", auth, "{}")).status).not.toBe(200);
    expect((await pub("GET", "/api/status", auth)).status).not.toBe(200);
    expect((await pub("POST", "/api/2fa/reset", auth, "{}")).status).not.toBe(200);
  });
  it("the owner's page reads the version on the public address too; a signed-out visitor does not", async () => {
    await start();
    const key = await enrolLocally(srv!);
    const s = await publicSession(srv!, key);
    const r = await pub("GET", "/api/version", [["Cookie", s.cookie]]);
    expect(r.status).toBe(200);
    expect(Object.keys(JSON.parse(r.body ?? "{}") as object).sort()).toEqual(["build", "version"]);
    expect((await pub("GET", "/api/version")).status).not.toBe(200);
  });
  it("a state-changing request needs the https public Origin", async () => {
    await start();
    const key = await enrolLocally(srv!);
    const s = await publicSession(srv!, key);
    const body = JSON.stringify({ text: "hi", clientMessageId: "p1" });
    const h = (o?: string): Array<[string, string]> => [["Cookie", s.cookie], ["x-csrf-token", s.csrf], ["content-type", "application/json"], ...(o ? [["Origin", o] as [string, string]] : [])];
    expect((await pub("POST", "/api/conversations/general/messages", h(), body)).status).toBe(403);
    expect((await pub("POST", "/api/conversations/general/messages", h(`http://${HOST}`), body)).status).toBe(403);
    expect((await pub("POST", "/api/conversations/general/messages", h("http://127.0.0.1"), body)).status).toBe(403);
    expect((await pub("POST", "/api/conversations/general/messages", h(ORIGIN), body)).status).toBe(201);
  });
});

describe("websocket upgrades on the public listener", () => {
  it("check Host and the https Origin too", async () => {
    await start();
    const key = await enrolLocally(srv!);
    const s = await publicSession(srv!, key);
    const up = (host: string, origin: string) => new Promise<number>((ok, bad) => {
      const u = new URL(srv!.publicListenUrl!);
      const r = request({ host: u.hostname, port: Number(u.port), path: "/api/agents/hr/browser/live", setHost: false,
        headers: { Host: host, Origin: origin, Cookie: s.cookie, "CF-Connecting-IP": "192.0.2.10", Connection: "Upgrade", Upgrade: "websocket", "Sec-WebSocket-Version": "13", "Sec-WebSocket-Key": "dGhlIHNhbXBsZSBub25jZQ==" } });
      r.on("response", (res) => { ok(res.statusCode ?? 0); res.resume(); });
      r.on("upgrade", (res, sock) => { sock.destroy(); ok(res.statusCode ?? 101); });
      r.on("error", bad);
      r.end();
    });
    expect(await up("127.0.0.1", ORIGIN)).toBe(421);
    expect(await up(HOST, `http://${HOST}`)).toBe(403);
    expect(await up(HOST, "http://127.0.0.1")).toBe(403);
    // With both right it gets past them (no agent browser here, so a later refusal), never 421 or 403.
    expect([421, 403]).not.toContain(await up(HOST, ORIGIN));
  });
});

describe("signing in on the public address", () => {
  it("before 2FA is enrolled, a public session gets only the setup routes, and enrolling there needs the machine's one-time code", async () => {
    await start();
    const s = await publicSession(srv!);
    const j = await pub("GET", "/api/conversations", [["Cookie", s.cookie]]);
    expect(j.status).toBe(403);
    expect(JSON.parse(j.body).code).toBe("2fa_setup_required");
    const h: Array<[string, string]> = [["Cookie", s.cookie], ["Origin", ORIGIN], ["x-csrf-token", s.csrf], ["content-type", "application/json"]];
    expect((await pub("GET", "/api/session", [["Cookie", s.cookie]])).status).toBe(200);
    for (const body of ["{}", JSON.stringify({ setupCode: "AAAA-AAAA" })]) {
      const e = await pub("POST", "/api/2fa/enroll", h, body);
      expect([e.status, JSON.parse(e.body).code]).toEqual([403, "setup_code_required"]);
    }
    // No pending secret was made: confirming has nothing to confirm.
    expect((await pub("POST", "/api/2fa/confirm", h, JSON.stringify({ code: "000000" }))).status).toBe(403);
  });
  it("#142: an owner who skipped two-step at connect gets the cloud address on the account alone; enrolling turns the gate back on", async () => {
    await start();
    writeFileSync(join(dir, "twofa-skipped"), "skip\n", { mode: 0o600 }); // what POST /api/cloud/device/confirm {twoStep:"skip"} leaves
    const s = await publicSession(srv!);
    expect((await pub("GET", "/api/conversations", [["Cookie", s.cookie]])).status).toBe(200);
    // Signing in alone is not the second step: an admin action still answers with its own code, never a bare refusal.
    const ex = await pub("POST", "/api/exports", [["Cookie", s.cookie], ["Origin", ORIGIN], ["x-csrf-token", s.csrf], ["content-type", "application/json"]], "{}");
    expect([ex.status, JSON.parse(ex.body).code]).toEqual([403, "2fa_setup_required"]);
    const key = await enrolLocally(srv!);
    const half = await publicSession(srv!);
    const j = await pub("GET", "/api/conversations", [["Cookie", half.cookie]]);
    expect(existsSync(join(dir, "twofa-skipped"))).toBe(false); // the choice ends with enrolment, however it was done
    expect(j.status).toBe(403);
    expect(JSON.parse(j.body).error).toBe("2fa_required");
    const full = await publicSession(srv!, key);
    expect((await pub("GET", "/api/conversations", [["Cookie", full.cookie]])).status).toBe(200);
  });
  it("after enrolling locally: the public link alone gets nothing until the code; then the owner's routes work", async () => {
    await start();
    const key = await enrolLocally(srv!);
    const half = await publicSession(srv!);
    // Every route a signed-in browser could use refuses before the code, not only the ones the page calls (QA).
    for (const p of ["/api/conversations", "/api/conversations/general/messages", "/api/conversations/general", "/api/search?q=a", "/api/files/f_aaaaaaaaaaaaaaaaaaaaaa", "/api/agents", "/api/events", "/api/vault", "/api/audit", "/api/settings"]) {
      expect([403, 404], p).toContain((await pub("GET", p, [["Cookie", half.cookie]])).status);
      expect((await pub("GET", p, [["Cookie", half.cookie]])).body, p).not.toMatch(/"messages"|"conversations"|"agents"/);
    }
    expect((await pub("POST", "/api/conversations/general/messages", [["Cookie", half.cookie], ["Origin", ORIGIN], ["x-csrf-token", half.csrf], ["content-type", "application/json"]], JSON.stringify({ text: "x", clientMessageId: "h1" }))).status).toBe(403);
    const full = await publicSession(srv!, key);
    expect((await pub("GET", "/api/conversations", [["Cookie", full.cookie]])).status).toBe(200);
    // D85: the owner who passed two-step has the same rights here as on this computer.
    const owner = (m: string, p: string, body?: string) => pub(m, p, [["Cookie", full.cookie], ["Origin", ORIGIN], ["x-csrf-token", full.csrf], ["content-type", "application/json"]], body);
    for (const p of ["/api/peers", "/api/external", "/api/system/vm", "/api/invites"]) expect((await owner("GET", p)).status, p).toBe(200);
    const made = await owner("POST", "/api/invites", JSON.stringify({ email: "guest@example.com" }));
    expect(made.status).toBe(201);
    expect((await owner("DELETE", `/api/invites/${JSON.parse(made.body).id as string}`)).status).toBe(204);
  });
  it("D94 (lead): local or public is the listener a request came in on, never its source address: from 127.0.0.1 the public listener still asks the owner for the code, and gives no vault or browser without a session", async () => {
    await start();
    const key = await enrolLocally(srv!);
    expect(new URL(srv!.publicListenUrl!).hostname).toBe("127.0.0.1"); // every request below comes from loopback, as a tunnel's does
    for (const p of ["/api/vault", "/api/agents/a1/browser/live", "/api/conversations"]) expect([p, (await pub("GET", p)).status]).toEqual([p, 401]);
    const half = await publicSession(srv!);
    for (const p of ["/api/vault", "/api/agents/a1/browser/live"]) {
      const r = await pub("GET", p, [["Cookie", half.cookie]]);
      expect([p, r.status, JSON.parse(r.body).error]).toEqual([p, 403, "2fa_required"]);
    }
    expect(JSON.parse((await pub("GET", "/api/session", [["Cookie", half.cookie]])).body)).toMatchObject({ publicAddress: true, secondFactorRequired: true, secondFactorPassed: false });
    const full = await publicSession(srv!, key);
    expect((await pub("GET", "/api/vault", [["Cookie", full.cookie]])).status).toBe(200);
  });
  it("D85: the public deny list is exactly this; any change shows up in review", () => {
    expect(PUBLIC_DENY).toEqual(["/api/test", "/api/fleet", "/api/local-signin", "/api/2fa/reset", "/api/2fa/setup-code", "/api/2fa/local-enroll", "/api/2fa/local-confirm", "/api/2fa/local-status", "/api/cloud/device", "/api/local/drain", "/api/local/stop", "/api/owner/password/reset"]);
  });
  it("D85: every route taken off the deny list: a half-signed-in owner is refused and the owner who passed two-step gets through (members: member-google-only)", async () => {
    await start();
    const key = await enrolLocally(srv!);
    const full = await publicSession(srv!, key);
    const half = await publicSession(srv!); // after the full one: passing the code ends other unpassed sessions
    const h = (w: { cookie: string; csrf: string }): Array<[string, string]> => [["Cookie", w.cookie], ["Origin", ORIGIN], ["x-csrf-token", w.csrf], ["content-type", "application/json"]];
    const opened = M1_ROUTES.filter((r) => ["/api/invites", "/api/system/vm", "/api/peers", "/api/external"].some((d) => r.pattern === d || r.pattern.startsWith(`${d}/`)));
    expect(opened.length).toBeGreaterThan(5);
    const gets = opened.filter((r) => r.method === "GET" && !r.pattern.includes(":"));
    expect(gets.length).toBeGreaterThanOrEqual(4);
    for (const r of opened) {
      const path = r.pattern.replace(/:[A-Za-z]+/g, "x");
      const body = r.method === "GET" ? undefined : "{}";
      const a = await pub(r.method, path, h(half), body);
      expect([r.method, r.pattern, a.status, JSON.parse(a.body || "{}").error]).toEqual([r.method, r.pattern, 403, "2fa_required"]);
    }
    // D98: the pairing store is wired now, so the invite list answers 200 like the rest (the 501 for "no record wired" is the route test's).
    for (const r of gets) expect((await pub(r.method, r.pattern, h(full))).status, r.pattern).toBe(200);
  });
  it("publicAddress comes from the listener the request came in on; a local request can't claim it with Host or X-Forwarded-*", async () => {
    await start();
    const key = await enrolLocally(srv!);
    const full = await publicSession(srv!, key);
    expect((JSON.parse((await pub("GET", "/api/session", [["Cookie", full.cookie]])).body) as { publicAddress?: boolean }).publicAddress).toBe(true);
    // Locally, with every header a proxy might set saying "public": still false.
    const link = await (await fetch(`${srv!.url}/api/local-signin/new`, { method: "POST", headers: { authorization: `Bearer ${token()}` } })).json() as { link: string };
    const cookie = ((await fetch(link.link, { redirect: "manual" })).headers.get("set-cookie") ?? "").split(";")[0]!;
    const u = new URL(srv!.url);
    const local = await raw(srv!.url, "GET", "/api/session", [["Host", u.host], ["Cookie", cookie], ["X-Forwarded-Host", HOST], ["X-Forwarded-Proto", "https"], ["X-Forwarded-For", "192.0.2.10"], ["CF-Connecting-IP", "192.0.2.10"], ["Forwarded", `host=${HOST};proto=https`]]);
    expect(local.status).toBe(200);
    expect((JSON.parse(local.body) as Record<string, unknown>)["publicAddress"]).toBe(false);
  });
  it("a public link works once, only on the public listener; a public session cookie means nothing locally", async () => {
    await start();
    const link = new URL(await publicLink(srv!));
    expect((await raw(srv!.url, "GET", link.pathname + link.search, [["Host", "127.0.0.1"]])).status).toBe(404);
    expect((await pub("GET", link.pathname + link.search)).status).toBe(303);
    expect((await pub("GET", link.pathname + link.search)).status).toBe(401);
    const key = await enrolLocally(srv!);
    const s = await publicSession(srv!, key);
    expect((await raw(srv!.url, "GET", "/api/conversations", [["Host", "127.0.0.1"], ["Cookie", s.cookie]])).status).toBe(401);
  });
});

describe("the relay's client address", () => {
  it("a public request without one is refused (no shared rate-limit bucket); HSTS is sent there and not locally", async () => {
    await start();
    const none = await raw(srv!.publicListenUrl!, "GET", "/api/health", [["Host", HOST]]);
    expect(none.status).toBe(400);
    expect(JSON.parse(none.body).code).toBe("no_client_address");
    expect((await raw(srv!.publicListenUrl!, "GET", "/api/health", [["Host", HOST], ["CF-Connecting-IP", "not an ip"]])).status).toBe(400);
    const ok = await pub("GET", "/api/health");
    expect(ok.status).toBe(200);
    expect(ok.headers["strict-transport-security"]).toMatch(/max-age=\d+/);
    for (const h of ["content-security-policy", "x-frame-options", "referrer-policy"]) expect(ok.headers[h]).toBeDefined();
    expect(ok.headers["referrer-policy"]).toBe("no-referrer");
    expect((await raw(srv!.url, "GET", "/api/health", [["Host", "127.0.0.1"]])).headers["strict-transport-security"]).toBeUndefined();
  });
  it("is read on the public listener only; a forged header on the local listener is ignored", async () => {
    await start();
    // #1660 [automapal-orcie-be-4]: seen through the session the public sign-in makes, read back in GET /api/me/sessions on this
    // computer (the public listener hides the address). The audit row carries no address (#1660 rule).
    const link = new URL(await publicLink(srv!));
    expect((await pub("GET", link.pathname + link.search, [["CF-Connecting-IP", "203.0.113.7"]])).status).toBe(303);
    // Local: the header is never used (the sign-in rate limit's client is the socket's own address), and a one-time link that
    // comes with one is not a local request, so it signs nobody in.
    expect((await raw(srv!.url, "GET", "/api/health", [["Host", "127.0.0.1"], ["CF-Connecting-IP", "198.51.100.9"]])).status).toBe(200);
    const mint = async () => new URL((await (await fetch(`${srv!.url}/api/local-signin/new`, { method: "POST", headers: { authorization: `Bearer ${token()}` } })).json() as { link: string }).link);
    const forged = await mint();
    expect((await raw(srv!.url, "GET", forged.pathname + forged.search, [["Host", forged.host], ["CF-Connecting-IP", "198.51.100.9"]])).status).not.toBe(303);
    const l = await mint();
    const signed = await raw(srv!.url, "GET", l.pathname + l.search, [["Host", l.host]]);
    expect(signed.status).toBe(303);
    const mine = await raw(srv!.url, "GET", "/api/me/sessions", [["Host", l.host], ["Cookie", cookieOf(signed)]]);
    expect(mine.status).toBe(200);
    const ips = (JSON.parse(mine.body) as { sessions: Array<{ ip: string | null; current: boolean }> }).sessions.map((s) => [s.ip, s.current]);
    expect(ips).toContainEqual(["203.0.113.7", false]);
    expect(ips).toContainEqual(["127.0.0.1", true]);
    expect(JSON.stringify(ips)).not.toContain("198.51.100.9");
    const files = ["orcie.db", "orcie.db-wal"].map((f) => { try { return readFileSync(join(dir, f)); } catch { return Buffer.alloc(0); } });
    expect(files.some((f) => f.includes(Buffer.from("from 203.0.113.7")))).toBe(false);
  });
});

describe("Google sign-in on the public address", () => {
  /** The fake issuer, recording what each authorize request asked for, so the test can play the user at Google. */
  async function startWithGoogle() {
    const fake = createFakeIdp({ now: () => new Date() });
    const asked = new Map<string, { clientId: string; redirectUri: string; nonce: string; codeChallenge: string }>();
    const idp: IdentityProvider = { ...fake, authorizeUrl: (p) => { asked.set(p.state, p); return fake.authorizeUrl(p); } };
    const c = openFileCredentials(dir, "default");
    c.put("signin", "google-client-id", "123-abc.apps.googleusercontent.com"); c.put("signin", "google-client-secret", "GOCSPX-secretvalue");
    srv = await startServer({ port: 0, dataDir: dir, serverKeyPath: join(keyDir, "automapal-orcie", "server.key"), publicHost: HOST, publicPort: 0, googleIdp: idp });
    /** Starts on the public listener and comes back from "Google" as this person; returns the callback's response. */
    const signIn = async (sub: string, email: string) => {
      const st = await pub("GET", "/api/auth/google/start");
      expect(st.status).toBe(302);
      const pre = String([st.headers["set-cookie"]].flat().find((x) => String(x).startsWith("__Host-orcie_pre=")) ?? "").split(";")[0]!;
      expect(pre).not.toBe("");
      const state = new URL(String(st.headers["location"]), ORIGIN).searchParams.get("state")!;
      const a = asked.get(state)!;
      expect(a.redirectUri).toBe(`${ORIGIN}/api/auth/google/callback`);
      const code = fake.issue({ clientId: a.clientId, redirectUri: a.redirectUri, challenge: a.codeChallenge, nonce: a.nonce, sub, email, verified: true });
      return pub("GET", `/api/auth/google/callback?${new URLSearchParams({ code, state })}`, [["Cookie", pre]]);
    };
    return { signIn };
  }
  it("the relay's session mark: an approved member's responses carry orcie-auth, a pending person's don't (members were rate-limited as strangers)", async () => {
    const { signIn } = await startWithGoogle();
    const r = await signIn("member-sub-2", "mei@example.com");
    const cookie = String([r.headers["set-cookie"]].flat().find((x) => String(x).startsWith("__Host-sid=")) ?? "").split(";")[0]!;
    expect(cookie).not.toBe("");
    const mark = async () => (await pub("GET", "/api/conversations", [["Cookie", cookie]])).headers["orcie-auth"];
    /** Whether a body-carrying request gets the early 100 Continue (lets the relay pass a body over 256 KB). */
    const continued = () => new Promise<boolean>((resolve, reject) => {
      const u = new URL(srv!.publicListenUrl!);
      let got = false;
      const r = request({ host: u.hostname, port: Number(u.port), method: "POST", path: "/api/nothing-here", setHost: false, headers: { host: HOST, origin: ORIGIN, "cf-connecting-ip": "192.0.2.10", "content-type": "application/json", "content-length": "2", cookie } }, (res) => { res.resume(); res.on("end", () => resolve(got)); });
      r.on("continue", () => { got = true; });
      r.on("error", reject); r.end("{}");
    });
    expect(await continued()).toBe(false);
    expect(await mark()).toBeUndefined(); // pending: still counted as no session at the relay
    const ppl = openSqlitePeople(dir, "default", new Date());
    const id = ppl.bySub("member-sub-2")!.id;
    ppl.deny(id, new Date(Date.now() + 86_400_000));
    expect(await mark()).toBeUndefined(); // denied: still not approved
    ppl.clearDenial(id);
    ppl.setState(id, "approved", new Date());
    expect(await mark()).toBe("session");
    expect((await pub("GET", "/api/session", [["Cookie", cookie]])).headers["orcie-auth"]).toBe("session");
    expect(await continued()).toBe(true); // intended: approved members upload files
    ppl.setState(id, "disabled", new Date());
    expect(await mark()).toBeUndefined(); // removed (disabled): its old cookie loses the mark on the very next response
    // An early 100 Continue (the relay's sign to let a body past 256 KB) also goes to approved members: they attach files.
    expect((await pub("GET", "/api/conversations")).headers["orcie-auth"]).toBeUndefined(); // a stranger
  });

  it("a person who isn't the owner becomes a pending request there: a member session with no grants (D78 part b)", async () => {
    const { signIn } = await startWithGoogle();
    const r = await signIn("member-sub-1", "ada@example.com");
    expect(r.status).toBe(302);
    expect(r.headers["location"]).toBe("/");
    expect([r.headers["set-cookie"]].flat().some((x) => String(x).startsWith("__Host-sid="))).toBe(true);
  });
});

describe("D85: first-time two-step setup on the public address", () => {
  const issue = async (s: RunningServer) => {
    const r = await fetch(`${s.url}/api/2fa/setup-code`, { method: "POST", headers: { authorization: `Bearer ${token()}` } });
    return { status: r.status, body: (await r.json()) as { code?: string; expiresAt?: string } };
  };
  const hdr = (s: { cookie: string; csrf: string }): Array<[string, string]> => [["Cookie", s.cookie], ["Origin", ORIGIN], ["x-csrf-token", s.csrf], ["content-type", "application/json"]];
  const enrolPublic = (s: { cookie: string; csrf: string }, setupCode: string) => pub("POST", "/api/2fa/enroll", hdr(s), JSON.stringify({ setupCode }));

  it("a valid code starts enrolment once; the same session confirms and gets recovery codes; another session or a second use is refused", async () => {
    await start();
    const a = await publicSession(srv!), other = await publicSession(srv!);
    const { status, body } = await issue(srv!);
    expect(status).toBe(200);
    expect(body.code).toMatch(/^[A-HJ-KM-NP-Z2-9]{4}-[A-HJ-KM-NP-Z2-9]{4}$/);
    const e = await enrolPublic(a, body.code!.toLowerCase()); // case does not matter
    expect(e.status).toBe(200);
    const secret = base32Decode(JSON.parse(e.body).secret as string);
    expect((await enrolPublic(other, body.code!)).status).toBe(403); // used once
    expect((await pub("POST", "/api/2fa/confirm", hdr(other), JSON.stringify({ code: codeAt(secret, Math.floor(Date.now() / 30_000)) }))).status).toBe(403); // not the session that started it
    const c = await pub("POST", "/api/2fa/confirm", hdr(a), JSON.stringify({ code: codeAt(secret, Math.floor(Date.now() / 30_000)) }));
    expect(c.status).toBe(200);
    expect(JSON.parse(c.body).recoveryCodes).toHaveLength(10);
    // From then on the public address needs the code, and nothing can enrol again.
    expect((await issue(srv!)).status).toBe(409);
    const fresh = await publicSession(srv!);
    expect((await pub("GET", "/api/conversations", [["Cookie", fresh.cookie]])).status).toBe(403);
    expect((await enrolPublic(fresh, "AAAA-AAAA")).status).not.toBe(200);
  });

  it("recovery codes pass on the public address once each, and the codes are not readable again", async () => {
    await start();
    const a = await publicSession(srv!);
    const { body } = await issue(srv!);
    const secret = base32Decode(JSON.parse((await enrolPublic(a, body.code!)).body).secret as string);
    const c = await pub("POST", "/api/2fa/confirm", hdr(a), JSON.stringify({ code: codeAt(secret, Math.floor(Date.now() / 30_000)) }));
    const codes = JSON.parse(c.body).recoveryCodes as string[];
    const s1 = await publicSession(srv!);
    expect((await pub("POST", "/api/2fa/verify", hdr(s1), JSON.stringify({ recoveryCode: codes[0] }))).status).toBe(204);
    const s2 = await publicSession(srv!);
    const again = await pub("POST", "/api/2fa/verify", hdr(s2), JSON.stringify({ recoveryCode: codes[0] }));
    expect(again.status).not.toBe(204);
    const v2 = await pub("POST", "/api/2fa/verify", hdr(s2), JSON.stringify({ recoveryCode: codes[1] }));
    expect(v2.status).toBe(204);
    const left = JSON.parse((await pub("GET", "/api/2fa", [["Cookie", cookieOf(v2) || s2.cookie]])).body);
    expect(left).toEqual({ recoveryCodesLeft: 8 });
  });

  it("the sixth wrong code from one address is refused, even a correct one after that", async () => {
    await start();
    const a = await publicSession(srv!);
    const { body } = await issue(srv!);
    for (let i = 0; i < 5; i++) expect((await enrolPublic(a, "ZZZZ-ZZZ" + i)).status).toBe(403);
    const sixth = await enrolPublic(a, body.code!);
    expect(sixth.status).toBe(429);
  });

  it("the code stops working after 10 minutes, and a new code replaces the old one", async () => {
    let now = Date.now();
    srv = await startServer({ port: 0, dataDir: dir, serverKeyPath: join(keyDir, "automapal-orcie", "server.key"), publicHost: HOST, publicPort: 0, clock: { now: () => new Date(now) } });
    const a = await publicSession(srv!);
    const old = (await issue(srv!)).body.code!;
    now += 10 * 60_000 - 1;
    const stillOk = await issue(srv!); // a second code replaces the first
    expect((await enrolPublic(a, old)).status).toBe(403);
    now += 10 * 60_000; // past the second code's end
    const b = await publicSession(srv!);
    expect((await enrolPublic(b, stillOk.body.code!)).status).toBe(403);
  });

  it("only the machine can ask for a code: not from the public address, not without the service token", async () => {
    await start();
    const viaTunnel = await pub("POST", "/api/2fa/setup-code", [["Authorization", `Bearer ${token()}`], ["Origin", ORIGIN]]);
    expect(viaTunnel.status).toBe(404);
    const none = await fetch(`${srv!.url}/api/2fa/setup-code`, { method: "POST" });
    expect(none.status).toBe(401);
    const s = await publicSession(srv!);
    expect((await pub("POST", "/api/2fa/setup-code", hdr(s))).status).toBe(404);
  });

  it("on this computer's own page enrolment still needs no code", async () => {
    await start();
    const key = await enrolLocally(srv!);
    expect(key.length).toBeGreaterThan(8);
  });

  it("D94 (lead): a headless install's first sign-in comes through the public address: that first device is new, so its first sensitive action raises the notice; dismissed once, it stays gone", async () => {
    await start();
    const a = await publicSession(srv!);
    const { body } = await issue(srv!);
    const secret = base32Decode(JSON.parse((await enrolPublic(a, body.code!)).body).secret as string);
    const c = await pub("POST", "/api/2fa/confirm", hdr(a), JSON.stringify({ code: codeAt(secret, Math.floor(Date.now() / 30_000)) }));
    expect(c.status).toBe(200);
    const cookie = cookieOf(c) || a.cookie;
    const csrf = (JSON.parse((await pub("GET", "/api/session", [["Cookie", cookie]])).body) as { csrfToken: string }).csrfToken;
    const s = { cookie, csrf };
    expect((await pub("POST", "/api/invites", hdr(s), JSON.stringify({ email: "guest@example.com" }))).status).toBe(201);
    const open = async () => (JSON.parse((await pub("GET", "/api/notices", [["Cookie", s.cookie]])).body) as { notices: Array<{ id: number; action: string; deviceId?: string }> }).notices;
    const n = await open();
    expect(n.map((x) => x.action)).toEqual(["invite_created"]);
    const mine = (JSON.parse((await pub("GET", "/api/sessions", [["Cookie", s.cookie]])).body) as { sessions: Array<{ id: string; current: boolean }> }).sessions.find((x) => x.current)!;
    expect(n[0]!.deviceId).toBe(mine.id);
    expect((await pub("POST", `/api/notices/${n[0]!.id}/dismiss`, hdr(s))).status).toBe(204);
    expect(await open()).toEqual([]);
  });
});

describe("D94: the cookies on the public address, pinned", () => {
  it("the session cookie is __Host-, Secure, HttpOnly, SameSite=Strict, Path=/, no Domain; the device cookie is __Host-, Secure, HttpOnly, Lax", async () => {
    const s = await start();
    const link = new URL(await publicLink(s));
    const r = await pub("GET", link.pathname + link.search);
    expect(r.status).toBe(303);
    const set = [r.headers["set-cookie"]].flat().map(String);
    const sid = set.find((c) => c.startsWith("__Host-sid="))!;
    expect(sid).toMatch(/^__Host-sid=[A-Za-z0-9_-]{43}; Path=\/; HttpOnly; SameSite=Strict; Max-Age=\d+; Secure$/);
    const dev = set.find((c) => c.startsWith("__Host-orcie_dev="))!;
    expect(dev).toMatch(/^__Host-orcie_dev=[A-Za-z0-9_-]{43}; Path=\/; HttpOnly; SameSite=Lax; Max-Age=34560000; Secure$/);
    for (const c of set) expect(c).not.toMatch(/domain=/i);
    expect(set.every((c) => c.startsWith("__Host-"))).toBe(true);
  });
});
