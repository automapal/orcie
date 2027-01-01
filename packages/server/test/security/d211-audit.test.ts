// #211 acceptance audit [automapal-orcie-be-4] (lead queue Q39, #8693). One test per want in issue 211 (a password saved in
// Passwords, pasted into chat or a request answer, is refused like a token shape: owner messages and answers are checked against
// the vault's stored secrets, exact match, constant-time, never logged, same "saved, not posted" path). A plain `it` is a want main
// meets; `it.fails` marks a gap, with its reason in the title. The behaviour tests live in d211-vault-secret-in-chat.test.ts; this
// pins that they are still there (by title) and checks each rule cheaply.
// Base c2be1317. Gaps: 4 (the vault check is String.includes with .some, not constant-time) and 6b (a member's request answer is
// checked too, so a manager gets "holds a password saved in Passwords" for a right guess and 200 for a wrong one: the oracle #242
// closed for posts). Both fixed by Q47 [automapal-orcie-be-4]: holdsAnySecret (unit tests in d211-q47-constant-time.test.ts) and
// no vault check on a manager's answer.
// Not criteria, noted in the PR: passwords shorter than 8 characters (short=1) are never checked, as redactionSecrets leaves them
// out; plugin chat channels' checkText also runs the vault check on guest text (holds_secret).
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";

const ROOT = new URL("../../", import.meta.url);
const src = (rel: string) => readFileSync(new URL(rel, ROOT), "utf8");
const BEHAVIOUR = "test/security/d211-vault-secret-in-chat.test.ts";
const hasTest = (title: string) => expect(src(BEHAVIOUR), `${BEHAVIOUR}: "${title}"`).toContain(title);
const Q47 = "test/security/d211-q47-constant-time.test.ts";
const hasQ47 = (title: string) => expect(src(Q47), `${Q47}: "${title}"`).toContain(title);
const SAVED = "Correct-Horse-42";

