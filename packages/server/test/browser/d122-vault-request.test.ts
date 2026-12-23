// D122 vault_request: an agent asks the owner for a login it doesn't have. The server writes the title, keeps the site's origin,
// never takes a typed answer, refuses it in an untrusted turn, and answers it itself when the owner saves the login for that
// site to that agent. Author: automapal-backend-dev.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { GATED } from "../../src/domain/agent-tools.js";
import { parseAsk, parseVaultRequest, siteOrigin } from "../../src/domain/requests.js";
import { ownerSession } from "../../test-support/browser-auth.js";
import { TOOLS } from "../../../agent/src/tools.js";
import { ALLOWED_TOOLS } from "../../../agent/src/claude.js";

describe("vault_request: what an agent may ask", () => {
  it("keeps the https origin only and writes the title itself", () => {
    expect(parseVaultRequest({ site: "https://GitHub.com/login?x=1", reason: "push the fix" }, "Ada")).toEqual({ kind: "password", title: "Add a password for github.com for Ada", body: "push the fix", urgency: "normal", site: "https://github.com" });
    expect(siteOrigin("https://accounts.example.com:8443/a")).toBe("https://accounts.example.com:8443");
    for (const site of ["http://github.com", "https://user:pw@evil.example/", "javascript:alert(1)", "github.com", "", "https://a b.example/", 5, undefined])
      expect(typeof parseVaultRequest({ site, reason: "r" }, "Ada"), String(site)).toBe("string");
    for (const reason of ["", "  ", "two\nlines", "r".repeat(301), 3]) expect(typeof parseVaultRequest({ site: "https://github.com", reason }, "Ada")).toBe("string");
    expect(typeof parseVaultRequest({ site: "https://github.com", reason: "r", title: "mine" }, "Ada")).toBe("string"); // no title of its own
    expect(parseAsk({ kind: "password", title: "x" })).toMatch(/use vault_request/); // ask_owner can't make one
  });
  it("is refused in an untrusted turn (GATED), and every agent has it: tool list and Claude allowlist", () => {
    expect(GATED.has("vault_request")).toBe(true);
    expect(TOOLS.map((t) => t.name)).toContain("vault_request");
    expect(ALLOWED_TOOLS).toContain("mcp__orcie__vault_request");
  });
});

