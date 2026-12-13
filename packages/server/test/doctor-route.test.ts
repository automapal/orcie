// GET /api/doctor: the checks the running server can see, in the CLI's DoctorCheck shape (contract doctor.ts), owner only.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DOCTOR_CHECK_IDS, type DoctorBody } from "@orcie/contract";
import { startServer, type RunningServer } from "../src/adapters/http/server.js";
import type { AgentContainers } from "../src/domain/agent-containers.js";
import { doctorChecks, type DoctorFacts } from "../src/domain/doctor.js";
import { trackStarts } from "../src/domain/start-tracking.js";

const facts = (over: Partial<DoctorFacts> = {}): DoctorFacts => ({
  containers: true, signedIn: ["Claude"], signedOutAgents: [], startFailed: [], agentCount: 2, browserOff: [],
  diskFreeBytes: 50 * 1024 ** 3, logBytes: 1024, ...over,
});

describe("doctorChecks", () => {
  it("all well: providers, agents and disk ok, no log or browser row", () => {
    const c = doctorChecks(facts());
    expect(c.map((x) => [x.id, x.level])).toEqual([["providers", "ok"], ["agents", "ok"], ["disk", "ok"]]);
    expect(c.every((x) => x.action === undefined && x.agentIds === undefined)).toBe(true);
  });
  it("a signed-out provider fails with the providers button and names who can't answer", () => {
    const [p] = doctorChecks(facts({ signedOutAgents: [{ name: "Bella", provider: "Claude" }] }));
    expect(p).toMatchObject({ id: "providers", level: "fail", action: "providers" });
    expect(p!.detail).toBe("Claude is not signed in, so Bella can't answer");
    expect(doctorChecks(facts({ signedIn: [] }))[0]).toMatchObject({ id: "providers", level: "fail", action: "providers" });
  });
  it("a failed container start fails Agents with restart-agents and exactly those ids", () => {
    const a = doctorChecks(facts({ startFailed: [{ id: "a1", name: "Bella" }, { id: "a2", name: "Bo" }] })).find((x) => x.id === "agents");
    expect(a).toMatchObject({ level: "fail", action: "restart-agents", agentIds: ["a1", "a2"] });
  });
  it("browser kept off warns; disk and log thresholds", () => {
    const c = doctorChecks(facts({ browserOff: [{ name: "Bella", why: "wrong_profile" }], diskFreeBytes: 5 * 1024 ** 3, logBytes: 300 * 1024 ** 2 }));
    expect(c.find((x) => x.id === "browser-sandbox")?.level).toBe("warn");
    expect(c.find((x) => x.id === "disk")).toMatchObject({ level: "warn", detail: "5.0 GB free for the data folder" });
    expect(c.find((x) => x.id === "server-log")?.level).toBe("warn");
    expect(doctorChecks(facts({ diskFreeBytes: 1024 ** 3 })).find((x) => x.id === "disk")?.level).toBe("fail");
  });
  it("without containers (fake provider) only the disk and log rows", () => {
    expect(doctorChecks(facts({ containers: false })).map((x) => x.id)).toEqual(["disk"]);
  });
  it("ids are from the contract list, and no word carries a path or an address", () => {
    const all = doctorChecks(facts({ signedOutAgents: [{ name: "B", provider: "Claude" }], startFailed: [{ id: "a", name: "B" }], browserOff: [{ name: "B", why: "start_failed" }], diskFreeBytes: 1, logBytes: 900 * 1024 ** 2 }));
    for (const c of all) {
      expect(DOCTOR_CHECK_IDS).toContain(c.id);
      expect(`${c.detail} ${c.fix ?? ""}`).not.toMatch(/\/|\\|127\.0\.0\.1|localhost|:\d{2,5}\b/);
    }
  });
});

describe("trackStarts", () => {
  it("records a failed ensure or recreate, and a later success, halt or lay-off clears it", async () => {
    let fail = true;
    const inner = { ensure: async () => { if (fail) throw new Error("boom"); return { state: "running" }; }, recreate: async () => { if (fail) throw new Error("boom"); return { state: "running" }; },
      halt: async () => undefined, retire: async () => undefined, token: () => "t" } as unknown as AgentContainers;
    const t = trackStarts(inner);
    await expect(t.containers.ensure("a1")).rejects.toThrow("boom");
    await expect(t.containers.recreate("a2")).rejects.toThrow("boom");
    expect(t.failed()).toEqual(["a1", "a2"]);
    expect(t.containers.token("a1")).toBe("t"); // everything else passes through
    fail = false;
    await t.containers.ensure("a1");
    await t.containers.retire("a2");
    expect(t.failed()).toEqual([]);
  });
});

