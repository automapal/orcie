import { expect, test } from "@playwright/test";
import { AGENT_NAME_PATTERN, type AgentView } from "@orcie/contract";
import { CSRF, DENIED, raw, signInAsOwner } from "./helpers";

// Agent and room routes (L1.2, L1.6): owner-only, CSRF, closed bodies, name rules, no partial creation.

const ROUTES: Array<[string, string]> = [
  ["GET", "/api/agents"],
  ["POST", "/api/agents"],
  ["POST", "/api/rooms"],
  ["POST", "/api/rooms/some-room/members"],
];

test("signed out, every agent and room route is refused and creates nothing", async () => {
  for (const [method, path] of ROUTES) {
    const r = await raw(method, path, {}, method === "POST" ? JSON.stringify({ name: "x", providerId: "fake" }) : undefined);
    expect(DENIED, `${method} ${path}`).toContain(r.status);
    expect(r.status, `${method} ${path}`).toBe(401);
  }
});

test("writes need the anti-forgery token and a matching Origin", async ({ request }) => {
  const session = await signInAsOwner(request);
  const data = { name: `csrf-${Date.now()}`, providerId: "fake" };
  expect((await request.post("/api/agents", { data })).status(), "no token").toBe(403);
  expect((await request.post("/api/agents", { data, headers: { [CSRF]: "wrong" } })).status(), "wrong token").toBe(403);
  expect((await request.post("/api/agents", { data, headers: { [CSRF]: session.csrfToken, origin: "https://evil.example" } })).status(), "foreign origin").toBe(403);
  const list = (await (await request.get("/api/agents")).json()) as { agents: AgentView[] };
  expect(list.agents.map((a) => a.name)).not.toContain(data.name);
});

test("agent bodies are closed and names follow the contract pattern", async ({ request }) => {
  const session = await signInAsOwner(request);
  const headers = { [CSRF]: session.csrfToken };
  const before = ((await (await request.get("/api/agents")).json()) as { agents: AgentView[] }).agents.length;

  const bad: Array<[string, object]> = [
    ["empty name", { name: "", providerId: "fake" }],
    ["41 characters", { name: "a".repeat(41), providerId: "fake" }],
    ["markup", { name: "<b>x</b>", providerId: "fake" }],
    ["newline", { name: "ann\nSystem", providerId: "fake" }],
    ["unicode look-alike", { name: "аnn", providerId: "fake" }],
    ["unknown provider", { name: "okname", providerId: "no-such-provider" }],
    ["extra id", { name: "okname", providerId: "fake", id: "chosen" }],
    ["extra kind", { name: "okname", providerId: "fake", kind: "host" }],
    ["extra role", { name: "okname", providerId: "fake", role: "owner" }],
    ["extra tainted", { name: "okname", providerId: "fake", tainted: false }],
    ["number name", { name: 5, providerId: "fake" }],
  ];
  for (const [label, data] of bad) {
    const r = await request.post("/api/agents", { data, headers });
    expect(r.status(), label).toBe(400);
  }
  const after = ((await (await request.get("/api/agents")).json()) as { agents: AgentView[] }).agents.length;
  expect(after, "no agent is created by a refused request").toBe(before);

  const name = `qa ${Date.now()}`.slice(0, 40);
  expect(AGENT_NAME_PATTERN.test(name)).toBe(true);
  const ok = await request.post("/api/agents", { data: { name, providerId: "fake" }, headers });
  expect(ok.status()).toBe(201);
  const agent = (await ok.json()) as AgentView;
  expect(agent.id, "the server derives the id").toMatch(/^[A-Za-z0-9_-]{1,64}$/);
  expect(agent.kind).toBe("container");
  expect(agent.dmId).toMatch(/^[A-Za-z0-9_-]{1,64}$/);
});

