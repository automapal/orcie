// Author: automapal-orcie-be
// #1780: who may use an agent's browser (the live view and its HTTP routes). A full owner: any agent. A scoped owner (D153): an
// agent in its scope. An approved member: an agent that reports to them (D125 managerPerson). Anyone else: 404 + owner.refused.
import { request } from "node:http";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { base32Decode, codeAt } from "../../src/domain/totp.js";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import type { AgentContainers } from "../../src/domain/agent-containers.js";
import type { BrowserLiveStream } from "../../src/ports.js";
import { keyPath, ownerSession } from "../../test-support/browser-auth.js";

let dir = "", srv: RunningServer | undefined;
afterEach(async () => { await srv?.stop(); srv = undefined; if (dir) rmSync(dir, { recursive: true, force: true }); dir = ""; });

type Who = { cookie: string; csrf: string };
const call = (who: Who | undefined, method: string, path: string, body?: unknown) => fetch(`${srv!.url}${path}`, {
  method, headers: { ...(who ? { cookie: who.cookie, "x-csrf-token": who.csrf } : {}), ...(body !== undefined ? { "content-type": "application/json" } : {}) }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
});
const j = async (r: Response) => (await r.json()) as any;
const sidOf = (r: Response) => (r.headers.getSetCookie().find((c) => c.startsWith("sid=")) ?? "").split(";")[0]!;
const whoOf = async (cookie: string): Promise<Who> => ({ cookie, csrf: (await j(await fetch(`${srv!.url}/api/session`, { headers: { cookie } }))).csrfToken });

/** Containers that answer the browser sidecar calls, so the live view and the HTTP routes answer. */
function containers(): AgentContainers {
  return {
    useBrowser: () => undefined, useProvider: () => undefined, useLimits: () => undefined, ensure: async () => undefined, stopBrowser: async () => undefined, removeBrowser: async () => undefined,
    browserControl: async () => ({ running: true, control: { holder: "agent", since: 1, pending: false }, session: 1 }),
    browserLive: async (): Promise<BrowserLiveStream> => ({ write: () => undefined, onData: (fn) => fn(Buffer.from("RFB 003.008\n")), onEnd: () => undefined, close: () => undefined }),
    egressHold: async () => true,
  } as unknown as AgentContainers;
}

/** Mine reports to member Mia; Other reports to nobody. Lee is a member managing nothing, Vic a viewer. */
async function world() {
  dir = mkdtempSync(join(tmpdir(), "orcie-1780-"));
  srv = await startServer({ port: 0, dataDir: dir, testLogin: true, hrProviderId: "fake", containers: containers(), browserAvailable: true, serverKeyPath: keyPath() });
  const owner = await ownerSession(srv.url, dir, true);
  const token = readFileSync(join(dir, "service-token"), "utf8").trim();
  const agent = async (name: string) => {
    const r = await call(owner, "POST", "/api/agents", { name, providerId: "fake", web: true, browser: true });
    expect(r.status).toBe(201);
    return (await j(r)).id as string;
  };
  const person = async (email: string, role: "member" | "viewer") => {
    const l = await fetch(`${srv!.url}/api/test/login`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body: JSON.stringify({ as: "person", email }) });
    const who = await whoOf((l.headers.get("set-cookie") ?? "").split(";")[0]!);
    const id = ((await j(await call(owner, "GET", "/api/people"))).people as any[]).find((p) => p.email === email).id as string;
    expect((await call(owner, "POST", `/api/people/${id}/approve`, { role, canSend: role === "member", rooms: [] })).status).toBe(200);
    return { ...who, id };
  };
  const mine = await agent("Mine"), other = await agent("Other");
  const mia = await person("mia@example.com", "member"), lee = await person("lee@example.com", "member"), vic = await person("vic@example.com", "viewer");
  const first = await call(owner, "PATCH", `/api/agents/${mine}`, { org: { managerPerson: mia.id } });
  expect(first.status).toBe(409);
  const confirmAgents = ((await j(first)).agents as Array<{ id: string }>).map((a) => a.id);
  expect((await call(owner, "PATCH", `/api/agents/${mine}`, { org: { managerPerson: mia.id }, confirmAgents })).status).toBe(200);
  const refusals = async () => ((await j(await call(owner, "GET", "/api/audit?kind=owner.refused"))).entries as Array<{ detail: string }>).map((e) => e.detail).filter((d) => d.includes("/browser"));
  return { owner, mine, other, mia, lee, vic, agent, refusals };
}

