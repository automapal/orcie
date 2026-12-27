// #195 Link a host agent to a tmux session the owner already runs (Author: automapal-orcie-be). Orcie never starts, restarts or kills
// such a session; a vanished one reads as stopped and is not recreated; the link is exclusive and never one of Orcie's own sessions.
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { FakeProvider } from "../../src/adapters/fake-provider.js";
import { openFileCredentials } from "../../src/adapters/file-credentials.js";
import { createProviderRegistry } from "../../src/domain/provider-registry.js";
import { createHostSessions, createTmuxBridge, runHostTurn, isClaudeCommand, linkableName, listTmuxSessions, type HostRunner, type HostSessions, type TmuxSessionInfo } from "../../src/domain/host-agents.js";
import { createHostWiring } from "../../src/adapters/host-wiring.js";
import { ownerSession } from "../../test-support/browser-auth.js";

const ok = (stdout = "") => ({ code: 0, stdout, stderr: "" });
const no = { code: 1, stdout: "", stderr: "" };

function fakeTmux(live: string[]) {
  const pane = { v: "claude", n: 0, quitAfter: Infinity, folders: {} as Record<string, string> };
  const raw: string[] = []; const calls: string[][] = []; const sessions = new Set(live);
  const runner: HostRunner = {
    async run(cmd, args0) { const args = args0[0] === "-u" ? args0.slice(1) : args0; raw.push(args0[0] ?? "");
      calls.push([cmd, ...args]);
      const a = [...args]; const name = (a[a.indexOf("-t") + 1] ?? "").replace(/^=/, "").replace(/:$/, "");
      if (a[0] === "has-session") return sessions.has(name) ? ok() : no;
      if (a[0] === "capture-pane") return ok("\u276f \n");
      if (a[0] === "display-message") return ok((++pane.n > pane.quitAfter ? "zsh" : pane.v) + "\n");
      // tmux without a UTF-8 locale (launchd gives the server no LANG) prints a tab in -F as "_": mimic it, so a tab separator fails here too.
      if (a[0] === "list-sessions") return ok([...sessions].map((s) => a[a.indexOf("-F") + 1]!.replace("#{session_name}", s).replace("#{session_windows}", "2").replace("#{session_attached}", "1").replace("#{pane_current_command}", "claude").replace("#{pane_current_path}", pane.folders[s] ?? `/Users/o/${s}`).replace(/\t/g, "_")).join("\n"));
      return no;
    },
  };
  return { runner, calls, raw, sessions, cmd: pane };
}
const tempFile = { write: () => "/tmp/x", remove: () => undefined };