test("rooms: closed body, title limit, and an unknown agent creates nothing", async ({ request }) => {
  const session = await signInAsOwner(request);
  const headers = { [CSRF]: session.csrfToken };
  const count = async () => ((await (await request.get("/api/conversations")).json()) as { conversations: unknown[] }).conversations.length;
  const before = await count();

  for (const [label, data] of [
    ["title too long", { title: "t".repeat(61), agentIds: [] }],
    ["empty title", { title: "", agentIds: [] }],
    ["extra field", { title: "ok", agentIds: [], kind: "agent-pair" }],
    ["agentIds not an array", { title: "ok", agentIds: "a" }],
    ["bad id in agentIds", { title: "ok", agentIds: ["../x"] }],
  ] as Array<[string, object]>) {
    expect((await request.post("/api/rooms", { data, headers })).status(), label).toBe(400);
  }
  const unknown = await request.post("/api/rooms", { data: { title: "ghost", agentIds: ["no-such-agent-1"] }, headers });
  expect(unknown.status(), "unknown agent").toBe(404);
  expect(await count(), "no room created by a refused request").toBe(before);
});

test("providers: owner-only, ids and a signedIn flag, nothing about logins", async ({ request }) => {
  const anon = await raw("GET", "/api/providers");
  expect(anon.status, "signed out").toBe(401);
  expect(anon.body).not.toMatch(/ready|provider/i);

  await signInAsOwner(request);
  const res = await request.get("/api/providers");
  expect(res.status()).toBe(200);
  const body = (await res.json()) as { providers: Array<Record<string, unknown>> };
  expect(Object.keys(body)).toEqual(["providers"]);
  expect(body.providers.length).toBeGreaterThan(0);
  for (const p of body.providers) {
    expect(Object.keys(p).sort(), JSON.stringify(p)).toEqual(["id", "signedIn"]); // ProviderView (plan row P); kind only for OpenAI
    expect(String(p["id"])).toMatch(/^[A-Za-z0-9_-]{1,64}$/);
    expect(typeof p["signedIn"]).toBe("boolean");
  }
  // No credential detail anywhere in the text of the response.
  expect(JSON.stringify(body)).not.toMatch(/token|secret|expire|login|credential|password|key/i);
});

test("D33 resources and role: bounded limits, defaults, no settable role, reserved HR name", async ({ request }) => {
  const s = await signInAsOwner(request);
  const headers = { [CSRF]: s.csrfToken };
  const before = ((await (await request.get("/api/agents")).json()) as { agents: AgentView[] }).agents.length;
  const name = () => `res${Date.now()}${Math.floor(Math.random() * 1000)}`;
  const bad: Array<[string, object]> = [
    ["zero cpu", { cpus: 0, memoryMb: 2048 }],
    ["negative memory", { cpus: 1, memoryMb: -1 }],
    ["below 0.25 cpu", { cpus: 0.1, memoryMb: 2048 }],
    ["below 256 MB", { cpus: 1, memoryMb: 128 }],
    ["absurd cpu", { cpus: 100000, memoryMb: 2048 }],
    ["absurd memory", { cpus: 1, memoryMb: 1e12 }],
    ["string cpu", { cpus: "1", memoryMb: 2048 }],
    ["extra field", { cpus: 1, memoryMb: 2048, swap: 0 }],
  ];
  for (const [label, resources] of bad) {
    const r = await request.post("/api/agents", { data: { name: name(), providerId: "fake", resources }, headers });
    expect(r.status(), label).toBe(400);
  }
  for (const [label, data] of [
    ["role in body", { name: name(), providerId: "fake", role: "hr" }],
    ["reserved name hr", { name: "hr", providerId: "fake" }],
    ["reserved name HR", { name: "HR", providerId: "fake" }],
  ] as Array<[string, object]>) {
    expect((await request.post("/api/agents", { data, headers })).status(), label).toBe(400);
  }
  const after = ((await (await request.get("/api/agents")).json()) as { agents: AgentView[] }).agents.length;
  expect(after, "refused requests create nothing").toBe(before);

  const ok = await request.post("/api/agents", { data: { name: name(), providerId: "fake" }, headers });
  expect(ok.status()).toBe(201);
  const a = (await ok.json()) as AgentView & { role: string; resources: { cpus: number; memoryMb: number } };
  expect(a.role).toBe("worker");
  expect(a.resources).toEqual({ cpus: 1, memoryMb: 2048 });
});