/** A scoped owner (D153) whose scope is `agents`, through an invite link, a password and two-step. */
async function scopedOwner(owner: Who, agents: string[]): Promise<Who> {
  const made = await call(owner, "POST", "/api/invite-links", { role: "owner", ownerScope: { agents, orgNodes: [], vault: [] } });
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
const live = (id: string) => `/api/agents/${id}/browser/live`;

describe("#1780 an agent's browser for owners in scope and the agent's report-to member", () => {
  it("a scoped owner opens the live view and the browser routes of an in-scope agent", async () => {
    const w = await world();
    const max = await scopedOwner(w.owner, [w.mine]);
    expect(await upgrade(live(w.mine), max.cookie)).toBe(101);
    expect((await call(max, "GET", `/api/agents/${w.mine}/browser`)).status).toBe(200);
    expect(await upgrade(live(w.other), max.cookie)).toBe(404);
    expect((await call(max, "GET", `/api/agents/${w.other}/browser`)).status).toBe(404);
  });

  it("a member opens the live view and the browser routes of an agent that reports to them", async () => {
    const w = await world();
    expect(await upgrade(live(w.mine), w.mia.cookie)).toBe(101);
    expect((await call(w.mia, "GET", `/api/agents/${w.mine}/browser`)).status).toBe(200);
    expect((await call(w.mia, "GET", `/api/agents/${w.mine}/browser/downloads`)).status).toBe(200);
    expect((await call(w.mia, "GET", `/api/agents/${w.mine}/browser/screenshot`)).status).not.toBe(404);
    expect((await call(w.mia, "POST", `/api/agents/${w.mine}/browser/take`, {})).status).not.toBe(404);
    expect(await w.refusals()).toEqual([]);
    // the owner-only browser setting is not an agent route and stays closed
    expect((await call(w.mia, "GET", "/api/browser/download-cap")).status).toBe(404);
  });

  it("an out-of-scope member, a member managing nothing and a viewer get 404 and an owner.refused audit", async () => {
    const w = await world();
    expect(await upgrade(live(w.other), w.mia.cookie)).toBe(404); // Mia manages Mine, not Other
    expect((await call(w.mia, "GET", `/api/agents/${w.other}/browser`)).status).toBe(404);
    expect((await call(w.mia, "POST", `/api/agents/${w.other}/browser/take`, {})).status).toBe(404);
    expect(await upgrade(live(w.mine), w.lee.cookie)).toBe(404);
    expect((await call(w.lee, "GET", `/api/agents/${w.mine}/browser`)).status).toBe(404);
    expect(await upgrade(live(w.mine), w.vic.cookie)).toBe(404);
    expect((await call(w.vic, "GET", `/api/agents/${w.mine}/browser`)).status).toBe(404);
    expect(await upgrade(live("missing"), w.mia.cookie)).toBe(404); // the same answer as an agent that isn't there
    expect((await w.refusals()).sort()).toEqual([
      "GET /api/agents/:id/browser (out of scope)", "GET /api/agents/:id/browser (out of scope)", "GET /api/agents/:id/browser (out of scope)",
      ...Array(4).fill("GET /api/agents/:id/browser/live (out of scope)"),
      "POST /api/agents/:id/browser/take (out of scope)",
    ]);
  });

  it("a member's open live view closes when the agent stops reporting to them", async () => {
    const w = await world();
    const v = await openView(live(w.mine), w.mia.cookie);
    expect(v.status).toBe(101);
    const closed = new Promise<boolean>((res) => { v.sock!.on("close", () => res(true)); setTimeout(() => res(false), 6000).unref(); });
    expect((await call(w.owner, "PATCH", `/api/agents/${w.mine}`, { org: { managerPerson: "" } })).status).toBe(200);
    expect(await closed).toBe(true);
    expect(await upgrade(live(w.mine), w.mia.cookie)).toBe(404);
  });
});
