import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRequire } from "node:module";
import { afterEach, describe, expect, it } from "vitest";
import { createProviderRegistry } from "../src/domain/provider-registry.js";
import { openSqliteSessions } from "../src/adapters/sqlite-sessions.js";
import { FakeProvider } from "../src/adapters/fake-provider.js";
const dirs = [];
const tmp = () => { const d = mkdtempSync(join(tmpdir(), "orcie-")); dirs.push(d); return d; };
afterEach(() => { for (const d of dirs.splice(0))
    rmSync(d, { recursive: true, force: true }); });
describe("provider registry", () => {
    it("resolves a registered, signed-in provider", async () => {
        const r = createProviderRegistry();
        const p = new FakeProvider("a");
        r.register(p);
        expect(await r.resolve("a")).toEqual({ ok: true, provider: p });
    });
    it("fails closed on an unknown id, with no fallback to another provider", async () => {
        const r = createProviderRegistry();
        r.register(new FakeProvider("a"));
        expect(await r.resolve("b")).toEqual({ ok: false, reason: "unknown-provider" });
    });
    it("fails closed when the login expired, and after removal", async () => {
        const r = createProviderRegistry();
        const a = new FakeProvider("a");
        r.register(a);
        r.register(new FakeProvider("b"));
        a.login = "expired";
        expect(await r.resolve("a")).toEqual({ ok: false, reason: "login-required" });
        r.remove("a");
        expect(await r.resolve("a")).toEqual({ ok: false, reason: "unknown-provider" });
        expect((await r.resolve("b")).ok).toBe(true);
    });
    it("treats a throwing login check as login required and rejects duplicate ids", async () => {
        const r = createProviderRegistry();
        const a = new FakeProvider("a");
        a.checkLogin = async () => { throw new Error("boom"); };
        r.register(a);
        expect(await r.resolve("a")).toEqual({ ok: false, reason: "login-required" });
        expect(() => r.register(new FakeProvider("a"))).toThrow();
    });
});
describe("session store", () => {
    it("P0 upgrade: sessions saved before session taint existed are all marked tainted, once", () => {
        const d = tmp();
        const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite");
        const old = new DatabaseSync(join(d, "orcie.db"));
        old.exec(`CREATE TABLE sessions (workspace_id TEXT NOT NULL, agent_id TEXT NOT NULL, conversation_id TEXT NOT NULL,
      provider_id TEXT NOT NULL, session_ref TEXT NOT NULL, taint_fresh INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (workspace_id, agent_id, conversation_id));
      INSERT INTO sessions VALUES ('w1','ag','room','a','s-old',0);`);
        old.close();
        const s = openSqliteSessions(d, "w1");
        expect(s.get("ag", "room")).toEqual({ ref: { providerId: "a", value: "s-old" }, taintFresh: true, profileHash: "" });
        s.put("ag", "dm", { providerId: "a", value: "s-new" }, false);
        s.close();
        const again = openSqliteSessions(d, "w1"); // the migration runs once: a clean session saved after it stays clean
        expect(again.get("ag", "dm")?.taintFresh).toBe(false);
        expect(again.get("ag", "room")?.taintFresh).toBe(true);
        again.close();
    });
    it("keeps one session per (agent, conversation), never shared", () => {
        const s = openSqliteSessions(tmp(), "w1");
        s.put("ag", "dm", { providerId: "a", value: "s1" }, false);
        s.put("ag", "room", { providerId: "a", value: "s2" }, true);
        expect(s.get("ag", "dm")?.ref?.value).toBe("s1");
        expect(s.get("ag", "room")).toEqual({ ref: { providerId: "a", value: "s2" }, taintFresh: true, profileHash: "" });
        expect(s.get("other", "dm")).toBeUndefined();
        s.put("ag", "dm", { providerId: "a", value: "s3" }, false);
        expect(s.get("ag", "dm")?.ref?.value).toBe("s3");
        s.close();
    });
    it("survives a restart, ends one session, and ends a removed provider's sessions", () => {
        const d = tmp();
        let s = openSqliteSessions(d, "w1");
        s.put("ag", "dm", { providerId: "a", value: "s1" }, false);
        s.put("ag", "room", { providerId: "b", value: "s2" }, false);
        s.close();
        s = openSqliteSessions(d, "w1");
        expect(s.get("ag", "dm")?.ref?.value).toBe("s1");
        s.end("ag", "dm");
        expect(s.get("ag", "dm")).toBeUndefined();
        expect(s.endForProvider("b")).toBe(1);
        expect(s.get("ag", "room")).toBeUndefined();
        s.close();
    });
});
describe("session store workspaces", () => {
    it("keeps workspaces apart", () => {
        const d = tmp();
        const a = openSqliteSessions(d, "w1");
        const b = openSqliteSessions(d, "w2");
        a.put("ag", "dm", { providerId: "p", value: "s" }, false);
        expect(b.get("ag", "dm")).toBeUndefined();
        a.close();
        b.close();
    });
});
describe("fake provider", () => {
    it("runs a turn and resumes its own session", async () => {
        const p = new FakeProvider();
        const out = [];
        const t1 = p.runTurn({ agentId: "a", sessionRef: undefined, prompt: "hi", model: "m" });
        for await (const e of t1)
            if (e.type === "text")
                out.push(e.text);
        const ref = await t1.session;
        const t2 = p.runTurn({ agentId: "a", sessionRef: ref, prompt: "again", model: "m" });
        for await (const _ of t2) { /* drain */ }
        expect(out).toEqual(["echo: hi"]);
        expect(await t2.session).toEqual(ref);
    });
});
