import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { startServer } from "../src/adapters/http/server.js";
import { createClaudeProvider } from "../src/adapters/claude-provider.js";
import { openFileCredentials } from "../src/adapters/file-credentials.js";
import { FakeRuntime } from "../src/adapters/fake-runtime.js";
import { createAgentContainers } from "../src/domain/agent-containers.js";
import { createProviderRegistry } from "../src/domain/provider-registry.js";
import { checkResources, DEFAULT_RESOURCES } from "../src/domain/resources.js";
const HOST = { cpus: 8, memoryMb: 16384 };
describe("resource bounds (pure)", () => {
    it("defaults to 1 CPU and 2 GB", () => {
        expect(DEFAULT_RESOURCES).toEqual({ cpus: 1, memoryMb: 2048 });
    });
    it("accepts values inside the host's limits", () => {
        expect(checkResources({ cpus: 2, memoryMb: 4096 }, HOST)).toEqual({ ok: true, value: { cpus: 2, memoryMb: 4096 } });
        expect(checkResources({ cpus: 0.25, memoryMb: 256 }, HOST).ok).toBe(true);
        expect(checkResources({ cpus: 8, memoryMb: 12288 }, HOST).ok).toBe(true); // 75% of host memory
    });
    it("refuses zero, negative, fractional-memory, non-finite, non-number and too small values", () => {
        for (const bad of [
            { cpus: 0, memoryMb: 2048 }, { cpus: -1, memoryMb: 2048 }, { cpus: 1, memoryMb: 0 }, { cpus: 1, memoryMb: -5 },
            { cpus: NaN, memoryMb: 2048 }, { cpus: Infinity, memoryMb: 2048 }, { cpus: 1, memoryMb: 1.5 }, { cpus: "1", memoryMb: 2048 },
            { cpus: 0.1, memoryMb: 2048 }, { cpus: 1, memoryMb: 128 }, { cpus: 1 }, { memoryMb: 2048 }, null, 5, [],
        ]) {
            expect(checkResources(bad, HOST).ok, JSON.stringify(bad)).toBe(false);
        }
    });
    it("refuses more than the host can give, so one hire cannot starve the machine", () => {
        expect(checkResources({ cpus: 9, memoryMb: 2048 }, HOST).ok).toBe(false);
        expect(checkResources({ cpus: 1, memoryMb: 12289 }, HOST).ok).toBe(false);
    });
    it("refuses extra fields", () => {
        expect(checkResources({ cpus: 1, memoryMb: 2048, swap: 1 }, HOST).ok).toBe(false);
    });
});
describe("per-agent resources through the server", () => {
    let dir;
    let srv;
    let runtime;
    const OAUTH = "sk-ant-oat01-abcdefghijklmnopqrstuvwxyz";
    const j = (r) => r.json();
    beforeEach(async () => {
        dir = mkdtempSync(join(tmpdir(), "orcie-res-"));
        const credentials = openFileCredentials(dir, "default");
        credentials.put("provider", "claude", OAUTH);
        runtime = new FakeRuntime();
        const containers = createAgentContainers({ runtime, credentials, image: "orcie-agent:1", dataDir: dir });
        const providers = createProviderRegistry();
        providers.register(createClaudeProvider({ runtime, credentials, agentToken: containers.token, fetch: (async () => new Response("")) }));
        srv = await startServer({ port: 0, dataDir: dir, testLogin: true, providers, containers, hostResources: HOST });
    });
    afterEach(async () => { await srv.stop(); rmSync(dir, { recursive: true, force: true }); });
    async function login() {
        const r = await fetch(`${srv.url}/api/test/login`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${readFileSync(join(dir, "service-token"), "utf8").trim()}` }, body: JSON.stringify({ as: "owner" }) });
        const cookie = (r.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
        const me = await j(await fetch(`${srv.url}/api/session`, { headers: { cookie } }));
        return { cookie, csrf: me.csrfToken };
    }
    const post = (path, body, s) => fetch(`${srv.url}${path}`, { method: "POST", headers: { "content-type": "application/json", cookie: s.cookie, "x-csrf-token": s.csrf }, body: JSON.stringify(body) });
    const agents = async (s) => (await j(await fetch(`${srv.url}/api/agents`, { headers: { cookie: s.cookie } }))).agents;
    it("gives a new agent 1 CPU and 2 GB by default, shows it, and starts its container with those limits", async () => {
        const s = await login();
        const a = await j(await post("/api/agents", { name: "Dee", providerId: "claude" }, s));
        expect(a).toMatchObject({ role: "worker", resources: { cpus: 1, memoryMb: 2048 } });
        await srv.idle();
        expect(runtime.specs.get("dee")).toMatchObject({ cpus: 1, memoryMb: 2048 });
        expect((await agents(s)).find((x) => x.id === "dee")).toMatchObject({ role: "worker", resources: { cpus: 1, memoryMb: 2048 } });
    });
    it("takes per-agent resources and applies them to the container", async () => {
        const s = await login();
        const a = await j(await post("/api/agents", { name: "Big", providerId: "claude", resources: { cpus: 2, memoryMb: 4096 } }, s));
        expect(a.resources).toEqual({ cpus: 2, memoryMb: 4096 });
        await srv.idle();
        expect(runtime.specs.get("big")).toMatchObject({ cpus: 2, memoryMb: 4096 });
    });
    const put = (id, body, s) => fetch(`${srv.url}/api/agents/${id}/resources`, { method: "PUT", headers: { "content-type": "application/json", cookie: s.cookie, "x-csrf-token": s.csrf }, body: JSON.stringify(body) });
    const auditRows = async (s) => (await j(await fetch(`${srv.url}/api/audit?kind=agent.resources`, { headers: { cookie: s.cookie } }))).entries;
    it("R: a live change goes to the running container, and a recreated container keeps it", async () => {
        const s = await login();
        await post("/api/agents", { name: "Live", providerId: "claude" }, s);
        await srv.idle();
        const r = await put("live", { cpus: 2, memoryMb: 4096 }, s);
        expect(r.status).toBe(200);
        expect(runtime.specs.get("live")).toMatchObject({ cpus: 2, memoryMb: 4096 });
        await runtime.remove("live");
        await post("/api/conversations/dm-live/messages", { text: "hi", clientMessageId: "l1" }, s);
        await srv.idle();
        expect(runtime.specs.get("live")).toMatchObject({ cpus: 2, memoryMb: 4096 });
    });
    it("R: when docker update refuses, 503 limits_failed, nothing stored and nothing audited (QA case 10)", async () => {
        const s = await login();
        await post("/api/agents", { name: "Tight", providerId: "claude" }, s);
        await srv.idle();
        runtime.setLimits = async () => { throw new Error("container runtime failed: update (Minimum memory limit can not be less than memory usage)"); };
        const r = await put("tight", { memoryMb: 1024 }, s);
        expect([r.status, (await j(r)).code]).toEqual([503, "limits_failed"]);
        expect((await agents(s)).find((x) => x.id === "tight").resources).toEqual({ cpus: 1, memoryMb: 2048 });
        expect(await auditRows(s)).toEqual([]);
        // A model-only change never touches the container, so it still works.
        const m = await put("tight", { model: "opus" }, s);
        expect(m.status).toBe(200);
        expect((await j(m)).agent.model).toBe("opus");
        expect((await auditRows(s)).length).toBe(1);
    });
    it("keeps the limits when the container is recreated", async () => {
        const s = await login();
        await post("/api/agents", { name: "Keep", providerId: "claude", resources: { cpus: 2, memoryMb: 3000 } }, s);
        await srv.idle();
        await runtime.remove("keep");
        await post("/api/conversations/dm-keep/messages", { text: "hi", clientMessageId: "k1" }, s);
        await srv.idle();
        expect(runtime.specs.get("keep")).toMatchObject({ cpus: 2, memoryMb: 3000 });
    });
    it("refuses bad or oversized resources with 400 and creates nothing", async () => {
        const s = await login();
        for (const r of [{ cpus: 0, memoryMb: 2048 }, { cpus: -1, memoryMb: 2048 }, { cpus: 1, memoryMb: 0 }, { cpus: 9, memoryMb: 2048 }, { cpus: 1, memoryMb: 99999 }, { cpus: 1 }, { cpus: 1, memoryMb: 2048, x: 1 }, "big"]) {
            const res = await post("/api/agents", { name: "Bad", providerId: "claude", resources: r }, s);
            expect(res.status, JSON.stringify(r)).toBe(400);
        }
        expect((await agents(s)).some((x) => x.id.startsWith("bad"))).toBe(false);
    });
    it("does not let a request body set the role", async () => {
        const s = await login();
        expect((await post("/api/agents", { name: "Sneaky", providerId: "claude", role: "hr" }, s)).status).toBe(400);
    });
});
describe("the HR agent", () => {
    let dir;
    beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "orcie-hr-")); });
    afterEach(() => rmSync(dir, { recursive: true, force: true }));
    const list = async (s) => {
        const tok = readFileSync(join(dir, "service-token"), "utf8").trim();
        const l = await fetch(`${s.url}/api/test/login`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${tok}` }, body: JSON.stringify({ as: "owner" }) });
        const cookie = (l.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
        return (await (await fetch(`${s.url}/api/agents`, { headers: { cookie } })).json()).agents;
    };
    it("exists once, with the hr role and its own DM, when the server is told which provider it runs on", async () => {
        const a = await startServer({ port: 0, dataDir: dir, testLogin: true, hrProviderId: "fake" });
        const first = (await list(a)).find((x) => x.role === "hr");
        expect(first).toMatchObject({ id: "hr", name: "HR", dmId: "dm-hr", providerId: "fake", resources: { cpus: 1, memoryMb: 2048 } });
        await a.stop();
        const b = await startServer({ port: 0, dataDir: dir, testLogin: true, hrProviderId: "fake" });
        expect((await list(b)).filter((x) => x.role === "hr")).toHaveLength(1);
        await b.stop();
    });
    it("runs on the model it is given, not on the provider's name", async () => {
        const a = await startServer({ port: 0, dataDir: dir, testLogin: true, hrProviderId: "fake", hrModel: "sonnet" });
        expect((await list(a)).find((x) => x.role === "hr")).toMatchObject({ providerId: "fake", model: "sonnet" });
        await a.stop();
    });
    it("is absent by default, so a plain test server has only the echo agent", async () => {
        const a = await startServer({ port: 0, dataDir: dir, testLogin: true });
        expect((await list(a)).map((x) => x.id)).toEqual(["echo"]);
        await a.stop();
    });
    it("refuses to start if the named provider is not registered", async () => {
        await expect(startServer({ port: 0, dataDir: dir, hrProviderId: "nope" })).rejects.toThrow(/hr/i);
    });
});
