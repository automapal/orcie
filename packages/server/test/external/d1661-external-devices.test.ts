// [automapal-orcie-fe-2] d1661 §7 test 7: GET /api/external/devices, the owner's list of external connections.
// Paging by an opaque cursor (stable under inserts), owner only, scoped owners see only their agents' devices, and the
// answer is the closed item schema with no token, prompt or message text in it. Test group: server/external (by folder).
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { vi, afterEach, describe, expect, it } from "vitest";
import { EXTERNAL_DEVICE_ITEM_KEYS, EXTERNAL_DEVICE_LIMITS } from "@orcie/contract";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { base32Decode, codeAt } from "../../src/domain/totp.js";
import { ownerSession } from "../../test-support/browser-auth.js";
vi.setConfig({ testTimeout: 120_000, hookTimeout: 60_000 });

let dir = "", keyDir = "", srv: RunningServer | undefined;
afterEach(async () => { await srv?.stop(); srv = undefined; rmSync(dir, { recursive: true, force: true }); if (keyDir) rmSync(keyDir, { recursive: true, force: true }); keyDir = ""; });

type S = { cookie: string; csrf: string };
const j = (r: Response) => r.json() as Promise<any>;
const serviceToken = () => readFileSync(join(dir, "data", "service-token"), "utf8").trim();
const call = (who: S | undefined, method: string, path: string, body?: unknown) => fetch(`${srv!.url}${path}`, {
  method, headers: { ...(who ? { cookie: who.cookie, "x-csrf-token": who.csrf } : {}), ...(body !== undefined ? { "content-type": "application/json" } : {}) }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
});
const x = (token: string, method: string, path: string, body?: unknown, device?: string) =>
  fetch(`${srv!.externalUrl!.replace(/\/x\/v1$/, "")}${path}`, { method, headers: { "content-type": "application/json", authorization: `Bearer ${token}`, ...(device ? { "x-orcie-device": device } : {}) }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
const hb = (deviceId: string, extra: Record<string, unknown> = {}) => ({ deviceId, deviceName: "studio", clientVersion: "1.4.0", adapters: [{ name: "codex", output: "codex-jsonl" }], capabilities: ["claim", "progress", "session"], ...extra });
const advance = (ms: number) => fetch(`${srv!.url}/api/test/clock`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${serviceToken()}` }, body: JSON.stringify({ advanceMs: ms }) });
async function loginAs(as: "owner" | "member"): Promise<S> {
  // A member is a signed-in person who is not an owner (test login stands in for their Google sign-in).
  const r = await fetch(`${srv!.url}/api/test/login`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${serviceToken()}` }, body: JSON.stringify(as === "owner" ? { as } : { as: "person", email: "member@example.com" }) });
  const cookie = (r.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
  return { cookie, csrf: (await j(await fetch(`${srv!.url}/api/session`, { headers: { cookie } }))).csrfToken as string };
}
async function hire(s: S, name: string) {
  const r = await call(s, "POST", "/api/agents/external", { name });
  expect(r.status).toBe(201);
  return j(r) as Promise<{ agent: { id: string; dmId: string }; token: string }>;
}
/** `count` hellos for one agent, under the 10-a-minute limit (the clock moves a minute after every 10). */
async function devices(token: string, count: number, extra: Record<string, unknown> = {}) {
  const ids: string[] = [];
  for (let i = 0; i < count; i++) {
    if (i > 0 && i % EXTERNAL_DEVICE_LIMITS.helloPerMinute === 0) await advance(61_000);
    const id = randomUUID();
    const r = await x(token, "POST", "/x/v1/hello", hb(id, extra));
    expect(r.status).toBe(200);
    ids.push(id);
  }
  return ids;
}
const page = async (s: S, query = "") => call(s, "GET", `/api/external/devices${query}`);

