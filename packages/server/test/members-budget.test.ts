// L2.4 (spec 04 section 5): a per-person daily budget of member-started turns and tokens, whatever the autonomy level.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { startServer, type RunningServer } from "../src/adapters/http/server.js";
import { openSqlitePeople } from "../src/adapters/sqlite-people.js";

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
const post = (s: S, room: string) => call(s, "POST", `/api/conversations/${room}/messages`, { text: "hi", clientMessageId: `b${++n}` });

describe("L2.4 member budget", () => {
  it("the 4th post of a 3-turn budget is refused with member_budget and audited; the owner and another member are unaffected", async () => {
    const dir = mkdtempSync(join(tmpdir(), "orcie-b-")); dirs.push(dir);
    srv = await startServer({ port: 0, dataDir: dir, testLogin: true, memberSending: true, memberBudget: { turns: 3, tokens: 1_000_000 } });
    const owner = await login(dir, { as: "owner" });
    const room = (await json(await call(owner, "POST", "/api/rooms", { title: "Open", agentIds: ["echo"] }))).id as string;
    const mk = async (email: string) => { const p = await login(dir, { as: "person", email }); await call(owner, "PATCH", `/api/people/${p.id}`, { state: "approved" }); await call(owner, "PUT", `/api/people/${p.id}/access`, { role: "member", canSend: true, rooms: [room], agents: ["echo"] }); return p; };
    const mia = await mk("mia@example.com"), ben = await mk("ben@example.com");
    for (let i = 0; i < 3; i++) expect((await post(mia, room)).status).toBe(201);
    const over = await post(mia, room);
    expect(over.status).toBe(429);
    expect((await json(over)).code).toBe("member_budget");
    expect((await post(ben, room)).status).toBe(201);
    expect((await post(owner, room)).status).toBe(201);
    const audit = await json(await call(owner, "GET", "/api/audit"));
    expect(JSON.stringify(audit)).toContain("member.budget_exhausted");
  });

  it("usage is per UTC day, survives reopening, and an old day is dropped", () => {
    const dir = mkdtempSync(join(tmpdir(), "orcie-b-")); dirs.push(dir);
    const a = openSqlitePeople(join(dir, "p.db"), "w", new Date("2026-12-06T10:00:00Z"));
    a.addUsage("p1", "2026-12-06", 2, 500); a.addUsage("p1", "2026-12-06", 1, 250);
    expect(a.dayUsage("p1", "2026-12-06")).toEqual({ turns: 3, tokens: 750 });
    expect(a.dayUsage("p2", "2026-12-06")).toEqual({ turns: 0, tokens: 0 });
    a.close();
    const b = openSqlitePeople(join(dir, "p.db"), "w", new Date("2026-12-07T10:00:00Z"));
    expect(b.dayUsage("p1", "2026-12-06")).toEqual({ turns: 3, tokens: 750 });
    b.addUsage("p1", "2026-12-07", 1, 0);
    expect(b.dayUsage("p1", "2026-12-06")).toEqual({ turns: 0, tokens: 0 });
    expect(b.dayUsage("p1", "2026-12-07").turns).toBe(1);
    b.close();
  });
});