describe("#195 link a tmux session: domain", () => {
  it("lists the owner's sessions without Orcie's own, and only names Orcie can link", async () => {
    const f = fakeTmux(["work", "orcie-ag_1", "has space", "dev.2"]);
    expect((await listTmuxSessions(f.runner)).map((s) => s.name)).toEqual(["work", "dev.2"]);
    expect(await listTmuxSessions(fakeTmux([]).runner)).toEqual([]);
    expect([linkableName("work"), linkableName("orcie-x"), linkableName("a;b"), linkableName("=x"), linkableName("")]).toEqual([true, false, false, false, false]);
  });
  it("every tmux call passes -u (UTF-8 without LANG), and output in the wrong format fails loudly instead of listing nothing", async () => {
    const f = fakeTmux(["work"]);
    expect((await listTmuxSessions(f.runner)).map((s) => s.name)).toEqual(["work"]);
    const bridge = createTmuxBridge({ runner: f.runner, tempFile, sleep: async () => undefined, sessionOf: () => "work", readyMs: 50 });
    await bridge.alive("ag"); await bridge.type("ag", "hi");
    expect(f.raw.length).toBeGreaterThan(2);
    expect(f.raw.every((x) => x === "-u")).toBe(true);
    const bad: HostRunner = { async run() { return ok("work_2_1_claude_/Users/o/work\n"); } };
    await expect(listTmuxSessions(bad)).rejects.toThrow(/expected format/);
  });
  it("isClaudeCommand takes claude, claude.exe and a bare version, and refuses shells", () => {
    expect(["claude", "claude.exe", "2.0.14", "claude\n"].map(isClaudeCommand)).toEqual([true, true, true, true]);
    expect(["zsh", "bash", "vim", "", "ssh", "node", "claude.sh"].map(isClaudeCommand)).toEqual([false, false, false, false, false, false, false]);
  });
  it("type() refuses a linked pane that is not running Claude Code, at the first paste and again if it quit meanwhile", async () => {
    const f = fakeTmux(["work"]);
    const bridge = createTmuxBridge({ runner: f.runner, tempFile, sleep: async () => undefined, sessionOf: () => "work", readyMs: 50 });
    f.cmd.v = "zsh";
    expect(await bridge.type("ag", "hello")).toBe(false);
    expect(f.calls.flat().some((x) => x === "load-buffer" || x === "paste-buffer" || x === "send-keys")).toBe(false);
  });
  it("type() refuses when Claude quit between the ready prompt and the paste", async () => {
    const f = fakeTmux(["work"]); f.cmd.quitAfter = 1;
    const bridge = createTmuxBridge({ runner: f.runner, tempFile, sleep: async () => undefined, sessionOf: () => "work", readyMs: 50 });
    expect(await bridge.type("ag", "hello")).toBe(false);
    expect(f.calls.flat().some((x) => x === "load-buffer" || x === "paste-buffer")).toBe(false);
  });
  it("a turn on a pane where claude has quit is refused with nothing sent, and the agent is flagged and audited", async () => {
    const f = fakeTmux(["work"]); f.cmd.v = "zsh";
    const bridge = createTmuxBridge({ runner: f.runner, tempFile, sleep: async () => undefined, sessionOf: () => "work" });
    const r = await runHostTurn({ bridge, transcript: () => ({ path: "", text: "" }), now: () => 0, sleep: async () => undefined }, "ag", "rm -rf ~", 1000);
    expect(r).toEqual({ ok: false, reason: "not_claude" });
    expect(f.calls.flat().some((x) => ["load-buffer", "paste-buffer", "send-keys"].includes(x))).toBe(false);
    const audits: string[] = [];
    const s = createHostSessions({ bridge, linked: () => true, launch: () => undefined, audit: (k) => audits.push(k) });
    s.flagAttention!("ag"); s.flagAttention!("ag");
    expect([s.attention!("ag"), audits]).toEqual(["not_claude", ["host.not_claude", "host.not_claude"]]); // every refusal is audited
    await s.stop("ag");
    expect(s.attention!("ag")).toBeUndefined(); // an unlink or relink clears it
    s.clearAttention!("ag");
    expect(s.attention!("ag")).toBeUndefined();
  });
  const mk = (live: string[]) => {
    const f = fakeTmux(live); const audits: string[] = [];
    const bridge = createTmuxBridge({ runner: f.runner, tempFile, sleep: async () => undefined, sessionOf: () => "work" });
    const s: HostSessions = createHostSessions({ bridge, linked: () => true, launch: () => { throw new Error("must not launch"); }, audit: (k) => audits.push(k) });
    return { f, s, audits };
  };
  it("targets the owner's session by exact name and never launches or kills it", async () => {
    const { f, s, audits } = mk(["work"]);
    expect(await s.start("ag")).toBe("running");
    expect(f.calls.at(-1)).toEqual(["tmux", "has-session", "-t", "=work"]);
    await s.stop("ag"); // unlink
    expect(f.sessions.has("work")).toBe(true);
    expect(f.calls.flat().some((x) => x === "kill-session" || x === "new-session")).toBe(false);
    expect(s.state("ag")).toBe("stopped");
    expect(audits).toEqual(["host.session_unlinked"]);
  });
  it("a session that vanished reads as stopped and is not recreated", async () => {
    const { f, s, audits } = mk(["work"]);
    await s.start("ag");
    f.sessions.delete("work");
    expect(await s.check("ag")).toBe("stopped");
    expect(f.calls.flat().some((x) => x === "new-session")).toBe(false);
    expect(audits).toContain("host.link_lost");
    expect(await s.start("ag")).toBe("stopped"); // still gone: not launched
  });
});

