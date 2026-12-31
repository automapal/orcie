// [automapal-orcie-be] #1661 acceptance audit: one test per acceptance criterion of the issue, run against main through the
// public surfaces (POST /x/v1/hello and bye, the X-Orcie-Device header on the #1631 claim calls, GET /api/external/devices and
// the protocol docs). A criterion main meets is a normal test; a gap would be it.fails with a one-line reason.
// Test group: server/external (by folder).
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { vi, afterEach, describe, expect, it } from "vitest";
import { EXTERNAL_CAPABILITIES, EXTERNAL_CLIENT, EXTERNAL_DEVICE_ITEM_KEYS, EXTERNAL_DEVICE_LIMITS, EXTERNAL_LIMITS } from "@orcie/contract";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
vi.setConfig({ testTimeout: 120_000, hookTimeout: 60_000 });

const ROOT = fileURLToPath(new URL("../../../../", import.meta.url));
let dir = "", srv: RunningServer | undefined;
afterEach(async () => { await srv?.stop(); srv = undefined; if (dir) rmSync(dir, { recursive: true, force: true }); dir = ""; });

type S = { cookie: string; csrf: string };
const j = (r: Response) => r.json() as Promise<any>;
const serviceToken = () => readFileSync(join(dir, "data", "service-token"), "utf8").trim();
const call = (who: S | undefined, method: string, path: string, body?: unknown) => fetch(`${srv!.url}${path}`, {
  method, headers: { ...(who ? { cookie: who.cookie, "x-csrf-token": who.csrf } : {}), ...(body !== undefined ? { "content-type": "application/json" } : {}) }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
});
const x = (token: string, method: string, path: string, body?: unknown, device?: string) =>
  fetch(`${srv!.externalUrl!.replace(/\/x\/v1$/, "")}${path}`, { method, headers: { "content-type": "application/json", authorization: `Bearer ${token}`, ...(device ? { "x-orcie-device": device } : {}) }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
const hb = (deviceId: string, extra: Record<string, unknown> = {}) => ({ deviceId, deviceName: "studio", clientVersion: "1.4.0", adapters: [{ name: "codex", output: "codex-jsonl" }], capabilities: ["claim", "progress", "session", "future-thing"], ...extra });
const advance = (ms: number) => fetch(`${srv!.url}/api/test/clock`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${serviceToken()}` }, body: JSON.stringify({ advanceMs: ms }) });
async function boot(client?: { minVersion: string; recommendedVersion: string }) {
  dir = mkdtempSync(join(tmpdir(), "orcie-d1661a-"));
  srv = await startServer({ port: 0, dataDir: join(dir, "data"), testLogin: true, external: { host: "127.0.0.1", port: 0, ...(client ? { client } : {}) } });
}
async function owner(): Promise<S> {
  const r = await fetch(`${srv!.url}/api/test/login`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${serviceToken()}` }, body: JSON.stringify({ as: "owner" }) });
  const cookie = (r.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
  return { cookie, csrf: (await j(await fetch(`${srv!.url}/api/session`, { headers: { cookie } }))).csrfToken as string };
}
async function hire(s: S, name = "remote") {
  const r = await call(s, "POST", "/api/agents/external", { name });
  expect(r.status).toBe(201);
  return j(r) as Promise<{ agent: { id: string; dmId: string }; token: string }>;
}
/** The owner's view of one device, through the admin API (not the test registry). */
async function listed(s: S, deviceId: string) {
  const r = await call(s, "GET", "/api/external/devices?limit=100");
  expect(r.status).toBe(200);
  return ((await j(r)).items as any[]).find((d) => d.deviceId === deviceId);
}

