// #195 acceptance audit (host Mac agents linked to a tmux session the owner already runs), one test per criterion of the
// issue, automapal-orcie-be's gap comment and be-4's close-out. A met criterion is a plain `it`; a gap is `it.fails` with the
// reason. Design: GAPS.md §1 Agents, docs/spec/08 (hire-where-link). [automapal-orcie-be-2]
// Not a test: the real Mac run against a live tmux session with Claude Code in it is the commander's walk; the runner here is a
// scripted tmux, so nothing below can stand in for it.
import { mkdirSync, readdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { FakeProvider } from "../../src/adapters/fake-provider.js";
import { openFileCredentials } from "../../src/adapters/file-credentials.js";
import { createProviderRegistry } from "../../src/domain/provider-registry.js";
import { createTmuxBridge, isClaudeCommand, linkableName, listTmuxSessions, runHostTurn, type HostRunner } from "../../src/domain/host-agents.js";
import { createHostWiring } from "../../src/adapters/host-wiring.js";
import { ownerSession } from "../../test-support/browser-auth.js";

const ROOT = join(__dirname, "../../../..");
const ok = (stdout = "") => ({ code: 0, stdout, stderr: "" });
const no = { code: 1, stdout: "", stderr: "" };

/** A scripted tmux: `live` sessions exist, every pane runs `pane.v`; every call recorded (without the leading -u). */
function fakeTmux(live: string[]) {
  const pane = { v: "claude", folders: {} as Record<string, string> };
  const calls: string[][] = []; const raw: string[] = []; const sessions = new Set(live);
  const runner: HostRunner = {
    async run(cmd, args0) {
      raw.push(args0[0] ?? "");
      const a = args0[0] === "-u" ? args0.slice(1) : [...args0];
      calls.push([cmd, ...a]);
      const name = (a[a.indexOf("-t") + 1] ?? "").replace(/^=/, "").replace(/:.*$/, "");
      if (a[0] === "has-session") return sessions.has(name) ? ok() : no;
      if (a[0] === "capture-pane") return ok("❯ \n");
      if (a[0] === "display-message") return ok(`${pane.v}\n`);
      if (a[0] === "list-sessions") return ok([...sessions].map((s) => a[a.indexOf("-F") + 1]!.replace("#{session_name}", s).replace("#{session_windows}", "1").replace("#{session_attached}", "1").replace("#{pane_current_command}", "claude").replace("#{pane_current_path}", pane.folders[s] ?? `/Users/o/${s}`)).join("\n"));
      if (a[0] === "load-buffer" || a[0] === "paste-buffer" || a[0] === "send-keys") return ok();
      return no;
    },
  };
  return { runner, calls, raw, sessions, pane };
}
const touched = (calls: string[][], verbs: string[]) => calls.filter((c) => verbs.includes(c[1] ?? ""));
const typed = (calls: string[][]) => touched(calls, ["load-buffer", "paste-buffer", "send-keys"]);

const cleanup: string[] = []; let srv: RunningServer | undefined;
afterEach(async () => { await srv?.stop(); srv = undefined; for (const d of cleanup.splice(0)) rmSync(d, { recursive: true, force: true }); });
const tmp = (p: string) => { const d = mkdtempSync(join(tmpdir(), p)); cleanup.push(d); return d; };

/** The real server with the real host wiring on a scripted tmux; the owner's sessions all run Claude in ~/site unless told. */
async function boot(names: string[], folders: Record<string, string> = {}) {
  const dir = tmp("d195a-"); const home = tmp("d195ah-");
  mkdirSync(join(home, "site"), { recursive: true }); mkdirSync(join(home, "other"), { recursive: true });
  const providers = createProviderRegistry(); providers.register(new FakeProvider("claude"));
  openFileCredentials(dir, "default").put("provider", "claude", "test-login-not-a-secret");
  const f = fakeTmux(names);
  const list = async () => [...f.sessions].filter(linkableName).map((name) => ({ name, windows: 1, attached: true, command: f.pane.v, folder: join(home, folders[name] ?? "site") }));
  srv = await startServer({ port: 0, dataDir: dir, testLogin: true, providers, hrProviderId: "claude", hostHome: home,
    hostAgents: { claude: "/opt/claude", node: "/opt/node", tmux: "tmux", runner: f.runner }, hostTmux: { list } });
  const { cookie, csrf } = await ownerSession(srv.url, dir, true);
  const call = (method: string, path: string, body?: unknown) => fetch(`${srv!.url}${path}`, { method, headers: { "content-type": "application/json", cookie, "x-csrf-token": csrf }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const code = async (r: Response) => [r.status, ((await r.json().catch(() => ({}))) as { code?: string }).code];
  const audits = async (kind: string) => ((await (await call("GET", `/api/audit?kind=${kind}`)).json()) as { entries: Array<{ detail?: string }> }).entries;
  const link = async (session: string, name: string) => (await (await call("POST", "/api/host/links", { session, name })).json()) as { id: string; dmId: string; name: string; host?: { tmuxSession?: string; noHook?: boolean } };
  const sessionsList = async () => ((await (await call("GET", "/api/host/tmux-sessions")).json()) as { sessions: Array<{ name: string; linkedTo?: string }> }).sessions;
  const view = async (id: string) => ((await (await call("GET", "/api/agents")).json()) as { agents: Array<{ id: string; host?: { tmuxSession?: string; noHook?: boolean; state?: string } }> }).agents.find((a) => a.id === id);
  const say = (dmId: string, text: string) => call("POST", `/api/conversations/${dmId}/messages`, { text, clientMessageId: `m${++msgs}` });
  return { f, dir, home, call, code, audits, link, sessionsList, view, say };
}
let msgs = 0;
const until = async (f: () => boolean | Promise<boolean>, ms = 10_000) => { const end = Date.now() + ms; while (Date.now() < end) { if (await f()) return; await new Promise((r) => setTimeout(r, 50)); } throw new Error("timed out"); };

/** The real host wiring alone, linked to `work` for agent "ag". */
function wiring(f: ReturnType<typeof fakeTmux>, linked: Record<string, string | undefined> = { ag: "work" }) {
  const dir = tmp("d195aw-"); const audits: string[] = [];
  const w = createHostWiring({ dataDir: dir, cfg: { claude: "/c", node: "/n", runner: f.runner }, enabled: () => true,
    agent: () => ({ folder: "/Users/o/site", model: "m", webAllowed: false }), credential: () => undefined, baseUrl: () => "", hookUrl: () => "",
    linked: (id) => linked[id], audit: (kind) => { audits.push(kind); } });
  const turn = async (id = "ag") => { for await (const _ of w.provider.runTurn({ agentId: id, prompt: "hi" } as never)) void _; };
  return { w, audits, turn, dir };
}

describe("#195 acceptance audit [automapal-orcie-be-2]", () => {
  it("1. GET /api/host/tmux-sessions lists the owner's sessions, never Orcie's own orcie-* ones, only while host agents are on, with linkedTo", async () => {
    expect((await listTmuxSessions(fakeTmux(["work", "orcie-ag_1", "a;b", "dev.2"]).runner)).map((s) => s.name)).toEqual(["work", "dev.2"]);
    const g = await boot(["work"]);
    expect(await g.code(await g.call("GET", "/api/host/tmux-sessions"))).toEqual([409, "host_agents_off"]);
    expect((await g.call("PUT", "/api/safety/host-agents", { on: true })).status).toBe(200);
    expect(await g.sessionsList()).toEqual([{ name: "work", windows: 1, attached: true, command: "claude", folder: join(g.home, "site") }]);
    const a = await g.link("work", "Mac");
    expect((await g.sessionsList())[0]?.linkedTo).toBe(a.id);
  });

  it("2. POST /api/host/links validates the name, the session's existence, Claude in the pane and the folder; one link per session; audited host.linked", async () => {
    const g = await boot(["work", "shared1", "shared2"], { shared1: "other", shared2: "other" });
    expect((await g.call("PUT", "/api/safety/host-agents", { on: true })).status).toBe(200);
    for (const session of ["orcie-x", "a;b", "=work", "", 7]) expect(await g.code(await g.call("POST", "/api/host/links", { session, name: "Mac" })), String(session)).toEqual([400, "bad_session"]);
    expect(await g.code(await g.call("POST", "/api/host/links", { session: "gone", name: "Mac" }))).toEqual([409, "tmux_session_gone"]);
    expect(await g.code(await g.call("POST", "/api/host/links", { session: "shared1", name: "Mac" }))).toEqual([409, "tmux_folder_shared"]);
    const a = await g.link("work", "Mac");
    expect(a.host?.tmuxSession).toBe("work");
    expect(await g.code(await g.call("POST", "/api/host/links", { session: "work", name: "Mac2" }))).toEqual([409, "tmux_session_linked"]);
    expect((await g.audits("host.linked")).map((e) => e.detail)).toEqual(["work"]);
    g.f.pane.v = "zsh";
    expect(await g.code(await g.call("POST", "/api/host/links", { session: "shared2", name: "Mac3" }))).toEqual([409, "tmux_not_claude"]);
  });

  it("3. Orcie never starts, restarts or kills a linked session: Restart, host-unlink and lay-off leave it running, each let-go audited host.unlinked", async () => {
    const g = await boot(["work"]);
    expect((await g.call("PUT", "/api/safety/host-agents", { on: true })).status).toBe(200);
    const a = await g.link("work", "Mac");
    expect((await g.call("POST", `/api/agents/${a.id}/restart`, {})).status).toBe(200);
    expect((await g.call("POST", `/api/agents/${a.id}/host-unlink`, {})).status).toBe(200);
    const b = await g.link("work", "Mac Two"); // unlink freed the session
    expect((await g.call("POST", `/api/agents/${b.id}/layoff`, { confirm: "Mac Two" })).status).toBe(200);
    expect((await g.audits("host.unlinked")).map((e) => e.detail)).toEqual(["work", "work"]);
    expect((await g.sessionsList())[0]?.linkedTo).toBeUndefined(); // lay-off frees the name too
    expect(touched(g.f.calls, ["new-session", "kill-session", "respawn-pane", "kill-server"])).toEqual([]);
    expect(g.f.sessions.has("work")).toBe(true);
  }, 30_000);

  it("4. a vanished session reads as stopped, is audited host.link_lost and is never relaunched", async () => {
    const f = fakeTmux(["work"]); const { w, audits } = wiring(f);
    expect(await w.sessions.start("ag")).toBe("running");
    f.sessions.delete("work");
    expect(await w.sessions.check("ag")).toBe("stopped");
    expect(audits).toContain("host.link_lost");
    expect(await w.sessions.start("ag")).toBe("stopped"); // a turn or Restart only looks again
    expect(touched(f.calls, ["new-session"])).toEqual([]);
    f.sessions.add("work"); // the owner brought it back: the next start attaches again
    expect(await w.sessions.start("ag")).toBe("running");
  });

  it("5. a turn types into the stored session by exact name (every tmux call with -u), and a pane not running Claude is refused with nothing typed", async () => {
    const g = await boot(["work"]);
    expect((await g.call("PUT", "/api/safety/host-agents", { on: true })).status).toBe(200);
    const a = await g.link("work", "Mac");
    expect((await g.say(a.dmId, "hello")).status).toBe(201);
    await until(() => touched(g.f.calls, ["paste-buffer"]).length > 0);
    const targets = g.f.calls.filter((c) => c.includes("-t")).map((c) => c[c.indexOf("-t") + 1]!);
    expect(targets.length).toBeGreaterThan(0);
    expect(targets.every((t) => t === "=work" || t.startsWith("=work:"))).toBe(true);
    expect(g.f.raw.every((x) => x === "-u")).toBe(true);
    expect(["claude", "claude.exe", "2.1.3"].map(isClaudeCommand)).toEqual([true, true, true]);
    expect(["zsh", "bash", "node", "claude.sh"].map(isClaudeCommand)).toEqual([false, false, false, false]);
    const f = fakeTmux(["work"]); f.pane.v = "zsh";
    const bridge = createTmuxBridge({ runner: f.runner, tempFile: { write: () => "/tmp/x", remove: () => undefined }, sleep: async () => undefined, sessionOf: () => "work" });
    expect(await runHostTurn({ bridge, transcript: () => ({ path: "", text: "" }), now: () => 0, sleep: async () => undefined }, "ag", "rm -rf ~", 1000)).toEqual({ ok: false, reason: "not_claude" });
    expect(typed(f.calls)).toEqual([]);
    // The reply is read from the owner's own Claude config, where their session keeps its transcript.
    expect(readFileSync(join(ROOT, "packages/server/src/adapters/host-wiring.ts"), "utf8")).toMatch(/d\.linked\?\.\(agentId\)\s*\?\s*readTranscript\(d\.claudeHome \?\? join\(homedir\(\), "\.claude"\)/);
  }, 30_000);

  it("6. a linked session has no Orcie hook: the agent view says noHook, no Orcie launch (hook settings) is written, and hire shows the link warning", async () => {
    const f = fakeTmux(["work"]); const { w, dir } = wiring(f);
    expect(await w.sessions.start("ag")).toBe("running");
    expect(readdirSync(join(dir, "host-agents", "ag"), { recursive: true }).sort()).toEqual(["config", "tmp"]); // launch() (config seed, --settings file with the PreToolUse hook) never ran: only the empty private folders
    const g = await boot(["work"]);
    expect((await g.call("PUT", "/api/safety/host-agents", { on: true })).status).toBe(200);
    const a = await g.link("work", "Mac");
    expect((await g.view(a.id))?.host).toMatchObject({ tmuxSession: "work", noHook: true });
    const hire = readFileSync(join(ROOT, "apps/web/src/HireForm.tsx"), "utf8");
    expect(hire).toMatch(/data-testid="hire-host-warn">\{tr\(link \? "hire\.linkWarn"/);
    expect(readFileSync(join(ROOT, "apps/web/src/HostAgent.tsx"), "utf8")).toContain(`data-testid="host-agent-nohook"`);
  }, 30_000);

  it("7. the same-folder check repeats at every turn: each is refused with nothing typed, audited host.folder_shared, and flagged on the agent", async () => {
    const f = fakeTmux(["work", "other"]); f.pane.folders = { work: "/Users/o/site", other: "/Users/o/site" };
    const { w, audits, turn } = wiring(f);
    await expect(turn()).rejects.toThrow(/same folder/);
    await expect(turn()).rejects.toThrow(/same folder/);
    expect(typed(f.calls)).toEqual([]);
    expect(audits.filter((k) => k === "host.folder_shared")).toHaveLength(2);
    expect(w.sessions.attention!("ag")).toBe("folder_shared");
  });

  it("8. after host-unlink the agent is a normal host agent again: its next turn starts Orcie's own orcie-<id> session", async () => {
    const g = await boot(["work"]);
    expect((await g.call("PUT", "/api/safety/host-agents", { on: true })).status).toBe(200);
    const a = await g.link("work", "Mac");
    expect((await g.call("POST", `/api/agents/${a.id}/host-unlink`, {})).status).toBe(200);
    expect((await g.view(a.id))?.host?.tmuxSession).toBeUndefined();
    expect((await g.say(a.dmId, "hello")).status).toBe(201);
    await until(() => touched(g.f.calls, ["new-session"]).length > 0);
    const s = touched(g.f.calls, ["new-session"])[0]!;
    expect(s[s.indexOf("-s") + 1]).toBe(`orcie-${a.id}`);
    expect(touched(g.f.calls, ["kill-session"]).filter((c) => c.includes("=work"))).toEqual([]);
  }, 30_000);

  it("9. docs: GAPS.md lists #195 done in code with its test, and spec 08 describes the link hire", () => {
    const gaps = readFileSync(join(ROOT, "docs/GAPS.md"), "utf8");
    expect(gaps).toMatch(/\| Host Mac agents linked from tmux sessions \| done in code, Mac run pending \(\[automapal-orcie-be\], #195\)[^\n]*`d195-tmux-link\.test\.ts`/);
    const spec = readFileSync(join(ROOT, "docs/spec/08-clients-web-and-mobile.md"), "utf8");
    expect(spec).toContain("#195: also `hire-where-link` \"Link an existing tmux session\"");
    expect(spec).toContain("`tmux_session_linked` and `tmux_session_gone` (409)");
  });
});