let srv: RunningServer | undefined; let dir: string | undefined; let home: string | undefined;
afterEach(async () => { await srv?.stop(); srv = undefined; for (const d of [dir, home]) if (d) rmSync(d, { recursive: true, force: true }); });

async function boot(sessions0: TmuxSessionInfo[]) {
  dir = mkdtempSync(join(tmpdir(), "d195-")); home = mkdtempSync(join(tmpdir(), "d195home-"));
  mkdirSync(join(home, "site"), { recursive: true });
  const providers = createProviderRegistry(); providers.register(new FakeProvider("claude"));
  openFileCredentials(dir, "default").put("provider", "claude", "test-login-not-a-secret");
  const stopped: string[] = [];
  const sessions = sessions0.map((s) => ({ ...s, folder: join(home!, "site") }));
  const hostSessions: HostSessions = { state: () => "running", start: async () => "running", stop: async (id) => { stopped.push(id); }, check: async () => "running", known: () => [] };
  srv = await startServer({ port: 0, dataDir: dir, testLogin: true, providers, hrProviderId: "claude", hostHome: home, hostSessions, hostTmux: { list: async () => sessions } });
  const { cookie, csrf } = await ownerSession(srv.url, dir, true);
  const call = (method: string, path: string, body?: unknown) => fetch(`${srv!.url}${path}`, { method, headers: { "content-type": "application/json", cookie, "x-csrf-token": csrf }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const code = async (r: Response) => [r.status, ((await r.json().catch(() => ({}))) as { code?: string }).code];
  return { call, code, home: home!, stopped };
}

describe("#195 link a tmux session: HTTP", () => {
  it("refuses a session that is not running Claude Code, and one that shares its folder with another Claude session", async () => {
    const g = await boot([{ name: "sh", windows: 1, attached: true, command: "zsh", folder: "" }, { name: "a", windows: 1, attached: true, command: "claude", folder: "" }, { name: "b", windows: 1, attached: true, command: "claude", folder: "" }]);
    expect((await g.call("PUT", "/api/safety/host-agents", { on: true })).status).toBe(200);
    expect(await g.code(await g.call("POST", "/api/host/links", { session: "sh", name: "Mac" }))).toEqual([409, "tmux_not_claude"]);
    expect(await g.code(await g.call("POST", "/api/host/links", { session: "a", name: "Mac" }))).toEqual([409, "tmux_folder_shared"]);
  });
  it("lists linkable sessions, links one (once), shows it on the agent, and unlinking leaves the session alone", async () => {
    const g = await boot([{ name: "work", windows: 1, attached: true, command: "claude", folder: "" }]);
    expect(await g.code(await g.call("GET", "/api/host/tmux-sessions"))).toEqual([409, "host_agents_off"]);
    expect((await g.call("PUT", "/api/safety/host-agents", { on: true })).status).toBe(200);
    const list = await (await g.call("GET", "/api/host/tmux-sessions")).json() as { sessions: Array<{ name: string; linkedTo?: string }> };
    expect(list.sessions.map((s) => s.name)).toEqual(["work"]);
    expect(await g.code(await g.call("POST", "/api/host/links", { session: "orcie-x", name: "Mac" }))).toEqual([400, "bad_session"]);
    expect(await g.code(await g.call("POST", "/api/host/links", { session: "nope", name: "Mac" }))).toEqual([409, "tmux_session_gone"]);
    const r = await g.call("POST", "/api/host/links", { session: "work", name: "Mac" });
    expect(r.status).toBe(201);
    const a = await r.json() as { id: string; host?: { tmuxSession?: string; noHook?: boolean; folder: string } };
    expect(a.host?.tmuxSession).toBe("work");
    expect(a.host?.noHook).toBe(true);
    expect(await g.code(await g.call("POST", "/api/host/links", { session: "work", name: "Mac2" }))).toEqual([409, "tmux_session_linked"]);
    const after = await (await g.call("GET", "/api/host/tmux-sessions")).json() as { sessions: Array<{ name: string; linkedTo?: string }> };
    expect(after.sessions[0]?.linkedTo).toBe(a.id);
    expect((await g.call("POST", `/api/agents/${a.id}/host-unlink`, {})).status).toBe(200);
    expect(await g.code(await g.call("POST", `/api/agents/${a.id}/host-unlink`, {}))).toEqual([409, "not_linked"]);
    expect(((await (await g.call("GET", "/api/audit?kind=host.unlinked")).json()) as { entries: unknown[] }).entries).toHaveLength(1);
  });
});

describe("#195 follow-up: a second Claude Code in the same folder after the link is refused at turn start", () => {
  const deps = (bridge: ReturnType<typeof createTmuxBridge>) => ({ bridge, transcript: () => ({ path: "", text: "" }), now: () => 0, sleep: async () => undefined });
  it("folderShared is true only when another Claude session has the linked session's folder", async () => {
    const f = fakeTmux(["work", "other"]);
    const bridge = createTmuxBridge({ runner: f.runner, tempFile, sleep: async () => undefined, sessionOf: () => "work" });
    expect(await bridge.folderShared!("ag")).toBe(false);
    f.cmd.folders = { work: "/Users/o/site", other: "/Users/o/site" };
    expect(await bridge.folderShared!("ag")).toBe(true);
    const own = createTmuxBridge({ runner: f.runner, tempFile, sleep: async () => undefined });
    expect(await own.folderShared!("ag")).toBe(false); // Orcie's own session is never checked
  });
  it("the turn is refused with nothing sent, flagged and audited as host.folder_shared, and cleared by a relink or a stop", async () => {
    const f = fakeTmux(["work", "other"]); f.cmd.folders = { work: "/Users/o/site", other: "/Users/o/site" };
    const bridge = createTmuxBridge({ runner: f.runner, tempFile, sleep: async () => undefined, sessionOf: () => "work" });
    expect(await runHostTurn(deps(bridge), "ag", "hi", 1000)).toEqual({ ok: false, reason: "folder_shared" });
    expect(f.calls.flat().some((x) => x === "load-buffer" || x === "paste-buffer" || x === "send-keys")).toBe(false);
    const audits: string[] = [];
    const sessions = createHostSessions({ bridge, launch: () => undefined, audit: (k) => { audits.push(k); }, linked: () => true });
    sessions.flagAttention!("ag", "folder_shared");
    expect([sessions.attention!("ag"), audits]).toEqual(["folder_shared", ["host.folder_shared"]]);
    await sessions.start("ag"); // relink / Restart
    expect(sessions.attention!("ag")).toBeUndefined();
    sessions.flagAttention!("ag", "folder_shared");
    await sessions.stop("ag");
    expect(sessions.attention!("ag")).toBeUndefined();
  });
  it("without a second Claude in the folder the turn is not refused for it", async () => {
    const f = fakeTmux(["work", "other"]);
    const bridge = createTmuxBridge({ runner: f.runner, tempFile, sleep: async () => undefined, sessionOf: () => "work" });
    expect((await runHostTurn({ ...deps(bridge), waitIdleMs: 0 }, "ag", "hi", 10) as { reason?: string }).reason).not.toBe("folder_shared");
  });
});

describe("#195 the real wiring passes the attention calls through (commander's walk: no host.not_claude row)", () => {
  it("createHostWiring's sessions flag, report and clear attention, and every flag is audited", () => {
    const dir = mkdtempSync(join(tmpdir(), "orcie-wiring-"));
    try {
      const audits: string[] = [];
      const w = createHostWiring({ dataDir: dir, cfg: { claude: "/c", node: "/n", runner: fakeTmux(["work"]).runner }, enabled: () => true,
        agent: () => ({ folder: "/f", model: "m", webAllowed: false }), credential: () => undefined, baseUrl: () => "", hookUrl: () => "",
        linked: () => "work", audit: (kind) => { audits.push(kind); } });
      w.sessions.flagAttention!("ag"); w.sessions.flagAttention!("ag");
      expect([w.sessions.attention!("ag"), audits]).toEqual(["not_claude", ["host.not_claude", "host.not_claude"]]);
      w.sessions.clearAttention!("ag");
      expect(w.sessions.attention!("ag")).toBeUndefined();
      w.sessions.flagAttention!("ag", "folder_shared"); // the kind goes through the wrapper too
      expect([w.sessions.attention!("ag"), audits.at(-1)]).toEqual(["folder_shared", "host.folder_shared"]);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});

describe("#195 the real wiring refuses a turn when two Claude sessions share the folder", () => {
  it("createHostWiring: nothing is typed, the agent is flagged folder_shared and audited", async () => {
    const dir = mkdtempSync(join(tmpdir(), "orcie-wiring-"));
    try {
      const f = fakeTmux(["work", "other"]); f.cmd.folders = { work: "/Users/o/site", other: "/Users/o/site" };
      const audits: string[] = [];
      const w = createHostWiring({ dataDir: dir, cfg: { claude: "/c", node: "/n", runner: f.runner }, enabled: () => true,
        agent: () => ({ folder: "/Users/o/site", model: "m", webAllowed: false }), credential: () => undefined, baseUrl: () => "", hookUrl: () => "",
        linked: (id) => (id === "ag" ? "work" : undefined), audit: (kind) => { audits.push(kind); } });
      const run = async () => { for await (const _ of w.provider.runTurn({ agentId: "ag", prompt: "hi" } as never)) void _; };
      await expect(run()).rejects.toThrow(/tmux session runs Claude Code in the same folder/);
      expect(f.calls.flat().some((x) => x === "load-buffer" || x === "paste-buffer" || x === "send-keys")).toBe(false);
      expect([w.sessions.attention!("ag"), audits.includes("host.folder_shared")]).toEqual(["folder_shared", true]);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});

describe("#195 through the real server: a refused turn shows on the agent and in the audit log", () => {
  it("a linked session that stops running Claude flags not_claude on the agent view and audits it", async () => {
    dir = mkdtempSync(join(tmpdir(), "d195s-")); home = mkdtempSync(join(tmpdir(), "d195sh-"));
    mkdirSync(join(home, "site"), { recursive: true });
    const providers = createProviderRegistry(); providers.register(new FakeProvider("claude"));
    openFileCredentials(dir, "default").put("provider", "claude", "test-login-not-a-secret");
    const f = fakeTmux(["work"]);
    const live = [{ name: "work", windows: 1, attached: true, command: "claude", folder: join(home, "site") }];
    srv = await startServer({ port: 0, dataDir: dir, testLogin: true, providers, hrProviderId: "claude", hostHome: home,
      hostAgents: { claude: "/opt/claude", node: "/opt/node", tmux: "tmux", runner: f.runner }, hostTmux: { list: async () => live } });
    const { cookie, csrf } = await ownerSession(srv.url, dir, true);
    const call = (method: string, path: string, body?: unknown) => fetch(`${srv!.url}${path}`, { method, headers: { "content-type": "application/json", cookie, "x-csrf-token": csrf }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    expect((await call("PUT", "/api/safety/host-agents", { on: true })).status).toBe(200);
    const a = await (await call("POST", "/api/host/links", { session: "work", name: "Mac" })).json() as { id: string; dmId: string };
    const view = async () => ((await (await call("GET", "/api/agents")).json()) as { agents: Array<{ id: string; host?: { attention?: string } }> }).agents.find((x) => x.id === a.id)?.host;
    expect((await view())?.attention).toBeUndefined();
    f.cmd.quitAfter = f.cmd.n + 1; // start sees Claude once, then the owner has quit it before the paste
    expect((await call("POST", `/api/conversations/${a.dmId}/messages`, { text: "hi", clientMessageId: "m1" })).status).toBe(201);
    const end = Date.now() + 10_000;
    while (Date.now() < end && (await view())?.attention !== "not_claude") await new Promise((r) => setTimeout(r, 100));
    expect((await view())?.attention).toBe("not_claude");
    expect(((await (await call("GET", "/api/audit?kind=host.not_claude")).json()) as { entries: unknown[] }).entries.length).toBeGreaterThan(0);
  }, 30_000);
});
