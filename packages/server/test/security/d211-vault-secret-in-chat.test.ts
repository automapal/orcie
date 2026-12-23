// #211: a password saved in Passwords, pasted into a chat or a request answer, is caught like a token shape (#207): it has no
// known form, so the server checks the text against the vault itself. Nothing is stored or posted; the sender is told to grant
// it instead. Author: automapal-orcie-be-2
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { parsePostBody } from "../../src/domain/messages.js";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";

const SAVED = "Correct-Horse-42"; // a password with no token shape: only the vault knows it

describe("#211 parsePostBody with a vault check", () => {
  it("refuses a text holding a saved password with looks_like_secret, naming no service; allowSecret still sends it", () => {
    const holds = (t: string) => t.includes(SAVED);
    const r = parsePostBody({ text: `the bank login is ${SAVED}`, clientMessageId: "c1" }, holds);
    expect(r).toMatchObject({ ok: false, code: "looks_like_secret" });
    expect(!r.ok && r.error).toContain("saved in Passwords");
    expect(parsePostBody({ text: `the bank login is ${SAVED}`, clientMessageId: "c1", allowSecret: true }, holds)).toMatchObject({ ok: true });
    expect(parsePostBody({ text: "an ordinary message", clientMessageId: "c1" }, holds)).toMatchObject({ ok: true });
    expect(parsePostBody({ text: `the bank login is ${SAVED}`, clientMessageId: "c1" })).toMatchObject({ ok: true }); // no check given
  });
});

describe("#211 end to end", () => {
  let dir: string, srv: RunningServer;
  beforeEach(async () => { dir = mkdtempSync(join(tmpdir(), "orcie-d211-")); srv = await startServer({ port: 0, dataDir: dir, testLogin: true }); });
  afterEach(async () => { await srv.stop(); rmSync(dir, { recursive: true, force: true }); });
  const j = (r: Response) => r.json() as Promise<any>;
  const ctl = (method: string, path: string, body?: unknown) => fetch(`${srv.url}${path}`, {
    method, headers: { authorization: `Bearer ${readFileSync(join(dir, "service-token"), "utf8").trim()}`, ...(body !== undefined ? { "content-type": "application/json" } : {}) },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  type S = { cookie: string; csrf: string };
  const login = async (): Promise<S> => {
    const r = await ctl("POST", "/api/test/login", { as: "owner" });
    const cookie = (r.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
    return { cookie, csrf: (await j(await fetch(`${srv.url}/api/session`, { headers: { cookie } }))).csrfToken };
  };
  const post = (s: S, path: string, body: unknown) => fetch(`${srv.url}${path}`, { method: "POST", headers: { "content-type": "application/json", cookie: s.cookie, "x-csrf-token": s.csrf }, body: JSON.stringify(body) });
  const texts = async (s: S) => ((await j(await fetch(`${srv.url}/api/conversations/dm-echo/messages`, { headers: { cookie: s.cookie } }))).messages as Array<{ text: string }>).map((m) => m.text);
  const save = async (s: S) => expect((await post(s, "/api/vault", { service: "bank", account: "ann", secret: SAVED, url: "https://bank.example/" })).status).toBe(201);

  it("a chat message holding a saved password is refused and stored nowhere; before it was saved, or with allowSecret, it goes", async () => {
    const s = await login();
    expect((await post(s, "/api/conversations/dm-echo/messages", { text: `pw ${SAVED}`, clientMessageId: "m0" })).status).toBe(201); // not in the vault yet
    await srv.idle();
    await save(s);
    const before = (await texts(s)).length;
    const r = await post(s, "/api/conversations/dm-echo/messages", { text: `it is ${SAVED} now`, clientMessageId: "m1" });
    expect(r.status).toBe(400);
    const body = await j(r);
    expect(body.code).toBe("looks_like_secret");
    expect(JSON.stringify(body)).not.toContain("bank"); // the refusal never says which entry matched
    await srv.idle();
    expect((await texts(s)).length).toBe(before);
    expect((await texts(s)).some((t) => t.includes("it is"))).toBe(false);
    expect((await post(s, "/api/conversations/dm-echo/messages", { text: "Correct-Horse is a phrase", clientMessageId: "m2" })).status).toBe(201); // only the whole password
    expect((await post(s, "/api/conversations/dm-echo/messages", { text: `it is ${SAVED} now`, clientMessageId: "m3", allowSecret: true })).status).toBe(201);
    await srv.idle();
  });

  it("a member's post is never checked against the vault: a refusal would confirm a guessed password (no oracle)", async () => {
    const s = await login();
    await save(s);
    const agent = await j(await post(s, "/api/agents", { name: "Ada", providerId: "fake", model: "m" }));
    const room = (await j(await post(s, "/api/rooms", { title: "R", agentIds: [agent.id] }))).id as string;
    const token = readFileSync(join(dir, "service-token"), "utf8").trim();
    const l = await fetch(`${srv.url}/api/test/login`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body: JSON.stringify({ as: "person", email: "mia@example.com" }) });
    const cookie = (l.headers.getSetCookie().find((c) => c.startsWith("sid=")) ?? "").split(";")[0]!;
    const mia = (await j(await fetch(`${srv.url}/api/session`, { headers: { cookie } }))).personId as string;
    expect((await post(s, `/api/people/${mia}/approve`, { role: "member", canSend: true, rooms: [room] })).status).toBe(200);
    const csrf = (await j(await fetch(`${srv.url}/api/session`, { headers: { cookie } }))).csrfToken as string;
    const say = (text: string, id: string) => fetch(`${srv.url}/api/conversations/${room}/messages`, { method: "POST", headers: { "content-type": "application/json", cookie, "x-csrf-token": csrf }, body: JSON.stringify({ text, clientMessageId: id }) });
    const guess = await say(`is it ${SAVED}?`, "g1");
    const wrong = await say("is it Wrong-Horse-43?", "g2");
    expect([guess.status, wrong.status]).toEqual([201, 201]); // a right guess and a wrong one are answered alike
    await srv.idle();
  });

  it("a request answer holding a saved password is refused and audited without it; the request stays open", async () => {
    const s = await login();
    await save(s);
    await ctl("POST", "/api/test/script", { replies: [{ text: "ok", tools: [{ name: "ask_owner", args: { kind: "input", title: "The bank password, please" } }] }] });
    await post(s, "/api/conversations/dm-echo/messages", { text: "go", clientMessageId: "a1" });
    await srv.idle();
    const r = await post(s, "/api/requests/1/answer", { text: SAVED });
    expect(r.status).toBe(400);
    const body = await j(r);
    expect(body).toMatchObject({ code: "answer_is_secret" });
    expect(body.detail).toContain("grant it to the agent");
    expect((await j(await fetch(`${srv.url}/api/requests?state=open`, { headers: { cookie: s.cookie } }))).openCount).toBe(1);
    await srv.idle();
    expect((await texts(s)).some((t) => t.includes(SAVED))).toBe(false);
    const audit = (await j(await fetch(`${srv.url}/api/audit?kind=request.answer_refused`, { headers: { cookie: s.cookie } }))).entries as Array<{ detail: string }>;
    expect(audit.map((e) => e.detail)).toEqual(["#1 looks like a secret (saved password)"]);
    expect(JSON.stringify(audit)).not.toContain(SAVED);
    expect((await post(s, "/api/requests/1/answer", { text: "it is granted to you as bank" })).status).toBe(200);
  });
});
