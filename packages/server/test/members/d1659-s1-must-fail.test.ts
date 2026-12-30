// #1659 slice 1 [automapal-orcie-be-4] (docs/design/d1659-agent-sharing.md §14, §15 item 1): the must-fail test.
// Ann (member, managerPerson of external Ada) shares Ada with Ben; Ben's DM wakes Ada and Ada answers. On main this fails:
// an external agent takes no managerPerson (400 bad_manager_person), the sharing route has no handler (member 404, owner
// 501), and a member's DM never wakes an external agent (byo §3 rule 5, `ownerWakesOnly`). Slice 2 [automapal-orcie-be-4]
// serves the routes, so the flow is a plain `it`; the second test pins that the routes answer only a sharer.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { ownerSession } from "../../test-support/browser-auth.js";
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

let dir = "", keyDir = "", srv: RunningServer | undefined;
afterEach(async () => { await srv?.stop(); srv = undefined; for (const d of [dir, keyDir]) if (d) rmSync(d, { recursive: true, force: true }); dir = keyDir = ""; });

type S = { cookie: string; csrf: string };
const j = (r: Response) => r.json() as Promise<any>;

async function boot() {
  dir = mkdtempSync(join(tmpdir(), "orcie-d1659-")); keyDir = mkdtempSync(join(tmpdir(), "orcie-d1659k-"));
  srv = await startServer({ port: 0, dataDir: dir, testLogin: true, hrProviderId: "fake", serverKeyPath: join(keyDir, "server.key"), external: { host: "127.0.0.1", port: 0 } });
  const owner = await ownerSession(srv.url, dir, false);
  const call = (s: S, method: string, path: string, body?: unknown) => fetch(`${srv!.url}${path}`, { method, headers: { "content-type": "application/json", cookie: s.cookie, "x-csrf-token": s.csrf }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  const token = readFileSync(join(dir, "service-token"), "utf8").trim();
  const person = async (email: string): Promise<S & { id: string }> => {
    const l = await fetch(`${srv!.url}/api/test/login`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body: JSON.stringify({ as: "person", email }) });
    const cookie = (l.headers.get("set-cookie") ?? "").split(";")[0]!;
    const csrf = ((await j(await fetch(`${srv!.url}/api/session`, { headers: { cookie } }))) as { csrfToken: string }).csrfToken;
    const id = ((await j(await call(owner, "GET", "/api/people"))).people as Array<{ id: string; email: string }>).find((p) => p.email === email)!.id;
    expect((await call(owner, "POST", `/api/people/${id}/approve`, { role: "member", canSend: true, rooms: [] })).status).toBe(200);
    return { cookie, csrf, id };
  };
  /** The runner's side: the external API on its own listener. */
  const x = (agentToken: string, method: string, path: string, body?: unknown) =>
    fetch(`${srv!.externalUrl}${path}`, { method, headers: { "content-type": "application/json", authorization: `Bearer ${agentToken}` }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  const ada = async () => {
    const r = await call(owner, "POST", "/api/agents/external", { name: "Ada" });
    expect(r.status).toBe(201);
    const b = await j(r);
    return { id: b.agent.id as string, token: b.token as string };
  };
  return { owner, call, person, x, ada };
}

const share = (benId: string) => ({ people: [{ id: benId, see: true, talk: true, execute: false }], rooms: [], workspace: null });

describe("#1659 §14: Ann shares external Ada with Ben", () => {
  it("Ben's DM is delivered, wakes Ada with grant discuss, and Ada's answer reaches Ben", async () => {
    const { owner, call, person, x, ada } = await boot();
    const ann = await person("ann@example.com"), ben = await person("ben@example.com");
    const a = await ada();

    // The owner makes Ann Ada's manager (D125 two-step). Main: 400 bad_manager_person for an external agent.
    // Ada starts out of shared rooms (byo §3), which D125 keeps unmanageable: the owner lets her into rooms first.
    expect((await call(owner, "PATCH", `/api/agents/${a.id}`, { sharedRooms: true })).status).toBe(200);
    const first = await call(owner, "PATCH", `/api/agents/${a.id}`, { org: { managerPerson: ann.id } });
    if (first.status === 409) {
      const agents = ((await j(first)).agents as Array<{ id: string }>).map((v) => v.id);
      expect((await call(owner, "PATCH", `/api/agents/${a.id}`, { org: { managerPerson: ann.id }, confirmAgents: agents })).status).toBe(200);
    } else expect(first.status).toBe(200);

    // Ann, as Ada's sharer, gives Ben see and talk. Main: 404 (no handler; members reach only open routes).
    expect((await call(ann, "PUT", `/api/agents/${a.id}/sharing`, share(ben.id))).status).toBe(204);
    const seen = await j(await call(ann, "GET", `/api/agents/${a.id}/sharing`));
    expect(seen).toMatchObject({ people: [{ id: ben.id, see: true, talk: true, execute: false }], canEdit: true });
    expect(((await j(await call(ben, "GET", "/api/agents/shared-with-me"))).agents as any[]).map((v) => v.id)).toEqual([a.id]);

    // Ben's DM with Ada exists and his post is stored.
    const dm = ((await j(await call(ben, "GET", "/api/conversations"))).conversations as Array<{ id: string; kind: string; title: string }>)
      .find((c) => c.kind === "member-dm" && c.title === "Ada");
    expect(dm).toBeDefined();
    expect((await call(ben, "POST", `/api/conversations/${dm!.id}/messages`, { text: "hello Ada", clientMessageId: "b1" })).status).toBe(201);

    // Ada's runner gets the item as a wake with grant discuss (talk without execute), and answers.
    const item = ((await j(await x(a.token, "GET", "/inbox?wait=5"))).conversations as any[]).find((c) => c.conversationId === dm!.id);
    expect(item).toMatchObject({ wakes: true, grant: "discuss" });
    expect(item.messages.map((m: any) => m.text)).toEqual(["hello Ada"]);
    const upto = item.messages.at(-1).seq;
    expect((await x(a.token, "POST", "/reply", { conversationId: dm!.id, text: "hi Ben", upto })).status).toBe(200);
    const msgs = (await j(await call(ben, "GET", `/api/conversations/${dm!.id}/messages`))).messages as Array<{ senderId: string; text: string }>;
    expect(msgs.map((m) => [m.senderId, m.text])).toContainEqual([a.id, "hi Ben"]);
  });

  it("the routes answer only a sharer: Ben may not read or write Ada's shares, and has no DM with her unshared", async () => {
    const { owner, call, person, ada } = await boot();
    const ann = await person("ann@example.com"), ben = await person("ben@example.com");
    const a = await ada();
    // Ann is not Ada's manager yet and Ada is shared with nobody: Ada is unknown to both members.
    for (const s of [ann, ben]) {
      expect((await call(s, "PUT", `/api/agents/${a.id}/sharing`, share(ben.id))).status).toBe(404);
      expect((await call(s, "GET", `/api/agents/${a.id}/sharing`)).status).toBe(404);
      expect(await j(await call(s, "GET", "/api/agents/shared-with-me"))).toEqual({ agents: [] });
    }
    // The owner, a sharer of every agent, reads the empty set.
    expect(await j(await call(owner, "GET", `/api/agents/${a.id}/sharing`))).toEqual({ people: [], rooms: [], workspace: null, peers: [], canEdit: true });
    const dms = ((await j(await call(ben, "GET", "/api/conversations"))).conversations as Array<{ kind: string; title: string }>).filter((c) => c.kind === "member-dm" && c.title === "Ada");
    expect(dms).toEqual([]);
  });
});