describe("GET /api/external/devices (d1661 §7 test 7)", () => {
  const boot = async () => {
    dir = mkdtempSync(join(tmpdir(), "orcie-d1661-"));
    srv = await startServer({ port: 0, dataDir: join(dir, "data"), testLogin: true, external: { host: "127.0.0.1", port: 0 } });
  };

  it("7a. 120 devices at limit 50 page as 50, 50, 20 in lastSeenAt-then-id order, stable under an insert between pages", async () => {
    await boot();
    const s = await loginAs("owner");
    const made: string[] = [];
    for (let a = 0; a < 6; a++) {
      const ag = await hire(s, `remote-${a}`);
      made.push(...await devices(ag.token, EXTERNAL_DEVICE_LIMITS.maxDevices));
      await advance(61_000);
    }
    expect(made).toHaveLength(120);
    const r1 = await page(s, "?limit=50");
    expect(r1.status).toBe(200);
    const p1 = await j(r1);
    expect(p1.items).toHaveLength(50);
    expect(typeof p1.nextCursor).toBe("string");
    // A new device arrives between pages: it sorts first, so it does not shift or repeat the later pages.
    const late = await hire(s, "late");
    const [lateId] = await devices(late.token, 1);
    const p2 = await j(await page(s, `?limit=50&cursor=${encodeURIComponent(p1.nextCursor)}`));
    expect(p2.items).toHaveLength(50);
    const p3 = await j(await page(s, `?limit=50&cursor=${encodeURIComponent(p2.nextCursor)}`));
    expect(p3.items).toHaveLength(20);
    expect(p3.nextCursor).toBeUndefined();
    const seen = [...p1.items, ...p2.items, ...p3.items].map((d: any) => d.deviceId as string);
    expect(new Set(seen).size).toBe(120);
    expect([...seen].sort()).toEqual([...made].sort());
    expect(seen).not.toContain(lateId);
    // Ordered by lastSeenAt descending, then deviceId.
    const all = [...p1.items, ...p2.items, ...p3.items] as Array<{ lastSeenAt: string; deviceId: string }>;
    for (let i = 1; i < all.length; i++) {
      const a = all[i - 1]!, b = all[i]!;
      expect(a.lastSeenAt > b.lastSeenAt || (a.lastSeenAt === b.lastSeenAt && a.deviceId < b.deviceId)).toBe(true);
    }
    // A fresh first page has the new device on top; the default limit is 50.
    const fresh = await j(await page(s));
    expect(fresh.items).toHaveLength(50);
    expect(fresh.items[0].deviceId).toBe(lateId);
    // Bad limits and cursors are 400.
    for (const q of ["?limit=0", "?limit=101", "?limit=abc", "?cursor=nope", "?cursor="]) expect((await page(s, q)).status, q).toBe(400);
    expect((await page(s, "?limit=100")).status).toBe(200);
  });

  it("7b. the item is the closed schema with agentName and conversation titles, and no token, prompt or message text", async () => {
    await boot();
    const s = await loginAs("owner");
    const a = await hire(s, "remote-one");
    const room = await j(await call(s, "POST", "/api/rooms", { title: "Ops room", agentIds: [a.agent.id] }));
    const PROMPT = "planted-prompt-7f3a do the secret thing";
    const TEXT = "planted-message-91bc hello there";
    expect((await call(s, "PATCH", `/api/agents/${a.agent.id}`, { profile: { instructions: PROMPT } })).status).toBe(200);
    await call(s, "POST", `/api/conversations/${a.agent.dmId}/messages`, { text: TEXT, clientMessageId: "m1" });
    await srv!.idle();
    const dev = randomUUID();
    expect((await x(a.token, "POST", "/x/v1/hello", hb(dev, { sessions: [{ conversationId: room.id, adapter: "codex" }, { conversationId: a.agent.dmId, adapter: "codex" }] }))).status).toBe(200);
    expect((await x(a.token, "POST", "/x/v1/claim", { conversationId: a.agent.dmId }, dev)).status).toBe(200);
    const all = randomUUID();
    expect((await x(a.token, "POST", "/x/v1/hello", hb(all))).status).toBe(200);
    const r = await page(s);
    expect(r.status).toBe(200);
    const raw = await r.text();
    for (const planted of [a.token, PROMPT, TEXT, "capabilities", "lastHelloAt"]) expect(raw).not.toContain(planted);
    const body = JSON.parse(raw);
    expect(Object.keys(body).sort()).toEqual(["items"]);
    for (const d of body.items) for (const k of Object.keys(d)) expect(EXTERNAL_DEVICE_ITEM_KEYS as readonly string[]).toContain(k);
    const one = body.items.find((d: any) => d.deviceId === dev);
    expect(one).toMatchObject({ name: "studio", agentId: a.agent.id, agentName: "remote-one", clientVersion: "1.4.0", state: "online", adapters: [{ name: "codex", output: "codex-jsonl" }] });
    expect(one.offlineReason).toBeUndefined();
    expect("offlineReason" in one).toBe(false);
    expect(typeof one.updateAvailable).toBe("boolean");
    const byConv = Object.fromEntries(one.sessions.map((x: any) => [x.conversationId, x]));
    expect(byConv[room.id]).toMatchObject({ conversationTitle: "Ops room", adapter: "codex", lastClaimAt: null });
    expect(byConv[a.agent.dmId].adapter).toBe("codex");
    expect(typeof byConv[a.agent.dmId].lastClaimAt).toBe("string");
    expect(byConv[a.agent.dmId].conversationTitle.length).toBeGreaterThan(0);
    // A device without --session has one session, "all conversations".
    const two = body.items.find((d: any) => d.deviceId === all);
    expect(two.sessions).toEqual([{ conversationId: "", conversationTitle: "All conversations", adapter: "codex", lastClaimAt: null }]);
    // Offline with the reason once the client says bye.
    expect((await x(a.token, "POST", "/x/v1/bye", { deviceId: all, reason: "exit" })).status).toBe(204);
    const after = (await j(await page(s))).items.find((d: any) => d.deviceId === all);
    expect(after).toMatchObject({ state: "offline", offlineReason: "client_exit" });
  });

  it("7c. a member is 403, and signed out is 401", async () => {
    await boot();
    const s = await loginAs("owner");
    const a = await hire(s, "remote-one");
    await devices(a.token, 1);
    const m = await loginAs("member");
    expect((await page(m)).status).toBe(403);
    expect((await call(undefined, "GET", "/api/external/devices")).status).toBe(401);
  });
});

