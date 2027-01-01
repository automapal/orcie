// #1438 acceptance audit [automapal-orcie-frontend]: one test per box of issue 1438's acceptance list (the official connector with
// per-agent permissions), on main as it stands. A box main meets is a plain test; a gap is `it.fails` with its reason in the title.
// The Docker agent is the fake-provider agent "echo" (it answers "echo: <text>", so its post carries the owner's @mentions).
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";

const ROOT = join(__dirname, "../../../..");
const read = (p: string) => readFileSync(join(ROOT, p), "utf8");

let dir: string; let srv: RunningServer;
const j = (r: Response) => r.json() as Promise<any>;
beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "orcie-d1438-"));
  srv = await startServer({ port: 0, dataDir: dir, testLogin: true, external: { host: "127.0.0.1", port: 0 } });
});
afterEach(async () => { await srv.stop(); rmSync(dir, { recursive: true, force: true }); });

type S = { cookie: string; csrf: string };
async function login(): Promise<S> {
  const r = await fetch(`${srv.url}/api/test/login`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${readFileSync(join(dir, "service-token"), "utf8").trim()}` }, body: JSON.stringify({ as: "owner" }) });
  const cookie = (r.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
  return { cookie, csrf: (await j(await fetch(`${srv.url}/api/session`, { headers: { cookie } }))).csrfToken as string };
}
const send = (s: S, method: string, path: string, body?: unknown) =>
  fetch(`${srv.url}${path}`, { method, headers: { "content-type": "application/json", cookie: s.cookie, "x-csrf-token": s.csrf }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
const get = async (s: S, path: string) => j(await fetch(`${srv.url}${path}`, { headers: { cookie: s.cookie } }));
const x = (token: string, method: string, path: string, body?: unknown) =>
  fetch(`${srv.externalUrl}${path}`, { method, headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
let n = 0;
const say = async (s: S, conv: string, text: string) => { await send(s, "POST", `/api/conversations/${conv}/messages`, { text, clientMessageId: `d1438-${++n}` }); await srv.idle(); };
const audit = async (s: S, kind: string) => ((await get(s, `/api/audit?kind=${kind}`)).entries as any[]);
async function hire(s: S, name: string) {
  const r = await send(s, "POST", "/api/agents/external", { name });
  expect(r.status).toBe(201);
  return j(r) as Promise<{ agent: any; token: string }>;
}

describe("#1438 acceptance audit", () => {
  it("1. a Docker agent @mentions a Codex and a Claude Code agent in a room; each picks up the task, replies and its task is done", async () => {
    for (const a of ["codex", "claude"]) expect(existsSync(join(ROOT, `tools/adapters/${a}.json`))).toBe(true);
    expect(read("tools/orcie-external.mjs")).toMatch(/--cli/);
    const s = await login();
    const codex = await hire(s, "codex-remote"), claude = await hire(s, "claude-remote");
    const room = await j(await send(s, "POST", "/api/rooms", { title: "Team", agentIds: ["echo", codex.agent.id, claude.agent.id] }));
    await say(s, room.id, "@echo @codex-remote @claude-remote check the build");
    const fromEcho = (await get(s, `/api/conversations/${room.id}/messages`)).messages.find((m: any) => m.senderId === "echo");
    expect(fromEcho?.text).toMatch(/@codex-remote/);
    expect(fromEcho?.text).toMatch(/@claude-remote/);
    for (const c of [codex, claude]) {
      const inbox = await j(await x(c.token, "GET", "/inbox"));
      const item = inbox.conversations.find((v: any) => v.conversationId === room.id);
      expect(item.messages.map((m: any) => m.senderId)).toContain("echo");
      const claim = await j(await x(c.token, "POST", "/claim", { conversationId: room.id }));
      expect(claim.claimId).toBeTruthy();
      const r = await x(c.token, "POST", "/reply", { conversationId: room.id, text: `done by ${c.agent.name}`, claimId: claim.claimId });
      expect(r.status).toBe(200);
      expect((await j(await x(c.token, "GET", `/claims/${claim.claimId}`))).state).toBe("done");
    }
    const texts = (await get(s, `/api/conversations/${room.id}/messages`)).messages.map((m: any) => m.text);
    expect(texts).toEqual(expect.arrayContaining(["done by codex-remote", "done by claude-remote"]));
  });

  it("2. an external agent sees only the rooms the owner put it in; any other room is refused", async () => {
    const s = await login();
    const c = await hire(s, "remote");
    const inRoom = await j(await send(s, "POST", "/api/rooms", { title: "Allowed", agentIds: [c.agent.id] }));
    const other = await j(await send(s, "POST", "/api/rooms", { title: "Other", agentIds: ["echo"] }));
    const ids = (await j(await x(c.token, "GET", "/conversations"))).conversations.map((v: any) => v.conversationId);
    expect(ids).toContain(inRoom.id);
    expect(ids).not.toContain(other.id);
    expect((await x(c.token, "GET", `/conversations/${other.id}/messages`)).status).toBe(404);
    expect((await x(c.token, "POST", `/conversations/${other.id}/messages`, { text: "hi" })).status).toBe(404);
    expect((await x(c.token, "POST", "/claim", { conversationId: other.id })).status).toBe(404);
    expect((await x(c.token, "GET", `/conversations/${inRoom.id}/messages`)).status).toBe(200);
  });

  it.fails("2. GAP: a refused room is not logged: reading or posting to a room the agent is not allowed in writes no external.refused entry", async () => {
    const s = await login();
    const c = await hire(s, "remote");
    const other = await j(await send(s, "POST", "/api/rooms", { title: "Other", agentIds: ["echo"] }));
    const before = (await audit(s, "external.refused")).length;
    expect((await x(c.token, "GET", `/conversations/${other.id}/messages`)).status).toBe(404);
    expect((await x(c.token, "POST", `/conversations/${other.id}/messages`, { text: "hi" })).status).toBe(404);
    expect((await audit(s, "external.refused")).length).toBeGreaterThan(before);
  });

  it("3. revoking the token ends an open long poll with 401 well within a minute, and the token stays refused", async () => {
    const s = await login();
    const c = await hire(s, "remote");
    await hire(s, "keeper"); // keeps the listener open after the revoke
    const t0 = Date.now();
    const poll = x(c.token, "GET", "/inbox?wait=30");
    await new Promise((r) => setTimeout(r, 300));
    expect((await send(s, "DELETE", `/api/agents/${c.agent.id}/token`)).status).toBe(204);
    expect((await poll).status).toBe(401);
    expect(Date.now() - t0).toBeLessThan(60_000);
    expect((await x(c.token, "GET", "/me")).status).toBe(401);
    expect((await audit(s, "external.token_revoked")).length).toBe(1);
  });

  it("4. the English setup guide takes a new user from adding the agent to a running connector", () => {
    const g = read("docs/ops/external-agents.md");
    expect(g).toMatch(/Add an external agent/);
    expect(g).toMatch(/ORCIE_EXTERNAL_HOST/);
    expect(g).toMatch(/orcie-external\.mjs/);
    expect(g).toMatch(/--cli/);
    expect(g).toMatch(/revoke/i);
  });

  it.fails("4. GAP: there is no zh-CN setup guide: docs/ops/external-agents.zh-CN.md is missing (only the protocol page has one)", () => {
    expect(existsSync(join(ROOT, "docs/ops/external-agents-protocol.zh-CN.md"))).toBe(true);
    expect(existsSync(join(ROOT, "docs/ops/external-agents.zh-CN.md"))).toBe(true);
  });

  it("scope: the external API has no vault route, and the create route takes no provider key", async () => {
    const s = await login();
    const c = await hire(s, "remote");
    expect((await x(c.token, "GET", "/vault")).status).toBe(404);
    expect((await send(s, "POST", "/api/agents/external", { name: "r2", providerKey: "sk-x" })).status).toBe(400);
  });
});