let srv: RunningServer | undefined; let dir = "";
afterEach(async () => { vi.restoreAllMocks(); await srv?.stop(); srv = undefined; if (dir) rmSync(dir, { recursive: true, force: true }); dir = ""; });
type S = { cookie: string; csrf: string; id: string };
const json = async (r: Response) => r.json() as Promise<any>;
const call = (s: S, method: string, path: string, body?: unknown) => fetch(`${srv!.url}${path}`, { method, headers: { cookie: s.cookie, "x-csrf-token": s.csrf, ...(body !== undefined ? { "content-type": "application/json" } : {}) }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
const token = () => readFileSync(join(dir, "service-token"), "utf8").trim();
const ctl = (path: string, body: unknown) => fetch(`${srv!.url}${path}`, { method: "POST", headers: { authorization: `Bearer ${token()}`, "content-type": "application/json" }, body: JSON.stringify(body) });
async function login(as: unknown): Promise<S> {
  const r = await ctl("/api/test/login", as);
  const cookie = (r.headers.getSetCookie().find((c) => c.startsWith("sid=")) ?? "").split(";")[0]!;
  const me = await json(await fetch(`${srv!.url}/api/session`, { headers: { cookie } }));
  return { cookie, csrf: me.csrfToken, id: me.personId };
}
/** Start a server, log the owner in and save SAVED in Passwords. */
async function start(): Promise<S> {
  dir = mkdtempSync(join(tmpdir(), "orcie-d211a-"));
  srv = await startServer({ port: 0, dataDir: dir, testLogin: true });
  const owner = await login({ as: "owner" });
  expect((await call(owner, "POST", "/api/vault", { service: "bank", account: "ann", secret: SAVED, url: "https://bank.example/" })).status).toBe(201);
  return owner;
}
/** Echo asks an input request; returns its id. */
async function askInput(owner: S, n: number): Promise<number> {
  await ctl("/api/test/script", { replies: [{ text: "asking", tools: [{ name: "ask_owner", args: { kind: "input", title: `Question ${n}` } }] }] });
  expect((await call(owner, "POST", "/api/conversations/dm-echo/messages", { text: `ask ${n}`, clientMessageId: `q${n}` })).status).toBe(201);
  await srv!.idle();
  const all = (await json(await call(owner, "GET", "/api/requests?state=open"))).requests as Array<{ id: number; title: string }>;
  return all.find((r) => r.title === `Question ${n}`)!.id;
}

describe("#211 acceptance audit", () => {
  it("1: the owner's chat message holding a saved password is refused with the #207 code, and nothing is stored", async () => {
    hasTest("a chat message holding a saved password is refused and stored nowhere; before it was saved, or with allowSecret, it goes");
    const owner = await start();
    const r = await call(owner, "POST", "/api/conversations/dm-echo/messages", { text: `pw ${SAVED}`, clientMessageId: "m1" });
    expect(r.status).toBe(400);
    expect(await json(r)).toMatchObject({ code: "looks_like_secret" });
    await srv!.idle();
    const texts = ((await json(await call(owner, "GET", "/api/conversations/dm-echo/messages"))).messages as Array<{ text: string }>).map((m) => m.text);
    expect(texts.some((t) => t.includes(SAVED))).toBe(false);
  });

  it("2: the owner's request answer holding a saved password is refused and the request stays open", async () => {
    hasTest("a request answer holding a saved password is refused and audited without it; the request stays open");
    const owner = await start();
    const id = await askInput(owner, 1);
    const r = await call(owner, "POST", `/api/requests/${id}/answer`, { text: `here: ${SAVED}` });
    expect(r.status).toBe(400);
    expect(await json(r)).toMatchObject({ code: "answer_is_secret" });
    expect((await json(await call(owner, "GET", "/api/requests?state=open"))).requests.map((x: { id: number }) => x.id)).toContain(id);
  });

  it("3: only the whole saved password matches (a part of it, or a near miss, posts)", async () => {
    const owner = await start();
    for (const [i, text] of ["Correct-Horse is a phrase", "correct-horse-42", "Correct-Horse-4 2"].entries())
      expect((await call(owner, "POST", "/api/conversations/dm-echo/messages", { text, clientMessageId: `p${i}` })).status, text).toBe(201);
    await srv!.idle();
  });

  it("4: the check compares every saved password at every offset with no early exit (holdsAnySecret), not text.includes inside .some()", () => {
    const server = src("src/adapters/http/server.ts");
    const line = server.split("\n").find((l) => l.includes("const holdsVaultSecret ="))!;
    expect(line).toBeDefined();
    expect(line).toContain("holdsAnySecret(text,");
    expect(line).not.toMatch(/\.includes\(|\.some\(/);
    const helper = src("src/domain/scrub-tokens.ts").split("export function holdsAnySecret")[1]!.split("\n}\n")[0]!;
    expect(helper).not.toMatch(/return true|break|\.includes\(|\.some\(|\.indexOf\(/);
    hasQ47("does the same work for a hit, a near miss and a miss: every secret at every offset, no early exit");
  });

  it("5: the password is never logged: not in the refusal, the audit or anything the server writes to the console", async () => {
    const seen: string[] = [];
    const grab = (...a: unknown[]) => { seen.push(a.map(String).join(" ")); };
    for (const m of ["log", "info", "warn", "error", "debug"] as const) vi.spyOn(console, m).mockImplementation(grab);
    const out = process.stdout.write.bind(process.stdout), err = process.stderr.write.bind(process.stderr);
    vi.spyOn(process.stdout, "write").mockImplementation(((c: unknown, ...rest: unknown[]) => { seen.push(String(c)); return (out as any)(c, ...rest); }) as any);
    vi.spyOn(process.stderr, "write").mockImplementation(((c: unknown, ...rest: unknown[]) => { seen.push(String(c)); return (err as any)(c, ...rest); }) as any);
    const owner = await start();
    const id = await askInput(owner, 1);
    const bodies = [
      await (await call(owner, "POST", "/api/conversations/dm-echo/messages", { text: `pw ${SAVED}`, clientMessageId: "m1" })).text(),
      await (await call(owner, "POST", `/api/requests/${id}/answer`, { text: SAVED })).text(),
    ];
    await srv!.idle();
    const audit = await (await call(owner, "GET", "/api/audit")).text();
    for (const t of [...bodies, audit, ...seen]) expect(t).not.toContain(SAVED);
    expect(audit).toContain("looks like a secret (saved password)");
  });

  it("6a: a member's chat post is not checked against the vault (a refusal would confirm a guess)", async () => {
    hasTest("a member's post is never checked against the vault: a refusal would confirm a guessed password (no oracle)");
    expect(src("src/adapters/http/server.ts")).toContain("parsePostBody(body.value, isOwner ? holdsVaultSecret : undefined)");
  });

  it("6b: a manager's request answer is not checked against the vault, so a right guess and a wrong one both get 200", async () => {
    const owner = await start();
    const room = (await json(await call(owner, "POST", "/api/rooms", { title: "Team", agentIds: ["echo"] }))).id as string;
    const mia = await login({ as: "person", email: "mia@example.com" });
    expect((await call(owner, "PATCH", `/api/people/${mia.id}`, { state: "approved" })).status).toBe(200);
    expect((await call(owner, "PUT", `/api/people/${mia.id}/access`, { role: "member", canSend: true, rooms: [room] })).status).toBe(200);
    const first = await call(owner, "PATCH", "/api/agents/echo", { org: { managerPerson: mia.id } });
    if (first.status === 409) expect((await call(owner, "PATCH", "/api/agents/echo", { org: { managerPerson: mia.id }, confirmAgents: ((await json(first)).agents as Array<{ id: string }>).map((a) => a.id) })).status).toBe(200);
    const a = await askInput(owner, 1), b = await askInput(owner, 2);
    const right = await call(mia, "POST", `/api/requests/${a}/answer`, { text: SAVED });
    const wrong = await call(mia, "POST", `/api/requests/${b}/answer`, { text: "Wrong-Horse-43" });
    expect(wrong.status).toBe(200);
    expect(right.status).toBe(wrong.status); // a right guess and a wrong one are answered alike
    // Q47: only the vault check is skipped for a manager; a token shape in their answer is still refused (#207)
    const c = await askInput(owner, 3);
    const shaped = await call(mia, "POST", `/api/requests/${c}/answer`, { text: `key sk-ant-${"a1".repeat(12)}` });
    expect(shaped.status).toBe(400);
    expect(await json(shaped)).toMatchObject({ code: "answer_is_secret" });
  });
});
