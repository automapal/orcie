// D88 (owner 2026-12-08): the L2.4 daily member budget is removed. A member's turns are no longer counted per day; the post limits
// (20 a minute, 200 an hour) stay. An install upgraded with the old member_usage and member_room_turns tables still in place starts
// and lets members post.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { createRequire } from "node:module";
import { mkdirSync } from "node:fs";

let srv: RunningServer | undefined;
const dirs: string[] = [];
afterEach(async () => { await srv?.stop(); srv = undefined; for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
type S = { cookie: string; csrf: string };
const json = async (r: Response) => r.json() as Promise<any>;
const call = (s: S, method: string, path: string, body?: unknown) => fetch(`${srv!.url}${path}`, { method, headers: { cookie: s.cookie, "x-csrf-token": s.csrf, ...(body !== undefined ? { "content-type": "application/json" } : {}) }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
async function login(dir: string, as: unknown): Promise<S & { id: string }> {
  const token = readFileSync(join(dir, "service-token"), "utf8").trim();
  const r = await fetch(`${srv!.url}/api/test/login`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body: JSON.stringify(as) });
  const cookie = (r.headers.getSetCookie().find((c) => c.startsWith("sid=")) ?? "").split(";")[0]!;
  const me = await json(await fetch(`${srv!.url}/api/session`, { headers: { cookie } }));
  return { cookie, csrf: me.csrfToken, id: me.personId };
}
let n = 0;
const post = (s: S, room: string, text = "hi") => call(s, "POST", `/api/conversations/${room}/messages`, { text, clientMessageId: `b${++n}` });

const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");
const agentReplies = async (owner: S, room: string, limit?: number) =>
  ((await json(await call(owner, "GET", `/api/conversations/${room}/messages${limit ? `?limit=${limit}` : ""}`))).messages as any[]).filter((m) => m.senderRole === "agent");

describe("D88: no daily member budget", () => {
  it("a member starts more than 100 agent turns in one UTC day, with no member_budget refusal or audit", { timeout: 60_000 }, async () => { // ~3 s alone (two requests a post); it was ~7 s and over 20 s under the full parallel suite with a read per post
    const dir = mkdtempSync(join(tmpdir(), "orcie-b-")); dirs.push(dir);
    let nowMs = Date.parse("2026-12-08T00:00:00Z");
    srv = await startServer({ port: 0, dataDir: dir, testLogin: true, clock: { now: () => new Date(nowMs) } });
    const owner = await login(dir, { as: "owner" });
    const room = (await json(await call(owner, "POST", "/api/rooms", { title: "Open", agentIds: ["echo"] }))).id as string;
    const mia = await login(dir, { as: "person", email: "mia@example.com" });
    await call(owner, "PATCH", `/api/people/${mia.id}`, { state: "approved" });
    await call(owner, "PUT", `/api/people/${mia.id}/access`, { role: "member", canSend: true, rooms: [room] });
    for (let i = 0; i < 105; i++) { // one a minute: under the post limits, all in one UTC day
      nowMs += 61_000;
      const r = await post(mia, room, `ping ${i}`);
      expect(r.status, `post ${i}`).toBe(201);
      await srv!.idle(); // one turn per post: posts sent without waiting could be answered together in fewer turns
    }
    // Every post is answered, past the old 100 turns a day. One read at the end (limit 500 > 105 posts + 105 replies) instead of
    // one per post keeps the loop to two requests a post: it timed out under the full parallel suite. [automapal-orcie-be-2]
    const replies = (await agentReplies(owner, room, 500)).map((m) => m.text as string);
    for (let i = 0; i < 105; i++) expect(replies.some((t) => new RegExp(`\\bping ${i}\\b`).test(t)), `reply ${i}`).toBe(true);
    expect(replies.length).toBeGreaterThanOrEqual(105);
    const audit = JSON.stringify(await json(await call(owner, "GET", "/api/audit")));
    expect(audit).not.toContain("member.budget_exhausted");
  });

  it("an upgraded install with the old usage tables full still starts and lets a member post", async () => {
    const dir = mkdtempSync(join(tmpdir(), "orcie-b-")); dirs.push(dir);
    mkdirSync(dir, { recursive: true });
    const db = new DatabaseSync(join(dir, "orcie.db"));
    db.exec(`CREATE TABLE member_usage (workspace_id TEXT NOT NULL, person_id TEXT NOT NULL, day TEXT NOT NULL, turns INTEGER NOT NULL DEFAULT 0, tokens INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (workspace_id, person_id, day));
      CREATE TABLE member_room_turns (workspace_id TEXT NOT NULL, person_id TEXT NOT NULL, room_id TEXT NOT NULL, at_ms INTEGER NOT NULL);`);
    db.close();
    srv = await startServer({ port: 0, dataDir: dir, testLogin: true });
    const owner = await login(dir, { as: "owner" });
    const room = (await json(await call(owner, "POST", "/api/rooms", { title: "Open", agentIds: ["echo"] }))).id as string;
    const mia = await login(dir, { as: "person", email: "mia@example.com" });
    await call(owner, "PATCH", `/api/people/${mia.id}`, { state: "approved" });
    await call(owner, "PUT", `/api/people/${mia.id}/access`, { role: "member", canSend: true, rooms: [room] });
    const day = new Date().toISOString().slice(0, 10), filled = new DatabaseSync(join(dir, "orcie.db"));
    filled.prepare("INSERT INTO member_usage VALUES ('default', ?, ?, 1000, 9000000)").run(mia.id, day);
    for (let i = 0; i < 300; i++) filled.prepare("INSERT INTO member_room_turns VALUES ('default', ?, ?, ?)").run(mia.id, room, Date.now());
    filled.close();
    expect((await post(mia, room)).status).toBe(201);
    await srv!.idle();
    expect((await agentReplies(owner, room)).length).toBeGreaterThan(0);
  });
});
