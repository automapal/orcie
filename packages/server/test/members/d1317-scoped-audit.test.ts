// Author: automapal-orcie-be
// #1317 decision 6: a scoped owner (D153) reads the audit log, but only rows about their in-scope agents. Rows about people,
// invites, secrets and the vault, and install-wide rows, stay hidden. A full owner reads every row; a member still gets 404.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { base32Decode, codeAt } from "../../src/domain/totp.js";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { openSqliteAudit } from "../../src/adapters/sqlite-audit.js";
import { ownerSession } from "../../test-support/browser-auth.js";

let dir = "", keyDir = "", srv: RunningServer | undefined;
afterEach(async () => {
  await srv?.stop(); srv = undefined;
  for (const d of [dir, keyDir]) if (d) rmSync(d, { recursive: true, force: true });
  dir = ""; keyDir = "";
});

type Who = { cookie: string; csrf: string };
type Row = { id: number; kind: string; agentId?: string; detail: string };
const call = (who: Who | undefined, method: string, path: string, body?: unknown) => fetch(`${srv!.url}${path}`, {
  method, headers: { ...(who ? { cookie: who.cookie, "x-csrf-token": who.csrf } : {}), ...(body !== undefined ? { "content-type": "application/json" } : {}) }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
});
const j = async (r: Response) => (await r.json()) as any;
const sidOf = (r: Response) => (r.headers.getSetCookie().find((c) => c.startsWith("sid=")) ?? "").split(";")[0]!;
const whoOf = async (cookie: string): Promise<Who> => ({ cookie, csrf: (await j(await fetch(`${srv!.url}/api/session`, { headers: { cookie } }))).csrfToken });
const seen0 = (all: Row[], id: string) => all.filter((e) => e.agentId === id).length;
const rows = async (who: Who, q = "") => { const r = await call(who, "GET", `/api/audit${q}`); expect(r.status).toBe(200); return (await j(r)).entries as Row[]; };

/** Mine and Other; Mia is a member who manages Mine. */
async function world(vault = false) {
  dir = mkdtempSync(join(tmpdir(), "orcie-1317-"));
  if (vault) keyDir = mkdtempSync(join(tmpdir(), "orcie-1317-key-"));
  srv = await startServer({ port: 0, dataDir: dir, testLogin: true, hrProviderId: "fake", ...(vault ? { serverKeyPath: join(keyDir, "server.key") } : {}) });
  const owner = await ownerSession(srv.url, dir, true);
  const token = readFileSync(join(dir, "service-token"), "utf8").trim();
  const agent = async (name: string) => {
    const r = await call(owner, "POST", "/api/agents", { name, providerId: "fake" });
    expect(r.status).toBe(201);
    return (await j(r)).id as string;
  };
  const mine = await agent("Mine"), other = await agent("Other");
  const pause = async (id: string, on: boolean) => expect((await call(owner, "POST", `/api/agents/${id}/${on ? "pause" : "resume"}`, {})).status).toBe(200);
  for (const id of [mine, other]) { await pause(id, true); await pause(id, false); }
  const l = await fetch(`${srv.url}/api/test/login`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body: JSON.stringify({ as: "person", email: "mia@example.com" }) });
  const mia = await whoOf((l.headers.get("set-cookie") ?? "").split(";")[0]!);
  const miaId = ((await j(await call(owner, "GET", "/api/people"))).people as any[]).find((p) => p.email === "mia@example.com").id as string;
  expect((await call(owner, "POST", `/api/people/${miaId}/approve`, { role: "member", canSend: true, rooms: [] })).status).toBe(200);
  return { owner, mine, other, mia, pause, token };
}

/** A scoped owner whose scope is `agents`, through an invite link, a password and two-step. */
async function scopedOwner(owner: Who, agents: string[]): Promise<Who> {
  const link = { role: "owner", ownerScope: { agents, orgNodes: [], vault: [] } };
  const ask = await call(owner, "POST", "/api/invite-links", link);
  expect(ask.status).toBe(409);
  const made = await call(owner, "POST", "/api/invite-links", { ...link, confirmScope: ((await j(ask)).agents as Array<{ id: string }>).map((a) => a.id) });
  expect(made.status).toBe(201);
  const t = String((await j(made)).url).split("/join/")[1]!;
  const joined = await call(undefined, "POST", `/api/join/${t}/password`, { email: "max@example.com", password: "correct horse battery" });
  expect(joined.status).toBe(201);
  const held = await whoOf(sidOf(joined));
  const en = await j(await call(held, "POST", "/api/2fa/enroll", {}));
  const conf = await call(held, "POST", "/api/2fa/confirm", { code: codeAt(base32Decode(en.secret), Math.floor(Date.now() / 30_000)) });
  expect(conf.status).toBe(200);
  return whoOf(sidOf(conf));
}

