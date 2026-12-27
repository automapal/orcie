// #1317 (lead's call): a D125 manager sees a managed agent's requests and answers, snoozes or dismisses its decision, input and
// fyi ones. Approval and password requests stay the owner's (403 owner_only_request). Another agent's request answers 404, a
// read-only manager's write 403 cannot_send; each refusal is audited owner.refused. A manager's answer is their own (member,
// tainted) message, never the owner's, and check_request tells the agent a manager gave it. [automapal-orcie-be-3]
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";

let srv: RunningServer | undefined; let dir = "";
afterEach(async () => { await srv?.stop(); srv = undefined; if (dir) rmSync(dir, { recursive: true, force: true }); dir = ""; });
type S = { cookie: string; csrf: string };
const json = async (r: Response) => r.json() as Promise<any>;
const call = (s: S, method: string, path: string, body?: unknown) => fetch(`${srv!.url}${path}`, { method, headers: { cookie: s.cookie, "x-csrf-token": s.csrf, ...(body !== undefined ? { "content-type": "application/json" } : {}) }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
const token = () => readFileSync(join(dir, "service-token"), "utf8").trim();
const ctl = (method: string, path: string, body?: unknown) => fetch(`${srv!.url}${path}`, { method, headers: { authorization: `Bearer ${token()}`, "content-type": "application/json" }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
async function login(as: unknown): Promise<S & { id: string }> {
  const r = await fetch(`${srv!.url}/api/test/login`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token()}` }, body: JSON.stringify(as) });
  const cookie = (r.headers.getSetCookie().find((c) => c.startsWith("sid=")) ?? "").split(";")[0]!;
  const me = await json(await fetch(`${srv!.url}/api/session`, { headers: { cookie } }));
  return { cookie, csrf: me.csrfToken, id: me.personId };
}

/** Mia manages echo; Zed is another agent; Kit is a read-only manager of nothing. Echo asks a decision, an input, an fyi and an
 * approval, and a password (vault_request); Zed asks a decision. Returns the request ids by name. */
async function setup(canSend = true) {
  dir = mkdtempSync(join(tmpdir(), "orcie-d125-req-"));
  srv = await startServer({ port: 0, dataDir: dir, testLogin: true });
  const owner = await login({ as: "owner" });
  const room = (await json(await call(owner, "POST", "/api/rooms", { title: "Team", agentIds: ["echo"] }))).id as string;
  const mia = await login({ as: "person", email: "mia@example.com" });
  expect((await call(owner, "PATCH", `/api/people/${mia.id}`, { state: "approved" })).status).toBe(200);
  expect((await call(owner, "PUT", `/api/people/${mia.id}/access`, { role: "member", canSend, rooms: [room] })).status).toBe(200);
  const first = await call(owner, "PATCH", "/api/agents/echo", { org: { managerPerson: mia.id } });
  const confirmAgents = first.status === 409 ? ((await json(first)).agents as Array<{ id: string }>).map((a) => a.id) : undefined;
  if (confirmAgents) expect((await call(owner, "PATCH", "/api/agents/echo", { org: { managerPerson: mia.id }, confirmAgents })).status).toBe(200);
  const zed = (await json(await call(owner, "POST", "/api/agents", { name: "Zed", providerId: "fake" }))).id as string;
  const zedDm = ((await json(await call(owner, "GET", "/api/agents"))).agents as Array<{ id: string; dmId: string }>).find((a) => a.id === zed)!.dmId;
  let n = 0;
  const ask = async (conv: string, tool: object) => {
    await ctl("POST", "/api/test/script", { replies: [{ text: "asking", tools: [tool] }] });
    expect((await call(owner, "POST", `/api/conversations/${conv}/messages`, { text: `ask ${++n}`, clientMessageId: `q${n}` })).status).toBe(201);
    await srv!.idle();
  };
  await ask("dm-echo", { name: "ask_owner", args: { kind: "decision", title: "Which colour?", options: ["Red", "Blue"] } });
  await ask("dm-echo", { name: "ask_owner", args: { kind: "input", title: "Which city?" } });
  await ask("dm-echo", { name: "ask_owner", args: { kind: "fyi", title: "Done the report" } });
  await ask("dm-echo", { name: "ask_owner", args: { kind: "approval", title: "Deploy", action: "deploy web" } });
  await ask("dm-echo", { name: "vault_request", args: { site: "https://mail.example.com/", reason: "read the invoice" } });
  await ask(zedDm, { name: "ask_owner", args: { kind: "decision", title: "Zed asks", options: ["Yes", "No"] } });
  const all = (await json(await call(owner, "GET", "/api/requests?state=all"))).requests as Array<{ id: number; kind: string; agentId: string; title: string }>;
  const idOf = (agentId: string, kind: string) => all.find((r) => r.agentId === agentId && r.kind === kind)!.id;
  const ids = { decision: idOf("echo", "decision"), input: idOf("echo", "input"), fyi: idOf("echo", "fyi"), approval: idOf("echo", "approval"), password: idOf("echo", "password"), zed: idOf(zed, "decision") };
  const audit = async (kind: string) => ((await json(await call(owner, "GET", `/api/audit?kind=${kind}`))).entries as Array<{ agentId?: string; detail: string }>).reverse();
  return { owner, mia, room, zed, ids, audit };
}

describe("#1317: a manager and a managed agent's requests", () => {
  it("lists only the managed agent's requests, with the count of those", async () => {
    const { owner, mia, zed, ids } = await setup();
    const r = await call(mia, "GET", "/api/requests?state=all");
    expect(r.status).toBe(200);
    const body = await json(r);
    expect((body.requests as Array<{ agentId: string }>).every((x) => x.agentId === "echo")).toBe(true);
    expect((body.requests as Array<{ id: number }>).map((x) => x.id).sort()).toEqual([ids.decision, ids.input, ids.fyi, ids.approval, ids.password].sort());
    expect(body.openCount).toBe((await json(await call(mia, "GET", "/api/requests"))).requests.length);
    expect((await json(await call(mia, "GET", `/api/requests?agentId=${zed}`))).requests).toEqual([]);
    expect((await json(await call(owner, "GET", "/api/requests?state=all"))).requests).toHaveLength(6); // the owner still sees all
  });

  it("answers a decision and an input, dismisses an fyi and snoozes; the answer is the manager's message, tainted, and check_request says so", async () => {
    const { owner, mia, ids, audit } = await setup();
    const a = await call(mia, "POST", `/api/requests/${ids.decision}/answer`, { option: 1 });
    expect(a.status).toBe(200);
    expect((await json(a)).answeredByMember).toBe(mia.id); // the owner's view names who answered
    expect((await call(mia, "POST", `/api/requests/${ids.input}/snooze`, { minutes: 5 })).status).toBe(200);
    expect((await call(mia, "POST", `/api/requests/${ids.input}/answer`, { text: "Lisbon" })).status).toBe(200);
    expect((await call(mia, "POST", `/api/requests/${ids.fyi}/dismiss`, {})).status).toBe(200);
    await srv!.idle();
    // Not the owner's: nothing new from the owner in echo's owner DM; the answers are in Mia's own DM with echo, as hers.
    const ownerDm = (await json(await call(owner, "GET", "/api/conversations/dm-echo/messages"))).messages as Array<{ senderRole: string; text: string }>;
    expect(ownerDm.filter((m) => m.text.startsWith("[Answer to request"))).toEqual([]);
    const mine = ((await json(await call(mia, "GET", "/api/conversations"))).conversations as Array<{ id: string; kind: string }>).find((c) => c.kind === "member-dm")!;
    const msgs = (await json(await call(mia, "GET", `/api/conversations/${mine.id}/messages`))).messages as Array<{ senderId: string; senderRole: string; text: string }>;
    const answers = msgs.filter((m) => m.text.startsWith("[Answer to request"));
    expect(answers).toHaveLength(2);
    for (const m of answers) expect(m).toMatchObject({ senderId: mia.id, senderRole: "member" });
    const asOwner = (await json(await call(owner, "GET", `/api/conversations/${mine.id}/messages`))).messages as Array<{ text: string; tainted?: boolean }>;
    for (const m of answers) expect(asOwner.find((x) => x.text === m.text)?.tainted).toBe(true);
    expect((await audit("request.answered")).map((e) => e.detail)).toEqual([`#${ids.decision} decision (manager ${mia.id})`, `#${ids.input} input (manager ${mia.id})`]);
    expect((await audit("request.dismissed")).map((e) => e.detail)).toEqual([`#${ids.fyi} fyi (manager ${mia.id})`]);
    // check_request: the agent is told a manager answered, not who.
    await ctl("POST", "/api/test/script", { replies: [{ text: "ok", tools: [{ name: "check_request", args: { id: ids.decision } }] }] });
    expect((await call(owner, "POST", "/api/conversations/dm-echo/messages", { text: "check", clientMessageId: "chk" })).status).toBe(201);
    await srv!.idle();
    const [chk] = ((await json(await ctl("GET", "/api/test/turns"))).turns as any[]).at(-1).toolResults as Array<{ ok: boolean; out: string }>;
    expect(chk!.ok).toBe(true);
    expect(JSON.parse(chk!.out).answeredByMember).toBe(true);
    expect(chk!.out).not.toContain(mia.id);
  });

  it("approval and password requests are the owner's: 403 owner_only_request for answer, snooze and dismiss, audited, still open", async () => {
    const { owner, mia, ids, audit } = await setup();
    for (const id of [ids.approval, ids.password]) {
      for (const [path, body] of [["answer", { option: 0 }], ["snooze", { minutes: 5 }], ["dismiss", {}]] as const) {
        const r = await call(mia, "POST", `/api/requests/${id}/${path}`, body);
        expect(r.status).toBe(403);
        expect((await json(r)).code).toBe("owner_only_request");
      }
    }
    const refused = (await audit("owner.refused")).filter((e) => e.detail.includes(`by member ${mia.id}`));
    expect(refused).toHaveLength(6);
    expect(refused.every((e) => e.agentId === "echo")).toBe(true);
    const open = (await json(await call(owner, "GET", "/api/requests"))).requests as Array<{ id: number }>;
    expect(open.map((r) => r.id)).toEqual(expect.arrayContaining([ids.approval, ids.password]));
    expect((await call(owner, "POST", `/api/requests/${ids.approval}/answer`, { option: 0 })).status).toBe(200); // the owner still can
  });

  it("another agent's or an unknown request answers 404; another member answers 404 (and cannot list); a read-only manager 403; each audited", async () => {
    const { owner, mia, ids, audit } = await setup();
    expect((await call(mia, "POST", `/api/requests/${ids.zed}/answer`, { option: 0 })).status).toBe(404);
    expect((await call(mia, "POST", `/api/requests/${ids.zed}/dismiss`, {})).status).toBe(404);
    expect((await call(mia, "POST", "/api/requests/999/answer", { option: 0 })).status).toBe(404);
    const kit = await login({ as: "person", email: "kit@example.com" });
    expect((await call(owner, "PATCH", `/api/people/${kit.id}`, { state: "approved" })).status).toBe(200);
    expect((await call(owner, "PUT", `/api/people/${kit.id}/access`, { role: "member", canSend: true, rooms: [] })).status).toBe(200);
    expect((await call(kit, "POST", `/api/requests/${ids.decision}/answer`, { option: 0 })).status).toBe(404);
    expect((await call(kit, "GET", "/api/requests?state=all")).status).toBe(404); // manages nothing: the route looks missing
    expect((await call(owner, "PUT", `/api/people/${mia.id}/access`, { role: "member", canSend: false, rooms: [] })).status).toBe(200);
    const ro = await call(mia, "POST", `/api/requests/${ids.decision}/answer`, { option: 0 });
    expect(ro.status).toBe(403);
    expect((await json(ro)).code).toBe("cannot_send");
    const refused = (await audit("owner.refused")).map((e) => e.detail);
    expect(refused.filter((d) => d.includes(`by member ${mia.id}: not their managed agent`))).toHaveLength(2);
    expect(refused.filter((d) => d.includes(`by member ${mia.id}: no such request`))).toHaveLength(1);
    expect(refused.filter((d) => d.includes(`by member ${kit.id}`))).toHaveLength(2);
    expect(refused.filter((d) => d.includes(`by member ${mia.id}: read-only`))).toHaveLength(1);
    expect(((await json(await call(owner, "GET", "/api/requests"))).requests as Array<{ id: number }>).map((r) => r.id)).toContain(ids.decision); // nothing settled
  });
});
