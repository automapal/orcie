// #642 slice 3 agent side: Codex, Gemini and host agents use local (stdio) connectors from the agent's sidecar like Claude Code:
// the turn leases the sidecar, the call runs through its pipe (cleaned, audited), and when it can't start the tools are left out
// and the agent is told once. Harness after be-2's 642-stdio-server.test.ts. [automapal-orcie-be-4]
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { createProviderRegistry } from "../../src/domain/provider-registry.js";
import { FakeProvider } from "../../src/adapters/fake-provider.js";
import { CONNECTORS_FAILED_NOTE } from "../../src/domain/connector-sidecars.js";
import type { AgentContainers } from "../../src/domain/agent-containers.js";
import type { BrowserLiveStream } from "../../src/ports.js";
import { ownerSession } from "../../test-support/browser-auth.js";

const SECRET = "Canary-agent-side-value-77";
const dirs: string[] = [];
const tmp = () => { const d = mkdtempSync(join(tmpdir(), "orcie-642sa-")); dirs.push(d); return d; };
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

const DEF = { command: "npx", args: ["-y", "@acme/mcp-notes@1.2"], env: { API_KEY: "value-from-config-is-never-used" } };
const TOOLS = [{ name: "search", description: "Find notes", inputSchema: { type: "object" } }, { name: "write", inputSchema: { type: "object" } }];

