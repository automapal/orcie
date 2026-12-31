// #1824 follow-up (lead #623) [automapal-orcie-be]: GET /api/org lists an agent a member holds agent.configure on by policy. The
// browser routes (and the live view), GET /api/requests and the hire route (POST /api/org/agents) reach the same set of agents,
// bounded by managerEligible as D125 is: a policy on HR or on an agent kept out of shared rooms reaches none of them.
import { request } from "node:http";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import type { AgentContainers } from "../../src/domain/agent-containers.js";
import type { BrowserLiveStream, NotificationChannel } from "../../src/ports.js";
import { keyPath, ownerSession } from "../../test-support/browser-auth.js";

let dir = "", srv: RunningServer | undefined;
/** The notices sent on the test channel (#1444): to whom and the title. */
let sent: Array<{ personId: string; title: string }> = [];
const testChat: NotificationChannel = { id: "test-chat", label: "Test chat", send: async (to, n) => { sent.push({ personId: to.personId, title: n.title }); } };
afterEach(async () => { sent = []; await srv?.stop(); srv = undefined; if (dir) rmSync(dir, { recursive: true, force: true }); dir = ""; });

type Who = { cookie: string; csrf: string };
const call = (who: Who, method: string, path: string, body?: unknown) => fetch(`${srv!.url}${path}`, {
  method, headers: { cookie: who.cookie, "x-csrf-token": who.csrf, ...(body !== undefined ? { "content-type": "application/json" } : {}) }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
});
const j = async (r: Response) => (await r.json()) as any;
const token = () => readFileSync(join(dir, "service-token"), "utf8").trim();
const ctl = (method: string, path: string, body?: unknown) => fetch(`${srv!.url}${path}`, { method, headers: { authorization: `Bearer ${token()}`, "content-type": "application/json" }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });

/** Containers that answer the browser sidecar calls, so the browser routes, the live view and the turns (D62) answer. */
function containers(): AgentContainers {
  return {
    useBrowser: () => undefined, useProvider: () => undefined, useLimits: () => undefined, ensure: async () => undefined, startBrowser: async () => undefined, freeMemoryMb: async () => undefined, stopBrowser: async () => undefined, removeBrowser: async () => undefined,
    browserControl: async () => ({ running: true, control: { holder: "agent", since: 1, pending: false }, session: 1 }),
    browserLive: async (): Promise<BrowserLiveStream> => ({ write: () => undefined, onData: (fn) => fn(Buffer.from("RFB 003.008\n")), onEnd: () => undefined, close: () => undefined }),
    egressHold: async () => true,
  } as unknown as AgentContainers;
}
/** A live-view upgrade: status 101 and the socket when it opens. */
function openView(path: string, cookie: string): Promise<{ status: number; sock?: import("node:net").Socket }> {
  const u = new URL(srv!.url);
  return new Promise((resolve) => {
    const req = request(`${srv!.url}${path}`, { headers: { connection: "Upgrade", upgrade: "websocket", "sec-websocket-version": "13", "sec-websocket-key": "dGhlIHNhbXBsZSBub25jZQ==", "sec-websocket-protocol": "binary", origin: `http://${u.host}`, cookie } });
    req.on("response", (r) => { r.resume(); resolve({ status: r.statusCode ?? 0 }); });
    req.on("upgrade", (r, sock) => { sock.on("error", () => undefined); sock.resume(); resolve({ status: r.statusCode ?? 0, sock }); });
    req.on("error", () => resolve({ status: 0 }));
    req.end();
  });
}
const upgrade = (path: string, cookie: string) => openView(path, cookie).then((v) => { v.sock?.destroy(); return v.status; });

