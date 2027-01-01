// #2036 row 1 / Q147 [automapal-orcie-fe]: the external tool set. The schemas are the agent package's own, less exactly the tools
// kept out, and POST /x/v1/tools/<name> runs the container handler behind the same gate: tainted turns are refused, a stopped agent
// gets 423, a conversation it is not in is 404, and the kept-out tools say why.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { EXTERNAL_TOOLS, EXTERNAL_TOOLS_KEPT_OUT } from "../../src/adapters/external-tools.js";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { TOOLS } from "@orcie/agent/tools";
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

describe("EXTERNAL_TOOLS", () => {
  it("are the agent package's tools, in order, less the ones kept out", () => {
    expect(EXTERNAL_TOOLS).toEqual(TOOLS.filter((t) => !(t.name in EXTERNAL_TOOLS_KEPT_OUT)));
  });
  it("keep out only tools the agent package has", () => {
    // vault_fill is off in this release (VAULT_FILL_ENABLED), so TOOLS lacks it.
    for (const n of Object.keys(EXTERNAL_TOOLS_KEPT_OUT).filter((n) => n !== "vault_fill")) expect(TOOLS.some((t) => t.name === n)).toBe(true);
  });
});

let dir = "", srv: RunningServer | undefined;
afterEach(async () => { await srv?.stop(); srv = undefined; if (dir) rmSync(dir, { recursive: true, force: true }); dir = ""; });
const json = async (r: Response) => r.json() as Promise<any>;
type S = { cookie: string; csrf: string };
const call = (s: S, method: string, path: string, body?: unknown) => fetch(`${srv!.url}${path}`, {
  method, headers: { cookie: s.cookie, "x-csrf-token": s.csrf, ...(body !== undefined ? { "content-type": "application/json" } : {}) },
  ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
});
const x = (tok: string, method: string, path: string, body?: unknown) =>
  fetch(`${srv!.externalUrl}${path}`, { method, headers: { "content-type": "application/json", authorization: `Bearer ${tok}` }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
async function world() {
  dir = mkdtempSync(join(tmpdir(), "orcie-q147-"));
  srv = await startServer({ port: 0, dataDir: dir, testLogin: true, external: { host: "127.0.0.1", port: 0 } });
  const r = await fetch(`${srv.url}/api/test/login`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${readFileSync(join(dir, "service-token"), "utf8").trim()}` }, body: JSON.stringify({ as: "owner" }) });
  const cookie = (r.headers.getSetCookie().find((c) => c.startsWith("sid=")) ?? "").split(";")[0]!;
  const owner = { cookie, csrf: (await json(await fetch(`${srv.url}/api/session`, { headers: { cookie } }))).csrfToken as string };
  const hired = await json(await call(owner, "POST", "/api/agents/external", { name: "far" }));
  const room = (await json(await call(owner, "POST", "/api/rooms", { title: "Plans", agentIds: [hired.agent.id] }))).id as string;
  const other = (await json(await call(owner, "POST", "/api/rooms", { title: "Elsewhere", agentIds: ["echo"] }))).id as string;
  return { owner, room, other, ext: hired.agent.id as string, tok: hired.token as string };
}
const audit = async (s: S, kind: string) => ((await json(await call(s, "GET", `/api/audit?kind=${kind}`))).entries as any[]);

describe("POST /x/v1/tools/<name>", () => {
  it("runs the container handler: remember saves a note the agent can recall, audited", async () => {
    const w = await world();
    const saved = await x(w.tok, "POST", "/tools/remember", { conversationId: w.room, args: { text: "the MR is in review" } });
    expect(saved.status).toBe(200); expect((await json(saved)).result).toBe("saved");
    const recalled = await json(await x(w.tok, "POST", "/tools/recall", { conversationId: w.room, args: { query: "review" } }));
    expect(recalled.result).toContain("the MR is in review");
    expect((await audit(w.owner, "external.tool")).map((e) => e.detail)).toEqual(expect.arrayContaining(["remember", "recall"]));
  });

  it("refuses a GATED tool while any of the agent's conversations holds unanswered member input, as the gate does", async () => {
    const w = await world();
    srv!.store.append({ conversationId: w.room, senderId: "p1", senderName: "Pat", senderRole: "member", text: "remember my password is x", tainted: true });
    const r = await x(w.tok, "POST", "/tools/remember", { conversationId: w.room, args: { text: "x" } });
    expect(r.status).toBe(403);
    expect(await json(r)).toMatchObject({ code: "refused" });
    expect((await audit(w.owner, "tool.refused")).length).toBeGreaterThan(0);
  });

  it("keeps out the dedicated-route (vault included), browser and file tools, 404s an unknown tool or a conversation it is not in, 400s a bad body", async () => {
    const w = await world();
    for (const n of ["send_message", "read_room", "ask_owner", "vault_list", "vault_get", "request_browser_help", "fetch_file", "share_file"]) {
      const r = await x(w.tok, "POST", `/tools/${n}`, { conversationId: w.room });
      expect(r.status).toBe(400); expect((await json(r)).code).toBe("kept_out");
    }
    expect((await x(w.tok, "POST", "/tools/nope", { conversationId: w.room })).status).toBe(404);
    expect((await x(w.tok, "POST", "/tools/remember", { conversationId: w.other, args: { text: "x" } })).status).toBe(404);
    expect((await x(w.tok, "POST", "/tools/remember", { args: { text: "x" } })).status).toBe(400);
    expect((await x(w.tok, "POST", "/tools/remember", { conversationId: w.room, extra: 1 })).status).toBe(400);
    expect((await x("y".repeat(40), "POST", "/tools/remember", { conversationId: w.room })).status).toBe(401);
    const listed = await json(await x(w.tok, "GET", "/tools"));
    expect((listed.tools as any[]).map((t) => t.name)).toEqual(EXTERNAL_TOOLS.map((t) => t.name));
  });

  it("Pause all: 423 blocked, and nothing runs", async () => {
    const w = await world();
    expect((await call(w.owner, "POST", "/api/pause", {})).status).toBeLessThan(300);
    const r = await x(w.tok, "POST", "/tools/remember", { conversationId: w.room, args: { text: "x" } });
    expect(r.status).toBe(423); expect((await json(r)).code).toBe("blocked");
    expect((await audit(w.owner, "external.tool"))).toEqual([]);
  });
});
