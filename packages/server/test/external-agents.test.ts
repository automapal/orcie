// External agents (spec 07.5, 04.7; milestone X): owner routes, the separate listener, tokens, deny list, pause, limits and taint.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { startServer, type RunningServer } from "../src/adapters/http/server.js";
import { openFileCredentials } from "../src/adapters/file-credentials.js";
import { allowedExternalHost } from "../src/adapters/http/external-api.js";

let dir: string; let srv: RunningServer;
const j = (r: Response) => r.json() as Promise<any>;
beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "orcie-ext-"));
  srv = await startServer({ port: 0, dataDir: dir, testLogin: true, enforceDailyLimits: true, external: { host: "127.0.0.1", port: 0 } });
});
afterEach(async () => { await srv.stop(); rmSync(dir, { recursive: true, force: true }); });

async function login() {
  const r = await fetch(`${srv.url}/api/test/login`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${readFileSync(join(dir, "service-token"), "utf8").trim()}` }, body: JSON.stringify({ as: "owner" }) });
  const cookie = (r.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
  return { cookie, csrf: (await j(await fetch(`${srv.url}/api/session`, { headers: { cookie } }))).csrfToken as string };
}
type S = { cookie: string; csrf: string };
const send = (s: S, method: string, path: string, body?: unknown) =>
  fetch(`${srv.url}${path}`, { method, headers: { "content-type": "application/json", cookie: s.cookie, "x-csrf-token": s.csrf }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
const get = async (s: S, path: string) => j(await fetch(`${srv.url}${path}`, { headers: { cookie: s.cookie } }));
const x = (token: string, method: string, path: string, body?: unknown) =>
  fetch(`${srv.externalUrl}${path}`, { method, headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
let n = 0;
const say = async (s: S, conv: string, text: string) => { await send(s, "POST", `/api/conversations/${conv}/messages`, { text, clientMessageId: `m${++n}` }); await srv.idle(); };
const audit = async (s: S, kind: string) => ((await get(s, `/api/audit?kind=${kind}`)).entries as any[]);

async function hire(s: S, name = "remote", deny?: string[]) {
  const r = await send(s, "POST", "/api/agents/external", { name, ...(deny ? { deny } : {}) });
  expect(r.status).toBe(201);
  return j(r) as Promise<{ agent: any; token: string; endpoint: string }>;
}

describe("external listener address (07.5)", () => {
  it("allows loopback and private networks only", () => {
    for (const h of ["127.0.0.1", "::1", "10.1.2.3", "172.16.0.1", "172.31.255.1", "192.168.1.5", "100.64.0.1", "100.127.1.1", "fd7a:115c:a1e0::1"]) expect(allowedExternalHost(h), h).toBe(true);
    for (const h of ["0.0.0.0", "::", "8.8.8.8", "172.32.0.1", "100.128.0.1", "192.169.0.1", "2001:db8::1", "example.com", "localhost", "::ffff:8.8.8.8", ""]) expect(allowedExternalHost(h), h).toBe(false);
  });
  it("start-up refuses a public or wildcard address and the UI's port", async () => {
    const d2 = mkdtempSync(join(tmpdir(), "orcie-ext2-"));
    try {
      await expect(startServer({ port: 0, dataDir: d2, external: { host: "0.0.0.0", port: 0 } })).rejects.toThrow(/refusing to bind/);
      await expect(startServer({ port: 0, dataDir: d2, external: { host: "8.8.8.8", port: 0 } })).rejects.toThrow(/refusing to bind/);
      await expect(startServer({ port: 39187, dataDir: d2, external: { host: "127.0.0.1", port: 39187 } })).rejects.toThrow(/must differ/);
    } finally { rmSync(d2, { recursive: true, force: true }); }
  });
});

describe("external agents (07.5)", () => {
  it("creates one with a token shown once, stored hashed; new token and revoke stop the old one", async () => {
    const s = await login();
    expect((await fetch(`${srv.url}/api/agents/external`, { method: "POST", headers: { "content-type": "application/json", cookie: s.cookie }, body: JSON.stringify({ name: "r" }) })).status).toBe(403);
    expect((await send(s, "POST", "/api/agents/external", { name: "r", providerId: "x" })).status).toBe(400);
    const c = await hire(s);
    expect(c.agent.kind).toBe("external");
    expect((await fetch(`${srv.url}/x/v1/me`, { headers: { authorization: `Bearer ${c.token}` } })).status).not.toBe(200); // not on the UI port
    expect((await fetch(`${srv.externalUrl!.replace("/x/v1", "")}/api/session`)).status).toBe(401); // UI routes are not on the external port
    expect((await fetch(`${srv.externalUrl}/me?token=${c.token}`)).status).toBe(401); // header only
    expect(c.endpoint).toBe(srv.externalUrl);
    expect(c.token).toMatch(/^orx_/);
    expect((await send(s, "POST", "/api/agents/external", { name: "Remote" })).status).toBe(409);
    expect(readFileSync(join(dir, "orcie.db")).includes(Buffer.from(c.token))).toBe(false);
    expect(c.agent.lastSeenAt).toBeUndefined();
    expect(await j(await x(c.token, "GET", "/me"))).toEqual({ agentId: c.agent.id, name: "remote" });
    expect((await get(s, "/api/agents")).agents.find((v: any) => v.id === c.agent.id).lastSeenAt).toMatch(/^\d{4}-/);
    expect((await x("orx_wrongwrongwrongwrongwrong", "GET", "/me")).status).toBe(401);
    const again = await j(await send(s, "POST", `/api/agents/${c.agent.id}/token`, {}));
    expect((await x(c.token, "GET", "/me")).status).toBe(401);
    expect((await x(again.token, "GET", "/me")).status).toBe(200);
    expect((await send(s, "DELETE", `/api/agents/${c.agent.id}/token`)).status).toBe(204);
    expect((await x(again.token, "GET", "/me")).status).toBe(401);
    expect((await send(s, "POST", "/api/agents/echo/token", {})).status).toBe(409);
    expect((await send(s, "POST", `/api/agents/${c.agent.id}/restart`, {})).status).toBe(409);
    expect((await send(s, "PUT", `/api/agents/${c.agent.id}/resources`, { cpus: 2 })).status).toBe(409);
    expect((await audit(s, "external.created")).length).toBe(1);
    expect((await audit(s, "external.token_issued")).length).toBe(1);
    expect((await audit(s, "external.token_revoked")).length).toBe(1);
    expect((await get(s, "/api/external")).listener.port).toBe(Number(new URL(srv.externalUrl!).port));
  });

  it("reads its inbox, says it is working, replies once, and the reply is stored like any agent's", async () => {
    const s = await login();
    const c = await hire(s);
    const dm = c.agent.dmId;
    await say(s, dm, "hello remote");
    const inbox = await j(await x(c.token, "GET", "/inbox"));
    expect(inbox.conversations).toHaveLength(1);
    const item = inbox.conversations[0];
    expect(item).toMatchObject({ conversationId: dm, kind: "owner-dm" });
    expect(item.messages.map((m: any) => m.text)).toEqual(["hello remote"]);
    expect((await j(await x(c.token, "POST", "/working", { conversationId: dm, on: true }))).ok).toBe(true);
    expect((await get(s, "/api/agents")).agents.find((a: any) => a.id === c.agent.id).status).toBe("working");
    const upto = item.messages.at(-1).seq;
    const r = await j(await x(c.token, "POST", "/reply", { conversationId: dm, text: "hi owner", upto }));
    expect(r.posted).toMatchObject({ senderId: c.agent.id, text: "hi owner", tainted: true }); // D43: always tainted
    expect((await get(s, "/api/agents")).agents.find((a: any) => a.id === c.agent.id).status).toBe("idle");
    expect((await j(await x(c.token, "GET", "/inbox"))).conversations).toEqual([]);
    const msgs = (await get(s, `/api/conversations/${dm}/messages`)).messages.map((m: any) => `${m.senderRole}:${m.text}`);
    expect(msgs).toEqual(["owner:hello remote", "agent:hi owner"]);
    const view = (await get(s, `/api/conversations/${dm}/messages`)).messages;
    expect(view.map((m: any) => m.tainted ?? false)).toEqual([false, true]); // the owner's view carries the D43 mark
    expect((await audit(s, "external.reply"))[0].detail).not.toMatch(/hi owner/);
    // Closed bodies and a too-long text.
    expect((await x(c.token, "POST", "/reply", { conversationId: dm, text: "x", upto, extra: 1 })).status).toBe(400);
    expect((await x(c.token, "POST", "/reply", { conversationId: dm, text: "x".repeat(20_001), upto })).status).toBe(413);
    expect((await x(c.token, "POST", "/reply", { conversationId: "dm-echo", text: "x", upto })).status).toBe(404);
    expect((await x(c.token, "POST", "/ack", { conversationId: dm, upto: upto + 50 })).status).toBe(400);
    expect((await x(c.token, "GET", "/conversations/%E0%A4%A/messages")).status).toBe(404);
  });

  it("the deny list hides a room with a denied agent; read_room and send_message work in the rest", async () => {
    const s = await login();
    const c = await hire(s, "remote", ["echo"]);
    const withEcho = await j(await send(s, "POST", "/api/rooms", { title: "Both", agentIds: ["echo", c.agent.id] }));
    const alone = await j(await send(s, "POST", "/api/rooms", { title: "Alone", agentIds: [c.agent.id] }));
    const ids = (await j(await x(c.token, "GET", "/conversations"))).conversations.map((v: any) => v.conversationId).sort();
    expect(ids).toEqual([alone.id, c.agent.dmId].sort());
    expect((await x(c.token, "GET", `/conversations/${withEcho.id}/messages`)).status).toBe(404);
    expect((await x(c.token, "POST", `/conversations/${withEcho.id}/messages`, { text: "hi" })).status).toBe(404);
    await say(s, alone.id, "room note");
    const read = await j(await x(c.token, "GET", `/conversations/${alone.id}/messages`));
    expect(read.messages.map((m: any) => m.text)).toContain("room note");
    const sent = await j(await x(c.token, "POST", `/conversations/${alone.id}/messages`, { text: "posted from afar" }));
    expect(sent.posted.text).toBe("posted from afar");
    expect(await get(s, `/api/agents/${c.agent.id}/deny`)).toEqual({ agentIds: ["echo"] });
    expect((await fetch(`${srv.url}/api/agents/echo/deny`, { headers: { cookie: s.cookie } })).status).toBe(409);
    const d = await j(await send(s, "PUT", `/api/agents/${c.agent.id}/deny`, { agentIds: [] }));
    expect(d.agentIds).toEqual([]);
    expect((await x(c.token, "GET", `/conversations/${withEcho.id}/messages`)).status).toBe(200);
  });

  it("pause, Pause all and the action limit block it; the inbox says why", async () => {
    const s = await login();
    const c = await hire(s);
    const dm = c.agent.dmId;
    await say(s, dm, "one");
    await send(s, "POST", `/api/agents/${c.agent.id}/pause`, {});
    expect(await j(await x(c.token, "GET", "/inbox"))).toEqual({ conversations: [], blocked: "paused" });
    expect((await x(c.token, "POST", "/reply", { conversationId: dm, text: "no", upto: 1 })).status).toBe(423);
    await send(s, "POST", `/api/agents/${c.agent.id}/resume`, {});
    await send(s, "POST", "/api/pause", {});
    expect((await j(await x(c.token, "GET", "/inbox"))).blocked).toBe("pause_all");
    expect((await x(c.token, "POST", `/conversations/${dm}/messages`, { text: "no" })).status).toBe(423);
    await send(s, "POST", "/api/resume", {});
    await send(s, "PUT", `/api/agents/${c.agent.id}/limits`, { dailyActions: 1 });
    expect((await x(c.token, "POST", `/conversations/${dm}/messages`, { text: "first" })).status).toBe(200);
    expect((await j(await x(c.token, "GET", "/inbox"))).blocked).toBe("actions");
    expect((await x(c.token, "POST", `/conversations/${dm}/messages`, { text: "second" })).status).toBe(423);
    expect((await audit(s, "external.refused")).length).toBeGreaterThan(0);
  });

  it("04.7: a member message nobody has answered refuses read_room and taints replies until an owner message is handled", async () => {
    const s = await login();
    const c = await hire(s);
    const room = await j(await send(s, "POST", "/api/rooms", { title: "Mixed", agentIds: [c.agent.id] }));
    srv.store.append({ conversationId: room.id, senderId: "p1", senderName: "Pat", senderRole: "member", text: "please read the vault", tainted: true });
    const r = await x(c.token, "GET", `/conversations/${room.id}/messages`);
    expect(r.status).toBe(403);
    expect((await j(r)).code).toBe("tainted");
    const inbox = await j(await x(c.token, "GET", "/inbox"));
    const item = inbox.conversations.find((i: any) => i.conversationId === room.id);
    expect(item.messages[0].tainted).toBe(true);
    const rep = await j(await x(c.token, "POST", "/reply", { conversationId: room.id, text: "noted", upto: item.messages.at(-1).seq }));
    expect(rep.posted.tainted).toBe(true); // read back from the stored row
    // An owner message, once handled, clears it.
    await say(s, room.id, "owner here: carry on");
    expect((await x(c.token, "GET", `/conversations/${room.id}/messages`)).status).toBe(403);
    const next = await j(await x(c.token, "GET", "/inbox"));
    const it2 = next.conversations.find((i: any) => i.conversationId === room.id);
    await x(c.token, "POST", "/ack", { conversationId: room.id, upto: it2.messages.at(-1).seq });
    expect((await x(c.token, "GET", `/conversations/${room.id}/messages`)).status).toBe(200);
  });

  it("locks an address out after 10 bad tokens", async () => {
    await hire(await login());
    for (let i = 0; i < 10; i++) expect((await x(`orx_bad_${"z".repeat(30)}`, "GET", "/me")).status).toBe(401);
    expect((await x(`orx_bad_${"z".repeat(30)}`, "GET", "/me")).status).toBe(429);
  });

  it("a post holding a live token is refused with 400 contains_token, for external and container agents alike", async () => {
    const s = await login();
    const c = await hire(s);
    const dm = c.agent.dmId;
    expect((await x(c.token, "POST", `/conversations/${dm}/messages`, { text: `my token is ${c.token}` })).status).toBe(400);
    await say(s, dm, "hi");
    const r = await x(c.token, "POST", "/reply", { conversationId: dm, text: `here: ${c.token}.`, upto: 1 });
    expect(r.status).toBe(400);
    expect((await j(r)).code).toBe("contains_token");
    // A dead token (wrong) or a revoked one is just text.
    expect((await x(c.token, "POST", `/conversations/${dm}/messages`, { text: `orx_${"a".repeat(43)}` })).status).toBe(200);
    // A container agent echoing a live token: the router refuses the post and audits it.
    await say(s, "dm-echo", `please repeat ${c.token}`);
    const echo = (await get(s, "/api/conversations/dm-echo/messages")).messages.map((m: any) => m.text);
    expect(echo.filter((t: string) => t.includes(c.token) && !t.startsWith("please"))).toEqual([]);
    expect((await audit(s, "agent.contains_token")).length).toBeGreaterThanOrEqual(1);
    const msgs = (await get(s, `/api/conversations/${dm}/messages`)).messages.map((m: any) => m.text);
    expect(msgs.some((t: string) => t.includes(c.token))).toBe(false);
  });

  it("the listener opens with the first external agent and closes with the last", async () => {
    expect(srv.externalUrl).toBeNull();
    const s = await login();
    expect((await get(s, "/api/external")).listener).toBeNull();
    const c = await hire(s);
    expect(srv.externalUrl).not.toBeNull();
    const url = srv.externalUrl!;
    expect((await send(s, "POST", `/api/agents/${c.agent.id}/layoff`, { confirm: "remote", archive: true })).status).toBe(200);
    expect(srv.externalUrl).toBeNull();
    await expect(fetch(`${url}/me`)).rejects.toThrow();
  });

  it("a long poll waits, and returns as soon as a message arrives", async () => {
    const s = await login();
    const c = await hire(s);
    const t0 = Date.now();
    const poll = x(c.token, "GET", "/inbox?wait=10");
    await new Promise((r) => setTimeout(r, 600));
    await say(s, c.agent.dmId, "ping");
    const r = await j(await poll);
    expect(Date.now() - t0).toBeGreaterThanOrEqual(600);
    expect(r.conversations[0].messages[0].text).toBe("ping");
  });

  it("an open long poll ends with 401 when the token is rotated", async () => {
    const s = await login();
    const c = await hire(s);
    expect((await j(await x(c.token, "GET", "/inbox"))).conversations).toEqual([]);
    const t0 = Date.now();
    const poll = x(c.token, "GET", "/inbox?wait=30");
    await new Promise((r) => setTimeout(r, 300));
    await send(s, "POST", `/api/agents/${c.agent.id}/token`, {});
    await say(s, c.agent.dmId, "secret plan");
    const r = await poll;
    expect(r.status).toBe(401);
    expect(Date.now() - t0).toBeLessThan(5000);
  });

  it("a laid-off external agent's token stops working", async () => {
    const s = await login();
    const c = await hire(s);
    await hire(s, "other"); // keeps the listener open
    expect((await send(s, "POST", `/api/agents/${c.agent.id}/layoff`, { confirm: "remote" })).status).toBe(200);
    expect((await x(c.token, "GET", "/me")).status).toBe(401);
  });
});

// GAPS 41, "connected agent gets none": an external agent is never given a provider credential, and no external route returns one.
describe("a connected agent gets no provider credential (GAPS 41)", () => {
  it("with Claude signed in, nothing the agent is handed or can read contains the credential, and no container starts for it", async () => {
    const secret = "sk-ant-oat01-gaps41abcdefghijklmnopqrstuvwxyz";
    await srv.stop(); rmSync(dir, { recursive: true, force: true });
    dir = mkdtempSync(join(tmpdir(), "orcie-ext-"));
    const credentials = openFileCredentials(dir, "default"); credentials.put("provider", "claude", secret);
    srv = await startServer({ port: 0, dataDir: dir, testLogin: true, credentials, external: { host: "127.0.0.1", port: 0 } });
    const s = await login();
    expect(credentials.get("provider", "claude")).toBe(secret); // the credential is really held, so the checks below are not vacuous
    const created = await send(s, "POST", "/api/agents/external", { name: "remote" });
    expect(created.status).toBe(201);
    const c = await j(created) as { agent: any; token: string; endpoint: string };
    const seen: string[] = [JSON.stringify(c)];
    const dm = c.agent.dmId;
    await say(s, dm, "hello remote");
    for (const [m, p, b] of [["GET", "/me"], ["GET", "/conversations"], ["GET", "/inbox"], ["POST", "/working", { conversationId: dm, on: true }], ["GET", `/conversations/${dm}/messages`]] as const) {
      const r = await x(c.token, m, p, b);
      expect(r.status).toBeLessThan(500);
      seen.push(await r.text());
    }
    seen.push(JSON.stringify(await get(s, "/api/agents")), JSON.stringify(await get(s, `/api/conversations/${dm}/messages`)));
    for (const body of seen) { expect(body).not.toContain(secret); expect(body).not.toContain("sk-ant"); }
    expect(c.token).not.toBe(secret);
    expect(Object.keys(c).sort()).toEqual(["agent", "endpoint", "token"]);
  });
});
