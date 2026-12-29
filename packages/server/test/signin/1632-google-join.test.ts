// #1632 slice 3 (d1632 §3) [automapal-orcie-be-4]: the owner's join policy for the built-in Google source, on the public address.
// `invite` refuses a stranger with no invite, `auto` approves them as member or viewer with the people.join audit, and past the
// daily cap `auto` acts as `pending`. Each case fails if its branch in the Google callback is removed. The policy is put in the store
// before start: the PUT needs the owner's two-step sign-in in public mode, and 1632-join-policy covers it.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { createFakeIdp, type IdentityProvider } from "../../src/adapters/google-idp.js";
import { openFileCredentials } from "../../src/adapters/file-credentials.js";
import { openSqliteSigninSources } from "../../src/adapters/sqlite-signin-sources.js";
import { AUTO_JOINS_PER_DAY, GOOGLE_SOURCE, type JoinSetting } from "../../src/domain/signin-sources.js";

const HOST = "app.example.com";
const ORIGIN = `https://${HOST}`;
let dir = "", keyDir = "", srv: RunningServer | undefined;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "orcie-1632gj-")); keyDir = mkdtempSync(join(tmpdir(), "orcie-1632gjkey-")); });
afterEach(async () => { await srv?.stop(); srv = undefined; rmSync(dir, { recursive: true, force: true }); rmSync(keyDir, { recursive: true, force: true }); });

interface Res { status: number; headers: Record<string, string | string[] | undefined>; body: string }
function raw(base: string, method: string, path: string, headers: Array<[string, string]>): Promise<Res> {
  const u = new URL(base);
  return new Promise((ok, bad) => {
    const r = request({ host: u.hostname, port: Number(u.port), method, path, setHost: false }, (res) => {
      let b = ""; res.setEncoding("utf8"); res.on("data", (d: string) => { b += d; }); res.on("end", () => ok({ status: res.statusCode ?? 0, headers: res.headers, body: b }));
    });
    r.on("error", bad);
    for (const [k, v] of headers) r.appendHeader(k, v);
    r.end();
  });
}
const pub = (path: string, headers: Array<[string, string]> = []) => raw(srv!.publicListenUrl!, "GET", path, [["Host", HOST], ["CF-Connecting-IP", "192.0.2.10"], ...headers]);
const sidOf = (r: Res) => [r.headers["set-cookie"]].flat().map((x) => String(x ?? "").split(";")[0]!).find((c) => /^(__Host-)?sid=./.test(c));

async function world(policy: JoinSetting, prefillAutoJoins = 0) {
  const s = openSqliteSigninSources(dir, "default");
  s.setJoin(GOOGLE_SOURCE, policy, true, new Date());
  for (let i = 0; i < prefillAutoJoins; i++) expect(s.takeAutoJoin(GOOGLE_SOURCE, new Date(), AUTO_JOINS_PER_DAY, 86_400_000)).toBe(true);
  s.close();
  const fake = createFakeIdp({ now: () => new Date() });
  const asked = new Map<string, { clientId: string; redirectUri: string; nonce: string; codeChallenge: string }>();
  const idp: IdentityProvider = { ...fake, authorizeUrl: (p) => { asked.set(p.state, p); return fake.authorizeUrl(p); } };
  const c = openFileCredentials(dir, "default");
  c.put("signin", "google-client-id", "123-abc.apps.googleusercontent.com"); c.put("signin", "google-client-secret", "GOCSPX-secretvalue");
  srv = await startServer({ port: 0, dataDir: dir, serverKeyPath: join(keyDir, "automapal-orcie", "server.key"), publicHost: HOST, publicPort: 0, googleIdp: idp });
  const link = await (await fetch(`${srv.url}/api/local-signin/new`, { method: "POST", headers: { authorization: `Bearer ${readFileSync(join(dir, "service-token"), "utf8").trim()}` } })).json() as { link: string };
  const cookie = ((await fetch(link.link, { redirect: "manual" })).headers.getSetCookie().find((x) => x.startsWith("sid=")) ?? "").split(";")[0]!;
  const csrf = ((await (await fetch(`${srv.url}/api/session`, { headers: { cookie } })).json()) as any).csrfToken as string;
  const local = async (method: string, path: string, body?: unknown) => {
    const r = await fetch(`${srv!.url}${path}`, { method, headers: { cookie, "x-csrf-token": csrf, ...(body !== undefined ? { "content-type": "application/json" } : {}) }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
    return { status: r.status, body: (await r.json()) as any };
  };
  const signIn = async (sub: string, email: string) => {
    const st = await pub("/api/auth/google/start");
    const pre = String([st.headers["set-cookie"]].flat().find((x) => String(x).startsWith("__Host-orcie_pre=")) ?? "").split(";")[0]!;
    const state = new URL(String(st.headers["location"]), ORIGIN).searchParams.get("state")!;
    const a = asked.get(state)!;
    const code = fake.issue({ clientId: a.clientId, redirectUri: a.redirectUri, challenge: a.codeChallenge, nonce: a.nonce, sub, email, verified: true });
    const r = await pub(`/api/auth/google/callback?${new URLSearchParams({ code, state })}`, [["Cookie", pre]]);
    expect(r.status).toBe(302);
    return { location: String(r.headers["location"]), sid: sidOf(r) };
  };
  const people = async () => (await local("GET", "/api/people")).body.people as any[];
  const requests = async () => (await local("GET", "/api/people/requests")).body.requests as any[];
  const audit = async () => (await local("GET", "/api/audit")).body.entries as Array<{ kind: string; detail?: string }>;
  return { signIn, people, requests, audit };
}

describe("#1632 slice 3: the Google source's join policy on the public address", { timeout: 60_000 }, () => {
  it("invite: a stranger with no invite is refused as not_invited, no person, no session", async () => {
    const w = await world({ policy: "invite" });
    const before = (await w.people()).length;
    expect(await w.signIn("sub-zed", "zed@example.com")).toEqual({ location: "/?signin=not_invited", sid: undefined });
    expect((await w.people()).length).toBe(before);
    expect(await w.requests()).toHaveLength(0);
    expect((await w.audit()).some((e) => e.kind === "google.signin_refused" && e.detail === "not_invited")).toBe(true);
  });

  for (const role of ["member", "viewer"] as const) {
    it(`auto as ${role}: approved at once with the people.join audit, no card`, async () => {
      const w = await world({ policy: "auto", role });
      const r = await w.signIn("sub-zed", "zed@example.com");
      expect(r.location).toBe("/");
      expect(r.sid).toBeDefined();
      const zed = (await w.people()).find((p) => p.email === "zed@example.com");
      expect(zed).toMatchObject({ state: "approved", role });
      expect(await w.requests()).toHaveLength(0);
      expect((await w.audit()).some((e) => e.kind === "people.join" && e.detail === `${zed.id} auto ${GOOGLE_SOURCE} ${role}`)).toBe(true);
    });
  }

  it("auto past the daily cap acts as pending: a card, no people.join", async () => {
    const w = await world({ policy: "auto", role: "member" }, AUTO_JOINS_PER_DAY);
    await w.signIn("sub-zed", "zed@example.com");
    const zed = (await w.people()).find((p) => p.email === "zed@example.com");
    expect(zed).toMatchObject({ state: "pending" });
    expect((await w.requests()).map((x) => x.id)).toEqual([zed.id]);
    expect((await w.audit()).some((e) => e.kind === "people.join")).toBe(false);
  });
});
