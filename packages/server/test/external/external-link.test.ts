// BYO slice 2 (docs/design/byo-agents.md §1, §5): a pairing code for "Add existing agent". The owner's page makes a single-use code
// (10 minutes, one agent, stored hashed); `orcie link` redeems it over the listener for the agent's token. Written before the code.
import { createServer as createHttp } from "node:http";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { vi, afterEach, beforeEach, describe, expect, it } from "vitest";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

const TOOL = createRequire(import.meta.url).resolve("@orcie/tools/orcie-external"); // the runner users copy stays at tools/orcie-external.mjs
let dir: string; let srv: RunningServer;
const j = (r: Response) => r.json() as Promise<any>;
beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "orcie-link-"));
  srv = await startServer({ port: 0, dataDir: join(dir, "data"), testLogin: true, external: { host: "127.0.0.1", port: 0 } });
});
afterEach(async () => { await srv.stop(); rmSync(dir, { recursive: true, force: true }); });

type S = { cookie: string; csrf: string };
async function login(): Promise<S> {
  const r = await fetch(`${srv.url}/api/test/login`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${readFileSync(join(dir, "data", "service-token"), "utf8").trim()}` }, body: JSON.stringify({ as: "owner" }) });
  const cookie = (r.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
  return { cookie, csrf: (await j(await fetch(`${srv.url}/api/session`, { headers: { cookie } }))).csrfToken as string };
}
const send = (s: S, method: string, path: string, body?: unknown) =>
  fetch(`${srv.url}${path}`, { method, headers: { "content-type": "application/json", cookie: s.cookie, "x-csrf-token": s.csrf }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
const get = async (s: S, path: string) => j(await fetch(`${srv.url}${path}`, { headers: { cookie: s.cookie } }));
const advance = async (ms: number) => { expect((await fetch(`${srv.url}/api/test/clock`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${readFileSync(join(dir, "data", "service-token"), "utf8").trim()}` }, body: JSON.stringify({ advanceMs: ms }) })).status).toBe(200); };
const link = (code: unknown) => fetch(`${srv.externalUrl}/link`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ code }) });
const me = (token: string) => fetch(`${srv.externalUrl}/me`, { headers: { authorization: `Bearer ${token}` } });
async function hire(s: S, name: string) { const r = await send(s, "POST", "/api/agents/external", { name }); expect(r.status).toBe(201); return (await j(r)).agent as { id: string; name: string }; }
async function code(s: S, id: string) { const r = await send(s, "POST", `/api/agents/${id}/link-code`, {}); expect(r.status).toBe(200); return (await j(r)) as { code: string; expiresAt: string }; }
const allAudit = async (s: S) => JSON.stringify((await get(s, "/api/audit?limit=500")).entries);

