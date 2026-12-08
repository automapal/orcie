// D94: one Google sign-in (plus the owner's code), then nothing asks again. Server side.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ownerSession } from "./browser-auth.js";
import { openSqlitePeople, OWNER_ID } from "../src/adapters/sqlite-people.js";
import { startServer, type RunningServer } from "../src/adapters/http/server.js";
import { createFakeIdp, createGoogleIdp, type IdentityProvider } from "../src/adapters/google-idp.js";
import { openFileCredentials } from "../src/adapters/file-credentials.js";
import { safeReturn } from "../src/domain/return-path.js";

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

  it("no route on this server answers 2fa_required except the sign-in step itself", () => {
    const src = readFileSync(join(__dirname, "../src/adapters/http/server.ts"), "utf8");
    expect(src.match(/2fa_required/g)?.length).toBe(2); // the public listener's and the local listener's sign-in step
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
    expect(b["cloud"]).toEqual({ name: null, email: null });
  });

  it("a member and a viewer get only their own address: no owner or cloud key, no other address anywhere", async () => {
    await boot("owner@example.com");
    const o = await login({ as: "owner" });
    for (const [email, role] of [["mia@example.com", "member"], ["vic@example.com", "viewer"]] as const) {
      const s = await person(o, email, role);
      const r = await call(s, "GET", "/api/session");
      const raw = await r.text();
      const b = JSON.parse(raw) as Record<string, unknown>;
      expect(b["me"]).toEqual({ email, role });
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
    expect(b["cloud"]).toEqual({ name: null, email: null });
  });
});

describe("D94: Google's account chooser and the return path", () => {
  it("the Google start URL asks Google to show the account chooser", () => {
    const u = new URL(createGoogleIdp().authorizeUrl({ clientId: "c", redirectUri: "http://127.0.0.1:1/cb", state: "s", nonce: "n", codeChallenge: "x" }));
    expect(u.searchParams.get("prompt")).toBe("select_account");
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
