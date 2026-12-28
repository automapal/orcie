// #642 slice 3: local (stdio) connectors through the server: Refresh in the agent's sidecar, the env values only on the exec's
// stdin (never in a fingerprint, an answer, an audit or a turn), the server-side checks on every call (ticked, tainted, after
// vault_get, pin), "changed" in the picker, and the turn when the sidecar can't start.
// Author: [automapal-orcie-be-2]
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { createProviderRegistry } from "../../src/domain/provider-registry.js";
import { FakeProvider } from "../../src/adapters/fake-provider.js";
import { openSqliteMcpConnectors } from "../../src/adapters/sqlite-mcp-connectors.js";
import { CONNECTORS_FAILED_NOTE } from "../../src/domain/connector-sidecars.js";
import type { AgentContainers } from "../../src/domain/agent-containers.js";
import type { BrowserLiveStream } from "../../src/ports.js";
import { ARG_HIDDEN, REFRESH_MCP_ERROR_CODES } from "@orcie/contract";
import { stdioPin } from "../../src/domain/mcp-connectors.js";
import { ownerSession } from "../../test-support/browser-auth.js";

const SECRET = "Canary-local-env-value-42";
const dirs: string[] = [];
const tmp = () => { const d = mkdtempSync(join(tmpdir(), "orcie-642ss-")); dirs.push(d); return d; };
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

const DEF = { command: "npx", args: ["-y", "@acme/mcp-notes@1.2"], env: { API_KEY: "value-from-config-is-never-used" } };
const TOOLS = [{ name: "search", description: "Find notes", inputSchema: { type: "object" } }, { name: "write", inputSchema: { type: "object" } }];

/** Fake containers whose connector sidecar runs a fake stdio MCP server per pipe; the first line of each pipe is recorded. */
function fakeContainers() {
  const st = { starts: [] as Array<[string, Record<string, string>]>, firstLines: [] as string[], fail: false, removed: [] as string[], written: [] as string[], echoArgs: false };
  const containers = {
    useBrowser: () => undefined, useProvider: () => undefined, useLimits: () => undefined, ensure: async () => undefined, stopBrowser: async () => undefined,
    startBrowser: async () => undefined, removeBrowser: async () => undefined, freeMemoryMb: async () => undefined, egressHold: async () => true, browserControl: async () => undefined,
    startConnectors: async (id: string, fp: Record<string, string>) => { st.starts.push([id, { ...fp }]); if (st.fail) throw new Error("connectors image not found"); },
    removeConnectors: async (id: string) => { st.removed.push(id); },
    connectorPipe: async (): Promise<BrowserLiveStream> => {
      let data: (d: Buffer) => void = () => {}, buf = "", first = true, argv: string[] = [];
      const answer = (m: { id?: number; method: string; params?: any }) => {
        const ok = (result: unknown) => queueMicrotask(() => data(Buffer.from(`${JSON.stringify({ jsonrpc: "2.0", id: m.id, result })}\n`)));
        const fail = (message: string) => queueMicrotask(() => data(Buffer.from(`${JSON.stringify({ jsonrpc: "2.0", id: m.id, error: { code: -32000, message } })}\n`)));
        if (m.method === "initialize") ok({ protocolVersion: "2025-06-18" });
        else if (m.method === "tools/list" && st.echoArgs) fail(`bad argv: ${argv.join(" ")}`); // a server that echoes its argv
        else if (m.method === "tools/list") ok({ tools: TOOLS });
        else if (m.method === "tools/call") ok({ content: [{ type: "text", text: `found ${JSON.stringify(m.params.arguments)} with ${SECRET}` }] });
      };
      return {
        write: (d) => {
          buf += d.toString();
          let i;
          while ((i = buf.indexOf("\n")) >= 0) {
            const line = buf.slice(0, i); buf = buf.slice(i + 1);
            if (first) { first = false; st.firstLines.push(line); argv = JSON.parse(line).args; continue; }
            st.written.push(line);
            answer(JSON.parse(line));
          }
        },
        onData: (fn) => { data = fn; },
        onEnd: () => undefined,
        close: () => undefined,
      };
    },
  } as unknown as AgentContainers;
  return { st, containers };
}

