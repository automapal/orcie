// Item 4, Doctor in the UI: GET /api/doctor, owner only, in the CLI's DoctorCheck shape plus id, action and agentIds.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { startServer, type RunningServer } from "../src/adapters/http/server.js";
import { FakeProvider } from "../src/adapters/fake-provider.js";
import { FakeRuntime } from "../src/adapters/fake-runtime.js";
import { openFileCredentials } from "../src/adapters/file-credentials.js";
import { createAgentContainers } from "../src/domain/agent-containers.js";
import { createProviderRegistry } from "../src/domain/provider-registry.js";
import type { ContainerSpec } from "../src/ports.js";
import { ownerSession } from "./browser-auth.js";

let dir = ""; let srv: RunningServer | undefined;
afterEach(async () => { await srv?.stop(); srv = undefined; if (dir) rmSync(dir, { recursive: true, force: true }); });
class FailingRuntime extends FakeRuntime {
  failing = false;
  override async ensure(spec: ContainerSpec) { if (this.failing) throw new Error("no such image"); return super.ensure(spec); }
}
type Check = { id: string; name: string; level: string; detail: string; fix?: string; action?: string; agentIds?: string[] };
async function boot(o: { failing?: boolean } = {}) {
  dir = mkdtempSync(join(tmpdir(), "orcie-doctor-"));
  const runtime = new FailingRuntime(); runtime.failing = o.failing === true;
  const credentials = openFileCredentials(dir, "default"); credentials.put("provider", "fake", "sk-ant-oat01-not-a-real-token-123456");
  const containers = createAgentContainers({ runtime, credentials, image: "orcie-agent:1", images: { fake: "orcie-agent:1" }, dataDir: dir });
  const providers = createProviderRegistry(); const fake = new FakeProvider("fake"); providers.register(fake);
  srv = await startServer({ port: 0, dataDir: dir, testLogin: true, providers, containers, hrProviderId: "fake" });
  await srv.idle(); // the HR agent's container is started at boot
  const s = await ownerSession(srv.url, dir, false);
  const call = (method: string, path: string, body?: unknown) => fetch(`${srv!.url}${path}`, { method, headers: { "content-type": "application/json", cookie: s.cookie, "x-csrf-token": s.csrf }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const checks = async () => { const r = await call("GET", "/api/doctor"); expect(r.status).toBe(200); return ((await r.json()) as { checks: Check[] }).checks; };
  const byId = async (id: string) => (await checks()).find((c) => c.id === id);
  return { runtime, fake, call, checks, byId };
}

describe("GET /api/doctor", () => {
  it("all well: providers, agents and disk are ok, each with an id, a name and a detail", async () => {
    const w = await boot();
    const c = await w.checks();
    expect(c.map((x) => x.id)).toEqual(expect.arrayContaining(["providers", "agents-starting", "disk"]));
    for (const x of c) expect(x).toMatchObject({ id: expect.any(String), name: expect.any(String), level: expect.stringMatching(/^(ok|warn|fail)$/), detail: expect.any(String) });
    expect(await w.byId("providers")).toMatchObject({ level: "ok", detail: "signed in: fake" });
    expect(await w.byId("agents-starting")).toMatchObject({ level: "ok" });
    expect(JSON.stringify(c)).not.toContain(dir); // no paths
  });

  it("no provider signed in: a failure with the Open AI providers action", async () => {
    const w = await boot();
    w.fake.login = "missing";
    expect(await w.byId("providers")).toMatchObject({ level: "fail", action: "providers", fix: expect.stringContaining("Settings") });
  });

  it("an agent whose container didn't start: a failure naming it, with restart-agents and its id; a good Restart clears it", async () => {
    const w = await boot({ failing: true });
    const hr = ((await (await w.call("GET", "/api/agents")).json()) as { agents: Array<{ id: string; name: string; role: string }> }).agents.find((a) => a.role === "hr")!;
    expect(await w.byId("agents-starting")).toMatchObject({ level: "fail", action: "restart-agents", agentIds: [hr.id], detail: expect.stringContaining(hr.name) });
    w.runtime.failing = false;
    expect((await w.call("POST", `/api/agents/${hr.id}/restart`, {})).status).toBe(200);
    expect(await w.byId("agents-starting")).toMatchObject({ level: "ok" });
  });

  it("is the owner's only: a member gets 404", async () => {
    const w = await boot();
    const token = readFileSync(join(dir, "service-token"), "utf8").trim();
    const l = await fetch(`${srv!.url}/api/test/login`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body: JSON.stringify({ as: "person", email: "mia@example.com" }) });
    const cookie = (l.headers.getSetCookie().find((c) => c.startsWith("sid=")) ?? "").split(";")[0]!;
    const me = (await (await fetch(`${srv!.url}/api/session`, { headers: { cookie } })).json()) as { personId: string };
    expect((await w.call("PATCH", `/api/people/${me.personId}`, { state: "approved" })).status).toBe(200);
    expect((await fetch(`${srv!.url}/api/doctor`, { headers: { cookie } })).status).toBe(404);
  });
});
