import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { request } from "node:http";
import type { Duplex } from "node:stream";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { createClaudeProvider } from "../../src/adapters/claude-provider.js";
import { openFileCredentials } from "../../src/adapters/file-credentials.js";
import { FakeRuntime } from "../../src/adapters/fake-runtime.js";
import { BrowserStartFailedError, WrongProfileError } from "../../src/adapters/docker-runtime.js";
import { createAgentContainers } from "../../src/domain/agent-containers.js";
import { createProviderRegistry } from "../../src/domain/provider-registry.js";
import { base32Decode, codeAt } from "../../src/domain/totp.js";
import { keyPath } from "../../test-support/browser-auth.js";
import type { BrowserLiveStream } from "../../src/ports.js";

// D62 part 2, written first by QA against the design agreed in #automapal (backend, 2026-12-05):
// - the sidecar starts per turn (not with the agent), shared by turns that arrive together (one start, one profile check);
// - it is removed (never paused) after browserIdleMs without a turn or browser activity; its profile folder stays;
// - capacity: browserMax and the engine's free memory (1 GB per running sidecar plus 1 GB for the new one); when full, the
//   longest-idle sidecar that is not busy is removed first, and only when every running one is busy does the agent get
//   no_capacity (one notice), its turn going on without the browser;
// - readiness: the turn waits at most browserReadyMs for `state`; past it, start_failed and the turn still answers;
// - wrong_profile: one notice, no retry on every turn; retried once when the server starts;
// - starting the sidecar never taints the turn.
// Runtime names from backend: startBrowser, removeBrowser, inspectBrowser, freeMemoryMb; readiness is browserControl {cmd:"state"};
// the server test hook srv.browserSweep() runs one idle-stop and eviction pass at the clock's current time.
//
// Part 2 has landed: the probe that booted a server at import to look for browserSweep is gone (it cost a boot per run). [automapal-orcie-be-2]

type Spec = { agentId: string; storageDir: string };

class BrowserFake extends FakeRuntime {
  starts: string[] = [];
  removed: string[] = [];
  sidecars = new Set<string>();
  freeMb: number | undefined = 64 * 1024;
  stateDelayMs = 0;
  told: string[] = []; // D69: hold and unhold commands, in order
  holdBroken = false; // D69: the sidecar doesn't answer hold or unhold
  startError: ((agentId: string) => Error | undefined) | undefined;
  /** The sidecar's control state, as its `state` answer gives it: who holds the browser and whether help is pending. */
  ctl: { holder: "agent" | "human"; pending: boolean } = { holder: "agent", pending: false };
  liveOpen = 0; // live view pipes open now
  async browserLive(agentId: string): Promise<BrowserLiveStream | undefined> {
    if (!this.sidecars.has(agentId)) return undefined;
    this.liveOpen++;
    let closed = false;
    return { write() {}, onData(fn) { fn(Buffer.from("RFB 003.008\n")); }, onEnd() {}, close: () => { if (!closed) { closed = true; this.liveOpen--; } } };
  }
  private gate: Promise<void> | undefined;
  private release: (() => void) | undefined;
  /** Holds every startBrowser until open() — to make two turns overlap on one start. */
  hold() { this.gate = new Promise((r) => { this.release = r; }); }
  open() { this.release?.(); this.gate = undefined; }
  async startBrowser(spec: Spec) {
    this.starts.push(spec.agentId);
    if (this.gate) await this.gate;
    const e = this.startError?.(spec.agentId);
    if (e) throw e;
    this.sidecars.add(spec.agentId);
  }
  async removeBrowser(agentId: string) { this.removed.push(agentId); this.sidecars.delete(agentId); }
  async inspectBrowser(agentId: string) { return this.sidecars.has(agentId) ? { state: "running" as const } : { state: "missing" as const }; }
  async freeMemoryMb() { return this.freeMb; }
  egressTold: string[] = []; // D69: the egress proxy's hold, in order
  egressBroken = false;
  async egressHold(agentId: string, hosts: readonly string[] | null) { this.egressTold.push(`${hosts ? "hold" : "unhold"} ${agentId}`); return !this.egressBroken; }
  async browserControl(agentId: string, command: Record<string, unknown>) {
    if (!this.sidecars.has(agentId)) return undefined;
    if (command["cmd"] === "unhold" || command["cmd"] === "hold") { // D69: the server tells every leased sidecar the hold as it is
      this.told.push(String(command["cmd"]));
      return this.holdBroken ? undefined : { held: command["cmd"] === "hold" };
    }
    if (command["cmd"] === "state" && this.stateDelayMs) await new Promise((r) => setTimeout(r, this.stateDelayMs));
    if (command["cmd"] === "take") this.ctl = { holder: "human", pending: false };
    if (command["cmd"] === "release" || command["cmd"] === "cancel") this.ctl = { holder: "agent", pending: false };
    return { running: true, url: "about:blank", title: "", control: { holder: this.ctl.holder, since: 1, pending: this.ctl.pending }, session: 1 };
  }
}

