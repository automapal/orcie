// Commander items 3b and 4: a failed turn's notice carries its cause as a code and the agent it is about, for the owner's client
// (Restart, Settings, its DM). Members get agent-unavailable or agent-failed and never the agent id.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { FakeProvider } from "../../src/adapters/fake-provider.js";
import { createProviderRegistry } from "../../src/domain/provider-registry.js";
import { ownerSession } from "../../test-support/browser-auth.js";

let dir = ""; let srv: RunningServer | undefined;
afterEach(async () => { await srv?.stop(); srv = undefined; if (dir) rmSync(dir, { recursive: true, force: true }); });
type S = { cookie: string; csrf: string };
const as = (s: S) => (method: string, path: string, body?: unknown) => fetch(`${srv!.url}${path}`, { method, headers: { "content-type": "application/json", cookie: s.cookie, "x-csrf-token": s.csrf }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
type M = { senderRole: string; text: string; noticeCode?: string; noticeAgentId?: string };

async function boot() {
  dir = mkdtempSync(join(tmpdir(), "orcie-notice-"));
  const providers = createProviderRegistry(); const fake = new FakeProvider("fake"); providers.register(fake);
  const start = async () => { srv = await startServer({ port: 0, dataDir: dir, testLogin: true, providers, hrProviderId: "fake" }); };
  await start();
  const owner = as(await ownerSession(srv!.url, dir, false));
  const ada = (await (await owner("POST", "/api/agents", { name: "Ada", providerId: "fake", model: "m" })).json()) as { id: string; dmId: string };
  const rid = ((await (await owner("POST", "/api/rooms", { title: "Ops", agentIds: [ada.id] })).json()) as { id: string }).id;
  // A member who can send in the room.
  const token = readFileSync(join(dir, "service-token"), "utf8").trim();
  const l = await fetch(`${srv!.url}/api/test/login`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body: JSON.stringify({ as: "person", email: "mia@example.com" }) });
  const cookie = (l.headers.getSetCookie().find((c) => c.startsWith("sid=")) ?? "").split(";")[0]!;
  const me = (await (await fetch(`${srv!.url}/api/session`, { headers: { cookie } })).json()) as { personId: string; csrfToken: string };
  expect((await owner("PATCH", `/api/people/${me.personId}`, { state: "approved" })).status).toBe(200);
  expect((await owner("PUT", `/api/people/${me.personId}/access`, { role: "member", canSend: true, rooms: [rid], agents: [ada.id] })).status).toBe(200);
  const member = as({ cookie, csrf: me.csrfToken });
  let n = 0;
  const fail = async (where: string, kind: "container_down" | "provider_limit" | "transient") => {
    fake.script([{ fail: kind }]);
    expect((await owner("POST", `/api/conversations/${where}/messages`, { text: `@Ada go ${++n}`, clientMessageId: `c${n}` })).status).toBeLessThan(300);
    await srv!.idle();
  };
  const notices = async (call: ReturnType<typeof as>, cid: string) => (((await (await call("GET", `/api/conversations/${cid}/messages`)).json()) as { messages: M[] }).messages).filter((m) => m.senderRole === "system");
  return { owner, member, ada, rid, fail, notices, restart: async () => { await srv!.stop(); await start(); } };
}

describe("commander 3b: failed-turn notices carry a code and the agent", () => {
  it("container down, provider limit and any other failure each get their code and the agent's id, kept across a restart", async () => {
    const w = await boot();
    for (const [kind, code] of [["container_down", "agent-container-down"], ["provider_limit", "provider-limit"], ["transient", "agent-failed"]] as const) {
      await w.fail(w.ada.dmId, kind);
      const last = (await w.notices(w.owner, w.ada.dmId)).at(-1)!;
      expect([kind, last.noticeCode, last.noticeAgentId]).toEqual([kind, code, w.ada.id]);
      expect(last.text).toMatch(/^Ada could not answer/);
    }
    await w.restart();
    expect((await w.notices(w.owner, w.ada.dmId)).map((m) => [m.noticeCode, m.noticeAgentId])).toEqual([
      ["agent-container-down", w.ada.id], ["provider-limit", w.ada.id], ["agent-failed", w.ada.id],
    ]);
  });

  it("in a room, the owner gets the code and the agent; a member gets agent-unavailable or agent-failed and no agent id", async () => {
    const w = await boot();
    await w.fail(w.rid, "container_down");
    await w.fail(w.rid, "transient");
    expect((await w.notices(w.owner, w.rid)).map((m) => [m.noticeCode, m.noticeAgentId])).toEqual([["agent-container-down", w.ada.id], ["agent-failed", w.ada.id]]);
    const seen = await w.notices(w.member, w.rid);
    expect(seen.map((m) => m.noticeCode)).toEqual(["agent-unavailable", "agent-failed"]);
    expect(JSON.stringify(seen)).not.toContain(w.ada.id);
    expect(seen.some((m) => "noticeAgentId" in m)).toBe(false);
  });

  it("the e2e script route takes the two new failures (frontend's walk scripts them)", async () => {
    dir = mkdtempSync(join(tmpdir(), "orcie-notice-"));
    srv = await startServer({ port: 0, dataDir: dir, testLogin: true }); // the server's own fake provider, as in the e2e
    const token = readFileSync(join(dir, "service-token"), "utf8").trim();
    for (const fail of ["container_down", "provider_limit"]) {
      const r = await fetch(`${srv!.url}/api/test/script`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body: JSON.stringify({ replies: [{ fail }] }) });
      expect([fail, r.status]).toEqual([fail, 200]);
    }
  });
});
