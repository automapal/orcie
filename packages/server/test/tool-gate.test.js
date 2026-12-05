import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createToolGate, TOOL_LIMITS } from "../src/domain/tool-gate.js";
import { openSqliteAudit } from "../src/adapters/sqlite-audit.js";
import { MAX_LINE_BYTES, createClaudeProvider } from "../src/adapters/claude-provider.js";
import { openFileCredentials } from "../src/adapters/file-credentials.js";
import { FakeRuntime } from "../src/adapters/fake-runtime.js";
let dir;
let audit;
let now;
const clock = { now: () => new Date(now) };
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "orcie-")); audit = openSqliteAudit(dir, "w"); now = Date.UTC(2026, 11, 3, 12); });
afterEach(() => { audit.close(); rmSync(dir, { recursive: true, force: true }); });
const ctx = { agentId: "ada", conversationId: "dm-ada", tainted: false };
const ok = async () => "done";
describe("tool gate (D32)", () => {
    it("has the decided defaults", () => {
        expect(TOOL_LIMITS).toEqual({ perTurn: 30, inFlight: 4, rememberPerTurn: 10, perAgentPerMinute: 60, timeoutMs: 10_000, maxArgBytes: 65536 });
    });
    it("allows 30 calls per turn and refuses the 31st with an audited error", async () => {
        const t = createToolGate({ clock, audit, limits: { perAgentPerMinute: 1000 } }).begin(ctx);
        const call = t.wrap(ok);
        for (let i = 0; i < 30; i++)
            await call("recall", { query: "x" });
        await expect(call("recall", { query: "x" })).rejects.toThrow("tool call limit for this turn reached");
        expect(audit.recent(1)[0]).toMatchObject({ kind: "tool.refused", agentId: "ada", conversationId: "dm-ada", detail: "recall: tool call limit for this turn reached" });
    });
    it("allows 10 remember calls per turn", async () => {
        const call = createToolGate({ clock, audit }).begin(ctx).wrap(ok);
        for (let i = 0; i < 10; i++)
            await call("remember", { text: "x" });
        await expect(call("remember", { text: "x" })).rejects.toThrow("remember limit");
        await expect(call("recall", { query: "x" })).resolves.toBe("done"); // other tools still work
    });
    it("allows 4 calls in flight and frees a slot when one finishes", async () => {
        const gates = [];
        const slow = () => new Promise((r) => gates.push(() => r("late")));
        const call = createToolGate({ clock, audit }).begin(ctx).wrap(slow);
        const running = [1, 2, 3, 4].map(() => call("recall", { query: "x" }));
        await expect(call("recall", { query: "x" })).rejects.toThrow("too many tool calls at once");
        gates.shift()();
        await running[0];
        const fifth = call("recall", { query: "x" });
        gates.forEach((g) => g());
        await fifth;
        await Promise.all(running);
    });
    it("allows 60 calls a minute per agent across turns, and the window moves", async () => {
        const gate = createToolGate({ clock, audit });
        for (let t = 0; t < 3; t++) {
            const call = gate.begin(ctx).wrap(ok);
            for (let i = 0; i < 20; i++)
                await call("recall", { query: "x" });
        }
        await expect(gate.begin(ctx).wrap(ok)("recall", { query: "x" })).rejects.toThrow("too many tool calls this minute");
        await expect(gate.begin({ agentId: "bo", conversationId: "dm-bo", tainted: false }).wrap(ok)("recall", { query: "x" })).resolves.toBe("done"); // per agent
        now += 61_000;
        await expect(gate.begin(ctx).wrap(ok)("recall", { query: "x" })).resolves.toBe("done");
    });
    it("times a call out after 10 seconds", async () => {
        const call = createToolGate({ clock, audit, limits: { timeoutMs: 20 } }).begin(ctx).wrap(() => new Promise(() => { }));
        await expect(call("recall", { query: "x" })).rejects.toThrow("tool timed out");
    });
    it("refuses calls after the turn ended, and oversized or unserialisable arguments", async () => {
        const t = createToolGate({ clock, audit }).begin(ctx);
        const call = t.wrap(ok);
        await expect(call("remember", { text: "x".repeat(70_000) })).rejects.toThrow("arguments too large");
        const loop = {};
        loop.self = loop;
        await expect(call("remember", loop)).rejects.toThrow("not valid data");
        t.end();
        await expect(call("recall", { query: "x" })).rejects.toThrow("the turn has ended");
        expect(audit.recent(5).map((e) => e.detail)).toEqual(["recall: the turn has ended", "remember: arguments are not valid data", "remember: arguments too large"]);
    });
    it("passes the inner error on and does not leak the call count across turns", async () => {
        const gate = createToolGate({ clock, audit, limits: { perAgentPerMinute: 1000 } });
        const a = gate.begin(ctx).wrap(async () => { throw new Error("inner refused"); });
        await expect(a("recall", {})).rejects.toThrow("inner refused");
        const b = gate.begin(ctx).wrap(ok);
        for (let i = 0; i < 30; i++)
            await b("recall", { query: "x" });
    });
});
describe("claude provider limits (D32)", () => {
    const OAUTH = "sk-ant-oat01-abcdefghijklmnopqrstuvwxyz";
    async function turn(body) {
        const credentials = openFileCredentials(dir, "w");
        credentials.put("provider", "claude", OAUTH);
        const runtime = new FakeRuntime();
        await runtime.ensure({ agentId: "ada", image: "i", storageDir: "/s", env: {}, cpus: 1, memoryMb: 1, servicePort: 7000 });
        let aborted = false;
        const fakeFetch = (async (_u, init) => { init.signal?.addEventListener("abort", () => { aborted = true; }); return new Response(body); });
        const p = createClaudeProvider({ runtime, credentials, agentToken: () => "agent-token-1234567890", fetch: fakeFetch });
        const t = p.runTurn({ agentId: "ada", sessionRef: undefined, prompt: "p", model: "m" });
        const out = [];
        let err;
        try {
            for await (const e of t)
                out.push(e);
        }
        catch (e) {
            err = e;
        }
        return { out, err, aborted: () => aborted, session: t.session };
    }
    it("aborts the turn when a line is longer than 1 MB, with or without a newline", async () => {
        const huge = JSON.stringify({ type: "text", text: "x".repeat(MAX_LINE_BYTES) });
        const a = await turn(huge + "\n");
        expect(String(a.err)).toMatch(/line too large/);
        expect(a.aborted()).toBe(true);
        const b = await turn("y".repeat(MAX_LINE_BYTES + 10));
        expect(String(b.err)).toMatch(/line too large/);
        await expect(b.session).rejects.toThrow();
    });
    it("accepts a line just under the limit", async () => {
        const line = JSON.stringify({ type: "text", text: "x".repeat(MAX_LINE_BYTES - 100) }) + "\n" + JSON.stringify({ type: "session", id: "s1" }) + "\n";
        const r = await turn(line);
        expect(r.err).toBeUndefined();
        expect(r.out).toHaveLength(1);
    });
    it("refuses a session id that does not match the session-id pattern", async () => {
        for (const id of ["--resume", "../x", "a b", "", "x".repeat(65), 5]) {
            const r = await turn(JSON.stringify({ type: "session", id }) + "\n");
            expect(String(r.err), String(id)).toMatch(/invalid session id/);
        }
        expect((await turn(JSON.stringify({ type: "session", id: "ab-12" }) + "\n")).err).toBeUndefined();
    });
});
describe("reminders and promises are refused while handling untrusted input (spec 03.3-03.4, 04.5)", () => {
    it("every one of the seven tools is gated", async () => {
        const { GATED } = await import("../src/domain/agent-tools.js");
        for (const t of ["remind_me", "list_reminders", "cancel_reminder", "promise_add", "promise_list", "promise_done", "promise_cancel"])
            expect(GATED.has(t), t).toBe(true);
    });
});