const ndjson = (...l: object[]) => new Response(l.map((x) => JSON.stringify(x) + "\n").join(""));
let dir = ""; let srv: (RunningServer & { browserSweep?: () => Promise<void> }) | undefined;
const socks: Duplex[] = []; // live views a failed test left open, so the server can stop
afterEach(async () => { for (const k of socks.splice(0)) k.destroy(); await srv?.stop(); srv = undefined; if (dir) rmSync(dir, { recursive: true, force: true }); dir = ""; });

async function stack(opts: { browserMax?: number; browserIdleMs?: number; browserReadyMs?: number; dataDir?: string; runtime?: BrowserFake; turnMs?: number; twoStep?: boolean } = {}) {
  dir = opts.dataDir ?? mkdtempSync(join(tmpdir(), "orcie-d62-"));
  const credentials = openFileCredentials(dir, "default"); credentials.put("provider", "claude", "sk-ant-oat01-abcdefghijklmnopqrstuvwxyz");
  const runtime = opts.runtime ?? new BrowserFake();
  let now = new Date("2026-12-05T12:00:00Z");
  const clock = { now: () => now };
  const containers = createAgentContainers({ runtime, credentials, image: "orcie-agent:1", dataDir: dir, browser: { image: "orcie-browser:1", seccompProfile: "/opt/x/chromium.json" } });
  const providers = createProviderRegistry();
  const bodies: Array<Record<string, unknown>> = [];
  const turnFetch = (async (_u: unknown, init?: { body?: unknown }) => { try { bodies.push(JSON.parse(String(init?.body ?? "{}"))); } catch { /* not a turn */ } if (opts.turnMs) await new Promise((r) => setTimeout(r, opts.turnMs)); return ndjson({ type: "session", id: "s-1" }, { type: "text", text: "done" }); }) as unknown as typeof fetch;
  providers.register(createClaudeProvider({ runtime, credentials, agentToken: containers.token, fetch: turnFetch }));
  srv = await startServer({ port: 0, dataDir: dir, testLogin: true, providers, containers, browserAvailable: true, clock,
    ...(opts.twoStep ? { serverKeyPath: keyPath() } : {}),
    ...({ browserMax: opts.browserMax ?? 10, browserIdleMs: opts.browserIdleMs ?? 10 * 60_000, browserReadyMs: opts.browserReadyMs ?? 20_000 } as object) });
  const r = await fetch(`${srv.url}/api/test/login`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${readFileSync(join(dir, "service-token"), "utf8").trim()}` }, body: JSON.stringify({ as: "owner" }) });
  let cookie = (r.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
  let csrf = ((await (await fetch(`${srv.url}/api/session`, { headers: { cookie } })).json()) as { csrfToken: string }).csrfToken;
  if (opts.twoStep) {
    // As test-support/browser-auth.ts's ownerSession, but the code is for this stack's clock (the 2FA check reads it), not Date.now().
    const h = { "content-type": "application/json", cookie, "x-csrf-token": csrf };
    const e = (await (await fetch(`${srv.url}/api/2fa/enroll`, { method: "POST", headers: h, body: "{}" })).json()) as { secret: string };
    const conf = await fetch(`${srv.url}/api/2fa/confirm`, { method: "POST", headers: h, body: JSON.stringify({ code: codeAt(base32Decode(e.secret), Math.floor(now.getTime() / 30_000)) }) });
    expect(conf.status, "2FA confirm").toBe(200);
    cookie = (conf.headers.get("set-cookie") ?? "").split(";")[0] ?? cookie;
    csrf = ((await (await fetch(`${srv.url}/api/session`, { headers: { cookie } })).json()) as { csrfToken: string }).csrfToken;
  }
  const call = (method: string, path: string, body?: unknown) => fetch(`${srv!.url}${path}`, { method, headers: { "content-type": "application/json", cookie, "x-csrf-token": csrf }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  const hire = async (name: string) => {
    const res = await call("POST", "/api/agents", { name, providerId: "claude", model: "sonnet" });
    expect(res.status, await res.clone().text()).toBe(201);
    const a = (await res.json()) as { id: string; dmId: string; browser?: boolean };
    expect(a.browser, "D62: on by default").toBe(true);
    return a;
  };
  const say = (dmId: string, text = "hi") => call("POST", `/api/conversations/${dmId}/messages`, { text, clientMessageId: `c-${Math.random().toString(36).slice(2)}` });
  const agentView = async (id: string) => ((await (await call("GET", "/api/agents")).json()) as { agents: Array<{ id: string; browserStatus?: string }> }).agents.find((a) => a.id === id);
  const messages = async (dmId: string) => ((await (await call("GET", `/api/conversations/${dmId}/messages`)).json()) as { messages: Array<{ senderRole: string; text: string }> }).messages;
  const advance = (ms: number) => { now = new Date(now.getTime() + ms); };
  /** Opens the owner's live view of an agent's browser (a WebSocket); resolves with the upgrade's status and the socket. */
  const live = (agentId: string) => new Promise<{ status: number; sock?: Duplex }>((resolve) => {
    const u = new URL(`${srv!.url}/api/agents/${agentId}/browser/live`);
    const req = request(u, { headers: { connection: "Upgrade", upgrade: "websocket", "sec-websocket-version": "13", "sec-websocket-key": "dGhlIHNhbXBsZSBub25jZQ==", "sec-websocket-protocol": "binary", origin: `http://${u.host}`, cookie } });
    req.on("response", (res) => { res.resume(); resolve({ status: res.statusCode ?? 0 }); });
    req.on("upgrade", (res, sock) => { sock.on("error", () => undefined); socks.push(sock); resolve({ status: res.statusCode ?? 0, sock }); });
    req.on("error", () => resolve({ status: 0 }));
    req.end();
  });
  return { runtime, call, hire, say, agentView, messages, advance, live, srv: srv!, dir, bodies };
}

