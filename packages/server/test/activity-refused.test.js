import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { startServer } from "../src/adapters/http/server.js";
// Owner's HR report (0.0.52): the CLI refused HR's ToolSearch, and the activity log showed it as ok, which hid the cause. A
// provider call that says how it ended is logged that way: ok, or not ok with a fixed reason, never the tool's own text.
const j = (r) => r.json();
let dir;
let srv;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "orcie-actref-")); });
afterEach(async () => { await srv?.stop(); srv = undefined; rmSync(dir, { recursive: true, force: true }); });
it("a refused provider call is ok: false with its reason; one that worked is ok; one with no end keeps the old rule", async () => {
    srv = await startServer({ port: 0, dataDir: dir, testLogin: true, fakeScript: [{ text: "done", tools: [
                    { name: "ToolSearch", args: {}, end: "refused" }, { name: "Read", args: {}, end: "ok" }, { name: "Bash", args: {}, end: "error" },
                ] }] });
    const token = readFileSync(join(dir, "service-token"), "utf8").trim();
    const r = await fetch(`${srv.url}/api/test/login`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify({ as: "owner" }) });
    const cookie = (r.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
    const csrf = (await j(await fetch(`${srv.url}/api/session`, { headers: { cookie } }))).csrfToken;
    const post = await fetch(`${srv.url}/api/conversations/dm-echo/messages`, { method: "POST", headers: { cookie, "x-csrf-token": csrf, "content-type": "application/json" }, body: JSON.stringify({ text: "hire jj", clientMessageId: "h1" }) });
    expect(post.status).toBeLessThan(300);
    await srv.idle();
    const rows = (await j(await fetch(`${srv.url}/api/activity?agentId=echo`, { headers: { cookie } }))).entries;
    const by = (t) => rows.find((x) => x.tool === t);
    expect(by("ToolSearch")).toMatchObject({ ok: false, reason: "refused" });
    expect(by("Read")).toMatchObject({ ok: true });
    expect(by("Read").reason).toBeUndefined();
    expect(by("Bash")).toMatchObject({ ok: false, reason: "error" });
});
it("only the contract's codes come back: an unknown or old stored reason is dropped on read, and an ok row has none", async () => {
    const { openSqliteActivity } = await import("../src/adapters/sqlite-activity.js");
    const { DatabaseSync } = await import("node:sqlite");
    const a = openSqliteActivity(join(dir, "a"), "ws");
    const at = new Date("2026-12-05T10:00:00Z");
    for (const c of ["c1", "c2", "c3", "c4"])
        a.start({ callId: c, turnId: "t", agentId: "x", conversationId: "dm-x", tool: "Read", summary: "" }, at);
    a.end("c1", false, at, "refused");
    a.end("c2", false, at, "error");
    a.end("c3", true, at, "refused");
    a.end("c4", false, at);
    a.close();
    const raw = new DatabaseSync(join(dir, "a", "orcie.db"));
    raw.prepare("UPDATE activity_log SET reason=? WHERE call_id='c4'").run("refused: an old sentence");
    raw.close();
    const b = openSqliteActivity(join(dir, "a"), "ws");
    expect(b.page({ limit: 10 }).map((r) => [r.ok, r.reason])).toEqual([[false, undefined], [true, undefined], [false, "error"], [false, "refused"]]);
    b.close();
});
it("ToolSearch costs no action: a ToolSearch then a call is one action in total, and both are in the activity log", async () => {
    srv = await startServer({ port: 0, dataDir: dir, testLogin: true, fakeScript: [{ text: "done", tools: [
                    { name: "ToolSearch", args: {}, end: "ok" }, { name: "Read", args: {}, end: "ok" },
                ] }] });
    const token = readFileSync(join(dir, "service-token"), "utf8").trim();
    const r = await fetch(`${srv.url}/api/test/login`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify({ as: "owner" }) });
    const cookie = (r.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
    const csrf = (await j(await fetch(`${srv.url}/api/session`, { headers: { cookie } }))).csrfToken;
    await fetch(`${srv.url}/api/conversations/dm-echo/messages`, { method: "POST", headers: { cookie, "x-csrf-token": csrf, "content-type": "application/json" }, body: JSON.stringify({ text: "load and read", clientMessageId: "t1" }) });
    await srv.idle();
    expect((await j(await fetch(`${srv.url}/api/agents/echo/limits`, { headers: { cookie } }))).usedActions).toBe(1);
    const rows = (await j(await fetch(`${srv.url}/api/activity?agentId=echo`, { headers: { cookie } }))).entries;
    expect(rows.map((x) => x.tool).sort()).toEqual(["Read", "ToolSearch"]);
});
it("a turn with only ToolSearch calls uses no action at all (QA: so a 'once per turn' count fails too); its token use still counts", async () => {
    srv = await startServer({ port: 0, dataDir: dir, testLogin: true, fakeScript: [{ text: "only loaded", tools: [
                    { name: "ToolSearch", args: {}, end: "ok" }, { name: "ToolSearch", args: {}, end: "ok" }, { name: "ToolSearch", args: {}, end: "ok" },
                ] }] });
    const token = readFileSync(join(dir, "service-token"), "utf8").trim();
    const r = await fetch(`${srv.url}/api/test/login`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify({ as: "owner" }) });
    const cookie = (r.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
    const csrf = (await j(await fetch(`${srv.url}/api/session`, { headers: { cookie } }))).csrfToken;
    await fetch(`${srv.url}/api/conversations/dm-echo/messages`, { method: "POST", headers: { cookie, "x-csrf-token": csrf, "content-type": "application/json" }, body: JSON.stringify({ text: "just load", clientMessageId: "t2" }) });
    await srv.idle();
    const lim = await j(await fetch(`${srv.url}/api/agents/echo/limits`, { headers: { cookie } }));
    expect(lim.usedActions).toBe(0);
    expect(lim.usedTokens).toBeGreaterThan(0);
    const rows = (await j(await fetch(`${srv.url}/api/activity?agentId=echo`, { headers: { cookie } }))).entries;
    expect(rows.filter((x) => x.tool === "ToolSearch")).toHaveLength(3);
});