/** Bea (a worker), Ned (kept out of shared rooms) and Zed (a worker) each raise a decision. Lee is a member who manages nobody. */
async function world() {
  dir = mkdtempSync(join(tmpdir(), "orcie-1824-"));
  srv = await startServer({ port: 0, dataDir: dir, testLogin: true, hrProviderId: "fake", containers: containers(), browserAvailable: true, serverKeyPath: keyPath(), notificationChannels: [testChat] });
  const owner = await ownerSession(srv.url, dir, true); // the policy writes need two-step
  const agent = async (name: string) => {
    const r = await call(owner, "POST", "/api/agents", { name, providerId: "fake", web: true, browser: true });
    expect(r.status).toBe(201);
    return (await j(r)).id as string;
  };
  const bea = await agent("Bea"), ned = await agent("Ned"), zed = await agent("Zed");
  const all = (await j(await call(owner, "GET", "/api/agents"))).agents as Array<{ id: string; dmId: string; role: string }>;
  const hr = all.find((a) => a.role === "hr")!.id;
  let n = 0;
  for (const id of [bea, ned, zed]) {
    await ctl("POST", "/api/test/script", { replies: [{ text: "asking", tools: [{ name: "ask_owner", args: { kind: "decision", title: `${id} asks`, options: ["Yes", "No"] } }] }] });
    expect((await call(owner, "POST", `/api/conversations/${all.find((a) => a.id === id)!.dmId}/messages`, { text: "go", clientMessageId: `q${++n}` })).status).toBe(201);
    await srv.idle();
  }
  // Out of shared rooms after its ask (D119), so managerEligible refuses it.
  expect((await call(owner, "PATCH", `/api/agents/${ned}`, { sharedRooms: false })).status).toBe(200);
  const l = await fetch(`${srv.url}/api/test/login`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token()}` }, body: JSON.stringify({ as: "person", email: "lee@example.com" }) });
  const cookie = (l.headers.getSetCookie().find((c) => c.startsWith("sid=")) ?? "").split(";")[0]!;
  const lee = { cookie, csrf: (await j(await fetch(`${srv.url}/api/session`, { headers: { cookie } }))).csrfToken as string };
  const leeId = ((await j(await call(owner, "GET", "/api/people"))).people as any[]).find((p) => p.email === "lee@example.com").id as string;
  expect((await call(owner, "POST", `/api/people/${leeId}/approve`, { role: "member", canSend: true, rooms: [] })).status).toBe(200);
  const allow = async (agentId: string) => {
    const r = await call(owner, "POST", "/api/policies", { principal: `person:${leeId}`, effect: "allow", perm: "agent.configure", resource: `agent:${agentId}` });
    expect(r.status).toBe(201);
    return (await j(r)).id as string;
  };
  /** What Lee reaches for `agentId` on each route: [org, requests, browser, live view, hire]. */
  let hires = 0;
  const reach = async (agentId: string) => {
    const org = ((await j(await call(lee, "GET", "/api/org"))).agents as Array<{ id: string }>).some((a) => a.id === agentId);
    const rq = await call(lee, "GET", "/api/requests?state=open");
    const requests = rq.status === 200 ? ((await j(rq)).requests as Array<{ agentId: string }>).map((r) => r.agentId) : rq.status;
    const browser = (await call(lee, "GET", `/api/agents/${agentId}/browser`)).status;
    const live = await upgrade(`/api/agents/${agentId}/browser/live`, lee.cookie);
    const hire = (await call(lee, "POST", "/api/org/agents", { name: `Hire${++hires}`, reportsTo: agentId })).status;
    return { org, requests, browser, live, hire };
  };
  const refused = { org: false, requests: 404, browser: 404, live: 404, hire: 404 };
  /** `id` raises one more decision in its owner DM. */
  const ask = async (id: string) => {
    await ctl("POST", "/api/test/script", { replies: [{ text: "asking", tools: [{ name: "ask_owner", args: { kind: "decision", title: `${id} asks again ${n}`, options: ["Yes", "No"] } }] }] });
    expect((await call(owner, "POST", `/api/conversations/${all.find((a) => a.id === id)!.dmId}/messages`, { text: "again", clientMessageId: `q${++n}` })).status).toBe(201);
    await srv!.idle();
  };
  return { owner, bea, ned, zed, hr, lee, leeId, allow, reach, refused, ask };
}

describe("#1824 the agents a member configures by policy reach the browser, requests and hire", () => {
  it("an allow agent.configure on one agent opens its browser, its requests and hiring under it; a revoke closes them", async () => {
    const w = await world();
    expect(await w.reach(w.bea)).toEqual(w.refused);
    const id = await w.allow(w.bea);
    expect(await w.reach(w.bea)).toEqual({ org: true, requests: [w.bea], browser: 200, live: 101, hire: 201 });
    // Zed is still out of reach, so its request is not listed and its browser and hiring stay refused.
    expect(await w.reach(w.zed)).toEqual({ ...w.refused, requests: [w.bea] });
    // Hiring under "me" makes the member a D125 manager, which a policy on one agent does not.
    expect((await call(w.lee, "POST", "/api/org/agents", { name: "Mine", reportsTo: "me" })).status).toBe(404);
    // An open live view closes on the next re-check once the policy is revoked.
    const view = await openView(`/api/agents/${w.bea}/browser/live`, w.lee.cookie);
    expect(view.status).toBe(101);
    const closed = new Promise<boolean>((res) => { view.sock!.on("close", () => res(true)); setTimeout(() => res(false), 6000).unref(); });
    expect((await call(w.owner, "DELETE", `/api/policies/${id}`)).status).toBe(204);
    expect(await closed).toBe(true);
    expect(await w.reach(w.bea)).toEqual(w.refused);
  });

  it("managerEligible bounds it: a policy on HR or on an agent out of shared rooms reaches none of the routes", async () => {
    const w = await world();
    await w.allow(w.ned);
    await w.allow(w.hr);
    expect(await w.reach(w.ned)).toEqual(w.refused);
    expect(await w.reach(w.hr)).toEqual(w.refused);
  });

  it("lee, by policy only, is told of bea's new request and can answer one of bea's listed requests (lead #8399)", async () => {
    const w = await world();
    expect((await call(w.lee, "PUT", "/api/me/notifications/test-chat", { on: true })).status).toBe(200);
    const toLee = () => sent.filter((x) => x.personId === w.leeId).map((x) => x.title);
    // Before the policy Lee is not told, after it Lee is told of Bea's and never of Zed's.
    await w.ask(w.bea);
    expect(toLee()).toEqual([]);
    await w.allow(w.bea);
    await w.ask(w.bea);
    await w.ask(w.zed);
    await new Promise((r) => setTimeout(r, 60));
    expect(toLee()).toEqual(["Bea needs your decision"]);
    // Every request GET /api/requests lists for Lee, Lee can answer.
    const listed = (await j(await call(w.lee, "GET", "/api/requests?state=open"))).requests as Array<{ id: number; agentId: string }>;
    expect(listed.map((r) => r.agentId)).toEqual([w.bea, w.bea, w.bea]);
    const r = await call(w.lee, "POST", `/api/requests/${listed[0]!.id}/answer`, { option: 0 });
    expect(r.status).toBe(200);
    const zedReq = ((await j(await call(w.owner, "GET", "/api/requests?state=open"))).requests as Array<{ id: number; agentId: string }>).find((x) => x.agentId === w.zed)!;
    expect((await call(w.lee, "POST", `/api/requests/${zedReq.id}/answer`, { option: 0 })).status).toBe(404);
    // An explicit deny of agent.run on Bea still refuses the answer, as it does a D125 manager's.
    expect((await call(w.owner, "POST", "/api/policies", { principal: `person:${w.leeId}`, effect: "deny", perm: "agent.run", resource: `agent:${w.bea}` })).status).toBe(201);
    expect((await call(w.lee, "POST", `/api/requests/${listed[1]!.id}/answer`, { option: 0 })).status).toBe(403);
  });

  // Lead #625 [automapal-orcie-be]: the 201 body of a hire under a policy-managed agent shows that agent as the manager, as the
  // agent reached by policy is one of Lee's (orgAgentIds); a managedBy set would blank it.
  it("a hire under an agent Lee configures by policy answers 201 with that agent as its manager", async () => {
    const w = await world();
    await w.allow(w.bea);
    const r = await call(w.lee, "POST", "/api/org/agents", { name: "Pia", reportsTo: w.bea, role: "Analyst", team: "Ops" });
    expect(r.status).toBe(201);
    const body = await j(r);
    expect(body).toEqual({ id: expect.any(String), name: "Pia", role: "Analyst", team: "Ops", manager: w.bea });
    const pia = ((await j(await call(w.owner, "GET", "/api/agents"))).agents as Array<{ id: string; name: string }>).find((a) => a.name === "Pia");
    expect(pia?.id).toBe(body.id);
  });
});
