// GET /api/doctor: the checks the running server can see, in the CLI's DoctorCheck shape (contract doctor.ts), owner only.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DOCTOR_CHECK_IDS, DOCTOR_CODES, type DoctorBody } from "@orcie/contract";
import { startServer, type RunningServer } from "../src/adapters/http/server.js";
import type { AgentContainers } from "../src/domain/agent-containers.js";
import { doctorChecks, type DoctorFacts } from "../src/domain/doctor.js";
import { trackStarts } from "../src/domain/start-tracking.js";

const facts = (over: Partial<DoctorFacts> = {}): DoctorFacts => ({
  containers: true, signedIn: ["Claude"], signedOutAgents: [], startFailed: [], agentCount: 2, browserOff: [],
  diskFreeBytes: 50 * 1024 ** 3, logBytes: 1024, ...over,
});

describe("doctorChecks codes (D140d: the web says each sentence in the person's language)", () => {
  const code = (o: Partial<DoctorFacts>, id: string) => doctorChecks(facts(o)).find((x) => x.id === id);
  it("every row carries a code from the contract list, with the words it is built from", () => {
    const rows = [
      ...doctorChecks(facts({ signedIn: [] })), ...doctorChecks(facts({ signedOutAgents: [{ name: "Bella", provider: "Claude" }] })),
      ...doctorChecks(facts({ startFailed: [{ id: "a1", name: "Bella" }], browserOff: [{ name: "Bella", why: "start_failed" }], logBytes: 300 * 1024 ** 2, diskFreeBytes: 3 * 1024 ** 3,
        hostBlock: { waiting: ["Cy"], failed: [], reachable: [] } })),
      ...doctorChecks(facts({ hostBlock: { waiting: [], failed: [], reachable: [] } })), ...doctorChecks(facts()),
    ];
    expect(rows.length).toBeGreaterThan(10);
    for (const r of rows) expect(DOCTOR_CODES).toContain(r.code);
  });
  it("#181 home-network HTTPS: no row when the home network is off; one code and level per situation; no address or port in the text", () => {
    expect(code({}, "lan-https")).toBeUndefined();
    const at = (t: NonNullable<DoctorFacts["lanTls"]>) => { const c = code({ lanTls: t }, "lan-https")!; return [c.code, c.level]; };
    expect(at({ linked: true, https: true, state: "active", notAfter: new Date(Date.now() + 40 * 86_400_000).toISOString() })).toEqual(["lan-https.ok", "ok"]);
    expect(code({ lanTls: { linked: true, https: true, state: "active", notAfter: new Date(Date.now() + 40 * 86_400_000 + 3_600_000).toISOString() } }, "lan-https")!.params).toEqual({ days: 40 });
    expect(at({ linked: false, https: false, state: "none" })).toEqual(["lan-https.not_linked", "warn"]);
    expect(at({ linked: true, https: false, state: "queued", readyBy: 1_800_000_000 })).toEqual(["lan-https.queued", "warn"]);
    expect(at({ linked: true, https: false, state: "error", error: "http_404" })).toEqual(["lan-https.problem", "warn"]);
    expect(at({ linked: true, https: false, state: "ordering" })).toEqual(["lan-https.waiting", "warn"]);
    for (const t of [{ linked: true, https: false, state: "error", error: "http_404" }, { linked: false, https: false, state: "none" }]) {
      const c = code({ lanTls: t }, "lan-https")!; expect(`${c.detail} ${c.fix}`).not.toMatch(/\d+\.\d+\.\d+|:\d{4}|lan\.orcie/);
    }
  });
  it("each situation has its own code, and the level agrees with it (a failing row never carries an ok code)", () => {
    const at = (o: Partial<DoctorFacts>, id: string) => { const c = code(o, id)!; return [c.code, c.level]; };
    expect(at({ signedIn: [] }, "providers")).toEqual(["providers.none_signed_in", "fail"]);
    expect(at({ signedOutAgents: [{ name: "Bella", provider: "Claude" }] }, "providers")).toEqual(["providers.agents_signed_out", "fail"]);
    expect(at({}, "providers")).toEqual(["providers.ok", "ok"]);
    expect(at({ startFailed: [{ id: "a1", name: "Bella" }] }, "agents")).toEqual(["agents.start_failed", "fail"]);
    expect(at({}, "agents")).toEqual(["agents.ok", "ok"]);
    expect(at({ hostBlock: { waiting: [], failed: [], reachable: [] } }, "agents-localhost")).toEqual(["agents-localhost.ok", "ok"]);
    expect(at({ hostBlock: { waiting: [], failed: ["Cy"], reachable: [] } }, "agents-localhost")).toEqual(["agents-localhost.problem", "fail"]);
    expect(at({ hostBlock: { waiting: ["Cy"], failed: [], reachable: [] } }, "agents-localhost")).toEqual(["agents-localhost.problem", "warn"]);
    expect(at({ browserOff: [{ name: "A", why: "wrong_profile" }] }, "browser-sandbox")).toEqual(["browser-sandbox.off", "warn"]);
    expect(at({ diskFreeBytes: 50 * 1024 ** 3 }, "disk")).toEqual(["disk.free", "ok"]);
    expect(at({ diskFreeBytes: 1 * 1024 ** 3 }, "disk")).toEqual(["disk.free", "fail"]);
    expect(at({ logBytes: 300 * 1024 ** 2 }, "server-log")).toEqual(["server-log.big", "warn"]);
  });
  it("params are the names and sizes, not sentences", () => {
    expect(code({ signedOutAgents: [{ name: "Bella", provider: "Claude" }] }, "providers")).toMatchObject({ code: "providers.agents_signed_out", params: { providers: ["Claude"], agents: ["Bella"] } });
    expect(code({ startFailed: [{ id: "a1", name: "Bella" }] }, "agents")).toMatchObject({ code: "agents.start_failed", params: { agents: ["Bella"] } });
    expect(code({ agentCount: 3 }, "agents")).toMatchObject({ code: "agents.ok", params: { count: 3 } });
    expect(code({ diskFreeBytes: 3.04 * 1024 ** 3 }, "disk")).toMatchObject({ code: "disk.free", params: { gb: 3 } });
    expect(code({ logBytes: 300 * 1024 ** 2 }, "server-log")).toMatchObject({ code: "server-log.big", params: { mb: 300 } });
    expect(code({ browserOff: [{ name: "A", why: "wrong_profile" }, { name: "B", why: "start_failed" }] }, "browser-sandbox")).toMatchObject({ params: { noBrowser: ["A"], notStarted: ["B"] } });
  });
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
  it("D121 head 4: the host block row only where it is on: ok, waiting (warn), failed or reachable (fail)", () => {
    expect(doctorChecks(facts()).some((c) => c.id === "agents-localhost")).toBe(false);
    const row = (h: DoctorFacts["hostBlock"]) => doctorChecks(facts({ hostBlock: h })).find((c) => c.id === "agents-localhost");
    expect(row({ waiting: [], failed: [], reachable: [] })).toMatchObject({ level: "ok", detail: "every agent is blocked from this computer before it starts" });
    expect(row({ waiting: ["Bella"], failed: [], reachable: [] })).toMatchObject({ level: "warn", detail: "waiting for host block: Bella" });
    expect(row({ waiting: [], failed: ["Bo"], reachable: [] })).toMatchObject({ level: "fail", detail: "the host block couldn't be set for Bo, so it doesn't start" });
    expect(row({ waiting: ["C"], failed: [], reachable: ["Bo", "Bella"] })).toMatchObject({ level: "fail", detail: "Bo, Bella could still reach this computer after the host block, so they don't start; waiting for host block: C" });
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
  it("D121 head 4: a start in flight is waiting for the host block; host_block_failed and host_reachable say which; success clears", async () => {
    let release: () => void = () => undefined; let err: unknown;
    const inner = { ensure: () => new Promise((ok, no) => { release = () => (err ? no(err) : ok({ state: "running" })); }),
      recreate: async () => ({ state: "running" }), halt: async () => undefined, retire: async () => undefined } as unknown as AgentContainers;
    const t = trackStarts(inner);
    expect(t.hostBlock("a1")).toBeUndefined();
    let p = t.containers.ensure("a1");
    expect(t.hostBlock("a1")).toBe("waiting");
    release(); await p;
    expect(t.hostBlock("a1")).toBeUndefined();
    for (const [code, state] of [["host_reachable", "reachable"], ["host_block_failed", "failed"], ["image_mismatch", undefined]] as const) {
      err = Object.assign(new Error(code), { code });
      p = t.containers.ensure("a1"); release();
      await expect(p).rejects.toThrow(code);
      expect([code, t.hostBlock("a1")]).toEqual([code, state]);
    }
    err = Object.assign(new Error("x"), { code: "host_reachable" }); p = t.containers.ensure("a1"); release(); await expect(p).rejects.toThrow();
    await t.containers.halt("a1");
    expect(t.hostBlock("a1")).toBeUndefined();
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

  it("an agent whose container didn't start gets the restart button with its id; a restart that works clears it on the very next run", async () => {
    const s = await login({ as: "owner" });
    const h = await fetch(`${srv.url}/api/agents`, { method: "POST", headers: { "content-type": "application/json", cookie: s.cookie, "x-csrf-token": s.csrf }, body: JSON.stringify({ name: "Pia", providerId: "fake", profile: { role: "Writer" } }) });
    const id = (await h.json() as { id: string }).id;
    failFor = id;
    expect((await fetch(`${srv.url}/api/agents/${id}/restart`, { method: "POST", headers: { "content-type": "application/json", cookie: s.cookie, "x-csrf-token": s.csrf }, body: "{}" })).status).toBe(503);
    let agents = (await (await doctor(s.cookie)).json() as DoctorBody).checks.find((c) => c.id === "agents");
    expect(agents).toMatchObject({ level: "fail", action: "restart-agents", agentIds: [id] });
    failFor = undefined;
    expect((await fetch(`${srv.url}/api/agents/${id}/restart`, { method: "POST", headers: { "content-type": "application/json", cookie: s.cookie, "x-csrf-token": s.csrf }, body: "{}" })).status).toBe(200);
    // QA on 88524de9: "Run again" right after the fix shows it; only the disk and log reads are cached.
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

describe("D121 head 4: the host block in GET /api/doctor and /api/fleet", () => {
  it("an agent the host block found able to reach this computer: doctor fails it, /api/fleet says so; without the option, neither", async () => {
    for (const on of [true, false]) {
      const dir = mkdtempSync(join(tmpdir(), "orcie-doctor-hb-"));
      const containers = new Proxy({}, { get: (_t, k) => k === "then" ? undefined : k === "ensure" || k === "recreate"
        ? async () => { throw Object.assign(new Error("host_reachable"), { code: "host_reachable" }); }
        : async () => ({ state: "running" }) }) as unknown as AgentContainers;
      const srv = await startServer({ port: 0, dataDir: dir, testLogin: true, containers, ...(on ? { hostBlock: true } : {}) });
      try {
        const bearer = { authorization: `Bearer ${readFileSync(join(dir, "service-token"), "utf8").trim()}` };
        const r = await fetch(`${srv.url}/api/test/login`, { method: "POST", headers: { "content-type": "application/json", ...bearer }, body: JSON.stringify({ as: "owner" }) });
        const cookie = (r.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
        const { csrfToken } = await (await fetch(`${srv.url}/api/session`, { headers: { cookie } })).json() as { csrfToken: string };
        const h = await fetch(`${srv.url}/api/agents`, { method: "POST", headers: { "content-type": "application/json", cookie, "x-csrf-token": csrfToken }, body: JSON.stringify({ name: "Pia", providerId: "fake", profile: { role: "Writer" } }) });
        const id = (await h.json() as { id: string }).id;
        await fetch(`${srv.url}/api/agents/${id}/restart`, { method: "POST", headers: { "content-type": "application/json", cookie, "x-csrf-token": csrfToken }, body: "{}" });
        const row = (await (await fetch(`${srv.url}/api/doctor`, { headers: { cookie } })).json() as DoctorBody).checks.find((c) => c.id === "agents-localhost");
        const fb = await (await fetch(`${srv.url}/api/fleet`, { headers: bearer })).json() as { hostBlock?: boolean; agents: Array<{ id: string; hostBlock?: string }> };
        expect(fb.hostBlock).toBe(on); // QA on e4ed0592: the server's own word, for doctor
        const fleet = fb.agents.find((a) => a.id === id);
        if (on) {
          expect(row).toMatchObject({ level: "fail", detail: "Pia could still reach this computer after the host block, so it doesn't start" });
          expect(fleet?.hostBlock).toBe("reachable");
        } else {
          expect(row).toBeUndefined();
          expect(fleet && "hostBlock" in fleet).toBe(false);
        }
      } finally { await srv.stop(); rmSync(dir, { recursive: true, force: true }); }
    }
  });
});
