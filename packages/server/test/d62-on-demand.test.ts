import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { startServer, type RunningServer } from "../src/adapters/http/server.js";
import { createClaudeProvider } from "../src/adapters/claude-provider.js";
import { openFileCredentials } from "../src/adapters/file-credentials.js";
import { FakeRuntime } from "../src/adapters/fake-runtime.js";
import { BrowserStartFailedError, WrongProfileError } from "../src/adapters/docker-runtime.js";
import { createAgentContainers } from "../src/domain/agent-containers.js";
import { createProviderRegistry } from "../src/domain/provider-registry.js";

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
// Until part 2 lands, the server has no browserSweep and this file is skipped (the probe below), so main stays green.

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
    return { running: true, url: "about:blank", title: "", holder: "agent" };
  }
}

const ndjson = (...l: object[]) => new Response(l.map((x) => JSON.stringify(x) + "\n").join(""));
let dir = ""; let srv: (RunningServer & { browserSweep?: () => Promise<void> }) | undefined;
afterEach(async () => { await srv?.stop(); srv = undefined; if (dir) rmSync(dir, { recursive: true, force: true }); dir = ""; });

async function stack(opts: { browserMax?: number; browserIdleMs?: number; browserReadyMs?: number; dataDir?: string; runtime?: BrowserFake; turnMs?: number } = {}) {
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
    ...({ browserMax: opts.browserMax ?? 10, browserIdleMs: opts.browserIdleMs ?? 10 * 60_000, browserReadyMs: opts.browserReadyMs ?? 20_000 } as object) });
  const r = await fetch(`${srv.url}/api/test/login`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${readFileSync(join(dir, "service-token"), "utf8").trim()}` }, body: JSON.stringify({ as: "owner" }) });
  const cookie = (r.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
  const csrf = ((await (await fetch(`${srv.url}/api/session`, { headers: { cookie } })).json()) as { csrfToken: string }).csrfToken;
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
  return { runtime, call, hire, say, agentView, messages, advance, srv: srv!, dir, bodies };
}

// Probe: part 2 adds srv.browserSweep(). Without it the whole file is skipped (tests first, D62 part 2 not built yet).
const PART2 = await (async () => {
  const d = mkdtempSync(join(tmpdir(), "orcie-d62-probe-"));
  try { const s = await startServer({ port: 0, dataDir: d, testLogin: true }); const has = typeof (s as { browserSweep?: unknown }).browserSweep === "function"; await s.stop(); return has; }
  finally { rmSync(d, { recursive: true, force: true }); }
})();

describe.skipIf(!PART2)("D62 part 2: the sidecar starts per turn and stops when idle", () => {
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
    const s = await stack({ browserIdleMs: 1_000, turnMs: 300 });
    const a = await s.hire("Busy");
    const sent = s.say(a.dmId);
    await new Promise((r) => setTimeout(r, 150)); // the turn is running
    s.advance(60_000); await s.srv.browserSweep!();
    expect(s.runtime.removed, "busy: a turn is running").toEqual([]);
    await sent; await s.srv.idle();
  });

  it.todo("an open live view, the owner holding control, and an open help request each keep the sidecar up past the idle time (needs a 2FA-enrolled owner in the harness)");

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