/** Fake containers whose connector sidecar runs a fake stdio MCP server per pipe; the first line of each pipe is recorded. */
function fakeContainers() {
  const st = { starts: [] as Array<[string, Record<string, string>]>, firstLines: [] as string[], fail: false, removed: [] as string[], written: [] as string[] };
  const containers = {
    useBrowser: () => undefined, useProvider: () => undefined, useLimits: () => undefined, ensure: async () => undefined, stopBrowser: async () => undefined,
    startBrowser: async () => undefined, removeBrowser: async () => undefined, freeMemoryMb: async () => undefined, egressHold: async () => true, browserControl: async () => undefined,
    startConnectors: async (id: string, fp: Record<string, string>) => { st.starts.push([id, { ...fp }]); if (st.fail) throw new Error("connectors image not found"); },
    removeConnectors: async (id: string) => { st.removed.push(id); },
    connectorPipe: async (): Promise<BrowserLiveStream> => {
      let data: (d: Buffer) => void = () => {}, buf = "", first = true;
      const answer = (m: { id?: number; method: string; params?: any }) => {
        const ok = (result: unknown) => queueMicrotask(() => data(Buffer.from(`${JSON.stringify({ jsonrpc: "2.0", id: m.id, result })}\n`)));
        if (m.method === "initialize") ok({ protocolVersion: "2025-06-18" });
        else if (m.method === "tools/list") ok({ tools: TOOLS });
        else if (m.method === "tools/call") ok({ content: [{ type: "text", text: `found ${JSON.stringify(m.params.arguments)} with ${SECRET}` }] });
      };
      return {
        write: (d) => {
          buf += d.toString();
          let i;
          while ((i = buf.indexOf("\n")) >= 0) {
            const line = buf.slice(0, i); buf = buf.slice(i + 1);
            if (first) { first = false; st.firstLines.push(line); continue; }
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

const KINDS = ["openai", "gemini", "host"] as const;

describe("#642 slice 3 agent side: Codex, Gemini and host agents use local connectors", () => {
  let srv: RunningServer | undefined;
  afterEach(async () => { await srv?.stop(); srv = undefined; });
  async function setup(kind: (typeof KINDS)[number]) {
    const dir = tmp(), keyDir = tmp(), home = tmp();
    mkdirSync(join(home, "site"));
    const cj = join(home, ".claude.json");
    writeFileSync(cj, JSON.stringify({ mcpServers: { local: DEF } }));
    const fake = new FakeProvider(kind);
    const providers = createProviderRegistry(); providers.register(new FakeProvider("claude")); providers.register(fake);
    const c = fakeContainers();
    srv = await startServer({ port: 0, dataDir: dir, testLogin: true, providers, hrProviderId: "claude", serverKeyPath: join(keyDir, "server.key"), mcpClaudeJson: cj, containers: c.containers, hostHome: home });
    const { cookie, csrf } = await ownerSession(srv.url, dir, true);
    const url = srv.url;
    const call = async (method: string, path: string, body?: unknown) => {
      const r = await fetch(url + path, { method, headers: { cookie, "x-csrf-token": csrf, ...(body !== undefined ? { "content-type": "application/json" } : {}) }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
      const text = await r.text();
      return { status: r.status, body: (text ? JSON.parse(text) : undefined) as any, text };
    };
    if (kind === "host") expect((await call("PUT", "/api/safety/host-agents", { on: true })).status).toBe(200);
    const hire = kind === "host" ? { name: "Mac", providerId: "claude", host: { folder: "~/site" } } : { name: `A${kind}`, providerId: kind };
    const r = await call("POST", "/api/agents", hire);
    expect(r.status, r.text).toBe(201);
    const agent = r.body as { id: string; dmId: string; providerId: string };
    expect(agent.providerId).toBe(kind);
    const e = await call("POST", "/api/vault", { service: "acme-key", account: "me", secret: SECRET, url: "https://acme.example/" });
    expect(e.status).toBeLessThan(300);
    expect((await call("POST", "/api/mcp-connectors/local/refresh", { agentId: agent.id, secrets: { API_KEY: { entry: e.body.id } } })).status).toBe(200);
    expect((await call("PUT", `/api/agents/${agent.id}/mcp-connectors`, { connectors: [{ server: "local", tools: [{ name: "search", approval: "never" }] }] })).status).toBe(200);
    let n = 0;
    const turn = async (tools: Array<{ name: string; args: Record<string, unknown> }>) => {
      fake.script([{ text: "done", tools }]);
      expect((await call("POST", `/api/conversations/${agent.dmId}/messages`, { text: "go", clientMessageId: `s-${++n}` })).status).toBe(201);
      await srv!.idle();
      return fake.turns.at(-1)!;
    };
    const audits = async (k: string) => ((await call("GET", `/api/audit?kind=${k}`)).body.entries as Array<{ kind: string; detail: string }>).map((x) => `${x.kind} ${x.detail}`);
    return { call, agent, entry: e.body.id as string, turn, audits, st: c.st };
  }

  for (const kind of KINDS) {
    it(`${kind}: the turn leases the agent's sidecar, is offered the ticked local tool, and the call runs in the sidecar, cleaned and audited`, async () => {
      const s = await setup(kind);
      const starts = s.st.starts.length;
      const t = await s.turn([{ name: "mcp__local__write", args: {} }, { name: "mcp__local__search", args: { q: "plan" } }]);
      expect(t.connectorTools).toEqual([{ server: "local", tools: [{ name: "search", description: "Find notes", inputSchema: { type: "object" } }] }]);
      expect(t.toolResults.map((r) => [r.name, r.ok])).toEqual([["mcp__local__write", false], ["mcp__local__search", true]]);
      expect(t.toolResults[0]!.out).toMatch(/not turned on/);
      expect(t.toolResults[1]!.out).toBe('found {"q":"plan"} with [hidden]');
      expect(s.st.starts.slice(starts).every(([id]) => id === s.agent.id)).toBe(true);
      expect(s.st.written.filter((l) => l.includes("tools/call")).map((l) => JSON.parse(l).params.name)).toEqual(["search"]);
      expect(JSON.stringify(t)).not.toContain(SECRET);
      expect(await s.audits("connector.called")).toEqual(expect.arrayContaining(["connector.called local.search: ok", "connector.called local.write: refused"]));
    });

    it(`${kind}: when the sidecar can't start, the local tools are left out and the agent is told once`, async () => {
      const s = await setup(kind);
      // A new vault value changes the fingerprint, so the next lease starts the sidecar again (and it fails).
      expect((await s.call("PATCH", `/api/vault/${s.entry}`, { secret: `${SECRET}-2` })).status).toBeLessThan(300);
      s.st.fail = true;
      const t = await s.turn([{ name: "mcp__local__search", args: { q: "x" } }]);
      expect(t.connectorTools).toBeUndefined();
      expect(t.prompt).toContain(CONNECTORS_FAILED_NOTE);
      expect(t.toolResults.map((r) => r.ok)).toEqual([false]);
      expect((await s.turn([])).prompt).not.toContain(CONNECTORS_FAILED_NOTE);
    });
  }
});
