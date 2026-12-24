// D114 host-agents switch (Author: automapal-backend-dev): off by default; on needs a passed two-step sign-in; on and off are
// audited; off stops every host session.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { base32Decode, codeAt } from "../../src/domain/totp.js";
import type { HostSessions } from "../../src/domain/host-agents.js";

let srv: RunningServer; let dir: string; const stopped: string[] = [];
const sessions: HostSessions = { state: () => "running", start: async () => "running", stop: async (id) => { stopped.push(id); }, check: async () => "running", known: () => ["h1", "h2"] };
beforeAll(async () => { dir = mkdtempSync(join(tmpdir(), "d114s-")); srv = await startServer({ port: 0, dataDir: dir, testLogin: true, hostSessions: sessions }); });
afterAll(async () => { await srv.stop(); rmSync(dir, { recursive: true, force: true }); });

async function login() {
  const l = await fetch(`${srv.url}/api/test/login`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${readFileSync(join(dir, "service-token"), "utf8").trim()}` }, body: JSON.stringify({ as: "owner" }) });
  const cookie = (l.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
  const csrf = (await (await fetch(`${srv.url}/api/session`, { headers: { cookie } })).json() as { csrfToken: string }).csrfToken;
  return { cookie, csrf };
}
const call = (who: { cookie: string; csrf: string }, method: string, body?: unknown) => fetch(`${srv.url}/api/safety/host-agents`, { method, headers: { "content-type": "application/json", cookie: who.cookie, "x-csrf-token": who.csrf }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
const audit = async (who: { cookie: string }, kind: string) => ((await (await fetch(`${srv.url}/api/audit?kind=${kind}`, { headers: { cookie: who.cookie } })).json()) as { entries: unknown[] }).entries.length;

describe("D114 host-agents switch", () => {
  it("is off by default; on is refused before two-step sign-in is set up and passed; on, then off ends the sessions", async () => {
    let s = await login();
    expect(await (await call(s, "GET")).json()).toEqual({ on: false });
    const r = await call(s, "PUT", { on: true });
    expect(r.status).toBe(403);
    expect((await r.json() as { code: string }).code).toBe("2fa_setup_required");
    // set up and pass two-step sign-in
    const e = await (await fetch(`${srv.url}/api/2fa/enroll`, { method: "POST", headers: { "content-type": "application/json", cookie: s.cookie, "x-csrf-token": s.csrf }, body: "{}" })).json() as { secret: string };
    const c = await fetch(`${srv.url}/api/2fa/confirm`, { method: "POST", headers: { "content-type": "application/json", cookie: s.cookie, "x-csrf-token": s.csrf }, body: JSON.stringify({ code: codeAt(base32Decode(e.secret), Math.floor(Date.now() / 30_000)) }) });
    const cookie = (c.headers.get("set-cookie") ?? "").split(";")[0] ?? s.cookie;
    s = { cookie, csrf: (await (await fetch(`${srv.url}/api/session`, { headers: { cookie } })).json() as { csrfToken: string }).csrfToken };
    expect(await audit(s, "safety.host_agents_refused")).toBe(1);
    const on = await call(s, "PUT", { on: true });
    expect(on.status).toBe(200);
    expect(await on.json()).toMatchObject({ on: true, since: expect.any(String) });
    expect(stopped).toEqual([]);
    expect((await call(s, "PUT", { on: false })).status).toBe(200);
    expect(stopped).toEqual(["h1", "h2"]);
    expect(await audit(s, "safety.host_agents_on")).toBe(1);
    expect(await audit(s, "safety.host_agents_off")).toBe(1);
    expect(await (await call(s, "GET")).json()).toEqual({ on: false });
    expect((await call(s, "PUT", { on: "yes" })).status).toBe(400);
  });
});
