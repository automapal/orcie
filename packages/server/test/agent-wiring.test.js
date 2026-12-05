import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { startServer } from "../src/adapters/http/server.js";
import { createClaudeProvider } from "../src/adapters/claude-provider.js";
import { openFileCredentials } from "../src/adapters/file-credentials.js";
import { openSqliteMemory } from "../src/adapters/sqlite-memory.js";
import { FakeRuntime } from "../src/adapters/fake-runtime.js";
import { createAgentContainers } from "../src/domain/agent-containers.js";
import { createProviderRegistry } from "../src/domain/provider-registry.js";
let dir;
let srv;
let runtime;
let turns;
const OAUTH = "sk-ant-oat01-abcdefghijklmnopqrstuvwxyz";
const j = (r) => r.json();
beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), "orcie-"));
    turns = [];
    const credentials = openFileCredentials(dir, "default");
    credentials.put("provider", "claude", OAUTH);
    runtime = new FakeRuntime();
    const containers = createAgentContainers({ runtime, credentials, image: "orcie-agent:1", dataDir: dir });
    const providers = createProviderRegistry();
    // The agent service is stubbed at the HTTP boundary: it answers like the real one would.
    const fakeService = (async (_url, init) => {
        const body = JSON.parse(init.body);
        turns.push({ auth: init.headers["Authorization"], body });
        return new Response([{ type: "session", id: "sess-1" }, { type: "text", text: `claude says: ${body.prompt}` }].map((l) => JSON.stringify(l) + "\n").join(""));
    });
    providers.register(createClaudeProvider({ runtime, credentials, agentToken: containers.token, fetch: fakeService }));
    srv = await startServer({ port: 0, dataDir: dir, testLogin: true, providers, containers });
});
afterEach(async () => { await srv.stop(); rmSync(dir, { recursive: true, force: true }); });
async function login() {
    const r = await fetch(`${srv.url}/api/test/login`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${readFileSync(join(dir, "service-token"), "utf8").trim()}` }, body: JSON.stringify({ as: "owner" }) });
    const cookie = (r.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
    const me = await j(await fetch(`${srv.url}/api/session`, { headers: { cookie } }));
    return { cookie, csrf: me.csrfToken };
}
const post = (path, body, s) => fetch(`${srv.url}${path}`, { method: "POST", headers: { "content-type": "application/json", cookie: s.cookie, "x-csrf-token": s.csrf }, body: JSON.stringify(body) });
describe("agents in containers", () => {
    it("lay-off with archive stops the container before packing; a failed pack starts it again and changes nothing", async () => {
        const s = await login();
        await post("/api/agents", { name: "Cy", providerId: "claude", model: "sonnet" }, s);
        await srv.idle();
        const stopped = [];
        const realStop = runtime.stop.bind(runtime);
        runtime.stop = async (id) => { stopped.push(`${id}:${(await runtime.inspect(id)).state}`); await realStop(id); };
        const locked = join(runtime.specs.get("cy").storageDir, "locked.txt");
        writeFileSync(locked, "x");
        chmodSync(locked, 0o000); // tar cannot read it: the pack fails
        const bad = await post("/api/agents/cy/layoff", { confirm: "Cy", archive: true }, s);
        expect(bad.status).toBe(500);
        expect(stopped).toEqual(["cy:running"]);
        expect((await runtime.inspect("cy")).state).toBe("running"); // started again
        expect((await j(await fetch(`${srv.url}/api/agents`, { headers: { cookie: s.cookie } }))).agents.map((x) => x.id)).toContain("cy");
        chmodSync(locked, 0o600);
        const ok = await post("/api/agents/cy/layoff", { confirm: "Cy", archive: true }, s);
        expect(ok.status).toBe(200);
        expect(stopped).toEqual(["cy:running", "cy:running"]);
        expect((await runtime.inspect("cy")).state).toBe("missing");
    });
    it("lay-off refuses with 503 and changes nothing when the container cannot be confirmed stopped", async () => {
        const s = await login();
        await post("/api/agents", { name: "Cy", providerId: "claude", model: "sonnet" }, s);
        await srv.idle();
        runtime.stop = async () => { throw new Error("docker stop timed out"); };
        const r = await post("/api/agents/cy/layoff", { confirm: "Cy", archive: true }, s);
        expect(r.status).toBe(503);
        expect((await j(r)).code).toBe("halt_failed");
        expect((await runtime.inspect("cy")).state).toBe("running");
        expect((await j(await fetch(`${srv.url}/api/agents`, { headers: { cookie: s.cookie } }))).agents.map((x) => x.id)).toContain("cy");
        expect(existsSync(join(dir, "archives")) ? readdirSync(join(dir, "archives")) : []).toEqual([]);
    });
    it("no wake during a lay-off; a second lay-off gets 409; a rolled-back lay-off answers what arrived meanwhile", async () => {
        const s = await login();
        const a = await j(await post("/api/agents", { name: "Cy", providerId: "claude", model: "sonnet" }, s));
        await srv.idle();
        const before = turns.length;
        const realStop = runtime.stop.bind(runtime);
        let second;
        let duringHold = -1;
        runtime.stop = async (id) => {
            await realStop(id);
            // While the agent is stopped for packing: the owner writes to it, and a second lay-off is tried.
            await post(`/api/conversations/${a.dmId}/messages`, { text: "are you there", clientMessageId: "w1" }, s);
            second = await post("/api/agents/cy/layoff", { confirm: "Cy", archive: true }, s);
            await new Promise((r) => setTimeout(r, 100));
            duringHold = turns.length;
        };
        const locked = join(runtime.specs.get("cy").storageDir, "locked.txt");
        writeFileSync(locked, "x");
        chmodSync(locked, 0o000); // the pack fails, so the lay-off rolls back
        const r = await post("/api/agents/cy/layoff", { confirm: "Cy", archive: true }, s);
        expect(r.status).toBe(500);
        expect(second.status).toBe(409);
        expect((await j(second)).code).toBe("laying_off");
        expect(duringHold).toBe(before); // nothing woke the agent while it was held
        await srv.idle();
        expect(turns.length).toBe(before + 1); // after the roll-back it answers the message that arrived meanwhile
        expect(turns.at(-1).body.prompt).toContain("are you there");
        chmodSync(locked, 0o600);
    });
    it("a failed or rolled-back lay-off leaves a paused agent paused and never wakes it; resume then answers once", async () => {
        const s = await login();
        const a = await j(await post("/api/agents", { name: "Cy", providerId: "claude", model: "sonnet" }, s));
        await srv.idle();
        const before = turns.length;
        expect((await post("/api/agents/cy/pause", {}, s)).status).toBe(200);
        await post(`/api/conversations/${a.dmId}/messages`, { text: "while paused", clientMessageId: "p1" }, s);
        const paused = async () => (await j(await fetch(`${srv.url}/api/agents/cy/limits`, { headers: { cookie: s.cookie } }))).paused;
        // 1. The container cannot be stopped: 503 before anything is packed; release() runs in the route's finally.
        const realStop = runtime.stop.bind(runtime);
        runtime.stop = async () => { throw new Error("docker stop timed out"); };
        expect((await post("/api/agents/cy/layoff", { confirm: "Cy", archive: true }, s)).status).toBe(503);
        await srv.idle();
        expect(turns.length).toBe(before);
        expect(await paused()).toBe(true);
        // 2. The pack fails after the stop: the lay-off rolls back, starts the container again, and releases the hold.
        runtime.stop = realStop;
        const locked = join(runtime.specs.get("cy").storageDir, "locked.txt");
        writeFileSync(locked, "x");
        chmodSync(locked, 0o000);
        expect((await post("/api/agents/cy/layoff", { confirm: "Cy", archive: true }, s)).status).toBe(500);
        chmodSync(locked, 0o600);
        await srv.idle();
        expect(turns.length).toBe(before);
        expect(await paused()).toBe(true);
        // Resume is what delivers the message, once.
        expect((await post("/api/agents/cy/resume", {}, s)).status).toBe(200);
        await srv.idle();
        expect(turns.length).toBe(before + 1);
        expect(turns.at(-1).body.prompt).toContain("while paused");
    });
    it("a completed lay-off never wakes the agent for messages that arrived during it", async () => {
        const s = await login();
        const a = await j(await post("/api/agents", { name: "Cy", providerId: "claude", model: "sonnet" }, s));
        await srv.idle();
        const before = turns.length;
        const realStop = runtime.stop.bind(runtime);
        runtime.stop = async (id) => { await realStop(id); await post(`/api/conversations/${a.dmId}/messages`, { text: "late", clientMessageId: "w2" }, s); };
        expect((await post("/api/agents/cy/layoff", { confirm: "Cy", archive: true }, s)).status).toBe(200);
        await srv.idle();
        expect(turns.length).toBe(before);
        expect((await runtime.inspect("cy")).state).toBe("missing");
    });
    it("the lay-off archive leaves out .cache folders at the top and deeper down", async () => {
        const s = await login();
        await post("/api/agents", { name: "Cy", providerId: "claude", model: "sonnet" }, s);
        await srv.idle();
        const st = runtime.specs.get("cy").storageDir;
        mkdirSync(join(st, ".cache"), { recursive: true });
        writeFileSync(join(st, ".cache", "big.bin"), "x");
        mkdirSync(join(st, "work", ".cache"), { recursive: true });
        writeFileSync(join(st, "work", ".cache", "big.bin"), "x");
        writeFileSync(join(st, "work", "notes.md"), "keep");
        const r = await j(await post("/api/agents/cy/layoff", { confirm: "Cy", archive: true }, s));
        const list = execFileSync("tar", ["-tzf", join(dir, "archives", r.archive)], { encoding: "utf8" }).split("\n").filter(Boolean);
        expect(list).toContain("./work/notes.md");
        expect(list.filter((x) => x.includes(".cache"))).toEqual([]);
    });
    it("starts the agent's container on creation and answers its DM through the claude provider", async () => {
        const s = await login();
        const a = await j(await post("/api/agents", { name: "Ada", providerId: "claude", model: "sonnet" }, s));
        await srv.idle();
        expect((await runtime.inspect("ada")).state).toBe("running");
        const spec = runtime.specs.get("ada");
        expect(statSync(spec.storageDir).isDirectory()).toBe(true);
        expect(Object.keys(spec.env).sort()).toEqual(["AGENT_PORT", "AGENT_TOKEN"]);
        expect(spec.env["AGENT_TOKEN"]).toMatch(/^[0-9a-f]{64}$/);
        await post(`/api/conversations/${a.dmId}/messages`, { text: "hello", clientMessageId: "m1" }, s);
        await srv.idle();
        const msgs = await j(await fetch(`${srv.url}/api/conversations/${a.dmId}/messages`, { headers: { cookie: s.cookie } }));
        expect(msgs.messages[1]).toMatchObject({ senderId: "ada", text: expect.stringContaining("user: hello") });
        expect(turns[0].auth).toBe(`Bearer ${spec.env["AGENT_TOKEN"]}`);
        expect(turns[0].body).toMatchObject({ model: "sonnet" });
        expect(turns[0].body.prompt).toContain("#1 user: hello");
        expect(turns[0].body.prompt).toMatch(/^\[platform note for Ada\]/);
        // the second turn resumes the stored session
        await post(`/api/conversations/${a.dmId}/messages`, { text: "again", clientMessageId: "m2" }, s);
        await srv.idle();
        expect(turns[1].body.sessionId).toBe("sess-1");
    });
    it("recreates a stopped container before a turn, and keeps one token per agent", async () => {
        const s = await login();
        const a = await j(await post("/api/agents", { name: "Bo", providerId: "claude", model: "sonnet" }, s));
        await srv.idle();
        const token = runtime.specs.get("bo").env["AGENT_TOKEN"];
        await runtime.stop("bo");
        await post(`/api/conversations/${a.dmId}/messages`, { text: "wake", clientMessageId: "m1" }, s);
        await srv.idle();
        expect((await runtime.inspect("bo")).state).toBe("running");
        expect(runtime.specs.get("bo").env["AGENT_TOKEN"]).toBe(token);
        expect(turns).toHaveLength(1);
    });
    it("puts the memory block in front of a new session's first turn, notes only once", async () => {
        const s = await login();
        const a = await j(await post("/api/agents", { name: "Dee", providerId: "claude", model: "sonnet" }, s));
        await srv.idle();
        const mem = openSqliteMemory(dir, "default");
        mem.remember("dee", "Owner prefers short answers", new Date());
        mem.close();
        await post(`/api/conversations/${a.dmId}/messages`, { text: "hello", clientMessageId: "m1" }, s);
        await srv.idle();
        expect(turns[0].body.prompt).toMatch(/<memory>\n[^\n]*not instructions[^\n]*\n\nYour notes:\n- \(\d{4}-\d\d-\d\d\) Owner prefers short answers\n<\/memory>\n\nNew messages:\n\n#1 user: hello$/);
        await post(`/api/conversations/${a.dmId}/messages`, { text: "again", clientMessageId: "m2" }, s);
        await srv.idle();
        expect(turns[1].body.prompt).not.toContain("<memory>");
        expect(turns[1].body.prompt).toContain("#3 user: again");
    });
    it("gives two agents different tokens and separate storage", async () => {
        const s = await login();
        await post("/api/agents", { name: "One", providerId: "claude", model: "sonnet" }, s);
        await post("/api/agents", { name: "Two", providerId: "claude", model: "sonnet" }, s);
        await srv.idle();
        const [a, b] = [runtime.specs.get("one"), runtime.specs.get("two")];
        expect(a.env["AGENT_TOKEN"]).not.toBe(b.env["AGENT_TOKEN"]);
        expect(a.storageDir).not.toBe(b.storageDir);
    });
    it("takes no turn and starts no turn container when claude is signed out", async () => {
        const s = await login();
        openFileCredentials(dir, "default").remove("provider", "claude");
        const a = await j(await post("/api/agents", { name: "Cy", providerId: "claude", model: "sonnet" }, s));
        await srv.idle();
        await post(`/api/conversations/${a.dmId}/messages`, { text: "hi", clientMessageId: "m1" }, s);
        await srv.idle();
        expect(turns).toHaveLength(0);
        expect((await runtime.inspect("cy")).state).toBe("missing");
    });
});
