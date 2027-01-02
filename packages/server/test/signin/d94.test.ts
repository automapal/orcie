// D94: one Google sign-in (plus the owner's code), then nothing asks again. Server side.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ownerSession } from "../../test-support/browser-auth.js";
import { openSqlitePeople, OWNER_ID } from "../../src/adapters/sqlite-people.js";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { createFakeIdp, createGoogleIdp, type IdentityProvider } from "../../src/adapters/google-idp.js";
import { openFileCredentials } from "../../src/adapters/file-credentials.js";
import { openSqliteSigninSources } from "../../src/adapters/sqlite-signin-sources.js";
import { safeReturn } from "../../src/domain/return-path.js";
import { noticeName } from "../../src/domain/sensitive.js";

let dir = "", srv: RunningServer | undefined;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "orcie-d94-")); });
afterEach(async () => { await srv?.stop(); srv = undefined; rmSync(dir, { recursive: true, force: true }); });

type S = { cookie: string; csrf: string };
const token = () => readFileSync(join(dir, "service-token"), "utf8").trim();
async function login(as: { as: "owner" } | { as: "person"; email: string }): Promise<S> {
  const l = await fetch(`${srv!.url}/api/test/login`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token()}` }, body: JSON.stringify(as) });
  const cookie = (l.headers.get("set-cookie") ?? "").split(";")[0]!;
  const csrf = ((await (await fetch(`${srv!.url}/api/session`, { headers: { cookie } })).json()) as { csrfToken: string }).csrfToken;
  return { cookie, csrf };
}
const call = (s: S, method: string, path: string, body?: unknown) =>
  fetch(`${srv!.url}${path}`, { method, headers: { "content-type": "application/json", cookie: s.cookie, "x-csrf-token": s.csrf }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
const json = async (r: Response) => (await r.json()) as Record<string, any>;
async function boot(ownerEmail?: string) {
  if (ownerEmail) { const p = openSqlitePeople(dir, "default", new Date()); p.setSub(OWNER_ID, "1234567890", ownerEmail); }
  srv = await startServer({ port: 0, dataDir: dir, testLogin: true });
}
/** A signed-in person the owner approved with `role`; their own session. */
async function person(owner: S, email: string, role: "member" | "viewer"): Promise<S> {
  const s = await login({ as: "person", email });
  const id = ((await json(await call(owner, "GET", "/api/people"))).people as Array<{ id: string; email: string }>).find((p) => p.email === email)!.id;
  expect((await call(owner, "POST", `/api/people/${id}/approve`, { role, canSend: role === "member" })).status).toBe(200);
  return s;
}

describe("D94: the owner's code is asked once, at sign-in; nothing after it", () => {
  it("an enrolled owner's new session is stopped until the code is entered, on every owner route; after it, nothing asks again", async () => {
    await boot();
    const passed = await ownerSession(srv!.url, dir, true); // enrolls and passes
    const fresh = await login({ as: "owner" });              // a new device: Google done, the code not yet
    const routes: Array<[string, string, unknown]> = [
      ["POST", "/api/vault", { service: "GitHub", account: "a", secret: "s3cret-value", url: "https://github.com/login" }],
      ["POST", "/api/invites", { email: "a@x.org" }],
      ["PUT", "/api/system/vm", { cpus: 2, memGiB: 4, diskGiB: 40 }],
      ["POST", "/api/cloud/register", {}],
      ["GET", "/api/people", undefined],
    ];
    for (const [m, p, b] of routes) {
      const r = await call(fresh, m, p, b);
      expect([p, r.status, (await json(r)).error]).toEqual([p, 403, "2fa_required"]);
    }
    // The session body is open, and says the code is still needed.
    expect(await json(await call(fresh, "GET", "/api/session"))).toMatchObject({ secondFactorRequired: true, secondFactorPassed: false });
    // The session that passed it reaches every one of them without another prompt.
    for (const [m, p, b] of routes) {
      const r = await call(passed, m, p, b);
      expect([p, r.status === 403 ? (await json(r)).error : "ok"]).toEqual([p, "ok"]);
    }
  });

  it("a member signs in with Google alone: never asked for a code, even once the owner has one", async () => {
    await boot();
    const owner = await ownerSession(srv!.url, dir, true);
    const mia = await person(owner, "mia@example.com", "member");
    const body = await json(await call(mia, "GET", "/api/session"));
    expect(body).toMatchObject({ role: "member", secondFactorRequired: false, secondFactorPassed: true });
    const r = await call(mia, "GET", "/api/conversations");
    expect(r.status).toBe(200);
  });

  it("no route on this server answers 2fa_required except the sign-in step itself and D99's name claim", () => {
    const src = readFileSync(join(__dirname, "../../src/adapters/http/server.ts"), "utf8");
    // The public listener's and the local listener's sign-in step, and D99's claim route (lead: the claim and unlink routes
    // need a session that passed the second factor).
    expect(src.match(/2fa_required/g)?.length).toBe(3);
    expect(src).toMatch(/if \(!session!\.passed && twofa\.required\(\)\) \{ req\.resume\(\); return send\(res, 403, \{ error: "2fa_required" \}\); \}/);
    expect(src).not.toMatch(/browserTwoFactorOk|reauth_required/);
  });
});

describe("D94: GET /api/session says who is signed in; the owner also sees the owner and the cloud", () => {
  it("the owner gets me, owner and cloud (not connected: name null)", async () => {
    await boot("owner@example.com");
    const o = await login({ as: "owner" });
    const b = await json(await call(o, "GET", "/api/session"));
    expect(b["me"]).toEqual({ email: "owner@example.com", role: "owner" });
    expect(b["owner"]).toEqual({ email: "owner@example.com" });
    expect(b["cloud"]).toEqual({ name: null, email: null, linked: false });
  });

  it("a member and a viewer get only their own address: no owner or cloud key, no other address anywhere", async () => {
    await boot("owner@example.com");
    const o = await login({ as: "owner" });
    for (const [email, role] of [["mia@example.com", "member"], ["vic@example.com", "viewer"]] as const) {
      const s = await person(o, email, role);
      const r = await call(s, "GET", "/api/session");
      const raw = await r.text();
      const b = JSON.parse(raw) as Record<string, unknown>;
      expect(b["me"]).toEqual({ email, role: role === "viewer" ? "member" : role }); // D3667 §7 C: a viewer is a member [automapal-orcie-be-2]
      expect(Object.keys(b)).not.toContain("owner");
      expect(Object.keys(b)).not.toContain("cloud");
      expect(raw.match(/[^"\s]+@[^"\s]+/g)).toEqual([email]);
    }
  });

  it("an owner with no Google bound gets no me or owner key (nothing to show), but still the cloud line", async () => {
    await boot();
    const b = await json(await call(await login({ as: "owner" }), "GET", "/api/session"));
    expect(b["me"]).toBeUndefined();
    expect(b["owner"]).toBeUndefined();
    expect(b["cloud"]).toEqual({ name: null, email: null, linked: false });
  });
});

describe("D94: Google's account chooser and the return path", () => {
  it("the Google start URL asks Google to show the account chooser", () => {
    const u = new URL(createGoogleIdp().authorizeUrl({ clientId: "c", redirectUri: "http://127.0.0.1:1/cb", state: "s", nonce: "n", codeChallenge: "x" }));
    expect(u.searchParams.get("prompt")).toBe("select_account");
  });

  it("safeReturn: a dot segment in the path (also %2e, any case) lands on /; double-encoded or in the query or fragment is kept (QA)", () => {
    for (const bad of ["/./api/x", "/a/../api/x", "/.", "/..", "/%2e/api/x", "/%2E/api", "/%2e%2e/api/x", "/a/%2E%2e/b", "/x/.%2e/", "/x/./"]) expect([bad, safeReturn(bad)]).toEqual([bad, "/"]);
    for (const ok of ["/%252e/x", "/%252e%252e/x", "/x?a=/../", "/x#/./y", "/x?a=%2e%2e", "/a.b/c..d/.e", "/settings"]) expect([ok, safeReturn(ok)]).toEqual([ok, ok]);
  });

  it("safeReturn keeps a same-site path and turns everything else into /", () => {
    for (const ok of ["/", "/settings", "/c/room_1?x=1#m-3", "/people/p_1"]) expect(safeReturn(ok)).toBe(ok);
    for (const bad of [null, undefined, "", "settings", "//evil.example", "/\\evil.example", "/\\/evil.example", "https://evil.example/", "/%2F%2Fevil.example",
      "/%5Cevil.example", "/a%0d%0aSet-Cookie:x=1", "/a\r\nSet-Cookie: x", "/ spaced", "/caf\u00e9", "/api/auth/google/start", "/api", "/api?x", `/${"a".repeat(600)}`, "javascript:alert(1)"]) {
      expect([bad, safeReturn(bad)]).toEqual([bad, "/"]);
    }
  });

  it("a sign-in lands on the path the page asked for, and a foreign one lands on /", async () => {
    const fake = createFakeIdp({ now: () => new Date() });
    const asked = new Map<string, { clientId: string; redirectUri: string; nonce: string; codeChallenge: string }>();
    const idp: IdentityProvider = { ...fake, authorizeUrl: (p) => { asked.set(p.state, p); return fake.authorizeUrl(p); } };
    const c = openFileCredentials(dir, "default");
    c.put("signin", "google-client-id", "123-abc.apps.googleusercontent.com"); c.put("signin", "google-client-secret", "GOCSPX-secretvalue");
    srv = await startServer({ port: 0, dataDir: dir, googleIdp: idp });
    const signIn = async (ret: string) => {
      const st = await fetch(`${srv!.url}/api/auth/google/start?return=${encodeURIComponent(ret)}`, { redirect: "manual" });
      const pre = (st.headers.getSetCookie().find((x) => x.startsWith("orcie_pre=")) ?? "").split(";")[0]!;
      const state = new URL(st.headers.get("location")!, srv!.url).searchParams.get("state")!;
      const a = asked.get(state);
      if (!a) throw new Error(`start went to ${st.status} ${st.headers.get("location")}`);
      const code = fake.issue({ clientId: a.clientId, redirectUri: a.redirectUri, challenge: a.codeChallenge, nonce: a.nonce, sub: "42", email: "mia@example.com", verified: true });
      const cb = await fetch(`${srv!.url}/api/auth/google/callback?${new URLSearchParams({ code, state })}`, { redirect: "manual", headers: { cookie: pre } });
      return cb.headers.get("location");
    };
    expect(await signIn("/c/room_1")).toBe("/c/room_1");
    expect(await signIn("//evil.example/x")).toBe("/");
    expect(await signIn("/\\evil.example")).toBe("/");
  });
});

describe("D94: GET /api/connect/name, the Connect screen's inline check", () => {
  it("free, taken, reserved and invalid; only the owner; 30 a minute per session", async () => {
    await boot("owner@example.com");
    const o = await login({ as: "owner" });
    const ask = async (s: S, name: string) => { const r = await call(s, "GET", `/api/connect/name?name=${encodeURIComponent(name)}`); return [r.status, r.status === 404 ? undefined : await json(r)]; };
    expect(await ask(o, "freebird")).toEqual([200, { name: "freebird", available: true }]);
    srv!.testCloudNames!.take("takenone");
    expect(await ask(o, "takenone")).toEqual([200, { name: "takenone", available: false, reason: "taken" }]);
    expect(await ask(o, "admin")).toEqual([200, { name: "admin", available: false, reason: "reserved" }]);
    expect(await ask(o, "No_Way")).toEqual([200, { name: "No_Way", available: false, reason: "invalid" }]);
    const mia = await person(o, "mia@example.com", "member");
    expect((await ask(mia, "freebird"))[0]).toBe(404);
    for (let i = 0; i < 26; i++) expect((await ask(o, `name${i}x`))[0]).toBe(200);
    expect((await ask(o, "onemore"))[0]).toBe(429);
    expect((await ask(await login({ as: "owner" }), "onemore"))[0]).toBe(200); // per session
  });
});

describe("D94: Connect is one Google sign-in; the nonce belongs to the local owner session that pressed Connect", () => {
  let nowMs = 0;
  async function world(o: { ownerSub?: string; visitor?: "pending" | "denied" | "approved" | "disabled" } = {}) {
    nowMs = Date.now();
    if (o.ownerSub) { const p = openSqlitePeople(dir, "default", new Date()); p.setSub(OWNER_ID, o.ownerSub, "old@example.com"); }
    // D110: a person already holding the Google account the owner approves with (sub 111): the owner's own earlier visit, or a member.
    if (o.visitor) {
      const p = openSqlitePeople(dir, "default", new Date());
      const v = p.create({ displayName: "Visitor", email: "owner@example.com", googleSub: "111" }, new Date());
      p.markRequested(v.id, new Date());
      if (o.visitor === "denied") p.deny(v.id, new Date(Date.now() + 86_400_000));
      if (o.visitor === "approved" || o.visitor === "disabled") p.setState(v.id, o.visitor, new Date());
      p.close();
    }
    srv = await startServer({ port: 0, dataDir: dir, testLogin: true, clock: { now: () => new Date(nowMs) } });
    const owner = await login({ as: "owner" });
    const cloudOf = async (s: S) => { nowMs += 2500; return json(await call(s, "GET", "/api/cloud")); };
    /** After Google's return the instance claims the name; the first claim is approved at once, but a poll later. */
    const settled = async (s: S) => { let c = await cloudOf(s); for (let i = 0; i < 40 && c["nameState"] === "pending"; i++) { await new Promise((r) => setTimeout(r, 25)); c = await cloudOf(s); } return c; };
    const audits = async () => ((await json(await call(owner, "GET", "/api/audit"))).entries as Array<{ kind: string; detail: string }>);
    return { owner, cloudOf, settled, audits, names: srv.testCloudNames! };
  }

  it("Connect with a name: Google once, then registered, the name active, the owner bound by Google's sub, no confirm step", async () => {
    const w = await world();
    const start = await call(w.owner, "POST", "/api/cloud/register", { name: "alice" });
    expect(start.status).toBe(200);
    const approveUrl = new URL((await json(start)).approveUrl);
    expect(approveUrl.searchParams.get("t")).toMatch(/^[A-Za-z0-9_-]{43}$/);
    // What the instance signed and sent: the name and a 32-byte nonce of its own.
    expect(w.names.lastRegister()).toMatchObject({ name: "alice", nonce: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/), sig: expect.any(String) });
    expect(await w.cloudOf(w.owner)).toMatchObject({ registered: false, approveUrl: approveUrl.toString() });
    expect(w.names.approveConnect({ sub: "111222333", email: "owner@example.com" })).toBe(true);
    const after = await w.settled(w.owner);
    expect(after).toMatchObject({ registered: true, nameState: "active", name: "alice" });
    expect(after["approveUrl"]).toBeUndefined();
    const s = await json(await call(w.owner, "GET", "/api/session"));
    expect(s["owner"]).toEqual({ email: "owner@example.com" });
    expect(s["cloud"]).toEqual({ name: "alice.user.orcie.automapal.com", email: "owner@example.com", linked: true, account: "owner@example.com", nameState: "active", linkNotice: true }); // D84 step 3: until the owner dismisses it
    expect((await w.audits()).filter((e) => e.kind === "owner.linked")).toEqual([expect.objectContaining({ detail: "owner@example.com" })]);
    expect(w.names.lookup("alice")?.instanceId).toBe("inst_test");
  });

  it("D99: a claim the cloud hasn't approved never makes the name active (no address, no tunnel name)", async () => {
    const w = await world();
    w.names.hold(true);
    await call(w.owner, "POST", "/api/cloud/register", { name: "alice" });
    w.names.approveConnect({ sub: "111222333", email: "owner@example.com" });
    const c = await w.settled(w.owner);
    expect(c).toMatchObject({ registered: true, nameState: "pending", pendingName: "alice" });
    expect(c["name"]).toBeUndefined();
    expect(c["address"]).toBeUndefined();
    expect(w.names.lookup("alice")).toBeUndefined();
    expect((await w.audits()).some((e) => e.kind === "cloud.name_active")).toBe(false);
  });

  it("only the session that pressed Connect sees the link and collects the result; another owner session changes nothing", async () => {
    const w = await world();
    await call(w.owner, "POST", "/api/cloud/register", { name: "alice" });
    const other = await login({ as: "owner" });
    expect((await w.cloudOf(other))["approveUrl"]).toBeUndefined();
    w.names.approveConnect({ sub: "111222333", email: "owner@example.com" });
    expect(await w.cloudOf(other)).toMatchObject({ registered: false });
    expect(await w.cloudOf(other)).toMatchObject({ registered: false });
    expect(await w.cloudOf(w.owner)).toMatchObject({ registered: true });
  });

  const refusals: Array<[string, Parameters<NonNullable<RunningServer["testCloudNames"]>["approveConnect"]>[0], string]> = [
    ["a token carrying another nonce (a stranger's sign-in)", { sub: "999", email: "eve@example.com", over: { nonce: "x".repeat(43) } }, "token_invalid"],
    ["a token for another client id", { sub: "999", email: "eve@example.com", over: { aud: "other.apps.googleusercontent.com" } }, "token_invalid"],
    ["a token signed more than 10 minutes ago", { sub: "111", email: "owner@example.com", over: { iat: Math.floor(Date.now() / 1000) - 11 * 60 } }, "token_stale"],
    ["an unverified email", { sub: "111", email: "owner@example.com", verified: false }, "email_unverified"],
  ];
  for (const [what, p, code] of refusals) {
    it(`refuses ${what} (${code}): nothing bound, the cloud registration deleted`, async () => {
      const w = await world();
      await call(w.owner, "POST", "/api/cloud/register", { name: "alice" });
      w.names.approveConnect(p);
      const c = await w.cloudOf(w.owner);
      expect(c).toMatchObject({ registered: false, connectError: code });
      expect(w.names.lookup("alice")).toBeUndefined(); // the signed delete went out
      const s = await json(await call(w.owner, "GET", "/api/session"));
      expect(s["owner"]).toBeUndefined();
      expect((await w.audits()).some((e) => e.kind === "owner.linked")).toBe(false);
      // D99: no claim before the token check, not even a refused one.
      expect((await w.audits()).filter((e) => e.kind.startsWith("cloud.name_"))).toEqual([]);
    });
  }

  it("when the cloud doesn't take the delete at once, it stays queued (disconnect pending) and is retried", async () => {
    const w = await world();
    await call(w.owner, "POST", "/api/cloud/register", { name: "alice" });
    w.names.failDelete(true);
    w.names.approveConnect({ sub: "999", email: "eve@example.com", over: { nonce: "x".repeat(43) } });
    expect(await w.cloudOf(w.owner)).toMatchObject({ registered: false, connectError: "token_invalid", disconnectPending: true });
    expect(w.names.registered("inst_test")).toBe(true); // the delete is still owed
    expect(w.names.lookup("alice")).toBeUndefined(); // and no name was ever claimed for it
  });

  it("an owner already bound to another Google account is not replaced (owner_linked_elsewhere)", async () => {
    const w = await world({ ownerSub: "555" });
    await call(w.owner, "POST", "/api/cloud/register", { name: "alice" });
    w.names.approveConnect({ sub: "111", email: "owner@example.com" });
    expect(await w.cloudOf(w.owner)).toMatchObject({ registered: false, connectError: "owner_linked_elsewhere" });
    expect((await json(await call(w.owner, "GET", "/api/session")))["owner"]).toEqual({ email: "old@example.com" });
    expect(w.names.lookup("alice")).toBeUndefined();
  });

  it("D110: Connect takes over the owner's own pending or denied request with the same Google account, and binds the owner", async () => {
    for (const visitor of ["pending", "denied"] as const) {
      const w = await world({ visitor });
      await call(w.owner, "POST", "/api/cloud/register", { name: "alice" });
      w.names.approveConnect({ sub: "111", email: "owner@example.com" });
      expect([visitor, await w.settled(w.owner)]).toEqual([visitor, expect.objectContaining({ registered: true, name: "alice" })]);
      const p = openSqlitePeople(dir, "default", new Date());
      expect(p.get(OWNER_ID)!.googleSub).toBe("111");
      expect(p.list().map((x) => x.id)).toEqual([OWNER_ID]);
      p.close();
      expect((await w.audits()).filter((e) => e.kind === "owner.took_over_request").map((e) => e.detail)).toEqual([expect.stringContaining("by cloud connect")]);
      await srv!.stop(); srv = undefined; rmSync(dir, { recursive: true, force: true }); dir = mkdtempSync(join(tmpdir(), "orcie-d94-"));
    }
  });

  // #1672 criterion 5 [automapal-orcie-be-4]: the request Connect takes over goes with its stored sign-in groups, so no group row
  // can match that id again. Fails without dropPersonGroups in bindOwnerTo.
  it("#1672: Connect's takeover of the owner's own request clears that request's stored sign-in groups", async () => {
    const w = await world({ visitor: "pending" });
    const visitorId = openSqlitePeople(dir, "default", new Date()).bySub("111")!.id;
    const st = openSqliteSigninSources(dir, "default");
    st.setSigninGroups("acme--main", visitorId, ["eng"], new Date());
    st.setSigninGroups("acme--main", OWNER_ID, ["admins"], new Date());
    const groups = (id: string) => st.signinGroups(id).map((g) => `${g.source}:${g.group}`);
    try {
      expect(groups(visitorId)).toEqual(["acme--main:eng"]);
      await call(w.owner, "POST", "/api/cloud/register", { name: "alice" });
      w.names.approveConnect({ sub: "111", email: "owner@example.com" });
      expect(await w.settled(w.owner)).toMatchObject({ registered: true });
      expect((await w.audits()).some((e) => e.kind === "owner.took_over_request")).toBe(true);
      expect(groups(visitorId)).toEqual([]);
      expect(groups(OWNER_ID)).toEqual(["acme--main:admins"]); // only the request's
    } finally { st.close(); }
  });

  it("D110: Connect with a member's or a blocked person's Google account is refused with its own code; nothing is bound or removed", async () => {
    for (const [visitor, code] of [["approved", "google_account_is_member"], ["disabled", "google_account_disabled"]] as const) {
      const w = await world({ visitor });
      await call(w.owner, "POST", "/api/cloud/register", { name: "alice" });
      w.names.approveConnect({ sub: "111", email: "owner@example.com" });
      expect(await w.cloudOf(w.owner)).toMatchObject({ registered: false, connectError: code });
      const p = openSqlitePeople(dir, "default", new Date());
      expect(p.get(OWNER_ID)!.googleSub).toBeNull();
      expect(p.bySub("111")?.state).toBe(visitor);
      p.close();
      expect(w.names.lookup("alice")).toBeUndefined();
      expect((await w.audits()).some((e) => e.kind === "owner.took_over_request")).toBe(false);
      await srv!.stop(); srv = undefined; rmSync(dir, { recursive: true, force: true }); dir = mkdtempSync(join(tmpdir(), "orcie-d94-"));
    }
  });

  it("an owner bound earlier by a pairwise cloud sub is re-bound to Google's sub: owner.rebound records the kind, never the old value", async () => {
    const w = await world({ ownerSub: "cloud:pairwise-old-123" });
    await call(w.owner, "POST", "/api/cloud/register", { name: "alice" });
    w.names.approveConnect({ sub: "111", email: "owner@example.com" });
    expect(await w.settled(w.owner)).toMatchObject({ registered: true, name: "alice" });
    const rows = (await w.audits()).filter((e) => e.kind === "owner.rebound");
    expect(rows).toEqual([expect.objectContaining({ detail: "from a cloud pairwise sub to Google's sub" })]);
    expect(JSON.stringify(await w.audits())).not.toContain("pairwise-old-123");
    expect(openSqlitePeople(dir, "default", new Date()).get(OWNER_ID)!.googleSub).toBe("111");
  });

  it("a first bind or the same sub again writes no owner.rebound", async () => {
    for (const ownerSub of [undefined, "111"]) {
      const w = await world(ownerSub ? { ownerSub } : {});
      await call(w.owner, "POST", "/api/cloud/register", { name: "alice" });
      w.names.approveConnect({ sub: "111", email: "owner@example.com" });
      expect(await w.cloudOf(w.owner)).toMatchObject({ registered: true });
      expect((await w.audits()).filter((e) => e.kind === "owner.rebound")).toEqual([]);
      await srv!.stop(); srv = undefined; rmSync(dir, { recursive: true, force: true }); dir = mkdtempSync(join(tmpdir(), "orcie-d94-"));
    }
  });

  it("the same Google account again is fine; a name someone else took first ends the Connect with name_taken", async () => {
    const w = await world({ ownerSub: "111" });
    await call(w.owner, "POST", "/api/cloud/register", { name: "alice" });
    w.names.approveConnect({ sub: "111", email: "owner@example.com", taken: true });
    expect(await w.cloudOf(w.owner)).toMatchObject({ registered: false, connectError: "name_taken" });
    await call(w.owner, "POST", "/api/cloud/register", { name: "alice2" });
    w.names.approveConnect({ sub: "111", email: "owner@example.com" });
    expect(await w.settled(w.owner)).toMatchObject({ registered: true, name: "alice2" });
    expect(w.names.lookup("alice2")?.instanceId).toBe("inst_test");
  });

  it("the Connect expires after 10 minutes; a token arriving later binds nothing", async () => {
    const w = await world();
    await call(w.owner, "POST", "/api/cloud/register", { name: "alice" });
    nowMs += 10 * 60_000;
    w.names.approveConnect({ sub: "111", email: "owner@example.com" });
    expect(await w.cloudOf(w.owner)).toMatchObject({ registered: false, connectError: "request_expired" });
    expect((await json(await call(w.owner, "GET", "/api/session")))["owner"]).toBeUndefined();
  });
});

describe("D94: on a new device the owner signs in through the cloud and is recognised by Google's own token", () => {
  let nowMs = 0;
  async function world() {
    nowMs = Date.now();
    const p = openSqlitePeople(dir, "default", new Date()); p.setSub(OWNER_ID, "111222333", "owner@example.com");
    srv = await startServer({ port: 0, dataDir: dir, testLogin: true, clock: { now: () => new Date(nowMs) } });
    const reg = await (await fetch(`${srv.url}/api/test/cloud/register`, { method: "POST", headers: { authorization: `Bearer ${token()}` } })).json() as { result: string };
    expect(reg.result).toBe("registered");
  }
  async function signIn(q: Record<string, string>) {
    const st = await fetch(`${srv!.url}/api/auth/google/start`, { redirect: "manual" });
    const pre = (st.headers.getSetCookie().find((c) => c.startsWith("orcie_pre=")) ?? "").split(";")[0]!;
    const state = new URL(st.headers.get("location")!).searchParams.get("state")!;
    const a = await fetch(`${srv!.url}/api/test/cloud/authorize?${new URLSearchParams({ state, ...q })}`, { headers: { authorization: `Bearer ${token()}` } });
    const cb = await fetch(`${srv!.url}${((await a.json()) as { callback: string }).callback}`, { redirect: "manual", headers: { cookie: pre } });
    const cookie = (cb.headers.getSetCookie().find((c) => c.startsWith("sid=")) ?? "").split(";")[0]!;
    if (!cookie) return {}; // refused: no session at all
    return (await (await fetch(`${srv!.url}/api/session`, { headers: { cookie } })).json()) as Record<string, unknown>;
  }

  it("Google's token for the owner's sub, with this browser's nonce: the owner (who still enters the code if one is set up)", async () => {
    await world();
    expect(await signIn({ sub: "pairwise-o", email: "owner@example.com", google_sub: "111222333" })).toMatchObject({ role: "owner", personId: OWNER_ID });
  });

  it("ORCIE_OWNER_EMAIL through the cloud (QA): the cloud asserting the owner's email binds no owner; only Google's own token does, by Google's sub", async () => {
    nowMs = Date.now();
    srv = await startServer({ port: 0, dataDir: dir, testLogin: true, ownerEmail: "owner@example.com", clock: { now: () => new Date(nowMs) } });
    const reg = await (await fetch(`${srv.url}/api/test/cloud/register`, { method: "POST", headers: { authorization: `Bearer ${token()}` } })).json() as { result: string };
    expect(reg.result).toBe("registered");
    const ownerSub = () => openSqlitePeople(dir, "default", new Date()).get(OWNER_ID)!.googleSub;
    for (const q of <Array<Record<string, string>>>[
      { sub: "pairwise-o", email: "owner@example.com" }, // the cloud's word alone
      { sub: "pairwise-o2", email: "owner@example.com", google_sub: "111222333", "gover.nonce": "n".repeat(32) }, // another flow's nonce
      { sub: "pairwise-o3", email: "owner@example.com", google_sub: "111222333", "gover.aud": "someone-else.apps.googleusercontent.com" },
      { sub: "pairwise-o4", email: "owner@example.com", google_sub: "111222333", "gover.email": "eve@example.com" }, // Google says another email
    ]) {
      const s = await signIn(q);
      expect([q, s["role"] === "owner", ownerSub()]).toEqual([q, false, null]);
    }
    expect(await signIn({ sub: "pairwise-o5", email: "owner@example.com", google_sub: "111222333" })).toMatchObject({ role: "owner", personId: OWNER_ID });
    expect(ownerSub()).toBe("111222333");
  });

  it("without Google's token, with another flow's nonce, or another Google account: a stranger, never the owner", async () => {
    await world();
    for (const q of <Array<Record<string, string>>>[
      { sub: "pairwise-o", email: "owner@example.com" },
      { sub: "pairwise-o2", email: "owner@example.com", google_sub: "111222333", "gover.nonce": "n".repeat(32) },
      { sub: "pairwise-o3", email: "owner@example.com", google_sub: "111222333", "gover.iat": String(Math.floor(nowMs / 1000) - 11 * 60) },
      { sub: "pairwise-e", email: "eve@example.com", google_sub: "999" },
    ]) {
      const s = await signIn(q);
      expect([q, s["role"]]).not.toEqual([q, "owner"]);
      expect(s["personId"]).toEqual(expect.stringMatching(/^p_|^[A-Za-z0-9_-]+$/));
      expect(s["personId"]).not.toBe(OWNER_ID);
    }
  });
});

describe("D149: an owner bound by an Automapal email account is recognised on the cloud sign-in by Identity Platform's own token", () => {
  // [automapal-orcie-be-3] The owner's report: signed in on the public address with their Automapal email account and got
  // "Waiting to be let in". The cloud hands over Identity Platform's token, which the callback only ever checked as Google's.
  let nowMs = 0;
  async function world() {
    nowMs = Date.now();
    const p = openSqlitePeople(dir, "default", new Date()); p.setSub(OWNER_ID, "idp:uid-own", "owner@example.com");
    srv = await startServer({ port: 0, dataDir: dir, testLogin: true, clock: { now: () => new Date(nowMs) } });
    const reg = await (await fetch(`${srv.url}/api/test/cloud/register`, { method: "POST", headers: { authorization: `Bearer ${token()}` } })).json() as { result: string };
    expect(reg.result).toBe("registered");
  }
  async function signIn(q: Record<string, string>) {
    const st = await fetch(`${srv!.url}/api/auth/google/start`, { redirect: "manual" });
    const pre = (st.headers.getSetCookie().find((c) => c.startsWith("orcie_pre=")) ?? "").split(";")[0]!;
    const state = new URL(st.headers.get("location")!).searchParams.get("state")!;
    const a = await fetch(`${srv!.url}/api/test/cloud/authorize?${new URLSearchParams({ state, ...q })}`, { headers: { authorization: `Bearer ${token()}` } });
    const cb = await fetch(`${srv!.url}${((await a.json()) as { callback: string }).callback}`, { redirect: "manual", headers: { cookie: pre } });
    const cookie = (cb.headers.getSetCookie().find((c) => c.startsWith("sid=")) ?? "").split(";")[0]!;
    if (!cookie) return {};
    return (await (await fetch(`${srv!.url}/api/session`, { headers: { cookie } })).json()) as Record<string, unknown>;
  }

  it("the owner's email account (idp:<uid>) signing in through the cloud is the owner, not a stranger", async () => {
    await world();
    expect(await signIn({ sub: "pairwise-o", email: "owner@example.com", idp_uid: "uid-own" })).toMatchObject({ role: "owner", personId: OWNER_ID });
    // A second sign-in later (a new token; the same token twice is refused) works too.
    nowMs += 2000;
    expect(await signIn({ sub: "pairwise-o", email: "owner@example.com", idp_uid: "uid-own" })).toMatchObject({ role: "owner", personId: OWNER_ID });
  });

  it("another uid, another email, a stale or non-password or other-project token, or no token: never the owner, and the owner's sub is unchanged", async () => {
    await world();
    const t = Math.floor(nowMs / 1000);
    for (const q of <Array<Record<string, string>>>[
      { sub: "pairwise-o", email: "owner@example.com" },
      { sub: "pairwise-e", email: "eve@example.com", idp_uid: "uid-eve" },
      { sub: "pairwise-o2", email: "owner@example.com", idp_uid: "uid-own", "gover.email": "eve@example.com" }, // the token names another email than the cloud asserts
      { sub: "pairwise-o3", email: "owner@example.com", idp_uid: "uid-own", "gover.auth_time": String(t - 6 * 60) },
      { sub: "pairwise-o4", email: "owner@example.com", idp_uid: "uid-own", "gover.email_verified": "false" },
      { sub: "pairwise-o5", email: "owner@example.com", idp_uid: "uid-own", "gover.aud": "other-project", "gover.iss": "https://securetoken.google.com/other-project" },
      { sub: "pairwise-o6", email: "owner@example.com", idp_uid: "uid-own", "gover.firebase": "google.com" },
    ]) {
      const s = await signIn(q);
      expect([q, s["role"]]).not.toEqual([q, "owner"]);
      expect([q, s["personId"]]).not.toEqual([q, OWNER_ID]);
    }
    expect(openSqlitePeople(dir, "default", new Date()).get(OWNER_ID)!.googleSub).toBe("idp:uid-own");
  });

  it("the owner's stray request from before (\"Waiting to be let in\") is removed once they are recognised, and only theirs", async () => {
    await world();
    // The owner's visit before the fix: no token the instance could match, so a pending request under the cloud's pairwise sub.
    expect((await signIn({ sub: "pairwise-o", email: "owner@example.com" }))["role"]).not.toBe("owner");
    await signIn({ sub: "pairwise-eve", email: "eve@example.com" }); // someone else's request
    const pending = () => openSqlitePeople(dir, "default", new Date()).list().filter((x) => x.state === "pending").map((x) => x.googleSub).sort();
    expect(pending()).toEqual(["cloud:pairwise-eve", "cloud:pairwise-o"]);
    nowMs += 2000;
    expect(await signIn({ sub: "pairwise-o", email: "owner@example.com", idp_uid: "uid-own" })).toMatchObject({ role: "owner", personId: OWNER_ID });
    expect(pending()).toEqual(["cloud:pairwise-eve"]);
  });

  // #1672 criterion 5 [automapal-orcie-be-4]: the stray request the cloud sign-in removes goes with its stored sign-in groups,
  // and nobody else's. Fails without dropPersonGroups in dropOwnRequest.
  it("#1672: the removed stray request's stored sign-in groups are cleared, another request's kept", async () => {
    await world();
    await signIn({ sub: "pairwise-o", email: "owner@example.com" });
    await signIn({ sub: "pairwise-eve", email: "eve@example.com" });
    const p = openSqlitePeople(dir, "default", new Date());
    const [stray, eve] = [p.bySub("cloud:pairwise-o")!.id, p.bySub("cloud:pairwise-eve")!.id];
    p.close();
    const st = openSqliteSigninSources(dir, "default");
    const groups = (id: string) => st.signinGroups(id).map((g) => `${g.source}:${g.group}`);
    try {
      st.setSigninGroups("acme--main", stray, ["eng"], new Date());
      st.setSigninGroups("acme--main", eve, ["sales"], new Date());
      nowMs += 2000;
      expect(await signIn({ sub: "pairwise-o", email: "owner@example.com", idp_uid: "uid-own" })).toMatchObject({ role: "owner", personId: OWNER_ID });
      expect(groups(stray)).toEqual([]);
      expect(groups(eve)).toEqual(["acme--main:sales"]);
    } finally { st.close(); }
  });

  it("removePending never touches an approved person, a co-owner or the owner", () => {
    const p = openSqlitePeople(dir, "default", new Date());
    const a = p.create({ displayName: "A", email: "a@example.com", googleSub: "cloud:a" }, new Date()); p.setState(a.id, "approved", new Date());
    const c = p.create({ displayName: "C", email: "c@example.com", googleSub: "cloud:c" }, new Date()); p.makeOwner(c.id);
    p.setSub(OWNER_ID, "cloud:o", "o@example.com");
    const w = p.create({ displayName: "W", email: "w@example.com", googleSub: "cloud:w" }, new Date());
    for (const sub of ["cloud:a", "cloud:c", "cloud:o", "cloud:none"]) expect(p.removePending(sub), sub).toBeUndefined();
    expect(p.removePending("cloud:w")).toBe(w.id);
    expect(p.get(w.id)).toBeUndefined();
    expect([p.get(a.id)?.state, p.get(c.id)?.role, p.get(OWNER_ID)?.googleSub]).toEqual(["approved", "owner", "cloud:o"]);
  });

  it("an email account's token never makes a first owner bind: with no owner bound yet, the same sign-in is a stranger", async () => {
    nowMs = Date.now();
    srv = await startServer({ port: 0, dataDir: dir, testLogin: true, ownerEmail: "owner@example.com", clock: { now: () => new Date(nowMs) } });
    await fetch(`${srv.url}/api/test/cloud/register`, { method: "POST", headers: { authorization: `Bearer ${token()}` } });
    const s = await signIn({ sub: "pairwise-o", email: "owner@example.com", idp_uid: "uid-own" });
    expect(s["role"]).not.toBe("owner");
    expect(openSqlitePeople(dir, "default", new Date()).get(OWNER_ID)!.googleSub).toBeNull();
  });
});

describe("D94: sensitive actions write an audit row; a new device's first day also raises a Needs-you notice", () => {
  let nowMs = 0;
  const ANDROID = "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36";
  /** A sign-in from a browser: `dev` is its device cookie (none: a browser that never signed in here). */
  async function signIn(as: { as: "owner" } | { as: "person"; email: string }, dev?: string): Promise<S & { dev: string }> {
    const l = await fetch(`${srv!.url}/api/test/login`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token()}`, "user-agent": ANDROID, ...(dev ? { cookie: dev } : {}) }, body: JSON.stringify(as) });
    const set = l.headers.getSetCookie();
    const cookie = (set.find((c) => c.startsWith("sid=")) ?? "").split(";")[0]!;
    const madeDev = (set.find((c) => c.startsWith("orcie_dev=")) ?? "").split(";")[0]!;
    const csrf = ((await (await fetch(`${srv!.url}/api/session`, { headers: { cookie } })).json()) as { csrfToken: string }).csrfToken;
    return { cookie, csrf, dev: dev ?? madeDev };
  }
  async function world() {
    nowMs = Date.now();
    srv = await startServer({ port: 0, dataDir: dir, testLogin: true, clock: { now: () => new Date(nowMs) }, sessionIdleMs: 30 * 86_400_000, sessionMaxMs: 60 * 86_400_000 });
    const usual = await signIn({ as: "owner" }); // the install's first device: the owner's usual one
    const audits = async () => ((await json(await call(usual, "GET", "/api/audit"))).entries as Array<{ kind: string; detail: string }>).filter((e) => e.kind === "access.sensitive").map((e) => e.detail);
    const open = async () => (await json(await call(usual, "GET", "/api/notices"))).notices as Array<Record<string, unknown>>;
    return { usual, audits, open };
  }

  it("the device cookie: HttpOnly, SameSite=Lax, long-lived, set once; the same browser keeps it", async () => {
    await world();
    const l = await fetch(`${srv!.url}/api/test/login`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token()}` }, body: JSON.stringify({ as: "owner" }) });
    const dev = l.headers.getSetCookie().find((c) => c.startsWith("orcie_dev="))!;
    expect(dev).toMatch(/^orcie_dev=[A-Za-z0-9_-]{43}; Path=\/; HttpOnly; SameSite=Lax; Max-Age=34560000$/);
    const again = await fetch(`${srv!.url}/api/test/login`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token()}`, cookie: dev.split(";")[0]! }, body: JSON.stringify({ as: "owner" }) });
    expect(again.headers.getSetCookie().some((c) => c.startsWith("orcie_dev="))).toBe(false);
  });

  it("the owner's usual device writes the row and raises nothing; a one-hour-old session on a device never seen raises the notice too", async () => {
    const w = await world();
    expect((await call(w.usual, "POST", "/api/invites", { email: "a@x.org" })).status).toBe(201);
    expect(await w.audits()).toEqual(["invite_created"]);
    expect(await w.open()).toEqual([]);
    const phone = await signIn({ as: "owner" }); // a new phone
    nowMs += 3600_000;
    expect((await call(phone, "POST", "/api/invites", { email: "b@x.org" })).status).toBe(201);
    expect((await w.audits())[0]).toBe("invite_created (new device)");
    const phoneRow = ((await json(await call(w.usual, "GET", "/api/sessions"))).sessions as Array<{ id: string; createdAt: string }>).at(-1)!;
    expect(await w.open()).toEqual([{ id: expect.any(Number), type: "access.unusual_device", action: "invite_created", device: "Chrome on Android", deviceId: phoneRow.id, createdAt: expect.any(String) }]);
    // "Sign out" on the notice: its deviceId is the row id the sessions list and revoke use, and it ends exactly that session.
    expect((await call(w.usual, "POST", `/api/sessions/${phoneRow.id}/revoke`)).status).toBe(204);
    expect((await call(phone, "GET", "/api/notices")).status).toBe(401);
    expect((await call(w.usual, "GET", "/api/notices")).status).toBe(200);
  });

  it("only the owner sees notices: members and viewers get 404 on both routes", async () => {
    const w = await world();
    const phone = await signIn({ as: "owner" });
    await call(phone, "POST", "/api/invites", { email: "a@x.org" });
    const id = (await w.open())[0]!["id"];
    for (const [email, role] of [["mem@example.com", "member"], ["view@example.com", "viewer"]] as const) {
      const p = await signIn({ as: "person", email });
      const pid = ((await json(await call(w.usual, "GET", "/api/people"))).people as Array<{ id: string; email: string }>).find((x) => x.email === email)!.id;
      expect((await call(w.usual, "POST", `/api/people/${pid}/approve`, { role, canSend: false, rooms: [] })).status).toBe(200);
      expect((await call(p, "GET", "/api/notices")).status).toBe(404);
      expect((await call(p, "POST", `/api/notices/${id}/dismiss`)).status).toBe(404);
    }
    expect((await w.open()).some((n) => n["id"] === id)).toBe(true);
  });

  it("room and person names in a notice are plain: no control or bidi characters, capped; roomId comes with the room", async () => {
    const w = await world();
    const room = (await json(await call(w.usual, "POST", "/api/rooms", { title: "Ops", agentIds: [] })))["id"] as string;
    // A display name comes from the person's Google profile: whatever they typed there.
    const ppl = openSqlitePeople(dir, "default", new Date());
    const miaId = ppl.create({ displayName: "m\u202eia\u2066\u0007\n" + "y".repeat(300), email: "mia@example.com", googleSub: "g-mia" }, new Date()).id;
    const phone = await signIn({ as: "owner" });
    expect((await call(phone, "POST", `/api/people/${miaId}/approve`, { role: "member", canSend: false, rooms: [room] })).status).toBe(200);
    const n = (await w.open()).find((x) => x["action"] === "room_granted")!;
    expect(n["roomId"]).toBe(room);
    expect(n["room"]).toBe("Ops");
    for (const v of [n["room"], n["person"]] as string[]) {
      expect(v).not.toMatch(/[\p{Cc}\p{Cf}]/u);
      expect([...v].length).toBeLessThanOrEqual(80);
    }
  });

  it("devices are known per person (QA): a browser that asked for access as a stranger is still new when it signs in as the owner", async () => {
    const w = await world();
    const stranger = await signIn({ as: "person", email: "eve@example.com" }); // a pending access request from this browser
    nowMs += 3600_000;
    const asOwner = await signIn({ as: "owner" }, stranger.dev); // same browser, now as the owner
    expect((await call(asOwner, "POST", "/api/invites", { email: "a@x.org" })).status).toBe(201);
    expect((await w.open()).map((n) => n["action"])).toEqual(["invite_created"]);
    // And the owner's own device is still the owner's: signing in there again as the owner raises nothing new.
    const again = await signIn({ as: "owner" }, w.usual.dev);
    expect((await call(again, "POST", "/api/invites", { email: "b@x.org" })).status).toBe(201);
    expect((await w.open()).length).toBe(1);
  });

  it("after 24 hours that session counts as usual; signing in again on the same phone is not a new device", async () => {
    const w = await world();
    const phone = await signIn({ as: "owner" });
    nowMs += 25 * 3600_000;
    await call(phone, "POST", "/api/invites", { email: "a@x.org" });
    const again = await signIn({ as: "owner" }, phone.dev);
    await call(again, "POST", "/api/invites", { email: "b@x.org" });
    expect(await w.audits()).toEqual(["invite_created", "invite_created"]);
    expect(await w.open()).toEqual([]);
  });

  it("approving a pending person who holds a room, from a new device: the approval and the room, by name; dismissing clears it", async () => {
    const w = await world();
    const room = (await json(await call(w.usual, "POST", "/api/rooms", { title: "Ops", agentIds: [] })))["id"] as string;
    const mia = await signIn({ as: "person", email: "mia@example.com" });
    const miaId = ((await json(await call(w.usual, "GET", "/api/people"))).people as Array<{ id: string; email: string }>).find((p) => p.email === "mia@example.com")!.id;
    void mia;
    const phone = await signIn({ as: "owner" });
    expect((await call(phone, "POST", `/api/people/${miaId}/approve`, { role: "member", canSend: true, rooms: [room] })).status).toBe(200);
    const open = await w.open();
    expect(open.map((n) => [n["action"], n["room"], n["person"]])).toEqual(expect.arrayContaining([["person_approved", undefined, "mia"], ["room_granted", "Ops", "mia"], ["can_send_granted", "Ops", "mia"]]));
    for (const n of open) expect((await call(w.usual, "POST", `/api/notices/${n["id"]}/dismiss`)).status).toBe(204);
    expect(await w.open()).toEqual([]);
    expect((await call(w.usual, "POST", `/api/notices/${open[0]!["id"]}/dismiss`)).status).toBe(404);
    // Taking access away raises nothing.
    expect((await call(phone, "PUT", `/api/people/${miaId}/access`, { role: "viewer", canSend: false, rooms: [] })).status).toBe(200);
    expect(await w.open()).toEqual([]);
  });
});

