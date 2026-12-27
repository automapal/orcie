// The service-token fleet routes behind `orcie restart`, `orcie doctor` and `orcie recreate` (docs/GAPS.md, Setup rows).
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import type { AgentContainers } from "../../src/domain/agent-containers.js";

let dir: string; let srv: RunningServer; let recreated: string[]; let failFor: string | undefined;
beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "orcie-fleet-routes-"));
  recreated = []; failFor = undefined;
  // Every container call is a no-op except recreate, which is recorded (and fails for one id when asked).
  const containers = new Proxy({}, { get: (_t, k) => k === "then" ? undefined : k === "recreate"
    ? async (id: string) => { if (id === failFor) throw new Error("boom"); recreated.push(id); return { state: "running" }; }
    : async () => ({ state: "running" }) }) as unknown as AgentContainers;
  srv = await startServer({ port: 0, dataDir: dir, testLogin: true, containers });
});
afterEach(async () => { await srv.stop(); rmSync(dir, { recursive: true, force: true }); });

/** #176: swaps in containers that report the given engine state per agent and Created strays. */
async function reachServer(inspect: (id: string) => unknown, strays: Array<{ name: string; image: string }> = [], orphans: Array<{ name: string; image: string; volume: string }> = []) {
  await srv.stop();
  const containers = new Proxy({}, { get: (_t, k) => k === "then" ? undefined : k === "inspect" ? async (id: string) => inspect(id)
    : k === "token" ? () => "agent-tok" : k === "strayCreated" ? async (known: (n: string) => boolean) => strays.filter((c) => !known(c.name))
    : k === "hostBlockOrphans" ? async () => orphans
    : async () => ({ state: "running" }) }) as unknown as AgentContainers;
  srv = await startServer({ port: 0, dataDir: dir, testLogin: true, containers });
}
const reachRows = async () => ((await (await fetch(`${srv.url}/api/fleet?reach=1`, { headers: bearer() })).json()) as { reach?: Array<{ id: string; level: string; detail: string }> }).reach ?? [];
const token = () => readFileSync(join(dir, "service-token"), "utf8").trim();
const bearer = () => ({ authorization: `Bearer ${token()}` });
async function owner() {
  const r = await fetch(`${srv.url}/api/test/login`, { method: "POST", headers: { "content-type": "application/json", ...bearer() }, body: JSON.stringify({ as: "owner" }) });
  const cookie = (r.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
  const me = await (await fetch(`${srv.url}/api/session`, { headers: { cookie } })).json() as { csrfToken: string };
  return { cookie, csrf: me.csrfToken };
}
async function hire(name: string) {
  const s = await owner();
  const r = await fetch(`${srv.url}/api/agents`, { method: "POST", headers: { "content-type": "application/json", cookie: s.cookie, "x-csrf-token": s.csrf }, body: JSON.stringify({ name, providerId: "fake", profile: { role: "Writer" } }) });
  expect(r.status).toBe(201);
  return (await r.json() as { id: string }).id;
}
const recreate = (body: unknown, headers: Record<string, string> = bearer()) =>
  fetch(`${srv.url}/api/fleet/recreate`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });

