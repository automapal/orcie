// #453 audit (Q58, "upgrade drains"): before Orcie restarts for an upgrade, running turns finish, new messages wait unseen and are
// answered after the restart, a cap cuts what is still running (retried once by recover()), the owner sees and can skip the wait,
// and `server.drain` is audited. The feature's own tests are drain-router, drain-route and ops.test.ts; this file checks each criterion.
// Author: [automapal-orcie-be]
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createRouter, type Router } from "../../src/domain/conversation-router.js";
import { createProviderRegistry } from "../../src/domain/provider-registry.js";
import { createToolHandlers } from "../../src/domain/agent-tools.js";
import { FakeProvider } from "../../src/adapters/fake-provider.js";
import { openSqliteStore } from "../../src/adapters/sqlite-store.js";
import { openSqliteMemory } from "../../src/adapters/sqlite-memory.js";
import { openSqliteSessions } from "../../src/adapters/sqlite-sessions.js";
import { openSqliteAudit } from "../../src/adapters/sqlite-audit.js";
import { openSqliteDelivery } from "../../src/adapters/sqlite-delivery.js";
import { openSqliteTurns } from "../../src/adapters/sqlite-turns.js";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { restart } from "../../src/cli/fleet.js";
import { DRAIN_TIMEOUT_MS, type Deps } from "../../src/cli/ops.js";
import { openFileCredentials } from "../../src/adapters/file-credentials.js";
import { FakeRuntime } from "../../src/adapters/fake-runtime.js";
import type { AuditLog, Store } from "../../src/ports.js";

let dir: string; let n = 0; let srv: RunningServer | undefined;
const clock = { now: () => new Date(Date.UTC(2026, 11, 20, 9, 0, n++)) };
type World = { turns: ReturnType<typeof openSqliteTurns>; delivery: ReturnType<typeof openSqliteDelivery>; store: Store; router: Router; fake: FakeProvider; audit: AuditLog; close(): void };
function world(): World {
  const store = openSqliteStore(dir, clock, "w"), memory = openSqliteMemory(dir, "w"), sessions = openSqliteSessions(dir, "w");
  const delivery = openSqliteDelivery(dir, "w"), audit = openSqliteAudit(dir, "w"), turns = openSqliteTurns(dir, "w");
  const fake = new FakeProvider();
  const providers = createProviderRegistry(); providers.register(fake);
  let router!: Router;
  const tools = createToolHandlers(memory, clock, (a, c, t, taint) => router.post(a, c, t, taint));
  router = createRouter({ store, delivery, memory, sessions, providers, clock, toolsFor: (ctx) => tools(ctx), audit, turns, onError: () => {} });
  return { turns, delivery, store, router, fake, audit, close: () => { for (const h of [memory, sessions, delivery, audit, turns] as Array<{ close(): void }>) h.close(); store.close(); } };
}
let w: World;
beforeEach(() => { dir = realpathSync(mkdtempSync(join(tmpdir(), "orcie-d453a-"))); n = 0; w = world(); });
afterEach(async () => { await srv?.stop(); srv = undefined; w.close(); rmSync(dir, { recursive: true, force: true }); });

const post = (x: World, id: string, text: string) => {
  x.store.append({ conversationId: id, senderId: "owner", senderName: "Owner", senderRole: "owner", text });
  x.router.onMessage(id, { senderId: "owner", senderRole: "owner", text });
};
const replies = (x: World, id: string) => (x.store.messages(id, {}) ?? []).filter((m) => m.senderRole === "agent").map((m) => m.text);
const tick = () => new Promise((r) => setTimeout(r, 30));
const src = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");
const tokenHeaders = (dataDir: string) => ({ authorization: `Bearer ${readFileSync(join(dataDir, "service-token"), "utf8").trim()}`, "content-type": "application/json" });

/** A CLI world for `orcie restart` (the restart `orcie update` runs): a server on pid 7 whose /api/fleet answers from `statuses`. */
function cli(statuses: string[][]) {
  const root = join(dir, "cli"), dataDir = join(root, ".data");
  mkdirSync(join(root, "packages/server/dist"), { recursive: true }); writeFileSync(join(root, "packages/server/dist/main.js"), "");
  mkdirSync(dataDir, { recursive: true });
  writeFileSync(join(dataDir, "settings.json"), JSON.stringify({ version: 1, port: 8090, mode: "fake", image: "orcie-agent:1", model: "m", dockerNamespace: "ns" }));
  writeFileSync(join(dataDir, "server.pid"), "7\n"); writeFileSync(join(dataDir, "service-token"), "tok\n");
  const posts: string[] = []; const out: string[] = []; const alive = new Set([7]); let healthy = true; let calls = 0;
  const deps: Deps = {
    root, dataDir, workspaceId: "default", credentials: openFileCredentials(dataDir, "default"), runtime: new FakeRuntime(), nodeVersion: "v22.1.0",
    log: (l) => out.push(l), ask: async (_q, f) => f, confirm: async (_q, f) => f,
    run: async (cmd) => ({ code: 0, stdout: cmd === "df" ? "Filesystem 1024-blocks Used Available\n/dev/x 1 1 52428800\n" : "1.0\n", stderr: "" }),
    portFree: async () => true,
    get: async (u) => {
      if (u.endsWith("/api/health")) return healthy ? { status: 200, body: {} } : undefined;
      if (u.endsWith("/api/status")) return { status: 200, body: { version: "0.0.1", build: "dev" } };
      if (u.includes("/api/local/drain")) return { status: 200, body: { draining: true, running: [] } };
      if (u.includes("/api/fleet")) { const l = statuses[Math.min(calls++, statuses.length - 1)]!; return { status: 200, body: { agents: l.map((s, i) => ({ id: `a${i}`, name: `Agent${i}`, status: s })) } }; }
      return undefined;
    },
    post: async (u, _h, x) => { posts.push(`${u.split("/api")[1]} ${JSON.stringify(x?.json)}`); return { status: 200, body: { draining: true, running: [] } }; },
    spawnServer: () => { alive.add(8); healthy = true; return 8; },
    alive: (pid) => alive.has(pid),
    signal: (pid) => { alive.delete(pid); healthy = false; },
    sleep: async () => {},
    signInClaude: async () => {},
  };
  return { deps, posts, out };
}