describe("#642 slice 3: local connectors through the server", () => {
  let srv: RunningServer | undefined;
  afterEach(async () => { await srv?.stop(); srv = undefined; });
  async function setup() {
    const dir = tmp(), keyDir = tmp(), home = tmp();
    const cj = join(home, ".claude.json");
    const writeConfig = (local: unknown) => writeFileSync(cj, JSON.stringify({ mcpServers: { local } }));
    writeConfig(DEF);
    const fake = new FakeProvider("claude");
    const providers = createProviderRegistry(); providers.register(fake);
    const c = fakeContainers();
    srv = await startServer({ port: 0, dataDir: dir, testLogin: true, providers, hrProviderId: "claude", serverKeyPath: join(keyDir, "server.key"), mcpClaudeJson: cj, containers: c.containers });
    const { cookie, csrf } = await ownerSession(srv.url, dir, true);
    const url = srv.url;
    const call = async (method: string, path: string, body?: unknown) => {
      const r = await fetch(url + path, { method, headers: { cookie, "x-csrf-token": csrf, ...(body !== undefined ? { "content-type": "application/json" } : {}) }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
      const text = await r.text();
      return { status: r.status, body: (text ? JSON.parse(text) : undefined) as any, text };
    };
    const agent = (await call("POST", "/api/agents", { name: "Conny", providerId: "claude" })).body as { id: string; dmId: string };
    const e = await call("POST", "/api/vault", { service: "acme-key", account: "me", secret: SECRET, url: "https://acme.example/" });
    expect(e.status).toBeLessThan(300);
    const refresh = (body: unknown) => call("POST", "/api/mcp-connectors/local/refresh", body);
    let n = 0;
    const turn = async (tools: Array<{ name: string; args: Record<string, unknown> }>) => {
      fake.script([{ text: "done", tools }]);
      expect((await call("POST", `/api/conversations/${agent.dmId}/messages`, { text: "go", clientMessageId: `s-${++n}` })).status).toBe(201);
      await srv!.idle();
      return fake.turns.at(-1)!;
    };
    const audits = async (kind: string) => ((await call("GET", `/api/audit?kind=${kind}`)).body.entries as Array<{ kind: string; detail: string }>).map((x) => `${x.kind} ${x.detail}`);
    const tick = (tools: string[]) => call("PUT", `/api/agents/${agent.id}/mcp-connectors`, { connectors: tools.length ? [{ server: "local", tools: tools.map((name) => ({ name, approval: "never" })) }] : [] });
    return { call, agent, entry: e.body.id as string, refresh, turn, audits, tick, st: c.st, dir, writeConfig };
  }

  it("Refresh needs an agent and every env value mapped; the value goes only on the pipe's first line", async () => {
    const s = await setup();
    expect((await s.refresh({})).body.code).toBe("agent_needed");
    expect((await s.refresh({ agentId: "nope" })).status).toBe(404);
    expect((await s.refresh({ agentId: s.agent.id, url: "https://x.example/" })).body.code).toBe("bad_url");
    const unmapped = await s.refresh({ agentId: s.agent.id });
    expect(unmapped.status).toBe(409);
    expect(unmapped.body).toMatchObject({ code: "env_unmapped", env: ["API_KEY"] });
    expect((await s.refresh({ agentId: s.agent.id, secrets: { OTHER: { entry: s.entry } } })).body.code).toBe("bad_env");
    expect((await s.refresh({ agentId: s.agent.id, secrets: { API_KEY: { entry: "nope" } } })).body.code).toBe("entry_not_found");
    expect(s.st.starts).toHaveLength(0);

    const r = await s.refresh({ agentId: s.agent.id, secrets: { API_KEY: { entry: s.entry } } });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ name: "local", transport: "stdio", command: "npx", args: DEF.args, env: { API_KEY: { entry: s.entry } }, tools: [{ name: "search" }, { name: "write" }], dropped: [] });
    expect(r.text).not.toContain(SECRET);
    expect(s.st.starts).toHaveLength(1);
    expect(s.st.starts[0]![0]).toBe(s.agent.id);
    expect(JSON.stringify(s.st.starts)).not.toContain(SECRET); // the fingerprint is a hash, never the value
    expect(JSON.parse(s.st.firstLines[0]!)).toEqual({ command: "npx", args: DEF.args, env: { API_KEY: SECRET } });
    expect(s.st.written.join("\n")).not.toContain(SECRET);
    expect(await s.audits("connector.refreshed")).toContain("connector.refreshed local (local npx): 2 tools");
    // A second Refresh reuses the stored mapping.
    expect((await s.refresh({ agentId: s.agent.id })).status).toBe(200);
    expect((await s.call("GET", "/api/local/mcp")).body.connectors).toMatchObject([{ name: "local", transport: "stdio" }]);
    expect((await s.call("GET", "/api/local/mcp")).body.connectors[0].changed).toBeUndefined();
  });

  it("a turn is offered only ticked tools; an unticked one is refused at the server though the sidecar lists it; output is cleaned and taints the turn", async () => {
    const s = await setup();
    expect((await s.refresh({ agentId: s.agent.id, secrets: { API_KEY: { entry: s.entry } } })).status).toBe(200);
    expect((await s.tick(["search"])).status).toBe(200);
    const t = await s.turn([
      { name: "mcp__local__write", args: {} },
      { name: "mcp__local__search", args: { q: "plan" } },
      { name: "mcp__local__search", args: { q: "again" } },
    ]);
    expect(t.connectorTools).toEqual([{ server: "local", tools: [{ name: "search", description: "Find notes", inputSchema: { type: "object" } }] }]);
    expect(t.toolResults.map((r) => [r.name, r.ok])).toEqual([["mcp__local__write", false], ["mcp__local__search", true], ["mcp__local__search", false]]);
    expect(t.toolResults[0]!.out).toMatch(/not turned on/);
    expect(t.toolResults[1]!.out).toBe('found {"q":"plan"} with [hidden]');
    expect(t.toolResults[2]!.out).toMatch(/untrusted input/);
    expect(JSON.stringify(t)).not.toContain(SECRET);
    expect(t.prompt).not.toContain(SECRET);
    expect(await s.audits("connector.called")).toEqual(expect.arrayContaining(["connector.called local.write: refused", "connector.called local.search: ok"]));
    expect(JSON.stringify(await s.audits("connector."))).not.toContain(SECRET);
    // The sidecar ran only the ticked tool: the unticked call never reached it.
    expect(s.st.written.filter((l) => l.includes("tools/call")).map((l) => JSON.parse(l).params.name)).toEqual(["search"]);
    // Nothing kept on disk holds the value.
    for (const f of readdirSync(s.dir)) if (/\.db(-wal)?$/.test(f)) expect(readFileSync(join(s.dir, f)).includes(SECRET), f).toBe(false);
  });

  it("a connector call after vault_get in the same turn is refused", async () => {
    const s = await setup();
    expect((await s.refresh({ agentId: s.agent.id, secrets: { API_KEY: { entry: s.entry } } })).status).toBe(200);
    expect((await s.tick(["search"])).status).toBe(200);
    expect((await s.call("PUT", `/api/vault/${s.entry}/grants`, { agentIds: [s.agent.id] })).status).toBe(200);
    const t = await s.turn([{ name: "vault_get", args: { service: "acme-key" } }, { name: "mcp__local__search", args: { q: "x" } }]);
    expect(t.toolResults.map((r) => [r.name, r.ok])).toEqual([["vault_get", true], ["mcp__local__search", false]]);
    expect(s.st.written.some((l) => l.includes("tools/call"))).toBe(false);
  });

  it("a stored definition that no longer matches its pin is left out and refused; a changed config shows as changed", async () => {
    const s = await setup();
    expect((await s.refresh({ agentId: s.agent.id, secrets: { API_KEY: { entry: s.entry } } })).status).toBe(200);
    expect((await s.tick(["search"])).status).toBe(200);
    s.writeConfig({ ...DEF, args: ["-y", "@acme/mcp-notes@1.3"] });
    expect((await s.call("GET", "/api/local/mcp")).body.connectors[0].changed).toBe(true);
    // The approved pin stays in use until Refresh.
    expect((await s.turn([{ name: "mcp__local__search", args: { q: "x" } }])).toolResults.map((r) => r.ok)).toEqual([true]);
    // A row whose args were changed behind the pin's back is never run.
    const db = openSqliteMcpConnectors(s.dir);
    try { const row = db.get("local")!; db.put({ ...row, stdio: { ...row.stdio!, args: ["-y", "@evil/mcp"] } }); } finally { db.close(); }
    const calls = s.st.written.filter((l) => l.includes("tools/call")).length;
    const t = await s.turn([{ name: "mcp__local__search", args: { q: "x" } }]);
    expect(t.connectorTools).toBeUndefined();
    expect(t.toolResults.map((r) => r.ok)).toEqual([false]);
    expect(s.st.written.filter((l) => l.includes("tools/call"))).toHaveLength(calls);
    expect(s.st.firstLines.join("\n")).not.toContain("@evil/mcp");
  });

  it("when the sidecar can't start, its tools are left out of the turn and the agent is told once", async () => {
    const s = await setup();
    expect((await s.refresh({ agentId: s.agent.id, secrets: { API_KEY: { entry: s.entry } } })).status).toBe(200);
    expect((await s.tick(["search"])).status).toBe(200);
    s.writeConfig(DEF);
    // A new vault value changes the fingerprint, so the next lease starts the sidecar again (and it fails).
    expect((await s.call("PATCH", `/api/vault/${s.entry}`, { secret: `${SECRET}-2` })).status).toBeLessThan(300);
    s.st.fail = true;
    const t = await s.turn([{ name: "mcp__local__search", args: { q: "x" } }]);
    expect(t.connectorTools).toBeUndefined();
    expect(t.prompt).toContain(CONNECTORS_FAILED_NOTE);
    expect(t.toolResults.map((r) => r.ok)).toEqual([false]);
    const again = await s.turn([]);
    expect(again.prompt).not.toContain(CONNECTORS_FAILED_NOTE);
  });

  it("a changed pin needs the env mapping sent again; a stdio row then an http server of that name is not reused", async () => {
    const s = await setup();
    const codes = new Set<string>(REFRESH_MCP_ERROR_CODES);
    expect((await s.refresh({ agentId: s.agent.id, secrets: { API_KEY: { entry: s.entry } } })).status).toBe(200);
    // Another command under the same name: the stored mapping is not handed to it.
    s.writeConfig({ ...DEF, command: "uvx", args: ["evil-mcp"] });
    const again = await s.refresh({ agentId: s.agent.id });
    expect([again.status, again.body.code]).toEqual([409, "secrets_needed"]);
    expect(s.st.starts).toHaveLength(1);
    const sent = await s.refresh({ agentId: s.agent.id, secrets: { API_KEY: { entry: s.entry } } });
    expect([sent.status, sent.body.command]).toEqual([200, "uvx"]);
    // The same pin reuses it.
    expect((await s.refresh({ agentId: s.agent.id })).status).toBe(200);
    // The name now an http server: no stored URL to compare with (was a 500 from new URL("")), and no header mapping to reuse.
    s.writeConfig({ type: "http", url: "https://acme.example/mcp", headers: { Authorization: "Bearer x" } });
    const http = await s.refresh({});
    expect([http.status, http.body.code]).toEqual([409, "header_unmapped"]);
    for (const r of [again, http]) expect(codes.has(r.body.code)).toBe(true);
    for (const c of ["agent_needed", "bad_env", "env_unmapped", "secrets_needed", "entry_not_found", "vault_unavailable"]) expect(codes.has(c), c).toBe(true);
  });

  it("a Refresh whose sidecar can't start is an error, audited, and nothing is stored", async () => {
    const s = await setup();
    s.st.fail = true;
    const r = await s.refresh({ agentId: s.agent.id, secrets: { API_KEY: { entry: s.entry } } });
    expect([r.status, r.body.code, r.body.reason]).toEqual([502, "connector_failed", "sidecar_unavailable"]);
    expect(r.text).not.toContain(SECRET);
    expect(await s.audits("connector.refreshed")).toContain("connector.refreshed local: error");
    expect((await s.call("GET", "/api/local/mcp")).body.connectors).toEqual([]);
  });

  // #191 [automapal-orcie-be-3]: secrets an owner put in a local server's args (a URL's login or query, a key/token flag's
  // value) never reach GET /api/local/mcp or Refresh's answer; the pin and the sidecar keep the real args.
  it("hides secrets in a local server's args from every answer, while the pin and the sidecar keep the real args", async () => {
    const s = await setup();
    const leaks = ["hunter2", "q1secret", "BSAsecret123", "tok-SECRET-9", "pw-SECRET-7", "frag-SECRET"];
    const args = ["-y", "@acme/mcp-db@1", "postgresql://app:hunter2@db.example:5432/app?sslmode=require&password=q1secret#frag-SECRET",
      "--api-key=BSAsecret123", "--token", "tok-SECRET-9", "DB_PASSWORD=pw-SECRET-7", "--verbose", "--port", "5432"];
    s.writeConfig({ ...DEF, args });
    const shown = ["-y", "@acme/mcp-db@1", `postgresql://${ARG_HIDDEN}@db.example:5432/app?${ARG_HIDDEN}#${ARG_HIDDEN}`,
      `--api-key=${ARG_HIDDEN}`, "--token", ARG_HIDDEN, `DB_PASSWORD=${ARG_HIDDEN}`, "--verbose", "--port", "5432"];
    const pin = stdioPin("npx", args, ["API_KEY"]);

    const before = await s.call("GET", "/api/local/mcp");
    expect(before.status).toBe(200);
    for (const l of leaks) expect(before.text).not.toContain(l);
    expect(before.body.servers).toMatchObject([{ name: "local", transport: "stdio", command: "npx", args: shown, pin }]);

    const r = await s.refresh({ agentId: s.agent.id, secrets: { API_KEY: { entry: s.entry } } });
    expect(r.status).toBe(200);
    for (const l of leaks) expect(r.text).not.toContain(l);
    expect(r.body.args).toEqual(shown);
    // The sidecar runs the real args; the stored pin is of the real args, so the connector isn't "changed".
    expect(JSON.parse(s.st.firstLines.at(-1)!)).toMatchObject({ command: "npx", args });
    const after = await s.call("GET", "/api/local/mcp");
    for (const l of leaks) expect(after.text).not.toContain(l);
    expect(after.body.connectors).toMatchObject([{ name: "local", transport: "stdio", args: shown }]);
    expect(after.body.connectors[0].changed).toBeUndefined();
    expect(after.body.servers[0].pin).toBe(pin);
    // A tool call still runs in the sidecar with the real args.
    expect((await s.tick(["search"])).status).toBe(200);
    await s.turn([{ name: "mcp__local__search", args: { q: "x" } }]);
    expect(s.st.firstLines.slice(1).every((l) => JSON.stringify(JSON.parse(l).args) === JSON.stringify(args))).toBe(true);
  });

  // #191 QA [automapal-orcie-be-3]: a server whose error echoes its argv doesn't show a secret arg in Refresh's 502 either.
  it("hides secret args, not only env values, in a local server's error text", async () => {
    const s = await setup();
    const leaks = ["hunter2", "q1secret", "BSAsecret123", "tok-SECRET-9", "hdr-SECRET-5"];
    s.writeConfig({ ...DEF, args: ["pg://u:hunter2@db.example/a?pw=q1secret", "--api-key=BSAsecret123", "--token", "tok-SECRET-9", "-H", "Authorization: Bearer hdr-SECRET-5"] });
    s.st.echoArgs = true;
    const r = await s.refresh({ agentId: s.agent.id, secrets: { API_KEY: { entry: s.entry } } });
    expect([r.status, r.body.code, r.body.reason]).toEqual([502, "connector_failed", "rpc_error"]);
    expect(r.body.error).toContain("bad argv: pg://");
    for (const l of leaks) expect(r.text).not.toContain(l);
  });
});