describe("#1661 acceptance audit", () => {
  it("1. register with {deviceId, clientVersion, adapters, capabilities}: the answer names the accepted capabilities and the minimum version", async () => {
    await boot();
    const s = await owner();
    const a = await hire(s);
    const r = await x(a.token, "POST", "/x/v1/hello", hb(randomUUID()));
    expect(r.status).toBe(200);
    const b = await j(r);
    expect(b.accepted).toEqual(["claim", "progress", "session"]);
    for (const c of b.accepted) expect(EXTERNAL_CAPABILITIES as readonly string[]).toContain(c);
    expect(b.minVersion).toBe(EXTERNAL_CLIENT.minVersion);
    expect(b.recommendedVersion).toBe(EXTERNAL_CLIENT.recommendedVersion);
  });

  it("2. below the minimum is refused with upgrade required; below the recommended keeps working with a notice", async () => {
    await boot({ minVersion: "1.2.0", recommendedVersion: "1.4.0" });
    const s = await owner();
    const a = await hire(s);
    const old = randomUUID(), mid = randomUUID();
    const refused = await x(a.token, "POST", "/x/v1/hello", hb(old, { clientVersion: "1.1.9" }));
    expect(refused.status).toBe(426);
    expect(await j(refused)).toMatchObject({ code: "upgrade_required", minVersion: "1.2.0" });
    expect(await listed(s, old)).toMatchObject({ state: "offline", offlineReason: "upgrade_required" });
    const ok = await x(a.token, "POST", "/x/v1/hello", hb(mid, { clientVersion: "1.3.0" }));
    expect(ok.status).toBe(200);
    expect((await j(ok)).notice).toContain("1.4.0");
    // It keeps working: a #1631 call with the header answers and the owner sees "update available".
    expect((await x(a.token, "GET", "/x/v1/inbox?wait=0", undefined, mid)).status).toBe(200);
    expect(await listed(s, mid)).toMatchObject({ state: "online", clientVersion: "1.3.0", updateAvailable: true });
  });

  it("3. heartbeat at most every 30 s; after 3 misses offline with a reason (timeout, token revoked server-side, client exit, upgrade)", async () => {
    expect(EXTERNAL_DEVICE_LIMITS.heartbeatMs).toBeLessThanOrEqual(30_000);
    expect(EXTERNAL_LIMITS.waitMaxSeconds * 1000).toBeLessThanOrEqual(30_000);
    expect(EXTERNAL_DEVICE_LIMITS.onlineMs).toBe(3 * EXTERNAL_DEVICE_LIMITS.heartbeatMs);
    await boot();
    const s = await owner();
    const a = await hire(s);
    const id = randomUUID();
    expect((await x(a.token, "POST", "/x/v1/hello", hb(id))).status).toBe(200);
    await advance(2 * EXTERNAL_DEVICE_LIMITS.heartbeatMs);
    expect((await listed(s, id)).state).toBe("online");
    await advance(EXTERNAL_DEVICE_LIMITS.heartbeatMs);
    expect(await listed(s, id)).toMatchObject({ state: "offline", offlineReason: "timeout" });
    expect((await x(a.token, "POST", "/x/v1/hello", hb(id))).status).toBe(200);
    expect((await x(a.token, "POST", "/x/v1/bye", { deviceId: id, reason: "exit" })).status).toBe(204);
    expect(await listed(s, id)).toMatchObject({ state: "offline", offlineReason: "client_exit" });
    expect((await x(a.token, "POST", "/x/v1/hello", hb(id))).status).toBe(200);
    expect((await x(a.token, "POST", "/x/v1/bye", { deviceId: id, reason: "upgrade" })).status).toBe(204);
    expect(await listed(s, id)).toMatchObject({ state: "offline", offlineReason: "upgrading" });
    expect((await x(a.token, "POST", "/x/v1/hello", hb(id))).status).toBe(200);
    // Token revoked is set by the server alone: the client makes no call after hello.
    expect((await call(s, "DELETE", `/api/agents/${a.agent.id}/token`)).status).toBe(204);
    expect(await listed(s, id)).toMatchObject({ state: "offline", offlineReason: "token_revoked" });
  });

  it("4. heartbeat and lease are the same #1631 /x/v1 claim calls: claim and working keep the device online; there is no heartbeat route", async () => {
    await boot();
    const s = await owner();
    const a = await hire(s);
    const id = randomUUID();
    expect((await x(a.token, "POST", "/x/v1/hello", hb(id))).status).toBe(200);
    await call(s, "POST", `/api/conversations/${a.agent.dmId}/messages`, { text: "work", clientMessageId: "m1" });
    await srv!.idle();
    const c = await j(await x(a.token, "POST", "/x/v1/claim", { conversationId: a.agent.dmId }, id));
    expect(c.claimId).toBeTruthy();
    // 10 minutes of lease renewals only, each past one heartbeat: the device never goes offline.
    for (let t = 0; t < 600_000; t += 60_000) {
      await advance(60_000);
      expect((await x(a.token, "POST", "/x/v1/working", { conversationId: a.agent.dmId, on: true, claimId: c.claimId }, id)).status).toBe(200);
      expect((await listed(s, id)).state).toBe("online");
    }
    // The same renewals without the header do not count: the heartbeat is the header on those calls, nothing else.
    await advance(EXTERNAL_DEVICE_LIMITS.onlineMs - 10_000);
    expect((await x(a.token, "POST", "/x/v1/working", { conversationId: a.agent.dmId, on: true, claimId: c.claimId })).status).toBe(200);
    await advance(20_000);
    expect((await listed(s, id)).state).toBe("offline");
    for (const p of ["/x/v1/heartbeat", "/x/v1/devices/heartbeat"]) expect((await x(a.token, "POST", p, { deviceId: id }, id)).status, p).toBe(404);
  });

  it("5. one device with 3 sessions is listed as one device with 3 sessions", async () => {
    await boot();
    const s = await owner();
    const a = await hire(s);
    const r1 = await j(await call(s, "POST", "/api/rooms", { title: "One", agentIds: [a.agent.id] }));
    const r2 = await j(await call(s, "POST", "/api/rooms", { title: "Two", agentIds: [a.agent.id] }));
    const id = randomUUID();
    const convs = [a.agent.dmId, r1.id, r2.id];
    expect((await x(a.token, "POST", "/x/v1/hello", hb(id, { sessions: convs.map((conversationId) => ({ conversationId, adapter: "codex" })) }))).status).toBe(200);
    const all = (await j(await call(s, "GET", "/api/external/devices"))).items as any[];
    expect(all.filter((d) => d.agentId === a.agent.id)).toHaveLength(1);
    expect(all[0].sessions.map((x: any) => x.conversationId).sort()).toEqual([...convs].sort());
  });

  it("6. the admin API lists devices, versions, online state and last seen with paging, and holds no token, prompt or session text", async () => {
    await boot();
    const s = await owner();
    const a = await hire(s);
    const PROMPT = "planted-prompt-1661audit", TEXT = "planted-session-text-1661audit";
    expect((await call(s, "PATCH", `/api/agents/${a.agent.id}`, { profile: { instructions: PROMPT } })).status).toBe(200);
    await call(s, "POST", `/api/conversations/${a.agent.dmId}/messages`, { text: TEXT, clientMessageId: "m1" });
    await srv!.idle();
    const ids: string[] = [];
    for (let i = 0; i < 3; i++) { const id = randomUUID(); ids.push(id); expect((await x(a.token, "POST", "/x/v1/hello", hb(id, { sessions: [{ conversationId: a.agent.dmId, adapter: "codex" }] }))).status).toBe(200); }
    const c = await j(await x(a.token, "POST", "/x/v1/claim", { conversationId: a.agent.dmId }, ids[0]));
    expect((await x(a.token, "POST", "/x/v1/reply", { conversationId: a.agent.dmId, claimId: c.claimId, text: `${TEXT} reply` }, ids[0])).status).toBe(200);
    const seen: any[] = [];
    let cursor: string | undefined, pages = 0, raw = "";
    do {
      const r = await call(s, "GET", `/api/external/devices?limit=2${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`);
      expect(r.status).toBe(200);
      const t = await r.text();
      raw += t;
      const b = JSON.parse(t);
      seen.push(...b.items);
      cursor = b.nextCursor;
      pages++;
    } while (cursor);
    expect(pages).toBe(2);
    expect(seen.map((d) => d.deviceId).sort()).toEqual([...ids].sort());
    for (const d of seen) {
      for (const k of Object.keys(d)) expect(EXTERNAL_DEVICE_ITEM_KEYS as readonly string[]).toContain(k);
      expect(d).toMatchObject({ clientVersion: "1.4.0", state: "online", lastSeenAt: expect.any(String) });
    }
    for (const planted of [a.token, PROMPT, TEXT]) expect(raw).not.toContain(planted);
    // The Settings page reads the same API and pages by its cursor (its own tests: apps/web/test/settings/fe2-1661-external-devices.test.tsx).
    const section = readFileSync(join(ROOT, "apps/web/src/ExternalDevicesSection.tsx"), "utf8");
    expect(section).toContain("api.externalDevices(cursor)");
    expect(section).toContain("nextCursor");
  });

  it("7. the protocol is documented in English and zh-CN: hello, bye, the header, the version rules and the state table", () => {
    for (const f of ["docs/ops/external-agents-protocol.md", "docs/ops/external-agents-protocol.zh-CN.md"]) {
      const doc = readFileSync(join(ROOT, f), "utf8");
      for (const must of ["POST /x/v1/hello", "POST /x/v1/bye", "X-Orcie-Device", "minVersion", "recommendedVersion", "heartbeatMs", "426", "upgrade_required", "too_many_devices", "rate_limited"]) expect(doc, `${f}: ${must}`).toContain(must);
      for (const reason of ["client_exit", "upgrading", "upgrade_required", "token_revoked", "timeout"]) expect(doc, `${f}: ${reason}`).toMatch(new RegExp(`\\|[^\\n]*\`${reason}\``));
      expect(doc, `${f}: 75 s`).toMatch(/75/);
      for (const key of ["deviceId", "clientVersion", "adapters", "capabilities", "sessions"]) expect(doc, `${f}: ${key}`).toContain(`"${key}"`);
    }
  });
});
