// D114 wired end to end through the real server (Author: automapal-backend-dev), with a fake tmux that plays Claude Code: it
// writes the reply into the transcript under the session's own CLAUDE_CONFIG_DIR. Checks the session env (the tunnel and a
// session key, never the owner's sign-in), the reply reaching the DM, Restart, lay-off and the switch ending the session.
import { DatabaseSync } from "node:sqlite";
import { execFile } from "node:child_process";
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { FakeProvider } from "../../src/adapters/fake-provider.js";
import { openFileCredentials } from "../../src/adapters/file-credentials.js";
import { createProviderRegistry } from "../../src/domain/provider-registry.js";
import { createAgentContainers } from "../../src/domain/agent-containers.js";
import { FakeRuntime } from "../../src/adapters/fake-runtime.js";
import type { HostRunner } from "../../src/domain/host-agents.js";
import { HOST_TOOLS } from "../../src/adapters/host-hook.js";
import { ownerSession } from "../../test-support/browser-auth.js";

let srv: RunningServer | undefined; const dirs: string[] = [];
afterEach(async () => { await srv?.stop(); srv = undefined; for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

/** Sessions by name: their env and typed text; Enter makes "Claude" answer in the transcript. */
function fakeClaudeTmux(o: { answer?: (s: { env: Record<string, string>; command: string[] }) => Promise<string> } = {}) {
  const sessions = new Map<string, { env: Record<string, string>; command: string[]; folder: string }>();
  const killed: string[] = []; const buffers = new Map<string, string>();
  const ok = (stdout = "") => ({ code: 0, stdout, stderr: "" }), no = { code: 1, stdout: "", stderr: "" };
  const runner: HostRunner = {
    async run(_cmd, args0) { const args = args0[0] === "-u" ? args0.slice(1) : args0;
      const a = [...args]; const flag = (f: string) => a[a.indexOf(f) + 1]!;
      const sess = (t: string) => t.replace(/^=/, "").replace(/:$/, "");
      switch (a[0]) {
        case "has-session": return sessions.has(sess(flag("-t"))) ? ok() : no;
        case "new-session": {
          const env: Record<string, string> = {};
          for (let i = 0; i < a.length; i++) if (a[i] === "-e") { const [k, ...v] = a[i + 1]!.split("="); env[k!] = v.join("="); }
          sessions.set(flag("-s"), { env, command: a.slice(a.indexOf("--") + 1), folder: flag("-c") });
          return ok();
        }
        case "kill-session": { const s = sess(flag("-t")); if (sessions.delete(s)) killed.push(s); return ok(); }
        case "load-buffer": buffers.set(flag("-b"), readFileSync(a.at(-1)!, "utf8")); return ok();
        case "paste-buffer": { const s = sessions.get(sess(flag("-t"))); if (!s) return no; (s as { typed?: string }).typed = buffers.get(flag("-b")); (s as { pane?: string }).pane = "> [Pasted text #1]"; return ok(); }
        case "send-keys": {
          const s = sessions.get(sess(flag("-t"))); if (!s) return no;
          if (a.at(-1) === "Enter") {
            const dir = join(s.env["CLAUDE_CONFIG_DIR"]!, "projects", "p"); mkdirSync(dir, { recursive: true });
            const f = join(dir, "s.jsonl");
            appendFileSync(f, JSON.stringify({ type: "user", message: { role: "user", content: (s as { typed?: string }).typed ?? "" } }) + "\n");
            const text = o.answer ? await o.answer(s) : "hello from the Mac";
            appendFileSync(f, JSON.stringify({ type: "assistant", message: { role: "assistant", content: [{ type: "text", text }] } }) + "\n");
            (s as { pane?: string }).pane = `\u23fa ${text}\n> `;
          }
          return ok();
        }
        case "capture-pane": { const s = sessions.get(sess(flag("-t"))); return s ? ok((s as { pane?: string }).pane ?? "> ") : no; }
      }
      return no;
    },
  };
  return { runner, sessions, killed };
}

async function boot(tmux = fakeClaudeTmux()) {
  const dir = mkdtempSync(join(tmpdir(), "d114w-")), home = mkdtempSync(join(tmpdir(), "d114wh-")); dirs.push(dir, home);
  mkdirSync(join(home, "site"));
  const providers = createProviderRegistry();
  providers.register(new FakeProvider("claude"));
  const credentials = openFileCredentials(dir, "default");
  credentials.put("provider", "claude", "owner-claude-signin-not-a-secret");
  // Real agent containers on a fake Docker (commander's walk on 0683090d): a host agent's turn must not ask them for a container.
  const containers = createAgentContainers({ runtime: new FakeRuntime(), credentials, image: "orcie-agent:1", dataDir: dir });
  srv = await startServer({ port: 0, dataDir: dir, testLogin: true, providers, containers, credentials, hostHome: home, hostAgents: { claude: "/opt/claude", node: "/opt/node", tmux: "tmux", runner: tmux.runner } });
  const { cookie, csrf } = await ownerSession(srv.url, dir, true);
  const call = (method: string, path: string, body?: unknown) => fetch(`${srv!.url}${path}`, { method, headers: { "content-type": "application/json", cookie, "x-csrf-token": csrf }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  return { call, tmux, dir, url: srv.url };
}

const until = async (f: () => Promise<boolean>, ms = 20_000) => { const end = Date.now() + ms; while (Date.now() < end) { if (await f()) return; await new Promise((r) => setTimeout(r, 100)); } throw new Error("timed out"); };

describe("D114 host agents wired through the server", () => {
  it("the owner's message starts the session in its folder, with the tunnel and a session key, and the reply reaches the DM", async () => {
    const { call, tmux, dir, url } = await boot();
    expect((await call("PUT", "/api/safety/host-agents", { on: true })).status).toBe(200);
    const a = await (await call("POST", "/api/agents", { name: "Mac", providerId: "claude", host: { folder: "~/site/" } })).json() as { id: string; dmId: string; host: { folder: string } };
    expect((await call("POST", `/api/conversations/${a.dmId}/messages`, { text: "hi there", clientMessageId: "m1" })).status).toBe(201);
    const msgs = async () => ((await (await call("GET", `/api/conversations/${a.dmId}/messages`)).json()) as { messages: Array<{ senderRole: string; text: string }> }).messages;
    await until(async () => (await msgs()).some((m) => m.senderRole === "agent"));
    expect((await msgs()).find((m) => m.senderRole === "agent")?.text).toBe("hello from the Mac");
    const s = tmux.sessions.get(`orcie-${a.id}`)!;
    expect(s.folder.endsWith("site")).toBe(true);
    expect(s.command.slice(0, 2)).toEqual(["/opt/claude", "--settings"]);
    expect(s.env["ANTHROPIC_BASE_URL"]).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/host-model$/);
    expect(s.env["ANTHROPIC_API_KEY"]).toMatch(/^orcie-host-[0-9a-f]{64}$/);
    expect(s.env["CLAUDE_CONFIG_DIR"]!.startsWith(dir)).toBe(true);
    expect(JSON.stringify(s)).not.toContain("owner-claude-signin-not-a-secret");
    // QA on 0683090d: the first-run answers are written before the start, keyed by the folder's real path (no trailing slash)
    const seeded = JSON.parse(readFileSync(join(s.env["CLAUDE_CONFIG_DIR"]!, ".claude.json"), "utf8")) as { hasCompletedOnboarding: boolean; projects: Record<string, { hasTrustDialogAccepted: boolean }> };
    expect(seeded.hasCompletedOnboarding).toBe(true);
    expect(a.host.folder.endsWith("/")).toBe(false);
    expect(s.folder).toBe(a.host.folder);
    expect(seeded.projects[a.host.folder]?.hasTrustDialogAccepted).toBe(true);
    // the settings file is read-only and its pre-hook refuses every tool until the hook endpoint lands
    const settings = JSON.parse(readFileSync(s.command[2]!, "utf8")) as { hooks: { PreToolUse: Array<{ hooks: Array<{ command: string }> }> } };
    const pre = settings.hooks.PreToolUse[0]!.hooks[0]!.command;
    const script = pre.match(/'([^']*pre-tool\.cjs)'/)![1]!;
    expect(readFileSync(script, "utf8")).toContain("process.exit(2)");
    // the tunnel answers this session's key (checked against D46's rules; a bad path is refused, not 401)
    const t = await fetch(`${url}/host-model/v1/files`, { method: "POST", headers: { "x-api-key": s.env["ANTHROPIC_API_KEY"]!, "content-type": "application/json" }, body: "{}" });
    expect(t.status).toBe(403);
    // Restart ends it and starts it fresh with a new key; the old key stops working
    const oldKey = s.env["ANTHROPIC_API_KEY"]!;
    expect((await call("POST", `/api/agents/${a.id}/restart`, {})).status).toBe(200);
    expect(tmux.killed).toContain(`orcie-${a.id}`);
    expect(tmux.sessions.get(`orcie-${a.id}`)!.env["ANTHROPIC_API_KEY"]).not.toBe(oldKey);
    expect((await fetch(`${url}/host-model/v1/files`, { method: "POST", headers: { "x-api-key": oldKey }, body: "{}" })).status).toBe(401);
    // the switch off ends the session
    expect((await call("PUT", "/api/safety/host-agents", { on: false })).status).toBe(200);
    expect(tmux.sessions.has(`orcie-${a.id}`)).toBe(false);
  }, 30_000);
  it("a host agent stored with web on (0.1.29/0.1.30 allowed it) still gets web search refused by the tunnel (QA on 122b1a99)", async () => {
    const { call, tmux, dir, url } = await boot();
    expect((await call("PUT", "/api/safety/host-agents", { on: true })).status).toBe(200);
    const a = await (await call("POST", "/api/agents", { name: "Mac", providerId: "claude", host: { folder: "~/site" } })).json() as { id: string };
    const db = new DatabaseSync(join(dir, "orcie.db"));
    db.prepare("UPDATE agents SET web_on=1 WHERE id=?").run(a.id); db.close();
    expect(((await (await call("GET", "/api/agents")).json()) as { agents: Array<{ id: string; web: boolean }> }).agents.find((x) => x.id === a.id)?.web).toBe(true);
    expect((await call("POST", `/api/agents/${a.id}/restart`, {})).status).toBe(200);
    const key = tmux.sessions.get(`orcie-${a.id}`)!.env["ANTHROPIC_API_KEY"]!;
    const body = { model: "claude-sonnet-4-5", max_tokens: 100, messages: [{ role: "user", content: "search" }], tools: [{ type: "web_search_20250305", name: "web_search" }] };
    const r = await fetch(`${url}/host-model/v1/messages`, { method: "POST", headers: { "x-api-key": key, "content-type": "application/json" }, body: JSON.stringify(body) });
    expect(r.status).toBe(403);
    expect(((await r.json()) as { error: { message: string } }).error.message).toBe("web search is off for this turn");
  }, 30_000);
  it("QA on 6077e4a2: an agent hired before the folder rule, in a folder that now breaks it, gets no session and is told why", async () => {
    const { call, tmux, dir } = await boot();
    expect((await call("PUT", "/api/safety/host-agents", { on: true })).status).toBe(200);
    const a = await (await call("POST", "/api/agents", { name: "Mac", providerId: "claude", host: { folder: "~/site" } })).json() as { id: string; dmId: string; host: { folder: string } };
    const unsafe = join(a.host.folder, "..", ".config"); mkdirSync(unsafe);
    const db = new DatabaseSync(join(dir, "orcie.db"));
    db.prepare("UPDATE host_agent_folders SET folder=? WHERE agent_id=?").run(join(a.host.folder, "..", ".config"), a.id); db.close();
    expect((await call("POST", `/api/conversations/${a.dmId}/messages`, { text: "hi", clientMessageId: "m1" })).status).toBe(201);
    const msgs = async () => ((await (await call("GET", `/api/conversations/${a.dmId}/messages`)).json()) as { messages: Array<{ senderRole: string; text: string }> }).messages;
    await until(async () => (await msgs()).some((m) => m.senderRole === "system"));
    expect(tmux.sessions.has(`orcie-${a.id}`)).toBe(false);
    const audit = ((await (await call("GET", "/api/audit?kind=host.folder_refused")).json()) as { entries: Array<{ agentId?: string }> }).entries;
    expect(audit.some((e) => e.agentId === a.id)).toBe(true);
    const r = await call("POST", `/api/agents/${a.id}/restart`, {});
    expect([r.status, ((await r.json()) as { code?: string }).code]).toEqual([409, "host_folder_unsafe"]);
    expect(tmux.sessions.has(`orcie-${a.id}`)).toBe(false);
  }, 30_000);
  it("lay-off ends the session, its key stops working, and the folder is left", async () => {
    const { call, tmux, url } = await boot();
    expect((await call("PUT", "/api/safety/host-agents", { on: true })).status).toBe(200);
    const a = await (await call("POST", "/api/agents", { name: "Mac", providerId: "claude", host: { folder: "~/site" } })).json() as { id: string; name: string };
    expect((await call("POST", `/api/agents/${a.id}/restart`, {})).status).toBe(200);
    const key = tmux.sessions.get(`orcie-${a.id}`)!.env["ANTHROPIC_API_KEY"]!;
    const probe = () => fetch(`${url}/host-model/v1/files`, { method: "POST", headers: { "x-api-key": key }, body: "{}" });
    expect((await probe()).status).toBe(403); // a live key: refused by D46's path rule, not as unknown
    const r = await call("POST", `/api/agents/${a.id}/layoff`, { confirm: a.name });
    expect(r.status).toBeLessThan(300);
    expect(tmux.sessions.has(`orcie-${a.id}`)).toBe(false);
    expect((await probe()).status).toBe(401); // QA on 7fd9f653: the key goes with the session
  }, 30_000);
  it("a session left by an earlier server run is ended and started fresh with this run's key", async () => {
    const { call, tmux } = await boot();
    expect((await call("PUT", "/api/safety/host-agents", { on: true })).status).toBe(200);
    const a = await (await call("POST", "/api/agents", { name: "Mac", providerId: "claude", host: { folder: "~/site" } })).json() as { id: string; dmId: string };
    tmux.sessions.set(`orcie-${a.id}`, { env: { ANTHROPIC_API_KEY: "orcie-host-" + "0".repeat(64), CLAUDE_CONFIG_DIR: "/nowhere" }, command: ["claude"], folder: "/old" });
    expect((await call("POST", `/api/conversations/${a.dmId}/messages`, { text: "hi", clientMessageId: "m1" })).status).toBe(201);
    await until(async () => tmux.killed.includes(`orcie-${a.id}`) && tmux.sessions.get(`orcie-${a.id}`)?.folder !== "/old");
    expect(tmux.sessions.get(`orcie-${a.id}`)!.env["ANTHROPIC_API_KEY"]).not.toBe("orcie-host-" + "0".repeat(64));
  }, 30_000);

  it("slice 2: the real PreToolUse hook asks Orcie: an Orcie tool is allowed inside a turn; Bash, no turn, a bad key are refused", async () => {
    /** Runs the hook script Orcie wrote, as Claude Code would: the session's env, the call on stdin. */
    const hook = (sess: { env: Record<string, string>; command: string[] }, tool: string, env: Record<string, string> = {}) => new Promise<{ code: number; out: string; err: string }>((done) => {
      const settings = JSON.parse(readFileSync(sess.command[2]!, "utf8")) as { hooks: { PreToolUse: Array<{ hooks: Array<{ command: string }> }> } };
      const script = settings.hooks.PreToolUse[0]!.hooks[0]!.command.match(/'([^']*pre-tool\.cjs)'/)![1]!;
      const c = execFile(process.execPath, [script], { env: { ...sess.env, ...env } }, (e, out, err) => done({ code: e ? (e as { code?: number }).code ?? 1 : 0, out, err }));
      c.stdin!.end(JSON.stringify({ tool_name: tool, tool_input: { text: "x" } }));
    });
    const seen: Array<{ tool: string; code: number; out: string; err: string }> = [];
    const tmux = fakeClaudeTmux({ answer: async (sess) => {
      for (const tool of ["mcp__orcie__remember", "Bash", "mcp__orcie__vault_get"]) seen.push({ tool, ...(await hook(sess, tool)) });
      return "used tools";
    } });
    const { call, url } = await boot(tmux);
    expect((await call("PUT", "/api/safety/host-agents", { on: true })).status).toBe(200);
    const a = await (await call("POST", "/api/agents", { name: "Mac", providerId: "claude", host: { folder: "~/site" } })).json() as { id: string; dmId: string };
    expect((await call("POST", `/api/conversations/${a.dmId}/messages`, { text: "go", clientMessageId: "m1" })).status).toBe(201);
    const msgs = async () => ((await (await call("GET", `/api/conversations/${a.dmId}/messages`)).json()) as { messages: Array<{ senderRole: string; text: string }> }).messages;
    await until(async () => (await msgs()).some((m) => m.senderRole === "agent"));
    const sess = tmux.sessions.get(`orcie-${a.id}`)!;
    expect(sess.env["ORCIE_HOST_HOOK"]).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/host-hook\/decide$/);
    const [remember, bash, vault] = seen;
    expect(remember).toMatchObject({ code: 0 });
    expect(JSON.parse(remember!.out)).toMatchObject({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "allow" } });
    expect(bash).toMatchObject({ code: 2, out: "" });
    expect(bash!.err).toContain("Bash is not available to agents on this Mac");
    expect(vault).toMatchObject({ code: 2 });
    // Outside a turn (the owner typing into the pane): refused
    const after = await hook(sess, "mcp__orcie__remember");
    expect(after.code).toBe(2);
    expect(after.err).toContain("tools run only inside an Orcie turn");
    // A key that isn't this session's, and a URL that isn't Orcie's loopback endpoint: refused
    expect((await hook(sess, "mcp__orcie__remember", { ANTHROPIC_API_KEY: "orcie-host-" + "1".repeat(64) })).code).toBe(2);
    expect((await hook(sess, "mcp__orcie__remember", { ORCIE_HOST_HOOK: "http://example.com/host-hook/decide" })).code).toBe(2);
    // The endpoint: no Origin, POST only
    const k = sess.env["ANTHROPIC_API_KEY"]!;
    expect((await fetch(`${url}/host-hook/decide`, { method: "POST", headers: { authorization: `Bearer ${k}`, origin: "http://evil.example", "content-type": "application/json" }, body: "{}" })).status).toBe(404);
    expect((await fetch(`${url}/host-hook/decide`, { method: "POST", headers: { authorization: "Bearer nope", "content-type": "application/json" }, body: JSON.stringify({ tool: "x" }) })).status).toBe(401);
    // Refusals are audited by tool name only
    const audit = ((await (await call("GET", "/api/audit?kind=host.tool")).json()) as { entries: Array<{ detail: string }> }).entries.map((e) => e.detail);
    expect(audit.some((d) => d.startsWith("refused Bash:"))).toBe(true);
    expect(audit.join(" ")).not.toContain('"x"');
  }, 30_000);

  it("slice 2b: Orcie's tools over MCP: listed to the session's key, run through the turn's handler inside a turn only", async () => {
    type Cfg = { mcpServers: { orcie: { type: string; url: string; headers: { Authorization: string } } } };
    const cfgOf = (sess: { command: string[] }) => JSON.parse(readFileSync(sess.command[sess.command.indexOf("--mcp-config") + 1]!, "utf8")) as Cfg;
    const rpc = async (sess: { command: string[] }, method: string, params?: unknown, auth?: string) => {
      const o = cfgOf(sess).mcpServers.orcie;
      const r = await fetch(o.url, { method: "POST", headers: { authorization: auth ?? o.headers.Authorization, "content-type": "application/json", accept: "application/json, text/event-stream" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, ...(params ? { params } : {}) }) });
      return { status: r.status, body: (r.status === 202 ? undefined : await r.json()) as { result?: { tools?: Array<{ name: string }>; content?: Array<{ text: string }>; isError?: boolean }; error?: { message: string } } | undefined };
    };
    const seen: Record<string, unknown> = {};
    const tmux = fakeClaudeTmux({ answer: async (sess) => {
      seen["init"] = await rpc(sess, "initialize", { protocolVersion: "2025-06-18" });
      seen["list"] = await rpc(sess, "tools/list");
      seen["remember"] = await rpc(sess, "tools/call", { name: "remember", arguments: { text: "the Mac note" } });
      seen["vault"] = await rpc(sess, "tools/call", { name: "vault_get", arguments: { service: "x" } });
      seen["hire"] = await rpc(sess, "tools/call", { name: "hire_agent", arguments: { name: "x" } });
      return "used tools";
    } });
    const { call, url, dir } = await boot(tmux);
    expect((await call("PUT", "/api/safety/host-agents", { on: true })).status).toBe(200);
    const a = await (await call("POST", "/api/agents", { name: "Mac", providerId: "claude", host: { folder: "~/site" } })).json() as { id: string; dmId: string };
    expect((await call("POST", `/api/conversations/${a.dmId}/messages`, { text: "go", clientMessageId: "m1" })).status).toBe(201);
    const msgs = async () => ((await (await call("GET", `/api/conversations/${a.dmId}/messages`)).json()) as { messages: Array<{ senderRole: string; text: string }> }).messages;
    await until(async () => (await msgs()).some((m) => m.senderRole === "agent"));
    const sess = tmux.sessions.get(`orcie-${a.id}`)!;
    // The launch: strict MCP config naming only Orcie's endpoint, with this session's key, in a read-only file
    expect(sess.command).toContain("--strict-mcp-config");
    const path = sess.command[sess.command.indexOf("--mcp-config") + 1]!;
    expect(statSync(path).mode & 0o777).toBe(0o400);
    const cfg = cfgOf(sess);
    expect(Object.keys(cfg.mcpServers)).toEqual(["orcie"]);
    expect(cfg.mcpServers.orcie).toMatchObject({ type: "http", url: `${url}/host-mcp`, headers: { Authorization: `Bearer ${sess.env["ANTHROPIC_API_KEY"]}` } });
    expect(seen["init"]).toMatchObject({ status: 200, body: { result: { protocolVersion: "2025-06-18", capabilities: { tools: {} } } } });
    const names = (seen["list"] as { body: { result: { tools: Array<{ name: string }> } } }).body.result.tools.map((t) => t.name);
    expect(names).toEqual(HOST_TOOLS.filter((t) => t.startsWith("mcp__orcie__")).map((t) => t.slice("mcp__orcie__".length)));
    expect(seen["remember"]).toMatchObject({ status: 200, body: { result: { isError: false } } });
    const db = new DatabaseSync(join(dir, "orcie.db"));
    try { expect(String((db.prepare("SELECT notes FROM agent_notes WHERE agent_id = ?").get(a.id) as { notes: string }).notes)).toContain("the Mac note"); } finally { db.close(); }
    expect(seen["vault"]).toMatchObject({ body: { error: { message: "unknown tool" } } });
    expect(seen["hire"]).toMatchObject({ body: { error: { message: "unknown tool" } } });
    // Outside a turn (the owner typing into the pane): listed, but a call is refused and nothing is saved
    const after = await rpc(sess, "tools/call", { name: "remember", arguments: { text: "typed by hand" } });
    expect(after.body).toMatchObject({ result: { isError: true, content: [{ text: "tools run only inside an Orcie turn" }] } });
    const db2 = new DatabaseSync(join(dir, "orcie.db"));
    try { expect(String((db2.prepare("SELECT notes FROM agent_notes WHERE agent_id = ?").get(a.id) as { notes: string }).notes)).not.toContain("typed by hand"); } finally { db2.close(); }
    // Another key, a browser (Origin), a GET, a batch: refused
    expect((await rpc(sess, "tools/list", undefined, "Bearer orcie-host-" + "1".repeat(64))).status).toBe(401);
    const k = sess.env["ANTHROPIC_API_KEY"]!;
    const post = (headers: Record<string, string>, body: string) => fetch(`${url}/host-mcp`, { method: "POST", headers: { authorization: `Bearer ${k}`, "content-type": "application/json", ...headers }, body });
    expect((await post({ origin: "http://evil.example" }, JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }))).status).toBe(404);
    expect((await fetch(`${url}/host-mcp`, { headers: { authorization: `Bearer ${k}` } })).status).toBe(405);
    expect((await post({}, JSON.stringify([{ jsonrpc: "2.0", id: 1, method: "tools/list" }]))).status).toBe(400);
    expect((await post({}, JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }))).status).toBe(202);
    // #642 [automapal-orcie-be-4]: a connector entry is routed with the same key and refusals; nothing ticked, nothing listed
    const conn = (path: string, auth = `Bearer ${k}`, headers: Record<string, string> = {}) => fetch(`${url}/host-mcp/c/${path}`, { method: "POST", headers: { authorization: auth, "content-type": "application/json", ...headers }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) });
    expect(await (await conn("my_notes")).json()).toMatchObject({ result: { tools: [] } });
    expect(await (await conn("Bad")).json()).toMatchObject({ error: { message: "no such connector" } });
    expect((await conn("my_notes", "Bearer orcie-host-" + "1".repeat(64))).status).toBe(401);
    expect((await conn("my_notes", `Bearer ${k}`, { origin: "http://evil.example" })).status).toBe(404);
    // The switch off: no tools listed
    expect((await call("PUT", "/api/safety/host-agents", { on: false })).status).toBe(200);
    expect((await rpc(sess, "tools/list")).body?.result).toBeUndefined();
  }, 30_000);
});