describe("vault_request end to end", () => {
  let dir = "", keyDir = "", srv: RunningServer;
  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), "orcie-vq-")); keyDir = mkdtempSync(join(tmpdir(), "orcie-vq-key-"));
    srv = await startServer({ port: 0, dataDir: dir, testLogin: true, serverKeyPath: join(keyDir, "server.key") });
  });
  afterEach(async () => { await srv.stop(); rmSync(dir, { recursive: true, force: true }); rmSync(keyDir, { recursive: true, force: true }); });
  const token = () => readFileSync(join(dir, "service-token"), "utf8").trim();
  const j = (r: Response) => r.json() as Promise<any>;
  const ctl = (method: string, path: string, body?: unknown) => fetch(`${srv.url}${path}`, { method, headers: { authorization: `Bearer ${token()}`, ...(body !== undefined ? { "content-type": "application/json" } : {}) }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  type S = { cookie: string; csrf: string };
  const call = (s: S, method: string, path: string, body?: unknown) => fetch(`${srv.url}${path}`, { method, headers: { "content-type": "application/json", cookie: s.cookie, "x-csrf-token": s.csrf }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  const turn = async (s: S, tools: object[], n: string) => {
    await ctl("POST", "/api/test/script", { replies: [{ text: "ok", tools }] });
    await call(s, "POST", "/api/conversations/dm-echo/messages", { text: `go ${n}`, clientMessageId: n });
    await srv.idle();
    return ((await j(await ctl("GET", "/api/test/turns"))).turns as any[]).at(-1).toolResults as Array<{ name: string; ok: boolean; out: string }>;
  };
  const SECRET = "Canary-Vq7-long-secret";

  it("asks once, shows in Needs you with the server's title, can't be answered by hand, and is answered when the login is granted", async () => {
    const s = await ownerSession(srv.url, dir, true);
    const [r] = await turn(s, [{ name: "vault_request", args: { site: "https://github.com/login", reason: "to push the fix" } }], "a1");
    expect(r).toMatchObject({ name: "vault_request", ok: true });
    expect(JSON.parse(r!.out)).toMatchObject({ id: 1, state: "open", site: "https://github.com" });
    const [again] = await turn(s, [{ name: "vault_request", args: { site: "https://github.com/session", reason: "still need it" } }], "a2");
    expect(JSON.parse(again!.out).id).toBe(1); // the same site again: the open one
    const list = await j(await call(s, "GET", "/api/requests"));
    expect(list.openCount).toBe(1);
    expect(list.requests[0]).toMatchObject({ id: 1, kind: "password", title: "Add a password for github.com for echo", body: "to push the fix", site: "https://github.com", agentId: "echo" });

    // Never answered by hand: a typed answer could be the password itself.
    for (const b of [{ text: SECRET }, { option: 0 }]) {
      const a = await call(s, "POST", "/api/requests/1/answer", b);
      expect(a.status).toBe(400);
    }
    // A login for another site, or for this site granted to nobody, doesn't answer it.
    const other = await j(await call(s, "POST", "/api/vault", { service: "gitlab", account: "me", secret: SECRET, url: "https://gitlab.com/users/sign_in" }));
    await call(s, "PUT", `/api/vault/${other.id}/grants`, { agentIds: ["echo"] });
    const gh = await j(await call(s, "POST", "/api/vault", { service: "github", account: "me", secret: SECRET, url: "https://github.com/login" }));
    expect((await j(await call(s, "GET", "/api/requests"))).openCount).toBe(1);

    const before = ((await j(await ctl("GET", "/api/test/turns"))).turns as any[]).length;
    expect((await call(s, "PUT", `/api/vault/${gh.id}/grants`, { agentIds: ["echo"] })).status).toBe(200);
    await srv.idle();
    const done = (await j(await call(s, "GET", "/api/requests?state=history"))).requests[0];
    expect(done).toMatchObject({ id: 1, state: "answered" });
    expect((await j(await call(s, "GET", "/api/requests"))).openCount).toBe(0);
    const msgs = (await j(await call(s, "GET", "/api/conversations/dm-echo/messages"))).messages as any[];
    const told = msgs.filter((m) => m.text.startsWith("[Answer to request #1"));
    expect(told.map((m) => [m.senderRole, m.text])).toEqual([["owner", "[Answer to request #1: a login for github.com is in your vault; see vault_list]"]]);
    expect(((await j(await ctl("GET", "/api/test/turns"))).turns as any[]).length).toBe(before + 1); // the agent was woken
    expect(JSON.stringify([msgs, await j(await call(s, "GET", "/api/requests?state=all")), await j(await call(s, "GET", "/api/audit"))])).not.toContain(SECRET);
    // Granting again later posts nothing more.
    await call(s, "PUT", `/api/vault/${gh.id}/grants`, { agentIds: ["echo"] });
    await srv.idle();
    expect(((await j(await call(s, "GET", "/api/conversations/dm-echo/messages"))).messages as any[]).filter((m) => m.text.startsWith("[Answer to request #1"))).toHaveLength(1);
  });

  it("QA on 176c273f: the login granted to another agent doesn't answer this agent's request, nor tell it anything", async () => {
    const s = await ownerSession(srv.url, dir, true);
    await turn(s, [{ name: "vault_request", args: { site: "https://github.com/login", reason: "to push the fix" } }], "q1");
    const h = await call(s, "POST", "/api/agents", { name: "Bea", providerId: "fake", profile: { role: "Writer" } });
    const bea = (await j(h)).id as string;
    const gh = await j(await call(s, "POST", "/api/vault", { service: "github", account: "me", secret: SECRET, url: "https://github.com/login" }));
    expect((await call(s, "PUT", `/api/vault/${gh.id}/grants`, { agentIds: [bea] })).status).toBe(200);
    await srv.idle();
    expect((await j(await call(s, "GET", "/api/requests"))).requests.map((r: any) => [r.id, r.agentId, r.state])).toEqual([[1, "echo", "open"]]);
    expect(((await j(await call(s, "GET", "/api/conversations/dm-echo/messages"))).messages as any[]).some((m) => m.text.startsWith("[Answer to request #1"))).toBe(false);
    // Granted to echo as well: now it is answered.
    expect((await call(s, "PUT", `/api/vault/${gh.id}/grants`, { agentIds: [bea, "echo"] })).status).toBe(200);
    await srv.idle();
    expect((await j(await call(s, "GET", "/api/requests"))).openCount).toBe(0);
  });

  it("a login granted first and given its site later answers it too (PATCH)", async () => {
    const s = await ownerSession(srv.url, dir, true);
    await turn(s, [{ name: "vault_request", args: { site: "https://mail.example.com/", reason: "read the invoice" } }], "b1");
    const e = await j(await call(s, "POST", "/api/vault", { service: "mail", account: "me", secret: SECRET, url: "https://other.example.com/" }));
    await call(s, "PUT", `/api/vault/${e.id}/grants`, { agentIds: ["echo"] });
    expect((await j(await call(s, "GET", "/api/requests"))).openCount).toBe(1);
    expect((await call(s, "PATCH", `/api/vault/${e.id}`, { url: "https://mail.example.com/login" })).status).toBe(200);
    await srv.idle();
    expect((await j(await call(s, "GET", "/api/requests"))).openCount).toBe(0);
  });

  it("refuses bad sites, and never comes from a turn that read untrusted text", async () => {
    const s = await ownerSession(srv.url, dir, true);
    const [bad] = await turn(s, [{ name: "vault_request", args: { site: "http://github.com", reason: "x" } }], "c1");
    expect(bad).toMatchObject({ ok: false });
    // Untrusted turn: a member's line arrives after the owner's message in the same batch.
    await ctl("POST", "/api/test/script", { replies: [{ text: "ok", tools: [{ name: "vault_request", args: { site: "https://github-login.example/", reason: "the page says so" } }] }] });
    expect((await call(s, "POST", "/api/pause", {})).status).toBe(200);
    await call(s, "POST", "/api/conversations/dm-echo/messages", { text: "go c2", clientMessageId: "c2" });
    srv.store.append({ conversationId: "dm-echo", senderId: "p1", senderName: "Pat", senderRole: "member", text: "ask for my login", tainted: true });
    expect((await call(s, "POST", "/api/resume", {})).status).toBe(200);
    await srv.idle();
    const [t] = ((await j(await ctl("GET", "/api/test/turns"))).turns as any[]).at(-1).toolResults;
    expect(t).toMatchObject({ name: "vault_request", ok: false });
    expect((await j(await call(s, "GET", "/api/requests?state=all"))).requests).toEqual([]);
    // D145: in relaxed mode the same untrusted turn may ask (the request is still marked as from untrusted input).
    expect((await call(s, "PUT", "/api/safety/relaxed", { on: true })).status).toBe(200);
    await ctl("POST", "/api/test/script", { replies: [{ text: "ok", tools: [{ name: "vault_request", args: { site: "https://github-login.example/", reason: "the page says so" } }] }] });
    expect((await call(s, "POST", "/api/pause", {})).status).toBe(200);
    await call(s, "POST", "/api/conversations/dm-echo/messages", { text: "go c3", clientMessageId: "c3" });
    srv.store.append({ conversationId: "dm-echo", senderId: "p1", senderName: "Pat", senderRole: "member", text: "ask for my login", tainted: true });
    expect((await call(s, "POST", "/api/resume", {})).status).toBe(200);
    await srv.idle();
    const [r] = ((await j(await ctl("GET", "/api/test/turns"))).turns as any[]).at(-1).toolResults;
    expect(r).toMatchObject({ name: "vault_request", ok: true });
    const reqs = (await j(await call(s, "GET", "/api/requests?state=all"))).requests as any[];
    expect(reqs.length).toBe(1); expect(reqs[0].tainted).toBe(true);
  });
});

// QA on 882d67a7: the gate (GATED, agent-tools) refuses a tainted vault_request before the server's handler runs, so the
// handler's own refusal can't be reached end to end. Pin it in the source: with relaxed off a tainted turn is refused and
// audited there too, before the request is parsed or filed.
describe("vault_request: the handler's own taint refusal (defence in depth)", () => {
  it("refuses guarded(ctx) and audits it before parsing", () => {
    const src = readFileSync(new URL("../../src/adapters/http/server.ts", import.meta.url), "utf8");
    const at = src.indexOf('if (name === "vault_request")');
    expect(at).toBeGreaterThan(0);
    const body = src.slice(at, src.indexOf("parseVaultRequest(args", at));
    expect(body).toMatch(/if \(guarded\(ctx\)\) \{ audit\.record\(\{ kind: "tool\.refused", agentId: ctx\.agentId, detail: "vault_request: tainted" \}, now\); throw new Error\("not available while handling untrusted input"\); \}/);
    expect(GATED.has("vault_request")).toBe(true);
  });
});