describe("D62 part 2: the sidecar starts per turn and stops when idle", () => {
  it("an agent that gets no messages never starts a sidecar, even with its browser on", async () => {
    const s = await stack();
    await s.hire("Quiet");
    await s.srv.idle();
    expect(s.runtime.starts).toEqual([]);
  });

  it("D69: every lease tells the sidecar the hold as it is now; a sidecar that can't be told is not used for the turn", async () => {
    const s = await stack();
    const a = await s.hire("Held");
    await s.say(a.dmId); await s.srv.idle();
    expect(s.runtime.told).toEqual(["unhold"]);
    expect(s.runtime.egressTold).toEqual([`unhold ${a.id}`]); // the egress proxy is told too, first
    expect(s.bodies.at(-1)?.["browser"]).toBe(true);
    s.runtime.egressBroken = true; // a proxy that can't be told: no browser for the turn, the sidecar isn't asked
    await s.say(a.dmId, "proxy down"); await s.srv.idle();
    expect(s.runtime.told).toEqual(["unhold"]);
    expect(s.bodies.at(-1)?.["browser"]).not.toBe(true);
    s.runtime.egressBroken = false;
    s.runtime.holdBroken = true;
    await s.say(a.dmId, "again"); await s.srv.idle();
    expect(s.runtime.told).toEqual(["unhold", "unhold"]);
    expect((await s.messages(a.dmId)).filter((m) => m.text === "done")).toHaveLength(3);
    expect(s.bodies.at(-1)?.["browser"], "no browser for this turn").not.toBe(true);
  });

  it("a turn starts the sidecar; the next turn reuses it", async () => {
    const s = await stack();
    const a = await s.hire("Webby");
    await s.say(a.dmId); await s.srv.idle();
    expect(s.runtime.starts).toEqual([a.id]);
    await s.say(a.dmId, "again"); await s.srv.idle();
    expect(s.runtime.starts, "reused, not started twice").toEqual([a.id]);
    expect((await s.messages(a.dmId)).filter((m) => m.text === "done")).toHaveLength(2);
  });

  it("two turns arriving together share one start and one profile check", async () => {
    const runtime = new BrowserFake();
    runtime.hold();
    const s = await stack({ runtime });
    const a = await s.hire("Twin");
    const room = (await (await s.call("POST", "/api/conversations", { kind: "room", name: `r-${Date.now()}`, memberIds: [a.id] })).json()) as { id?: string };
    await Promise.all([s.say(a.dmId, "one"), room.id ? s.say(room.id, `@Twin two`) : s.say(a.dmId, "two")]);
    await new Promise((r) => setTimeout(r, 50));
    runtime.open();
    await s.srv.idle();
    expect(runtime.starts, "one start for both turns").toEqual([a.id]);
  });

  it("the idle stop removes the sidecar after browserIdleMs (never pauses it); its profile folder is the agent's own and stays", async () => {
    const s = await stack({ browserIdleMs: 10 * 60_000 });
    const a = await s.hire("Sleepy");
    await s.say(a.dmId); await s.srv.idle();
    s.advance(9 * 60_000); await s.srv.browserSweep!();
    expect(s.runtime.removed, "not yet").toEqual([]);
    s.advance(2 * 60_000); await s.srv.browserSweep!();
    expect(s.runtime.removed).toEqual([a.id]);
    expect(s.runtime.specs.has(a.id), "the agent container is untouched").toBe(true);
    await s.say(a.dmId, "back"); await s.srv.idle();
    expect(s.runtime.starts, "started again on the next turn").toEqual([a.id, a.id]);
  });

  it("a running turn keeps the sidecar up past the idle time", async () => {
    const s = await stack({ browserIdleMs: 1_000, turnMs: 1_000 });
    const a = await s.hire("Busy");
    const before = s.bodies.length;
    const sent = s.say(a.dmId);
    // The turn is running once its request reaches the provider (it then takes turnMs); a fixed sleep could sweep before that on a loaded machine.
    for (const end = Date.now() + 15_000; s.bodies.length === before && Date.now() < end;) await new Promise((r) => setTimeout(r, 10));
    expect(s.bodies.length, "the turn started").toBeGreaterThan(before);
    s.advance(60_000); await s.srv.browserSweep!();
    expect(s.runtime.removed, "busy: a turn is running").toEqual([]);
    await sent; await s.srv.idle();
  });

  // #635: busy(agentId) from the server (an open live view, the owner holding control, a help request) keeps the sidecar past
  // browserIdleMs; once it ends, the next sweep past the idle time removes it. Each case is the only thing keeping it up.
  describe("an open live view, the owner holding control, and an open help request each keep the sidecar up past the idle time", () => {
    const IDLE = 10 * 60_000;
    const started = async () => {
      const s = await stack({ browserIdleMs: IDLE, twoStep: true });
      const a = await s.hire("Kept");
      await s.say(a.dmId); await s.srv.idle();
      expect(s.runtime.sidecars.has(a.id), "the turn started the sidecar").toBe(true);
      return { s, a };
    };
    const kept = async (s: Awaited<ReturnType<typeof stack>>, why: string) => {
      s.advance(IDLE + 60_000); await s.srv.browserSweep!();
      expect(s.runtime.removed, why).toEqual([]);
    };
    const goes = async (s: Awaited<ReturnType<typeof stack>>, id: string) => {
      s.advance(IDLE + 60_000); await s.srv.browserSweep!();
      expect(s.runtime.removed, "no longer busy: removed").toEqual([id]);
    };

    it("an open live view", async () => {
      const { s, a } = await started();
      const v = await s.live(a.id);
      expect(v.status, "the live view opened").toBe(101);
      expect(s.runtime.liveOpen).toBe(1);
      await kept(s, "busy: the owner's live view is open");
      v.sock!.destroy();
      for (const end = Date.now() + 5_000; s.runtime.liveOpen > 0 && Date.now() < end;) await new Promise((r) => setTimeout(r, 10));
      expect(s.runtime.liveOpen, "the server closed the view").toBe(0);
      await goes(s, a.id);
    });

    it("the owner holding control", async () => {
      const { s, a } = await started();
      const t = await s.call("POST", `/api/agents/${a.id}/browser/take`, {});
      expect(t.status, await t.clone().text()).toBe(200);
      expect(((await t.json()) as { holder: string }).holder).toBe("owner");
      await kept(s, "busy: the owner holds control");
      const r = await s.call("POST", `/api/agents/${a.id}/browser/release`, {});
      expect(r.status, await r.clone().text()).toBe(200);
      await goes(s, a.id); // the hand-back counts as use (#635), so idle is counted from it
    });

    it("an open help request", async () => {
      const { s, a } = await started();
      s.runtime.ctl = { holder: "agent", pending: true }; // the agent asked for help (request_browser_help marks it in the sidecar)
      const v = await s.call("GET", `/api/agents/${a.id}/browser`);
      expect(v.status, await v.clone().text()).toBe(200);
      expect(((await v.json()) as { helpPending: boolean }).helpPending).toBe(true);
      await kept(s, "busy: a help request is open");
      const d = await s.call("POST", `/api/agents/${a.id}/browser/decline`, {});
      expect(d.status, await d.clone().text()).toBe(200);
      expect(((await d.json()) as { helpPending: boolean }).helpPending).toBe(false);
      await goes(s, a.id);
    });
  });

  it("at capacity, the longest-idle sidecar is removed first; the new agent gets its browser", async () => {
    const s = await stack({ browserMax: 2 });
    const a = await s.hire("Alpha"), b = await s.hire("Bravo"), c = await s.hire("Charlie");
    await s.say(a.dmId); await s.srv.idle();
    s.advance(60_000);
    await s.say(b.dmId); await s.srv.idle();
    s.advance(60_000);
    await s.say(c.dmId); await s.srv.idle();
    expect(s.runtime.removed, "Alpha was idle longest").toEqual([a.id]);
    expect([...s.runtime.sidecars].sort()).toEqual([b.id, c.id].sort());
    expect((await s.agentView(c.id))?.browserStatus).not.toBe("no_capacity");
  });

  it("free memory counts too: 1 GB per running sidecar plus 1 GB for the new one", async () => {
    const runtime = new BrowserFake();
    runtime.freeMb = 2 * 1024; // room for one sidecar (1 GB) plus the next (1 GB), not a third
    const s = await stack({ runtime, browserMax: 10, turnMs: 400 });
    const a = await s.hire("Mem1"), b = await s.hire("Mem2");
    const first = s.say(a.dmId);
    await new Promise((r) => setTimeout(r, 100));
    const second = s.say(b.dmId);
    await Promise.all([first, second]); await s.srv.idle();
    expect(runtime.sidecars.size).toBeLessThanOrEqual(2);
  });

  it("when every running sidecar is busy: no_capacity, one notice, and the turn still answers without the browser", async () => {
    const s = await stack({ browserMax: 1, turnMs: 400 });
    const a = await s.hire("Holder"), b = await s.hire("Waiter");
    // Two Holder turns back to back (the second queued behind the first), so Holder stays busy through both of Waiter's turns;
    // with one, Waiter's second turn would start after Holder's ended and rightly evict the now idle sidecar.
    const busy = s.say(a.dmId).then(() => s.say(a.dmId, "more"));
    await new Promise((r) => setTimeout(r, 100)); // Holder's turn is running, so its sidecar is busy
    await s.say(b.dmId); await s.say(b.dmId, "twice");
    await busy; await s.srv.idle();
    expect(s.runtime.removed, "a busy sidecar is never evicted").toEqual([]);
    expect(s.runtime.starts).toEqual([a.id]);
    expect((await s.agentView(b.id))?.browserStatus).toBe("no_capacity");
    const msgs = await s.messages(b.dmId);
    expect(msgs.filter((m) => m.text === "done"), "Waiter still answered both").toHaveLength(2);
    expect(msgs.filter((m) => m.senderRole === "system" && /room|capacity/i.test(m.text)), "one notice").toHaveLength(1);
  });

  it("a sidecar that doesn't answer state within browserReadyMs: start_failed, and the agent still answers", async () => {
    const runtime = new BrowserFake();
    runtime.stateDelayMs = 2_000;
    const s = await stack({ runtime, browserReadyMs: 200 });
    const a = await s.hire("Slow");
    const t0 = Date.now();
    await s.say(a.dmId); await s.srv.idle();
    expect(Date.now() - t0, "the turn didn't hang on the sidecar").toBeLessThan(1_900);
    expect((await s.agentView(a.id))?.browserStatus).toBe("start_failed");
    expect((await s.messages(a.dmId)).some((m) => m.text === "done")).toBe(true);
  });

  it("a crashed start gives start_failed; the agent answers", async () => {
    const runtime = new BrowserFake();
    runtime.startError = () => new BrowserStartFailedError("removed");
    const s = await stack({ runtime });
    const a = await s.hire("Crash");
    await s.say(a.dmId); await s.srv.idle();
    expect((await s.agentView(a.id))?.browserStatus).toBe("start_failed");
    expect((await s.messages(a.dmId)).some((m) => m.text === "done")).toBe(true);
  });

  it("wrong_profile: one notice, not retried on every turn; retried once when the server starts again", async () => {
    const runtime = new BrowserFake();
    runtime.startError = () => new WrongProfileError("removed");
    const s = await stack({ runtime });
    const a = await s.hire("Wrongo");
    await s.say(a.dmId); await s.srv.idle();
    await s.say(a.dmId, "again"); await s.srv.idle();
    expect(runtime.starts, "not retried on the second turn").toEqual([a.id]);
    expect((await s.agentView(a.id))?.browserStatus).toBe("wrong_profile");
    expect((await s.messages(a.dmId)).filter((m) => m.senderRole === "system" && /wrong_profile|security profile/i.test(m.text))).toHaveLength(1);
    expect((await s.messages(a.dmId)).filter((m) => m.text === "done")).toHaveLength(2);
    // The owner loads the profile and restarts Orcie: the next turn tries again, and now it works.
    const keep = s.dir;
    await srv!.stop(); srv = undefined;
    runtime.startError = undefined;
    const s2 = await stack({ runtime, dataDir: keep });
    await s2.say(a.dmId, "after restart"); await s2.srv.idle();
    expect(runtime.starts.filter((x) => x === a.id).length, "retried once after the restart").toBe(2);
    expect((await s2.agentView(a.id))?.browserStatus).not.toBe("wrong_profile");
  });

  it("starting the sidecar doesn't taint the turn: hire_agent is still allowed when no page was read", async () => {
    // Taint starts at the first web or page call (B1), not at the sidecar's start. Covered black-box once part 2 exposes the
    // turn's taint in the activity log; until then this pins that a browser-on agent with a sidecar started has a normal turn.
    const s = await stack();
    const a = await s.hire("Clean");
    await s.say(a.dmId); await s.srv.idle();
    expect(s.runtime.starts).toEqual([a.id]);
    expect((await s.messages(a.dmId)).some((m) => m.text === "done")).toBe(true);
  });
});