describe("GET /api/doctor", () => {
  let dir: string; let srv: RunningServer; let failFor: string | undefined;
  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), "orcie-doctor-"));
    failFor = undefined;
    const containers = new Proxy({}, { get: (_t, k) => k === "then" ? undefined : k === "ensure" || k === "recreate"
      ? async (id: string) => { if (id === failFor) throw new Error("boom"); return { state: "running" }; }
      : async () => ({ state: "running" }) }) as unknown as AgentContainers;
    srv = await startServer({ port: 0, dataDir: dir, testLogin: true, containers });
  });
  afterEach(async () => { await srv.stop(); rmSync(dir, { recursive: true, force: true }); });

  const bearer = () => ({ authorization: `Bearer ${readFileSync(join(dir, "service-token"), "utf8").trim()}` });
  async function login(body: unknown) {
    const r = await fetch(`${srv.url}/api/test/login`, { method: "POST", headers: { "content-type": "application/json", ...bearer() }, body: JSON.stringify(body) });
    const cookie = (r.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
    const me = await (await fetch(`${srv.url}/api/session`, { headers: { cookie } })).json() as { csrfToken: string };
    return { cookie, csrf: me.csrfToken };
  }
  const advance = async (ms: number) => { expect((await fetch(`${srv.url}/api/test/clock`, { method: "POST", headers: { "content-type": "application/json", ...bearer() }, body: JSON.stringify({ advanceMs: ms }) })).status).toBe(200); };
  const doctor = async (cookie: string) => fetch(`${srv.url}/api/doctor`, { headers: { cookie } });

  it("answers the owner in the contract shape, with no path or port of this install", async () => {
    const s = await login({ as: "owner" });
    const r = await doctor(s.cookie);
    expect(r.status).toBe(200);
    const body = await r.json() as DoctorBody;
    expect(body.checks.length).toBeGreaterThan(0);
    for (const c of body.checks) {
      expect(DOCTOR_CHECK_IDS).toContain(c.id);
      expect(["ok", "warn", "fail"]).toContain(c.level);
      expect(`${c.detail} ${c.fix ?? ""}`).not.toContain(dir);
      expect(`${c.detail} ${c.fix ?? ""}`).not.toContain(new URL(srv.url).port);
    }
    expect(body.checks.find((c) => c.id === "disk")?.detail).toMatch(/GB free for the data folder$/);
  });

  it("an agent whose container didn't start gets the restart button with its id; a restart that works clears it", async () => {
    const s = await login({ as: "owner" });
    const h = await fetch(`${srv.url}/api/agents`, { method: "POST", headers: { "content-type": "application/json", cookie: s.cookie, "x-csrf-token": s.csrf }, body: JSON.stringify({ name: "Pia", providerId: "fake", profile: { role: "Writer" } }) });
    const id = (await h.json() as { id: string }).id;
    failFor = id;
    expect((await fetch(`${srv.url}/api/agents/${id}/restart`, { method: "POST", headers: { "content-type": "application/json", cookie: s.cookie, "x-csrf-token": s.csrf }, body: "{}" })).status).toBe(503);
    let agents = (await (await doctor(s.cookie)).json() as DoctorBody).checks.find((c) => c.id === "agents");
    expect(agents).toMatchObject({ level: "fail", action: "restart-agents", agentIds: [id] });
    failFor = undefined;
    expect((await fetch(`${srv.url}/api/agents/${id}/restart`, { method: "POST", headers: { "content-type": "application/json", cookie: s.cookie, "x-csrf-token": s.csrf }, body: "{}" })).status).toBe(200);
    expect((await (await doctor(s.cookie)).json() as DoctorBody).checks.find((c) => c.id === "agents")?.level).toBe("fail"); // the 10 s cache
    await advance(10_001);
    agents = (await (await doctor(s.cookie)).json() as DoctorBody).checks.find((c) => c.id === "agents");
    expect(agents?.level).toBe("ok");
  });

  it("a member, or no session, never gets the checks", async () => {
    expect((await fetch(`${srv.url}/api/doctor`)).status).toBe(401);
    const m = await login({ as: "person", email: "mia@example.com" });
    const r = await doctor(m.cookie);
    expect(r.status).not.toBe(200);
    expect([403, 404]).toContain(r.status);
  });
});
