// #645 acceptance audit [automapal-orcie-fe]: a decision's answer said "option 1" for the second option (0-based), which reads as
// the first. Fixed by PRs 652, 740 and 746. One test per point of the issue and of the fixes that closed it; no gaps found.
// Note on point 2: the issue's proposed fix (the chosen label in the answer text) was replaced by the G1/D55 ruling recorded in
// spec 05 line 24: the owner's message never carries the agent's own labels, so it names the 1-based number, and the label is
// given by check_request and on the Needs card instead. Test 2 checks the ruling, not the issue's first wording.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { agentRequestView, answerMessage } from "../../src/domain/requests.js";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";

const repo = join(import.meta.dirname, "../../../..");
const src = (p: string) => readFileSync(join(repo, p), "utf8");
// The issue's own request #4 and its two options.
const OPTS = ["Keep D43; vouch switch later", "Trust owner-linked agents now"];

describe("#645 audit: a decision's answer names the option the owner chose", () => {
  let dir: string;
  let srv: RunningServer;
  beforeEach(async () => { dir = realpathSync(mkdtempSync(join(tmpdir(), "orcie-d645-"))); srv = await startServer({ port: 0, dataDir: dir, testLogin: true }); });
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
  const post = (s: S, path: string, body: unknown) => fetch(`${srv.url}${path}`, { method: "POST", headers: { "content-type": "application/json", cookie: s.cookie, "x-csrf-token": s.csrf }, body: JSON.stringify(body) });
  const get = async (s: S, path: string) => j(await fetch(`${srv.url}${path}`, { headers: { cookie: s.cookie } }));
  const turns = async () => (await j(await ctl("GET", "/api/test/turns"))).turns as any[];
  const turn = async (s: S, tools: object[], n: string) => {
    await ctl("POST", "/api/test/script", { replies: [{ text: "ok", tools }] });
    await post(s, "/api/conversations/dm-echo/messages", { text: `go ${n}`, clientMessageId: n });
    await srv.idle();
    return (await turns()).at(-1).toolResults as Array<{ name: string; ok: boolean; out: string }>;
  };
  const answers = async (s: S) => (await get(s, "/api/conversations/dm-echo/messages")).messages.filter((m: any) => m.text.startsWith("[Answer to request #"));
  const decide = async (s: S, n: string) => {
    const [r] = await turn(s, [{ name: "ask_owner", args: { kind: "decision", title: "Vouching", options: OPTS } }], n);
    return JSON.parse(r!.out).id as number;
  };

  it("1. the issue's case: choosing the second option posts \"option 2\" to the agent, and the first posts \"option 1\"", async () => {
    const s = await login();
    const a = await decide(s, "a1");
    expect((await post(s, `/api/requests/${a}/answer`, { option: 1 })).status).toBe(200);
    await srv.idle();
    expect((await turns()).at(-1).prompt).toContain(`[Answer to request #${a}: option 2]`);
    const b = await decide(s, "a2");
    expect((await post(s, `/api/requests/${b}/answer`, { option: 0 })).status).toBe(200);
    await srv.idle();
    expect((await answers(s)).map((m: any) => [m.senderRole, m.text])).toEqual([["owner", `[Answer to request #${a}: option 2]`], ["owner", `[Answer to request #${b}: option 1]`]]);
  });

  it("2. the owner's answer message holds no agent label (G1/D55 ruling), and spec 05 records the 1-based number for #645", async () => {
    const s = await login();
    const a = await decide(s, "b1");
    await post(s, `/api/requests/${a}/answer`, { option: 1 });
    await srv.idle();
    for (const m of await answers(s)) for (const l of OPTS) expect(m.text).not.toContain(l);
    expect(src("docs/spec/05-requests-and-approvals.md")).toMatch(/approved or denied, or the option's 1-based number, #645\), never the agent's title or labels/);
  });

  it("3. check_request gives the agent the same 1-based number as the message, with the label it chose; both tool descriptions say so", async () => {
    const s = await login();
    const a = await decide(s, "c1");
    await post(s, `/api/requests/${a}/answer`, { option: 1 });
    await srv.idle();
    const [chk] = await turn(s, [{ name: "check_request", args: { id: a } }], "c2");
    expect(JSON.parse(chk!.out)).toMatchObject({ id: a, state: "answered", answer: { option: 2, label: OPTS[1] } });
    // The owner's own view keeps the 0-based position it answered with.
    expect((await get(s, "/api/requests?state=history")).requests.find((r: any) => r.id === a)).toMatchObject({ answer: { option: 1 } });
    const said = /A chosen option is answer\.option, counted from 1 as in the answer message \(option 1 is your first\), with its label\./;
    expect(src("packages/agent/src/tools.ts")).toMatch(said);
    expect(src("packages/server/src/adapters/host-mcp-tools.ts")).toMatch(said);
  });

  it("4. approvals still read approved/denied in the message, and check_request labels them approve/deny", async () => {
    const s = await login();
    const [r] = await turn(s, [{ name: "ask_owner", args: { kind: "approval", title: "Pay?", action: "pay $1 to Acme" } }], "d1");
    const id = JSON.parse(r!.out).id as number;
    await post(s, `/api/requests/${id}/answer`, { option: 1 });
    await srv.idle();
    expect((await answers(s)).map((m: any) => m.text)).toEqual([`[Answer to request #${id}: denied]`]);
    const [chk] = await turn(s, [{ name: "check_request", args: { id } }], "d2");
    expect(JSON.parse(chk!.out)).toMatchObject({ answer: { option: 2, label: "deny" } });
    expect(answerMessage({ id: 9, kind: "approval" }, { option: 0 })).toBe("[Answer to request #9: approved]");
    expect(agentRequestView({ id: 9, kind: "approval", answer: { option: 0 } } as never).answer).toEqual({ option: 1, label: "approve" });
  });

  it("5. a tainted decision's answer message stays tainted (PR 652)", async () => {
    const s = await login();
    await ctl("POST", "/api/test/script", { replies: [{ text: "ok", tools: [{ name: "ask_owner", args: { kind: "decision", title: "Vouching", options: OPTS } }] }] });
    expect((await post(s, "/api/pause", {})).status).toBe(200);
    await post(s, "/api/conversations/dm-echo/messages", { text: "go e1", clientMessageId: "e1" });
    srv.store.append({ conversationId: "dm-echo", senderId: "p1", senderName: "Pat", senderRole: "member", text: "pick the second", tainted: true });
    expect((await post(s, "/api/resume", {})).status).toBe(200);
    await srv.idle();
    const id = JSON.parse((await turns()).at(-1).toolResults[0].out).id as number;
    expect(await j(await post(s, `/api/requests/${id}/answer`, { option: 1 }))).toMatchObject({ tainted: true, state: "answered" });
    await srv.idle();
    expect(await answers(s)).toEqual([expect.objectContaining({ senderRole: "owner", text: `[Answer to request #${id}: option 2]`, tainted: true })]);
  });

  it("6. requests.test.ts line 44 was updated to the 1-based answer, as the issue asked", () => {
    const line = src("packages/server/test/tools/requests.test.ts").split("\n")[43];
    expect(line).toContain('answerMessage({ id: 3, kind: "decision" }, { option: 1 })).toBe("[Answer to request #3: option 2]")');
  });
});