describe("#1317 decision 6: the audit log for a scoped owner", () => {
  it("a scoped owner reads only rows about in-scope agents; a full owner reads every row", async () => {
    const w = await world();
    const max = await scopedOwner(w.owner, [w.mine]);
    const all = await rows(w.owner, "?limit=500");
    expect(all.some((e) => e.agentId === w.other)).toBe(true);
    expect(all.some((e) => !e.agentId)).toBe(true); // install-wide rows and rows about people and invites
    expect(all.some((e) => e.kind.startsWith("invite.") || e.kind.startsWith("person."))).toBe(true);
    expect(seen0(all, w.mine)).toBeGreaterThan(1);
    const seen = await rows(max, "?limit=500");
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.every((e) => e.agentId === w.mine)).toBe(true);
    expect(seen.map((e) => e.id)).toEqual(all.filter((e) => e.agentId === w.mine && !/^(vault\.|codehost\.|secret|2fa\.|person\.|invite\.|member\.|member_dm\.|access\.|grant\.|password\.|signin\.|session\.|owner\.|external\.token_|external\.link_code)/.test(e.kind)).map((e) => e.id));
    // the limit counts the rows the scoped owner may read, so paging still reaches them past newer out-of-scope rows
    await w.pause(w.other, true);
    const one = await rows(max, "?limit=1");
    expect(one.map((e) => e.id)).toEqual([seen[0]!.id]);
    if (seen.length > 1) expect((await rows(max, `?limit=1&before=${seen[0]!.id}`)).map((e) => e.id)).toEqual([seen[1]!.id]);
  });

  it("a scoped owner's refusal is still audited, and that row about a person stays hidden from them", async () => {
    const w = await world();
    const max = await scopedOwner(w.owner, [w.mine]);
    expect((await call(max, "POST", `/api/agents/${w.other}/pause`, {})).status).toBe(404);
    const refused = (await rows(w.owner, "?kind=owner.refused")).filter((e) => e.detail.includes("out of scope"));
    expect(refused.length).toBeGreaterThan(0);
    expect((await rows(max, "?kind=owner.refused"))).toEqual([]);
    expect((await rows(max, "?kind=invite.")).length).toBe(0);
  });

  // [automapal-orcie-be] #1351 QA-1: a scoped owner sees their agent's password request was answered, but not by which vault entry.
  it("a scoped owner reads request.answered without the vault entry id; a full owner keeps it", async () => {
    const w = await world();
    const max = await scopedOwner(w.owner, [w.mine]);
    const log = openSqliteAudit(dir, "default");
    log.record({ kind: "request.answered", agentId: w.mine, detail: "#7 password saved vlt_SecretEntry42" }, new Date());
    log.record({ kind: "request.answered", agentId: w.mine, detail: "#8 decision" }, new Date());
    log.close();
    expect((await rows(w.owner, "?kind=request.answered")).map((e) => e.detail)).toEqual(["#8 decision", "#7 password saved vlt_SecretEntry42"]);
    expect((await rows(max, "?kind=request.answered")).map((e) => e.detail)).toEqual(["#8 decision", "#7 password saved"]);
    expect(JSON.stringify(await rows(max, "?limit=500"))).not.toContain("vlt_SecretEntry42");
  });

  // [automapal-orcie-be-4] codehost.use rows are tagged with the agent but name a vault entry id, the host, repo path, access and
  // sudo of a code-host token: vault detail a scoped owner whose vault scope leaves that entry out must not read.
  it("a scoped owner does not read codehost rows about a code-host token outside their vault scope", async () => {
    const w = await world(true);
    const max = await scopedOwner(w.owner, [w.mine]);
    const made = await call(w.owner, "POST", "/api/vault", { kind: "code_host", host: "github.com", secret: "github_pat_CanaryScopedAuditToken_0123456789", service: "gh-1317", account: "bot-1317" });
    expect(made.status).toBe(201);
    const entry = (await j(made)).id as string;
    expect((await call(w.owner, "PUT", `/api/vault/${entry}/grants`, { agentIds: [w.mine] })).status).toBe(200);
    const control = (path: string, body: unknown) => fetch(`${srv!.url}${path}`, { method: "POST", headers: { authorization: `Bearer ${w.token}`, "content-type": "application/json" }, body: JSON.stringify(body) });
    expect((await control("/api/test/script", { replies: [{ text: "done", tools: [{ name: "git_credential", args: { host: "github.com", path: "acme/app" } }] }] })).status).toBe(200);
    const dm = ((await j(await call(w.owner, "GET", "/api/agents"))).agents.find((a: any) => a.id === w.mine).dmId) as string;
    expect((await call(w.owner, "POST", `/api/conversations/${dm}/messages`, { text: "go", clientMessageId: "d1317-ch" })).status).toBeLessThan(300);
    await srv!.idle();
    const used = await rows(w.owner, "?kind=codehost.");
    expect(used.some((e) => e.agentId === w.mine && e.detail.includes(entry))).toBe(true);
    expect(await rows(max, "?kind=codehost.")).toEqual([]);
    const seen = await rows(max, "?limit=500");
    expect(seen.some((e) => e.kind.startsWith("codehost.") || e.detail.includes(entry))).toBe(false);
  });

  it("a member still gets 404 for the audit log", async () => {
    const w = await world();
    expect((await call(w.mia, "GET", "/api/audit")).status).toBe(404);
  });

  it("the store keeps only the named agents' rows and leaves out the hidden kinds, in SQL so the limit holds", () => {
    dir = mkdtempSync(join(tmpdir(), "orcie-1317s-"));
    const log = openSqliteAudit(dir, "w");
    const at = new Date();
    log.record({ kind: "agent.hired", agentId: "a", detail: "a" }, at);
    log.record({ kind: "vault.redacted", agentId: "a", detail: "secret" }, at);
    log.record({ kind: "agent.hired", agentId: "b", detail: "b" }, at);
    log.record({ kind: "invite.created", detail: "someone" }, at);
    expect(log.page({ limit: 1, agentIds: ["a"], hidePrefixes: ["vault."] }).map((e) => e.detail)).toEqual(["a"]);
    expect(log.page({ limit: 10, agentIds: [] })).toEqual([]);
    expect(log.page({ limit: 10 })).toHaveLength(4);
    log.close();
  });
});