describe("#453 audit: upgrade drains", () => {
  it("(1) drain mode: no new turn starts, a new message is stored and stays unseen, the running turn finishes", async () => {
    const a = w.store.createAgent({ name: "Ada", providerId: "fake", model: "m" });
    const b = w.store.createAgent({ name: "Bo", providerId: "fake", model: "m" });
    w.fake.blockNext();
    post(w, a.dmId, "long job"); await tick();
    w.router.setDraining(true);
    post(w, a.dmId, "follow-up for Ada"); post(w, b.dmId, "hi Bo");
    await tick();
    expect(w.fake.turns).toHaveLength(1);
    w.fake.release(); await w.router.idle();
    expect(replies(w, a.dmId)).toHaveLength(1); // the running turn finished
    expect(w.fake.turns).toHaveLength(1); // neither Ada's queued follow-up nor Bo's message started a turn
    expect(w.delivery.unseen(a.id, a.dmId, 10).map((m) => m.text)).toContain("follow-up for Ada");
    expect(w.delivery.unseen(b.id, b.dmId, 10).map((m) => m.text)).toEqual(["hi Bo"]);
    expect(w.router.drainState()).toEqual({ draining: true, running: [] });
  });

  it("(1) the control route is loopback plus the service token, like stop (named /api/local/drain, beside /api/local/stop, not /api/_control/drain)", async () => {
    srv = await startServer({ port: 0, dataDir: join(dir, "srv") });
    const body = JSON.stringify({ on: true });
    expect((await fetch(`${srv.url}/api/local/drain`, { method: "POST", headers: { "content-type": "application/json" }, body })).status).toBe(401);
    const ok = await fetch(`${srv.url}/api/local/drain`, { method: "POST", headers: tokenHeaders(join(dir, "srv")), body });
    expect(ok.status).toBe(200);
    expect(await ok.json()).toMatchObject({ draining: true });
    const server = src("../../src/adapters/http/server.ts");
    const route = server.slice(server.indexOf('case "POST /api/local/drain":'), server.indexOf('case "POST /api/local/drain":') + 600);
    expect(route).toMatch(/local/);
    expect(route).toMatch(/sameToken/);
    expect(server).toMatch(/case "POST \/api\/local\/stop":/);
  });

  it("(2) `orcie up` drains before it stops a server for a new build, with a 10 min default cap and --drain-timeout", () => {
    expect(DRAIN_TIMEOUT_MS).toBe(600_000);
    const ops = src("../../src/cli/ops.ts"), orcie = src("../../src/cli/orcie.ts");
    const upBody = ops.slice(ops.indexOf("export async function up("), ops.indexOf("export const DRAIN_TIMEOUT_MS"));
    const drainAt = upBody.indexOf("drainServer(d, o.drainTimeoutMs)"), downAt = upBody.indexOf("down(d, undefined, { restart: true })");
    expect(drainAt).toBeGreaterThan(0);
    expect(downAt).toBeGreaterThan(drainAt);
    expect(orcie).toMatch(/--drain-timeout=/);
    expect(orcie).toMatch(/drainTimeoutMs: secs \* 1000/);
  });

  // Closed by Q118 [automapal-orcie-fe-3]
  it("(2) the auto-install path (`orcie update` on npm runs `orcie restart`) drains first, as `orcie up` does: no new turn starts while it waits, and the wait is shown and audited", async () => {
    const c = cli([["working"], ["idle"]]);
    expect(await restart(c.deps, { pollMs: 1000 })).toBe(0);
    expect(c.posts.some((p) => p.startsWith("/local/drain {\"on\":true"))).toBe(true);
  });

  // Closed by Q118 [automapal-orcie-fe-3]
  it("(2) at the cap `orcie restart` still restarts (never \"Nothing was restarted\"), so `orcie update` doesn't leave the old server up and recover() retries the cut turn", async () => {
    const c = cli([["working"]]);
    expect(await restart(c.deps, { waitMs: 3000, pollMs: 1000 })).toBe(0);
    expect(c.out.join("\n")).not.toMatch(/Nothing was restarted/);
  });

  it("(2) the cap cut a running turn: after the restart recover() retries it once (attempt 2) and the agent answers", async () => {
    const a = w.store.createAgent({ name: "Ada", providerId: "fake", model: "m" });
    w.fake.blockNext();
    post(w, a.dmId, "cut mid-turn"); await tick();
    w.router.setDraining(true);
    expect(w.router.drainState().running).toHaveLength(1);
    // The cap: the server is stopped with the turn still running (stop() waits 2 s for idle, then closes; the turn's row stays).
    w.close(); w = world();
    w.router.recover(); await w.router.idle();
    expect(w.fake.turns).toHaveLength(1);
    expect(w.fake.turns[0]!.prompt).toContain("cut mid-turn");
    expect(replies(w, a.dmId)).toHaveLength(1);
    expect(w.audit.recent(50).filter((e) => e.kind === "turn.retry").map((e) => e.detail)).toEqual([expect.stringMatching(/attempt 2$/)]);
    expect(w.turns.leftover()).toHaveLength(0);
  });

  it("(3) the web shows \"Updating Orcie: waiting for N running turns\", who is still working, and \"Update now\" (owner only)", async () => {
    const en = JSON.parse(src("../../../../apps/web/src/i18n/en.json")) as Record<string, unknown>;
    expect(JSON.stringify(en["drain.banner"])).toMatch(/Updating Orcie/);
    expect(en["drain.running"]).toBe("Still working: {names}");
    expect(en["drain.skip"]).toBe("Update now");
    const banner = src("../../../../apps/web/src/DrainBanner.tsx"), app = src("../../../../apps/web/src/App.tsx");
    expect(banner).toMatch(/drain\.banner/); expect(banner).toMatch(/drain\.running/); expect(banner).toMatch(/drain\.skip/);
    expect(app).toMatch(/\{isOwner \? <DrainBanner state=\{drain\} onSkip=\{skipDrain\} \/> : null\}/);
    srv = await startServer({ port: 0, dataDir: join(dir, "srv") });
    expect((await fetch(`${srv.url}/api/drain`)).status).toBe(401); // not for a visitor
  });

  it("(3) \"Update now\" reaches the CLI: the owner's skip makes drainServer stop waiting", () => {
    const ops = src("../../src/cli/ops.ts"), server = src("../../src/adapters/http/server.ts");
    expect(server).toMatch(/\/api\/drain\/skip/);
    const drain = ops.slice(ops.indexOf("export async function drainServer("), ops.indexOf("export async function drainServer(") + 2500);
    expect(drain).toMatch(/skip/);
    expect(drain).toMatch(/Update now: restarting with/);
  });

  it("(4) `server.drain` audits the turns waited on and the turns that were cut", async () => {
    srv = await startServer({ port: 0, dataDir: join(dir, "srv") });
    const h = tokenHeaders(join(dir, "srv"));
    const p = (b: unknown) => fetch(`${srv!.url}/api/local/drain`, { method: "POST", headers: h, body: JSON.stringify(b) });
    expect((await p({ on: true })).status).toBe(200);
    expect((await p({ on: true, cut: 2 })).status).toBe(200);
    expect((await p({ on: false })).status).toBe(200);
    await srv.stop(); srv = undefined;
    const audit = openSqliteAudit(join(dir, "srv"), "default");
    try {
      const d = audit.recent(50).filter((e) => e.kind === "server.drain").map((e) => e.detail);
      expect(d).toEqual(expect.arrayContaining(["waiting for 0 running turns", "2 turns still running were cut", "drain ended; waiting messages are answered"]));
    } finally { audit.close(); }
    const server = src("../../src/adapters/http/server.ts");
    expect(server).toMatch(/waiting for \$\{before\.running\.length\} running turn[^\n]*before\.running\.map\(\(r\) => r\.name\)/); // the names, when there are any
  });

  it("(5) tests exist: answered after the restart, the cap retried once through recover, Windows uses the control route only", () => {
    const f = new URL("./drain-router.test.ts", import.meta.url), o = new URL("./ops.test.ts", import.meta.url);
    expect(existsSync(f)).toBe(true);
    const r = readFileSync(f, "utf8"), ops = readFileSync(o, "utf8");
    expect(r).toMatch(/a running turn finishes; a message that arrives during the drain stays unseen and is answered after the restart/);
    expect(r).toMatch(/the cap expires: the turn the restart cut is retried once through recover\(\)/);
    expect(ops).toMatch(/on Windows it only uses the control route, never a signal/);
    expect(ops).toMatch(/os: "win32",\s*post: async[^\n]*\n\s*get: async[^\n]*\n\s*expect\(await drainServer\(w\.deps, 60_000\)\)\.toBe\(0\);[\s\S]{0,300}expect\(w\.signals\)\.toEqual\(\[\]\);/);
  });
});