describe("fleet routes (service token)", () => {
  it("#181 GET /api/fleet sends no home-network HTTPS row while the home network is off", async () => {
    const body = await (await fetch(`${srv.url}/api/fleet`, { headers: bearer() })).json() as Record<string, unknown>;
    expect(body).not.toHaveProperty("lanHttps");
  });
  it("GET /api/fleet lists each agent's live status, and only with the service token", async () => {
    const id = await hire("Pia");
    expect((await fetch(`${srv.url}/api/fleet`)).status).toBe(401);
    expect((await fetch(`${srv.url}/api/fleet`, { headers: { authorization: "Bearer nope" } })).status).toBe(401);
    expect((await fetch(`${srv.url}/api/fleet`, { headers: { ...bearer(), "x-forwarded-for": "9.9.9.9" } })).status).toBe(401);
    const s = await owner(); // a session alone is not enough
    expect((await fetch(`${srv.url}/api/fleet`, { headers: { cookie: s.cookie } })).status).toBe(401);
    const r = await fetch(`${srv.url}/api/fleet`, { headers: bearer() });
    expect(r.status).toBe(200);
    expect((await r.json() as { agents: unknown[] }).agents).toContainEqual({ id, name: "Pia", status: expect.any(String) });
  });
  it("POST /api/fleet/recreate: one agent by name (any case), or all; audited", async () => {
    const pia = await hire("Pia"); const bo = await hire("Bo");
    let r = await recreate({ agent: "pia" });
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ recreated: ["Pia"], failed: [] });
    expect(recreated).toEqual([pia]);
    r = await recreate({ all: true });
    expect(r.status).toBe(200);
    const all = recreated.slice(1);
    expect(all).toEqual(expect.arrayContaining([pia, bo])); // and the starting agents that have a container
    expect(new Set(all).size).toBe(all.length);
    const s = await owner();
    const { entries: events } = await (await fetch(`${srv.url}/api/audit?kind=agent.restarted`, { headers: { cookie: s.cookie } })).json() as { entries: Array<{ kind: string; detail: string }> };
    expect(events.filter((e) => e.kind === "agent.restarted" && e.detail === "orcie recreate")).toHaveLength(1 + all.length);
  });
  it("refuses without the token, a bad body, and an unknown name; a failed container answers 503 and names it", async () => {
    const pia = await hire("Pia");
    expect((await recreate({ all: true }, {})).status).toBe(401);
    expect((await recreate({ all: true }, { ...bearer(), "x-forwarded-for": "9.9.9.9" })).status).toBe(401);
    expect((await recreate({})).status).toBe(400);
    expect((await recreate({ agent: "Pia", all: true })).status).toBe(400);
    expect((await recreate({ all: "yes" })).status).toBe(400);
    expect((await recreate({ agent: "Nobody" })).status).toBe(404);
    expect(recreated).toEqual([]);
    failFor = pia;
    const r = await recreate({ agent: "Pia" });
    expect(r.status).toBe(503);
    expect(await r.json()).toEqual({ recreated: [], failed: ["Pia"] });
  });

  it("#176 a container the engine calls Up that the server can't connect to is a plain-words failure", async () => {
    const id = await hire("Pia");
    // a port nothing listens on: bind then free it
    const net = await import("node:net");
    const port = await new Promise<number>((ok) => { const l = net.createServer().listen(0, "127.0.0.1", () => { const p = (l.address() as { port: number }).port; l.close(() => ok(p)); }); });
    await reachServer(() => ({ state: "running", hostPort: port }));
    const rows = await reachRows();
    const row = rows.find((r) => r.id === "agents-reach");
    expect(row?.level).toBe("fail");
    expect(row?.detail).toContain(`couldn't connect to it on 127.0.0.1:${port}`);
    expect(id).toBeTruthy();
  });
  it("#176 an agent that answers /health with its token is ok; a non-200 fails with the status; stopped agents are skipped", async () => {
    const http = await import("node:http");
    const seen: string[] = [];
    const agent = http.createServer((req, res) => { seen.push(`${req.url} ${req.headers.authorization}`); res.statusCode = req.url === "/health" ? 200 : 404; res.end("{}"); });
    await new Promise<void>((ok) => agent.listen(0, "127.0.0.1", ok));
    const port = (agent.address() as { port: number }).port;
    try {
      await hire("Pia");
      await reachServer(() => ({ state: "running", hostPort: port }));
      expect((await reachRows()).find((r) => r.id === "agents-reach")).toMatchObject({ level: "ok", detail: expect.stringMatching(/running agents? answered the server/) });
      expect(seen.length).toBeGreaterThan(0);
      expect(new Set(seen)).toEqual(new Set(["/health Bearer agent-tok"]));
      await reachServer(() => ({ state: "stopped" }));
      expect((await reachRows()).find((r) => r.id === "agents-reach")?.detail).toBe("no agent container running to reach");
      agent.removeAllListeners("request");
      agent.on("request", (_q, res) => { res.statusCode = 401; res.end(); });
      await reachServer(() => ({ state: "running", hostPort: port }));
      expect((await reachRows()).find((r) => r.id === "agents-reach")?.detail).toContain("HTTP 401");
    } finally { agent.close(); }
  });
  it("#176 a running container with no published port fails; Created strays are listed unless they belong to an agent", async () => {
    const id = await hire("Pia");
    await reachServer(() => ({ state: "running" }), [{ name: "wizardly_curie", image: "x" }, { name: `automapal-orcie-default-${id}`, image: "x" }]);
    const rows = await reachRows();
    expect(rows.find((r) => r.id === "agents-reach")).toMatchObject({ level: "fail" });
    expect(rows.find((r) => r.id === "containers-stray")?.detail).toContain("wizardly_curie");
    expect(rows.find((r) => r.id === "containers-stray")?.detail).not.toContain(id);
  });
  it("#1469 stopped containers holding an agent's host-block volume get their own row (not also a stray row) with the docker rm fix", async () => {
    await hire("Pia");
    const vol = "automapal-orcie-default-lead-hostblock";
    await reachServer(() => ({ state: "running" }), [{ name: "nifty_ganguly", image: "orcie-agent:0.1.221" }], [{ name: "nifty_ganguly", image: "orcie-agent:0.1.221", volume: vol }, { name: "eager_hopper", image: "orcie-agent:0.1.221", volume: vol }]);
    const rows = await reachRows() as Array<{ id: string; level: string; detail: string; fix?: string }>;
    const o = rows.find((r) => r.id === "containers-hostblock-orphan");
    expect(o).toMatchObject({ level: "warn" });
    expect(o!.detail).toContain(vol);
    expect(o!.detail).toContain("nifty_ganguly, eager_hopper");
    expect(o!.fix).toContain("docker rm nifty_ganguly eager_hopper");
    expect(rows.find((r) => r.id === "containers-stray")).toBeUndefined();
  });
  it("#176 GET /api/fleet without ?reach=1 probes nothing", async () => {
    await hire("Pia");
    let inspected = 0;
    await reachServer(() => { inspected++; return { state: "running" }; });
    await fetch(`${srv.url}/api/fleet`, { headers: bearer() });
    expect(inspected).toBe(0);
  });
});
