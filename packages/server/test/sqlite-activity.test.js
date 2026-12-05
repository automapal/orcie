import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { openSqliteActivity } from "../src/adapters/sqlite-activity.js";
let dir;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "orcie-act-")); });
afterEach(() => rmSync(dir, { recursive: true, force: true }));
const call = (callId) => ({ callId, turnId: "t", agentId: "echo", conversationId: "dm-echo", tool: "recall", summary: "recall" });
it("drops lines older than 30 days, keeps the rest, and ends a call once", () => {
    const log = openSqliteActivity(dir, "w");
    const t0 = new Date("2026-01-01T00:00:00Z");
    log.start(call("old"), t0);
    log.start(call("new"), new Date(t0.getTime() + 29 * 86_400_000));
    log.end("new", true, new Date(t0.getTime() + 29 * 86_400_000 + 1000));
    log.end("new", false, new Date(t0.getTime() + 29 * 86_400_000 + 2000)); // a second end changes nothing
    // Pruning runs on the first insert and then every 200th; 198 fillers make "late" the 201st insert.
    for (let i = 0; i < 198; i++)
        log.start(call(`f${i}`), new Date(t0.getTime() + 30 * 86_400_000));
    log.start(call("late"), new Date(t0.getTime() + 31 * 86_400_000));
    const all = log.page({ limit: 500 });
    expect(all.some((e) => e.startedAt === t0.toISOString())).toBe(false);
    expect(all.find((e) => e.ok !== undefined)).toMatchObject({ ok: true, endedAt: new Date(t0.getTime() + 29 * 86_400_000 + 1000).toISOString() });
    log.close();
});
it("keeps another workspace's lines apart", () => {
    const a = openSqliteActivity(dir, "a");
    const b = openSqliteActivity(dir, "b");
    a.start(call("x"), new Date());
    expect(b.page({ limit: 10 })).toEqual([]);
    a.close();
    b.close();
});