describe("D94: widensAccess and the device label", () => {
  it("noticeName: strips control, bidi and zero-width characters, one line, capped at 80", () => {
    expect(noticeName("Ops\u202e\u2066lab\u200b\u0007\nroom")).toBe("Ops lab room");
    const long = noticeName("\u{1F600}".repeat(200));
    expect([...long].length).toBe(80);
    expect(long.endsWith("\u2026")).toBe(true);
  });
  it("what a change opens up", async () => {
    const { widensAccess, deviceLabel, unusualDevice } = await import("../../src/domain/sensitive.js");
    expect(widensAccess({ state: "pending", canSend: false, rooms: [] }, { state: "approved", canSend: false, rooms: ["r1"] })).toEqual([{ action: "person_approved" }, { action: "room_granted", room: "r1" }]);
    expect(widensAccess({ state: "disabled", canSend: false, rooms: ["r1"] }, { state: "approved", canSend: false, rooms: ["r1"] })).toEqual([{ action: "person_approved" }, { action: "room_granted", room: "r1" }]);
    expect(widensAccess({ state: "approved", canSend: false, rooms: ["r1"] }, { state: "approved", canSend: false, rooms: ["r1", "r2"] })).toEqual([{ action: "room_granted", room: "r2" }]);
    expect(widensAccess({ state: "approved", canSend: false, rooms: ["r1"] }, { state: "approved", canSend: true, rooms: ["r1"] })).toEqual([{ action: "can_send_granted", room: "r1" }]);
    expect(widensAccess({ state: "approved", canSend: true, rooms: ["r1", "r2"] }, { state: "approved", canSend: false, rooms: ["r1"] })).toEqual([]);
    expect(widensAccess({ state: "approved", canSend: true, rooms: ["r1"] }, { state: "disabled", canSend: true, rooms: ["r1"] })).toEqual([]);
    expect(widensAccess({ state: "pending", canSend: false, rooms: [] }, { state: "approved", canSend: false, rooms: [] })).toEqual([]);
    expect(deviceLabel("Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1")).toBe("Safari on iOS");
    expect(deviceLabel("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36 Edg/131.0")).toBe("Edge on macOS");
    expect(deviceLabel("Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:133.0) Gecko/20100101 Firefox/133.0")).toBe("Firefox on Windows");
    expect(deviceLabel("<script>alert(1)</script>")).toBe("a browser on an unknown system");
    expect(deviceLabel(undefined)).toBe("a browser on an unknown system");
    expect(unusualDevice({ created: 0, deviceNew: true }, 23 * 3600_000)).toBe(true);
    expect(unusualDevice({ created: 0, deviceNew: true }, 24 * 3600_000)).toBe(false);
    expect(unusualDevice({ created: 0, deviceNew: false }, 1)).toBe(false);
  });
});

