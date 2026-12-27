// D120: GET /api/usage through the server with the fake provider ("echo"): the owner's DM turn counts to the owner, a member's
// turn to the member; owners only (a member gets the owner-route refusal); a bad range is a 400.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";

let dir: string; let srv: RunningServer;
const j = (r: Response) => r.json() as Promise<any>;
beforeEach(async () => { dir = mkdtempSync(join(tmpdir(), "orcie-d120r-")); srv = await startServer({ port: 0, dataDir: dir, testLogin: true }); });
afterEach(async () => { await srv.stop(); rmSync(dir, { recursive: true, force: true }); });
const token = () => readFileSync(join(dir, "service-token"), "utf8").trim();
async function login(as: Record<string, unknown>) {
  const r = await fetch(`${srv.url}/api/test/login`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token()}` }, body: JSON.stringify(as) });
  const cookie = (r.headers.getSetCookie().find((c) => c.startsWith("sid=")) ?? "").split(";")[0]!;
  const me = await j(await fetch(`${srv.url}/api/session`, { headers: { cookie } }));
  const call = (method: string, path: string, body?: unknown) => fetch(`${srv.url}${path}`, { method, headers: { "content-type": "application/json", cookie, "x-csrf-token": me.csrfToken }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  return { me, call };
}
let n = 0;

describe("D120 GET /api/usage", () => {
  it("counts the owner's DM turn to the owner and a member's room post to the member; owners only; a bad range is 400", async () => {
    const owner = await login({ as: "owner" });
    expect((await owner.call("POST", "/api/conversations/dm-echo/messages", { text: "hello", clientMessageId: `m${++n}` })).status).toBeLessThan(300);
    await srv.idle();
    let v = await j(await owner.call("GET", "/api/usage?range=today"));
    expect(v.range).toBe("today");
    expect(v.since).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(v.people).toHaveLength(1);
    expect(v.people[0]).toMatchObject({ turns: 1, estTurns: 0, included: true });
    expect(v.people[0].inputTokens).toBeGreaterThan(0);
    expect(v.agents[0]).toMatchObject({ key: "echo", name: "echo", turns: 1 });
    expect(JSON.stringify(v)).not.toContain("hello");

    // A member who can send in a room with echo: that turn counts to the member, by name.
    const room = await j(await owner.call("POST", "/api/rooms", { title: "Team", agentIds: ["echo"] }));
    const mem = await login({ as: "person", email: "mia@example.com" });
    expect((await owner.call("PATCH", `/api/people/${mem.me.personId}`, { state: "approved" })).status).toBe(200);
    expect((await owner.call("PUT", `/api/people/${mem.me.personId}/access`, { role: "member", canSend: true, rooms: [room.id], agents: [] })).status).toBe(200);
    const m2 = await login({ as: "person", email: "mia@example.com" });
    expect((await m2.call("POST", `/api/conversations/${room.id}/messages`, { text: "@echo hi from mia", clientMessageId: `m${++n}` })).status).toBeLessThan(300);
    await srv.idle();
    v = await j(await owner.call("GET", "/api/usage?range=7d"));
    const mia = v.people.find((p: any) => p.key === mem.me.personId);
    expect(mia).toBeDefined();
    expect(mia.turns).toBe(1);
    expect(v.pairs.some((p: any) => p.person === mem.me.personId && p.agent === "echo")).toBe(true);

    // Owners only: the member gets the owner-route refusal.
    const refused = await m2.call("GET", "/api/usage?range=today");
    expect([403, 404]).toContain(refused.status);
    expect((await owner.call("GET", "/api/usage?range=year")).status).toBe(400);
    expect((await owner.call("GET", "/api/usage")).status).toBe(200); // today by default
  });
});
