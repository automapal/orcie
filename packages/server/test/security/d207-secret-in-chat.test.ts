// #207: a credential a person pastes into a chat or a request answer is never posted: it would be stored and shown to every
// agent and person in the conversation. The client offers Passwords instead. Author: automapal-backend-dev.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { findCredential } from "../../src/domain/scrub-tokens.js";
import { parsePostBody } from "../../src/domain/messages.js";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";

// Built here, so no credential shape is written out in the repository.
const FAKE = {
  github: "ghp_" + "a1B2".repeat(9),
  githubPat: "github_pat_" + "Ab1_".repeat(11),
  anthropic: "sk-ant-oat01-" + "x9Y-".repeat(6),
  openai: "sk-proj-" + "Q7w".repeat(8),
  aws: "AKIA" + "ABCD2345EFGH6789",
  slack: "xoxb-" + "1234-5678-abcd",
  google: "AIza" + "Sy0123456789abcdefghijklmnopqrstuvw",
  bearer: "Bearer " + "abc.DEF_123-xyz~456",
  key: "-----BEGIN OPENSSH " + "PRIVATE KEY-----\nb3BlbnNzaC1rZXk\n-----END OPENSSH PRIVATE KEY-----",
};

describe("#207 findCredential", () => {
  it("finds each known shape, inside a sentence too", () => {
    for (const [name, v] of Object.entries(FAKE)) expect(findCredential(`here it is: ${v} thanks`), name).toBeDefined();
    expect(findCredential(`the token is ${FAKE.github}`)).toBe("github");
  });
  it("leaves ordinary text alone: hashes, ids, words and short look-alikes", () => {
    for (const ok of [
      "commit 12db3ef5 and e517e69c9de641d33d28c622171db677d4aa35dd",
      "sha256 " + "e183c39bcc001788b429b01df7546da85727417f9331bf223438c2f5d572d5ed",
      "use the token abcdefghijklmnopqrstuvwx for the demo", // the scrubber's bare `token <word>` rule is left out
      "sk-short", "ghp_short", "ask-ant about it", "Bearer of bad news", "AKIA is a prefix",
      "请把 GitHub 令牌保存到密码里",
    ]) expect(findCredential(ok), ok).toBeUndefined();
  });
  it("parsePostBody refuses it with looks_like_secret unless allowSecret is true", () => {
    expect(parsePostBody({ text: `token: ${FAKE.github}`, clientMessageId: "c1" })).toMatchObject({ ok: false, code: "looks_like_secret" });
    expect(parsePostBody({ text: `token: ${FAKE.github}`, clientMessageId: "c1", allowSecret: true })).toMatchObject({ ok: true, value: { text: `token: ${FAKE.github}` } });
    expect(parsePostBody({ text: "hello", clientMessageId: "c1", allowSecret: "yes" })).toMatchObject({ ok: false });
    expect(parsePostBody({ text: "hello", clientMessageId: "c1", allowSecret: false })).toMatchObject({ ok: true });
  });
});

describe("#207 end to end", () => {
  let dir: string, srv: RunningServer;
  beforeEach(async () => { dir = mkdtempSync(join(tmpdir(), "orcie-d207-")); srv = await startServer({ port: 0, dataDir: dir, testLogin: true }); });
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

  it("an owner message holding a token is refused and stored nowhere; sent on purpose with allowSecret it goes", async () => {
    const s = await login();
    const r = await post(s, "/api/conversations/dm-echo/messages", { text: `use ${FAKE.githubPat}`, clientMessageId: "m1" });
    expect(r.status).toBe(400);
    expect((await j(r)).code).toBe("looks_like_secret");
    await srv.idle();
    expect((await texts(s)).some((t) => t.includes(FAKE.githubPat))).toBe(false);
    expect((await post(s, "/api/conversations/dm-echo/messages", { text: "a commit: e517e69c9de641d33d28c622171db677d4aa35dd", clientMessageId: "m2" })).status).toBe(201);
    expect((await post(s, "/api/conversations/dm-echo/messages", { text: `use ${FAKE.githubPat}`, clientMessageId: "m3", allowSecret: true })).status).toBe(201);
    await srv.idle();
  });

  it("a request answer holding a token is refused and audited, the request stays open and nothing is posted; a plain answer still goes", async () => {
    const s = await login();
    await ctl("POST", "/api/test/script", { replies: [{ text: "ok", tools: [{ name: "ask_owner", args: { kind: "input", title: "Your GitHub token, please" } }] }] });
    await post(s, "/api/conversations/dm-echo/messages", { text: "go", clientMessageId: "a1" });
    await srv.idle();
    const before = (await texts(s)).length;
    const r = await post(s, "/api/requests/1/answer", { text: `here: ${FAKE.github}` });
    expect(r.status).toBe(400);
    expect(await j(r)).toMatchObject({ error: "answer_is_secret", code: "answer_is_secret" });
    expect((await j(await fetch(`${srv.url}/api/requests?state=open`, { headers: { cookie: s.cookie } }))).openCount).toBe(1);
    await srv.idle();
    const after = await texts(s);
    expect(after.length).toBe(before);
    expect(after.some((t) => t.includes(FAKE.github))).toBe(false);
    const audit = (await j(await fetch(`${srv.url}/api/audit?kind=request.answer_refused`, { headers: { cookie: s.cookie } }))).entries as Array<{ detail: string }>;
    expect(audit.map((e) => e.detail)).toEqual(["#1 looks like a secret (github)"]);
    expect(JSON.stringify(audit)).not.toContain(FAKE.github);
    expect((await post(s, "/api/requests/1/answer", { text: "I saved it in Passwords as GitHub" })).status).toBe(200);
    await srv.idle();
    expect((await texts(s)).some((t) => t.startsWith("[Answer to request #1]"))).toBe(true);
  });
});
