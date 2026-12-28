import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { expect, test } from "@playwright/test";

// Google sign-in and linking across browsers (spec 04 section 1; L2.2, QA's six cross-site cases). Runs its own server with
// its own data folder and HOME, with Google configured and the fake issuer (test mode only), so the real flow runs:
// state, nonce, PKCE, the pre-sign-in cookie and full ID-token checks. Each "browser" is its own cookie jar.
const ROOT = path.resolve(__dirname, "../../..");
const OWNER_EMAIL = "owner-qa@example.com";
const freePort = () => new Promise<number>((res, rej) => { const s = net.createServer(); s.once("error", rej); s.listen(0, "127.0.0.1", () => { const p = (s.address() as net.AddressInfo).port; s.close(() => res(p)); }); });
const uniq = () => Math.random().toString(36).slice(2, 10);

/** One browser: a cookie jar that keeps every cookie and drops the ones the server expires. */
class Browser {
  jar = new Map<string, string>(); csrf = ""; setCookies: string[] = [];
  constructor(readonly port: number) {}
  get base() { return `http://127.0.0.1:${this.port}`; }
  async req(method: string, route: string, body?: unknown, extra: Record<string, string> = {}) {
    // A fresh connection per request: a kept-alive socket can outlive a server restart (or race its idle close) and reset.
    const headers: Record<string, string> = { connection: "close", ...extra };
    if (this.jar.size) headers.cookie = [...this.jar].map(([k, v]) => `${k}=${v}`).join("; ");
    if (method !== "GET") { headers.origin = this.base; if (this.csrf) headers["x-csrf-token"] = this.csrf; }
    if (body !== undefined) headers["content-type"] = "application/json";
    const r = await fetch(route.startsWith("http") ? route : this.base + route, { method, headers, redirect: "manual", ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
    this.setCookies = r.headers.getSetCookie();
    for (const c of this.setCookies) {
      const [pair] = c.split(";"); const i = pair!.indexOf("="); const name = pair!.slice(0, i).trim(); const value = pair!.slice(i + 1);
      if (/max-age=0/i.test(c) || value === "") this.jar.delete(name); else this.jar.set(name, value);
    }
    const text = await r.text(); let json: any; try { json = JSON.parse(text); } catch { json = undefined; }
    return { status: r.status, json, text, location: r.headers.get("location") ?? "" };
  }
  async session() { const s = await this.req("GET", "/api/session"); if (s.status === 200) this.csrf = s.json.csrfToken; return s; }
}

const h = { dir: "", home: "", port: 0, server: undefined as ChildProcess | undefined };
const token = () => fs.readFileSync(path.join(h.dir, "service-token"), "utf8").trim();
async function authorize(state: string, sub: string, email: string, verified = true): Promise<string> {
  const q = new URLSearchParams({ state, sub, email, verified: String(verified) });
  const r = await fetch(`http://127.0.0.1:${h.port}/api/test/google/authorize?${q}`, { headers: { authorization: `Bearer ${token()}` } });
  expect(r.status, await r.clone().text()).toBe(200);
  return ((await r.json()) as { callback: string }).callback;
}
/** Starts a sign-in in `b` and returns its state (the fake issuer stands where Google would). */
async function start(b: Browser): Promise<string> {
  const r = await b.req("GET", "/api/auth/google/start");
  expect(r.status).toBe(302);
  const state = new URL(r.location, b.base).searchParams.get("state");
  expect(state, r.location).toBeTruthy();
  return state!;
}
async function owner(): Promise<Browser> {
  const b = new Browser(h.port);
  expect((await b.req("POST", "/api/test/login", { as: "owner" }, { authorization: `Bearer ${token()}` })).status).toBe(200);
  await b.session();
  return b;
}
const people = async (o: Browser) => ((await o.req("GET", "/api/people")).json.people as Array<{ id: string; email: string; state: string; role: string }>);

test.describe("Google sign-in and linking across browsers", () => {
  test.describe.configure({ mode: "serial", timeout: 60_000 });
  test.beforeAll(async () => {
    h.dir = fs.mkdtempSync(path.join(os.tmpdir(), "orcie-google-")); h.home = fs.mkdtempSync(path.join(os.tmpdir(), "orcie-google-h-")); h.port = await freePort();
    h.server = spawn(process.execPath, ["--no-warnings", "packages/server/dist/main.js"], {
      cwd: ROOT, stdio: "ignore",
      env: { PATH: process.env.PATH, HOME: h.home, XDG_CONFIG_HOME: path.join(h.home, ".config"), ORCIE_TEST_LOGIN: "1", ORCIE_DATA_DIR: h.dir, ORCIE_PORT: String(h.port), ORCIE_HOST: "127.0.0.1", ORCIE_WEB_DIR: "apps/web/dist", ORCIE_WORKSPACE: "qa-google", ORCIE_OWNER_EMAIL: OWNER_EMAIL },
    });
    await expect.poll(async () => (await fetch(`http://127.0.0.1:${h.port}/api/health`).catch(() => undefined))?.status, { timeout: 20_000 }).toBe(200);
    const o = await owner();
    expect((await o.req("PUT", "/api/settings/google", { clientId: "qa-client-id.apps", clientSecret: "qa-client-secret-123" })).status).toBeLessThan(300);
    expect((await new Browser(h.port).req("GET", "/api/auth/methods")).json).toEqual({ google: true, sources: [{ id: "google", kind: "google", label: "Google", state: "ok" }, { id: "password", kind: "password", label: "Password", state: "ok" }] });
  });
  // Failed callbacks count toward the per-client limit (5 in 15 minutes); every test here comes from one address.
  test.beforeEach(async () => {
    expect((await fetch(`http://127.0.0.1:${h.port}/api/test/clock`, { method: "POST", headers: { authorization: `Bearer ${token()}`, "content-type": "application/json" }, body: JSON.stringify({ advanceMs: 16 * 60_000 }) })).status).toBe(200);
  });
  test.afterAll(async () => {
    const s = h.server; if (s && s.exitCode === null) { const gone = new Promise((r) => s.once("exit", r)); s.kill("SIGTERM"); await gone; }
    for (const d of [h.dir, h.home]) if (d) fs.rmSync(d, { recursive: true, force: true });
  });

  test("the pre-sign-in cookie is host-only, HttpOnly, SameSite=Lax and Path=/", async () => {
    const b = new Browser(h.port);
    await start(b);
    const pre = b.setCookies.find((c) => /^(__Host-)?orcie_pre=/.test(c));
    expect(pre, b.setCookies.join(" | ")).toBeTruthy();
    expect(pre).toMatch(/;\s*HttpOnly/i);
    expect(pre).toMatch(/;\s*SameSite=Lax/i);
    expect(pre).toMatch(/;\s*Path=\/(;|$)/i);
    expect(pre).not.toMatch(/;\s*Domain=/i);
  });

  test("a normal sign-in works and a new person starts pending", async () => {
    const b = new Browser(h.port);
    const email = `new-${uniq()}@example.com`;
    const cb = await authorize(await start(b), `sub-${uniq()}`, email);
    const r = await b.req("GET", cb);
    expect(r.location).toBe("/");
    expect((await b.session()).json).toMatchObject({ personState: "pending" });
  });

  test("sign-in forgery: a callback started by the attacker signs nobody in when the victim's browser opens it", async () => {
    const attacker = new Browser(h.port); const victim = new Browser(h.port);
    const cb = await authorize(await start(attacker), `attacker-${uniq()}`, `attacker-${uniq()}@example.com`);
    const r = await victim.req("GET", cb);
    expect(r.location).toBe("/?signin=failed");
    expect((await victim.req("GET", "/api/session")).status, "the victim has no session").toBe(401);
    // A victim who started a sign-in of their own still cannot be handed the attacker's code.
    await start(victim);
    expect((await victim.req("GET", cb)).location).toBe("/?signin=failed");
    expect((await victim.req("GET", "/api/session")).status).toBe(401);
  });

  test("a callback is single-use, and the redirect never comes from the request", async () => {
    const b = new Browser(h.port);
    const cb = await authorize(await start(b), `once-${uniq()}`, `once-${uniq()}@example.com`);
    const first = await b.req("GET", `${cb}&redirect=https://evil.example/&next=//evil.example&return_to=https://evil.example`);
    expect(first.location).toBe("/");
    const again = new Browser(h.port); again.jar = new Map(b.jar);
    expect((await again.req("GET", cb)).location, "the same code and state again").toBe("/?signin=failed");
    for (const r of [first, await new Browser(h.port).req("GET", `/api/auth/google/callback?state=nope&code=nope&redirect=https://evil.example`)]) {
      expect(r.location).toMatch(/^\/(\?signin=(failed|rate_limited|disabled))?$/);
    }
  });

  test("an unverified email never signs in or creates a person", async () => {
    const o = await owner();
    const b = new Browser(h.port);
    const email = `unverified-${uniq()}@example.com`;
    const r = await b.req("GET", await authorize(await start(b), `unv-${uniq()}`, email, false));
    expect(r.location).toBe("/?signin=failed");
    expect((await b.req("GET", "/api/session")).status).toBe(401);
    expect((await people(o)).some((p) => p.email === email)).toBe(false);
  });

  test("the owner email binds once to the first verified account; another account with that email is refused", async () => {
    const first = new Browser(h.port);
    const subA = `owner-a-${uniq()}`;
    expect((await first.req("GET", await authorize(await start(first), subA, OWNER_EMAIL))).location).toBe("/");
    expect((await first.session()).json).toMatchObject({ role: "owner" });
    const second = new Browser(h.port);
    expect((await second.req("GET", await authorize(await start(second), `owner-b-${uniq()}`, OWNER_EMAIL.toUpperCase()))).location).toBe("/?signin=failed");
    expect((await second.req("GET", "/api/session")).status).toBe(401);
    const o = await owner();
    expect((await people(o)).filter((p) => p.role === "owner")).toHaveLength(1);
  });

  test("linking: the callback alone links nothing; only the owner session that started it can complete it, once", async () => {
    const o = await owner();
    const linkStart = await o.req("GET", "/api/auth/google/link");
    expect(linkStart.status).toBe(302);
    const state = new URL(linkStart.location, o.base).searchParams.get("state")!;
    const subL = `link-${uniq()}`;
    const cb = await authorize(state, subL, `link-${uniq()}@example.com`);
    // The callback arrives in a browser with no session (as it does when the cookie stays home): it only records the result.
    expect((await new Browser(h.port).req("GET", cb)).location).toBe("/settings?link=pending");
    // Another owner session, even past 2FA-free local sign-in, cannot complete it.
    const other = await owner();
    expect((await other.req("POST", "/api/auth/google/link/complete", {})).status).toBe(404);
    // A signed-out browser cannot either.
    expect((await new Browser(h.port).req("POST", "/api/auth/google/link/complete", {})).status).toBeGreaterThanOrEqual(400);
    // The starting session completes it, once.
    expect((await o.req("POST", "/api/auth/google/link/complete", {})).status).toBeLessThan(300);
    expect((await o.req("POST", "/api/auth/google/link/complete", {})).status, "already completed").toBe(404);
    // The linked account now signs in as the owner (with no 2FA enrolled here, the gate is open).
    const g = new Browser(h.port);
    expect((await g.req("GET", await authorize(await start(g), subL, `link-other-${uniq()}@example.com`))).location).toBe("/");
    expect((await g.session()).json).toMatchObject({ role: "owner" });
    // The same state cannot be replayed through the callback.
    expect((await new Browser(h.port).req("GET", cb)).location).toMatch(/signin=failed|link=failed/);
  });

  // Lead's decision on QA's finding: a callback without this browser's own valid state and pre-sign-in cookie is refused
  // and audited but never counts toward the per-client limit, so strangers cannot lock everyone out.
  test("five junk callbacks from anyone do not lock out a real sign-in", async () => {
    const stranger = new Browser(h.port);
    for (let i = 0; i < 6; i++) {
      const r = await stranger.req("GET", `/api/auth/google/callback?state=junk-${uniq()}&code=junk-${uniq()}`);
      expect(r.location).toMatch(/^\/\?signin=(failed|rate_limited)$/);
    }
    // An attacker's real flow whose callback is replayed in a browser that did not start it is junk too.
    const attacker = new Browser(h.port);
    const cb = await authorize(await start(attacker), `junk-sub-${uniq()}`, `junk-${uniq()}@example.com`);
    for (let i = 0; i < 3; i++) await new Browser(h.port).req("GET", cb);
    const owner = new Browser(h.port);
    const r = await owner.req("GET", await authorize(await start(owner), `owner-lock-${uniq()}`, `member-${uniq()}@example.com`));
    expect(r.location, "a real sign-in still works").toBe("/");
    expect((await owner.req("GET", "/api/session")).status).toBe(200);
  });

  // Frontend's failing sequence (unconfirmed): a member signs in with Google, is approved and turned off, then the owner links.
  test("linking still completes after a member was approved and then turned off", async () => {
    const o = await owner();
    const member = new Browser(h.port);
    const memberEmail = `member-${uniq()}@example.com`;
    expect((await member.req("GET", await authorize(await start(member), `member-${uniq()}`, memberEmail))).location).toBe("/");
    const m = (await people(o)).find((p) => p.email === memberEmail)!;
    expect((await o.req("PATCH", `/api/people/${m.id}`, { state: "approved" })).status).toBe(200);
    expect((await o.req("PATCH", `/api/people/${m.id}`, { state: "disabled" })).status).toBe(200);
    expect((await o.req("GET", "/api/session")).status, "the owner is still signed in").toBe(200);
    const linkStart = await o.req("GET", "/api/auth/google/link");
    expect(linkStart.status).toBe(302);
    const state = new URL(linkStart.location, o.base).searchParams.get("state")!;
    const subL = `relink-${uniq()}`;
    expect((await o.req("GET", await authorize(state, subL, `relink-${uniq()}@example.com`))).location).toBe("/settings?link=pending");
    const done = await o.req("POST", "/api/auth/google/link/complete", {});
    expect(done.status, done.text).toBeLessThan(300);
  });

  // D40 (each instance gets its own sub): an account is never found by email. A new sub with the same verified email as an
  // approved person arrives as a new pending person; it never signs in as the old account.
  test("a new sub with an approved person's email arrives as a new pending person, never as the old account", async () => {
    const o = await owner();
    const email = `same-${uniq()}@example.com`;
    const first = new Browser(h.port);
    expect((await first.req("GET", await authorize(await start(first), `old-sub-${uniq()}`, email))).location).toBe("/");
    const old = (await first.session()).json as { personId: string };
    expect((await o.req("PATCH", `/api/people/${old.personId}`, { state: "approved" })).status).toBe(200);
    const second = new Browser(h.port);
    expect((await second.req("GET", await authorize(await start(second), `new-sub-${uniq()}`, email))).location).toBe("/");
    const now = (await second.session()).json as { personId: string; personState: string };
    expect(now.personId, "a new person, not the old account").not.toBe(old.personId);
    expect(now.personState).toBe("pending");
    expect((await second.req("GET", "/api/agents")).status, "the new person sees nothing until approved").toBe(403);
  });
});