describe("GET /api/external/devices for a scoped owner (d1661 §7 test 7, D153)", () => {
  const PW = "correct horse battery";
  const sidOf = (r: Response) => (r.headers.getSetCookie().find((c) => c.startsWith("sid=")) ?? "").split(";")[0]!;
  const whoOf = async (cookie: string): Promise<S> => ({ cookie, csrf: (await j(await fetch(`${srv!.url}/api/session`, { headers: { cookie } }))).csrfToken });
  const confirmed = async (who: S, method: string, path: string, body: Record<string, unknown>) => {
    const r = await call(who, method, path, body);
    if (r.status !== 409) return r;
    const b = await j(r);
    expect(b.code).toBe("scope_confirm");
    return call(who, method, path, { ...body, confirmScope: (b.agents as Array<{ id: string }>).map((a) => a.id) });
  };

  it("7d. a scoped owner sees only the devices of the agents they hold: none of the external agents they do not hold", async () => {
    dir = mkdtempSync(join(tmpdir(), "orcie-d1661s-")); keyDir = mkdtempSync(join(tmpdir(), "orcie-d1661k-"));
    srv = await startServer({ port: 0, dataDir: join(dir, "data"), testLogin: true, hrProviderId: "fake", serverKeyPath: join(keyDir, "server.key"), external: { host: "127.0.0.1", port: 0 } });
    const owner = await ownerSession(srv.url, join(dir, "data"), true);
    const lead = await j(await call(owner, "POST", "/api/agents", { name: "Lead", providerId: "fake" }));
    const ext = await hire(owner, "remote-out");
    const [dev] = await devices(ext.token, 1);
    const made = await confirmed(owner, "POST", "/api/invite-links", { role: "owner", ownerScope: { agents: [], orgNodes: [lead.id], vault: [] } });
    expect(made.status).toBe(201);
    const t = String((await j(made)).url).split("/join/")[1]!;
    const joined = await call(undefined, "POST", `/api/join/${t}/password`, { email: "max@example.com", password: PW });
    expect(joined.status).toBe(201);
    const held = await whoOf(sidOf(joined));
    const en = await j(await call(held, "POST", "/api/2fa/enroll", {}));
    const conf = await call(held, "POST", "/api/2fa/confirm", { code: codeAt(base32Decode(en.secret), Math.floor(Date.now() / 30_000)) });
    expect(conf.status).toBe(200);
    const max = await whoOf(sidOf(conf));
    // The full owner sees the device; the scoped owner, who does not hold that agent, gets an empty list.
    expect((await j(await page(owner))).items.map((d: any) => d.deviceId)).toEqual([dev]);
    const r = await page(max);
    expect(r.status).toBe(200);
    const raw = await r.text();
    expect(JSON.parse(raw)).toEqual({ items: [] });
    expect(raw).not.toContain(dev!);
  });
});
