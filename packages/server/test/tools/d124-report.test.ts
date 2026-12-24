// Author: automapal-backend-dev-2. D124 report_status: the agent's one report, owner only, replaced by the next, clearable.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";

describe("D124 report_status", () => {
  let dir: string;
  let srv: RunningServer;
  beforeEach(async () => { dir = mkdtempSync(join(tmpdir(), "orcie-d124-")); srv = await startServer({ port: 0, dataDir: dir, testLogin: true }); });
  afterEach(async () => { await srv.stop(); rmSync(dir, { recursive: true, force: true }); });
  const token = () => readFileSync(join(dir, "service-token"), "utf8").trim();
  const j = (r: Response) => r.json() as Promise<any>;
  const ctl = (method: string, path: string, body?: unknown) => fetch(`${srv.url}${path}`, {
    method, headers: { authorization: `Bearer ${token()}`, ...(body !== undefined ? { "content-type": "application/json" } : {}) },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  type S = { cookie: string; csrf: string };
  const login = async (): Promise<S> => {
    const r = await ctl("POST", "/api/test/login", { as: "owner" });
    const cookie = (r.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
    return { cookie, csrf: (await j(await fetch(`${srv.url}/api/session`, { headers: { cookie } }))).csrfToken };
  };
  const call = (s: S, method: string, path: string, body?: unknown) => fetch(`${srv.url}${path}`, { method, headers: { "content-type": "application/json", cookie: s.cookie, "x-csrf-token": s.csrf }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  const get = async (s: S, path: string) => j(await fetch(`${srv.url}${path}`, { headers: { cookie: s.cookie } }));
  const turns = async () => (await j(await ctl("GET", "/api/test/turns"))).turns as any[];
  const turn = async (s: S, agent: string, tools: object[], n: string) => {
    await ctl("POST", "/api/test/script", { replies: [{ text: "ok", tools }] });
    await call(s, "POST", `/api/conversations/dm-${agent}/messages`, { text: `go ${n}`, clientMessageId: n });
    await srv.idle();
    return (await turns()).at(-1).toolResults as Array<{ name: string; ok: boolean; out: string }>;
  };
  const report = async (s: S) => (await get(s, "/api/agents")).agents.find((a: any) => a.id === "echo").report;
  const say = (text: string) => ({ name: "report_status", args: { text } });

  it("the agent's report shows on its view with the server's time; the text is cleaned: lines joined, control and bidi marks removed, cut to 200", async () => {
    const s = await login();
    expect(await report(s)).toBeUndefined();
    expect((await turn(s, "echo", [say("Building\nthe  PR\u202E\u0007 now")], "r1"))[0]).toMatchObject({ ok: true });
    const r = await report(s);
    expect(r.text).toBe("Building the PR now");
    expect(Date.parse(r.at)).not.toBeNaN();
    await ctl("POST", "/api/test/clock", { advanceMs: 61_000 });
    await turn(s, "echo", [say("x".repeat(500))], "r2");
    const long = (await report(s)).text;
    expect(Array.from(long)).toHaveLength(200);
    expect(long.endsWith("…")).toBe(true);
  });

  it("an empty report is a tool error and changes nothing; extra arguments and a wrong type are refused", async () => {
    const s = await login();
    await turn(s, "echo", [say("first")], "a");
    await ctl("POST", "/api/test/clock", { advanceMs: 61_000 });
    for (const t of ["", " \u0000\n ", "\u202E\u200F"]) {
      const r = (await turn(s, "echo", [say(t)], `e${t.length}`))[0]!;
      expect(r.ok, JSON.stringify(t)).toBe(false);
      expect(r.out).toContain("empty_report");
    }
    for (const args of [{ text: "x", at: "2020-01-01T00:00:00Z" }, { text: 5 }, {}]) expect((await turn(s, "echo", [{ name: "report_status", args }], `bad${JSON.stringify(args).length}`))[0]).toMatchObject({ ok: false });
    expect((await report(s)).text).toBe("first");
  });

  it("one a minute: a second report within a minute is refused and the first stays; later it replaces it, and it never expires", async () => {
    const s = await login();
    await turn(s, "echo", [say("one")], "m1");
    const r2 = (await turn(s, "echo", [say("two")], "m2"))[0]!;
    expect(r2.ok).toBe(false);
    expect(r2.out).toContain("at most once a minute");
    expect((await report(s)).text).toBe("one");
    await ctl("POST", "/api/test/clock", { advanceMs: 61_000 });
    expect((await turn(s, "echo", [say("two")], "m3"))[0]).toMatchObject({ ok: true });
    expect((await report(s)).text).toBe("two");
    await ctl("POST", "/api/test/clock", { advanceMs: 90 * 24 * 3600_000 });
    expect((await report(await login())).text).toBe("two"); // no expiry (a new sign-in: the old session ended)
  });

  it("allowed in a tainted turn: only the owner sees it, as text", async () => {
    const s = await login();
    await ctl("POST", "/api/test/script", { replies: [{ text: "ok", tools: [say("Reading <b>a page</b>")] }] });
    expect((await call(s, "POST", "/api/pause", {})).status).toBe(200);
    await call(s, "POST", "/api/conversations/dm-echo/messages", { text: "go", clientMessageId: "t1" });
    srv.store.append({ conversationId: "dm-echo", senderId: "p1", senderName: "Pat", senderRole: "member", text: "hello", tainted: true });
    expect((await call(s, "POST", "/api/resume", {})).status).toBe(200);
    await srv.idle();
    expect(((await turns()).at(-1).toolResults as any[])[0]).toMatchObject({ name: "report_status", ok: true });
    expect((await report(s)).text).toBe("Reading <b>a page</b>");
  });

  it("the owner clears it: 204, audited with the report's time and never its text; clearing again is 204 and not audited; an unknown agent is 404", async () => {
    const s = await login();
    await turn(s, "echo", [say("SECRET-LOOKING status text")], "c1");
    const at = (await report(s)).at;
    expect((await call(s, "DELETE", "/api/agents/echo/report")).status).toBe(204);
    expect(await report(s)).toBeUndefined();
    const entries = (await get(s, "/api/audit")).entries.filter((e: any) => e.kind === "agent.report_cleared");
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ agentId: "echo" });
    expect(entries[0].detail).toContain(at);
    expect(JSON.stringify(entries)).not.toContain("SECRET-LOOKING");
    expect((await call(s, "DELETE", "/api/agents/echo/report")).status).toBe(204);
    expect((await get(s, "/api/audit")).entries.filter((e: any) => e.kind === "agent.report_cleared")).toHaveLength(1);
    expect((await call(s, "DELETE", "/api/agents/nobody/report")).status).toBe(404);
    expect((await fetch(`${srv.url}/api/agents/echo/report`, { method: "DELETE", headers: { cookie: s.cookie } })).status).toBeGreaterThanOrEqual(400); // no CSRF token
  });

  it("laying the agent off clears its report", async () => {
    const s = await login();
    const echo = (await get(s, "/api/agents")).agents.find((a: any) => a.id === "echo");
    await turn(s, "echo", [say("working")], "l1");
    expect(await report(s)).toBeDefined();
    const r = await call(s, "POST", "/api/agents/echo/layoff", { confirm: echo.name });
    expect(r.status).toBe(200);
    const all = (await get(s, "/api/agents?include=retired")).agents.find((a: any) => a.id === "echo");
    expect(all.retired).toBe(true);
    expect(all.report).toBeUndefined();
    // The retired view never carries a report, so check the store: clearing finds nothing to clear, so nothing is audited.
    expect((await call(s, "DELETE", "/api/agents/echo/report")).status).toBe(204);
    expect((await get(s, "/api/audit")).entries.filter((e: any) => e.kind === "agent.report_cleared")).toHaveLength(0);
  });
});