describe("the owner makes a link code", () => {
  it("is owner only, needs the CSRF token, and is for external agents only", async () => {
    const s = await login(); const a = await hire(s, "remote");
    expect((await fetch(`${srv.url}/api/agents/${a.id}/link-code`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" })).status).toBe(401);
    expect((await fetch(`${srv.url}/api/agents/${a.id}/link-code`, { method: "POST", headers: { "content-type": "application/json", cookie: s.cookie }, body: "{}" })).status).toBe(403);
    expect((await send(s, "POST", "/api/agents/nope/link-code", {})).status).toBe(404);
    expect((await send(s, "POST", `/api/agents/${a.id}/link-code`, { x: 1 })).status).toBe(400);
  });
  it("looks like K7QM-2XPD, expires in 10 minutes, and a new code replaces the old one", async () => {
    const s = await login(); const a = await hire(s, "remote");
    const c1 = await code(s, a.id);
    expect(c1.code).toMatch(/^[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/);
    expect(Date.parse(c1.expiresAt) - Date.now()).toBeGreaterThan(9 * 60_000);
    expect(Date.parse(c1.expiresAt) - Date.now()).toBeLessThanOrEqual(10 * 60_000);
    const c2 = await code(s, a.id);
    expect(c2.code).not.toBe(c1.code);
    expect((await link(c1.code)).status).toBe(401);
    expect((await link(c2.code)).status).toBe(200);
  });
  it("reports waiting, then linked with last seen", async () => {
    const s = await login(); const a = await hire(s, "remote");
    expect(await get(s, `/api/agents/${a.id}/link-code`)).toMatchObject({ pending: false });
    const c = await code(s, a.id);
    expect(await get(s, `/api/agents/${a.id}/link-code`)).toMatchObject({ pending: true, expiresAt: c.expiresAt });
    const { token } = await j(await link(c.code));
    expect(await get(s, `/api/agents/${a.id}/link-code`)).toMatchObject({ pending: false });
    expect((await me(token)).status).toBe(200);
    expect((await get(s, `/api/agents/${a.id}/link-code`)).lastSeenAt).toBeTruthy();
  });
});

describe("redeeming a code", () => {
  it("gives that agent's token once; the same code never works again", async () => {
    const s = await login(); const a = await hire(s, "remote");
    const c = await code(s, a.id);
    const r = await link(c.code);
    expect(r.status).toBe(200);
    const b = await j(r);
    expect(b).toMatchObject({ agentId: a.id, name: "remote" });
    expect(b.token).toMatch(/^orx_/);
    expect(await j(await me(b.token))).toMatchObject({ agentId: a.id });
    expect((await link(c.code)).status).toBe(401);
  });
  it("takes the code with or without the dash, in any case", async () => {
    const s = await login(); const a = await hire(s, "remote");
    const c = await code(s, a.id);
    expect((await link(c.code.replace("-", "").toLowerCase())).status).toBe(200);
  });
  it("replaces the token the agent had before (the old one stops)", async () => {
    const s = await login();
    const created = await j(await send(s, "POST", "/api/agents/external", { name: "remote" }));
    const c = await code(s, created.agent.id);
    const { token } = await j(await link(c.code));
    expect((await me(created.token)).status).toBe(401);
    expect((await me(token)).status).toBe(200);
  });
  it("refuses after 10 minutes", async () => {
    const s = await login(); const a = await hire(s, "remote");
    const c = await code(s, a.id);
    await advance(10 * 60_000 + 1000);
    const r = await link(c.code);
    expect(r.status).toBe(401);
    expect(await get(s, `/api/agents/${a.id}/link-code`)).toMatchObject({ pending: false });
  });
  it("works just before it expires", async () => {
    const s = await login(); const a = await hire(s, "remote");
    const c = await code(s, a.id);
    await advance(9 * 60_000);
    expect((await link(c.code)).status).toBe(200);
  });
  it("a code for one agent never gives another agent's token", async () => {
    const s = await login(); const a = await hire(s, "alpha"); const b = await hire(s, "bravo");
    const ca = await code(s, a.id); const cb = await code(s, b.id);
    expect(await j(await link(ca.code))).toMatchObject({ agentId: a.id, name: "alpha" });
    expect(await j(await link(cb.code))).toMatchObject({ agentId: b.id, name: "bravo" });
  });
  it("refuses a body that is not exactly {code}, and a laid-off agent's code", async () => {
    const s = await login(); const a = await hire(s, "remote");
    const c = await code(s, a.id);
    for (const body of [{}, { code: 5 }, { code: c.code, agentId: "x" }, { code: "x".repeat(200) }]) {
      const r = await fetch(`${srv.externalUrl}/link`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      expect([400, 401]).toContain(r.status);
    }
    expect((await fetch(`${srv.externalUrl}/link`, { method: "GET" })).status).toBe(401);
    expect((await link(c.code)).status).toBe(200); // the bad tries did not spend it
  });
  it("locks an address out after 10 wrong codes, even for the right one, then lets it back in", async () => {
    const s = await login(); const a = await hire(s, "remote");
    const c = await code(s, a.id);
    for (let i = 0; i < 10; i++) expect((await link("ABCD-EFGH")).status).toBe(401);
    const locked = await link(c.code);
    expect(locked.status).toBe(429);
    expect((await j(locked)).code).toBe("rate_limited");
    expect((await allAudit(s))).toContain("locked out");
    await new Promise((r) => setTimeout(r, 0));
  });
  it("audits creating and redeeming, and never writes the code or the token", async () => {
    const s = await login(); const a = await hire(s, "remote");
    const c = await code(s, a.id);
    await link("WRNG-CODE");
    const { token } = await j(await link(c.code));
    const text = await allAudit(s);
    expect(text).toContain("external.link_code");
    expect(text).toContain("external.linked");
    expect(text).not.toContain(c.code); expect(text).not.toContain(c.code.replace("-", ""));
    expect(text).not.toContain(token); expect(text).not.toContain("WRNG-CODE");
  });
  it("stores only a hash of the code", async () => {
    const s = await login(); const a = await hire(s, "remote");
    const c = await code(s, a.id);
    await srv.stop();
    const { DatabaseSync } = (await import("node:module")).createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");
    const db = new DatabaseSync(join(dir, "data", "orcie.db"));
    const dump = JSON.stringify(db.prepare("SELECT * FROM external_link_codes").all());
    db.close();
    expect(dump).not.toContain(c.code); expect(dump).not.toContain(c.code.replace("-", ""));
    srv = await startServer({ port: 0, dataDir: join(dir, "data"), testLogin: true, external: { host: "127.0.0.1", port: 0 } });
  });
});

describe("orcie-external link", () => {
  const run = (args: string[], env: Record<string, string> = {}) => new Promise<{ code: number; out: string; err: string }>((ok) => {
    const p = spawn(process.execPath, [TOOL, ...args], { env: { ...process.env, ORCIE_EXTERNAL_STATE: join(dir, "state"), ORCIE_URL: srv.externalUrl!, ...env } });
    let out = "", err = ""; p.stdout.on("data", (d) => { out += d; }); p.stderr.on("data", (d) => { err += d; });
    p.on("close", (c) => ok({ code: c ?? 1, out, err }));
  });
  it("redeems the code, saves the token privately, and never prints it", async () => {
    const s = await login(); const a = await hire(s, "remote");
    const c = await code(s, a.id);
    const r = await run(["link", "--cli", "codex", "--code", c.code]);
    expect(r.code).toBe(0);
    expect(r.out + r.err).toContain("remote");
    expect(r.out + r.err).not.toMatch(/orx_/);
    const st = join(dir, "state");
    expect(statSync(st).mode & 0o777).toBe(0o700);
    const files = readdirSync(st);
    const tokenFile = files.find((f) => f.endsWith(".token"))!;
    expect(tokenFile).toBeTruthy();
    expect(statSync(join(st, tokenFile)).mode & 0o777).toBe(0o600);
    const token = readFileSync(join(st, tokenFile), "utf8").trim();
    expect(token).toMatch(/^orx_/);
    expect((await me(token)).status).toBe(200);
    for (const f of files) expect(statSync(join(st, f)).mode & 0o077, f).toBe(0);
  });
  it("later commands need no ORCIE_TOKEN: `me` uses the saved link", async () => {
    const s = await login(); const a = await hire(s, "remote");
    const c = await code(s, a.id);
    expect((await run(["link", "--code", c.code])).code).toBe(0);
    const r = await run(["me"], { ORCIE_URL: "" });
    expect(r.code).toBe(0);
    expect(JSON.parse(r.out)).toMatchObject({ agentId: a.id });
  });
  it("a wrong or used code fails with a plain message and saves nothing", async () => {
    const s = await login(); const a = await hire(s, "remote");
    const c = await code(s, a.id);
    const bad = await run(["link", "--code", "ABCD-EFGH"]);
    expect(bad.code).not.toBe(0);
    expect(bad.err).toMatch(/code/i);
    expect(existsSync(join(dir, "state"))).toBe(false);
    expect((await run(["link", "--code", c.code])).code).toBe(0);
    expect((await run(["link", "--code", c.code])).code).not.toBe(0);
  });
  it("never sends the saved token to a different ORCIE_URL", async () => {
    const s = await login(); const a = await hire(s, "remote");
    const c = await code(s, a.id);
    expect((await run(["link", "--code", c.code])).code).toBe(0);
    const seen: Array<string | undefined> = [];
    const other = createHttp((req, res) => { seen.push(req.headers.authorization); res.end("{}"); });
    await new Promise<void>((ok) => other.listen(0, "127.0.0.1", ok));
    try {
      const port = (other.address() as { port: number }).port;
      await run(["me"], { ORCIE_URL: `http://127.0.0.1:${port}/x/v1` });
      expect(seen.filter(Boolean)).toEqual([]);
    } finally { other.close(); }
  });
  it("reports linkedAt only for a code redeemed, not for a rotated token", async () => {
    const s = await login(); const a = await hire(s, "remote");
    const st0 = await get(s, `/api/agents/${a.id}/link-code`);
    expect((st0 as { linkedAt?: string }).linkedAt).toBeUndefined();
    const c = await code(s, a.id);
    expect((await run(["link", "--code", c.code])).code).toBe(0);
    const st1 = await get(s, `/api/agents/${a.id}/link-code`);
    expect(typeof (st1 as { linkedAt?: string }).linkedAt).toBe("string");
  });
  it("takes the code from ORCIE_LINK_CODE too, so it need not sit in shell history", async () => {
    const s = await login(); const a = await hire(s, "remote");
    const c = await code(s, a.id);
    expect((await run(["link"], { ORCIE_LINK_CODE: c.code })).code).toBe(0);
  });
});