describe("D94: every write needs the session's CSRF token (nothing else asks after sign-in, so this check must hold everywhere)", () => {
  it("each non-GET route an owner session can reach: 403 csrf without the token, and with another session's token", async () => {
    const { M1_ROUTES } = await import("@orcie/contract");
    await boot();
    const owner = await ownerSession(srv!.url, dir, true);
    const other = await login({ as: "owner" });
    const exempt = ["/api/test", "/api/local-signin", "/api/fleet", "/api/2fa/reset", "/api/2fa/setup-code", "/api/2fa/local-enroll", "/api/2fa/local-confirm", "/api/2fa/local-status", "/api/cloud/device", "/api/local/drain", "/api/local/stop", "/api/owner/password/reset"]; // service-token routes, no session
    const writes = M1_ROUTES.filter((r) => r.method !== "GET" && r.access !== "public" && r.access !== "health" && !exempt.some((e) => r.pattern === e || r.pattern.startsWith(`${e}/`)));
    expect(writes.length).toBeGreaterThan(60);
    for (const r of writes) {
      const path = r.pattern.replace(/:[A-Za-z]+/g, "x1");
      for (const tok of [undefined, other.csrf]) {
        const res = await fetch(`${srv!.url}${path}`, { method: r.method, headers: { "content-type": "application/json", cookie: owner.cookie, ...(tok ? { "x-csrf-token": tok } : {}) }, body: "{}" });
        expect([r.method, r.pattern, res.status, (await json(res)).error]).toEqual([r.method, r.pattern, 403, "csrf"]);
      }
    }
  });
});
