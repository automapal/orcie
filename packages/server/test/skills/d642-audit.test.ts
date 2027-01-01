// #642 audit: the issue's acceptance criteria, one test each, against the running server. A met criterion is a plain `it`;
// a gap is `it.fails` with the reason above it (docs/design/agent-skills-mcp.md §9 "Not built (by decision)").
// Author: [automapal-orcie-be-2]
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { createProviderRegistry } from "../../src/domain/provider-registry.js";
import { FakeProvider } from "../../src/adapters/fake-provider.js";
import { createDockerRuntime, SKILLS_MOUNT, WORKSPACE_LABEL, type Exec } from "../../src/adapters/docker-runtime.js";
import type { Fetch } from "../../src/domain/mcp-connectors.js";
import type { AgentContainers } from "../../src/domain/agent-containers.js";
import type { BrowserLiveStream } from "../../src/ports.js";
import { ownerSession } from "../../test-support/browser-auth.js";

const SECRET = "mcp-Canary-d642-long-secret";
const dirs: string[] = [];
const tmp = () => { const d = mkdtempSync(join(tmpdir(), "orcie-d642-")); dirs.push(d); return d; };
let srv: RunningServer | undefined;
afterEach(async () => { await srv?.stop(); srv = undefined; for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

function put(root: string, files: Record<string, string>) {
  for (const [rel, body] of Object.entries(files)) { const p = join(root, rel); mkdirSync(join(p, ".."), { recursive: true }); writeFileSync(p, body); }
}
const md = (desc: string) => `---\nname: x\ndescription: ${desc}\n---\nBody\n`;

/** A streamable-http MCP server that echoes the arguments and the Authorization header it got. */
const mcpFetch: Fetch = async (_url, init) => {
  const m = JSON.parse(init.body ?? "{}") as { id?: number; method: string; params?: { arguments?: unknown } };
  if (m.id === undefined) return new Response(null, { status: 202 });
  const result = m.method === "initialize" ? { protocolVersion: "2025-06-18", capabilities: {} }
    : m.method === "tools/list" ? { tools: [{ name: "search", description: "Find notes", inputSchema: { type: "object" }, annotations: { readOnlyHint: true } }, { name: "write", inputSchema: { type: "object" } }] }
    : { content: [{ type: "text", text: `found ${JSON.stringify(m.params?.arguments)} for ${init.headers["Authorization"] ?? "nobody"}` }] };
  return new Response(JSON.stringify({ jsonrpc: "2.0", id: m.id, result }), { headers: { "content-type": "application/json", "mcp-session-id": "s1" } });
};

/** Containers whose connector sidecar answers one stdio MCP server per pipe; starts and first pipe lines are recorded. */
function fakeContainers() {
  const st = { starts: [] as Array<[string, Record<string, string>]>, firstLines: [] as string[] };
  const containers = {
    useBrowser: () => undefined, useProvider: () => undefined, useLimits: () => undefined, ensure: async () => undefined, stopBrowser: async () => undefined,
    startBrowser: async () => undefined, removeBrowser: async () => undefined, freeMemoryMb: async () => undefined, egressHold: async () => true, browserControl: async () => undefined,
    startConnectors: async (id: string, fp: Record<string, string>) => { st.starts.push([id, { ...fp }]); },
    removeConnectors: async () => undefined,
    connectorPipe: async (): Promise<BrowserLiveStream> => {
      let data: (d: Buffer) => void = () => {}, buf = "", first = true;
      return {
        write: (d) => {
          buf += d.toString();
          let i;
          while ((i = buf.indexOf("\n")) >= 0) {
            const line = buf.slice(0, i); buf = buf.slice(i + 1);
            if (first) { first = false; st.firstLines.push(line); continue; }
            const m = JSON.parse(line) as { id?: number; method: string };
            const result = m.method === "initialize" ? { protocolVersion: "2025-06-18" } : m.method === "tools/list" ? { tools: [{ name: "search", inputSchema: { type: "object" } }] } : { content: [{ type: "text", text: "ok" }] };
            if (m.id !== undefined) queueMicrotask(() => data(Buffer.from(`${JSON.stringify({ jsonrpc: "2.0", id: m.id, result })}\n`)));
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

async function setup(o: { containers?: AgentContainers } = {}) {
  const dir = tmp(), keyDir = tmp(), home = tmp(), cfg = tmp();
  put(cfg, { "skills/pdf/SKILL.md": md("Read PDFs"), "skills/pdf/run.py": "print(1)" });
  const cj = join(home, ".claude.json");
  writeFileSync(cj, JSON.stringify({ mcpServers: { notes: { type: "http", url: "https://mcp.notes.example/v1", headers: { Authorization: "Bearer from-config" } }, local: { command: "npx", args: ["-y", "@acme/notes@1"], env: { API_KEY: "config-value" } } } }));
  const fake = new FakeProvider("claude");
  const providers = createProviderRegistry(); providers.register(fake);
  const extra = Object.fromEntries(["openai", "gemini"].map((p) => [p, new FakeProvider(p)]));
  for (const p of Object.values(extra)) providers.register(p);
  srv = await startServer({ port: 0, dataDir: dir, testLogin: true, providers, hrProviderId: "claude", serverKeyPath: join(keyDir, "server.key"), skillsConfigDir: cfg,
    mcpClaudeJson: cj, mcpFetch, mcpResolve: async () => ["93.184.216.34"], ...(o.containers ? { containers: o.containers } : {}) });
  const { cookie, csrf } = await ownerSession(srv.url, dir, true);
  const url = srv.url;
  const call = async (method: string, path: string, body?: unknown) => {
    const r = await fetch(url + path, { method, headers: { cookie, "x-csrf-token": csrf, ...(body !== undefined ? { "content-type": "application/json" } : {}) }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
    const text = await r.text();
    let body2: any; try { body2 = text ? JSON.parse(text) : undefined; } catch { body2 = undefined; }
    return { status: r.status, body: body2, text };
  };
  const agent = (await call("POST", "/api/agents", { name: "Conny", providerId: "claude" })).body as { id: string; dmId: string };
  let n = 0;
  const turn = async (conversationId: string, tools: Array<{ name: string; args: Record<string, unknown> }>, forAgent?: string) => {
    fake.script([{ text: "done", tools }], forAgent);
    expect((await call("POST", `/api/conversations/${conversationId}/messages`, { text: "go", clientMessageId: `d642-${++n}` })).status).toBe(201);
    await srv!.idle();
    return fake.turns.at(-1)!;
  };
  const vault = async () => (await call("POST", "/api/vault", { service: "notes-mcp", account: "me", secret: SECRET, url: "https://mcp.notes.example/" })).body.id as string;
  const connectNotes = async () => {
    const r = await call("POST", "/api/mcp-connectors/notes/refresh", { secrets: { Authorization: { entry: await vault(), bearer: true } } });
    expect(r.status).toBe(200);
    expect((await call("PUT", `/api/agents/${agent.id}/mcp-connectors`, { connectors: [{ server: "notes", tools: ["search"] }] })).status).toBe(200);
  };
  return { dir, cfg, fake, extra, call, agent, turn, connectNotes, vault };
}

describe("#642 audit: skills and MCP connectors", () => {
  it("0: the design note exists and records what was left out by decision (§9)", () => {
    const doc = readFileSync(join(import.meta.dirname, "..", "..", "..", "..", "docs", "design", "agent-skills-mcp.md"), "utf8");
    expect(doc).toMatch(/^## 9\. Not built \(by decision/m);
  });

  it("1a: the owner picks skills for an agent: a snapshot only Orcie writes, mounted read-only, and the agent's turns load them", async () => {
    const s = await setup();
    const r = await s.call("PUT", `/api/agents/${s.agent.id}/skills`, { names: ["pdf"] });
    expect(r.status).toBe(200);
    const snap = join(s.dir, "skills", s.agent.id, r.body.hash);
    expect(readFileSync(join(snap, "skills", "pdf", "SKILL.md"), "utf8")).toBe(md("Read PDFs"));
    expect((await s.call("GET", `/api/local/skills?agentId=${s.agent.id}`)).body.picked).toEqual(["pdf"]);
    expect((await s.turn(s.agent.dmId, [])).skills).toEqual(["pdf"]);
    // The container gets the snapshot as a read-only bind mount.
    const calls: string[][] = []; let created = false;
    const exec: Exec = async (a) => {
      calls.push([...a]);
      if (a[0] === "container" && a[1] === "inspect") return created && !String(a.at(-1)).endsWith("-browser") ? { code: 0, stdout: JSON.stringify({ Id: "c1", State: { Running: true }, Config: { Labels: { [WORKSPACE_LABEL]: "default" } }, NetworkSettings: { Ports: { "7000/tcp": [{ HostIp: "127.0.0.1", HostPort: "49152" }] } } }), stderr: "" } : { code: 1, stdout: "", stderr: "" };
      if (a[0] === "volume" && a[1] === "inspect") return { code: 1, stdout: "", stderr: "" };
      if (a[0] === "image") return { code: 0, stdout: "sha256:aaa\n", stderr: "" };
      if (a[0] === "run" && a.includes("--rm")) return { code: 0, stdout: "0\n1\n2\n3\n4\n5\n6\n7\n", stderr: "" };
      if (a[0] === "run") created = true;
      return { code: 0, stdout: "", stderr: "" };
    };
    await createDockerRuntime({ workspaceId: "default", exec }).ensure({ agentId: s.agent.id, image: "orcie-agent:1", storageDir: "/srv/a", env: {}, cpus: 1, memoryMb: 512, servicePort: 7000, user: "1001:1002", skills: { dir: snap, hash: r.body.hash } });
    const run = calls.find((c) => c[0] === "run" && c.includes("--detach"))!;
    expect(run).toContain(`type=bind,src=${snap},dst=${SKILLS_MOUNT},readonly`);
  });

  // Gap (§9, by decision): HR can't pick real skill folders for a hire; hire_agent keeps only the profile's "skills" text.
  it.fails("1b: HR picks skills for a new hire", async () => {
    const s = await setup();
    const hr = ((await s.call("GET", "/api/agents")).body.agents as Array<{ id: string; role: string; dmId: string }>).find((a) => a.role === "hr")!;
    const t = await s.turn(hr.dmId, [{ name: "hire_agent", args: { name: "Rea", skills: ["pdf"] } }], hr.id);
    expect(t.toolResults[0]!.ok, t.toolResults[0]!.out).toBe(true);
    expect((await s.call("GET", "/api/local/skills?agentId=rea")).body.picked).toEqual(["pdf"]);
  });

  it("2a: a remote (https) connector is ticked per agent and offered to Claude, Codex and Gemini turns without its URL or secret", async () => {
    const s = await setup();
    await s.connectNotes();
    const offers = [(await s.turn(s.agent.dmId, [])).connectorTools];
    for (const p of ["openai", "gemini"]) {
      const a = (await s.call("POST", "/api/agents", { name: `A${p}`, providerId: p })).body as { id: string; dmId: string };
      expect((await s.call("PUT", `/api/agents/${a.id}/mcp-connectors`, { connectors: [{ server: "notes", tools: ["search"] }] })).status, p).toBe(200);
      s.extra[p]!.script([{ text: "done", tools: [] }]);
      expect((await s.call("POST", `/api/conversations/${a.dmId}/messages`, { text: "go", clientMessageId: `x-${p}` })).status, p).toBe(201);
      await srv!.idle();
      offers.push(s.extra[p]!.turns.at(-1)!.connectorTools);
    }
    for (const o of offers) {
      expect(o?.map((k) => [k.server, k.tools.map((x) => x.name)])).toEqual([["notes", ["search"]]]);
      expect(JSON.stringify(o)).not.toMatch(/mcp\.notes\.example|Canary|Authorization/);
    }
    // Another agent, not ticked, is offered nothing.
    const other = (await s.call("POST", "/api/agents", { name: "Otto", providerId: "claude" })).body as { dmId: string };
    expect((await s.turn(other.dmId, [])).connectorTools).toBeUndefined();
  });

  // Met under the design's change: a local (stdio) connector runs in the agent's own connector sidecar, not on the server.
  it("2b: a local (stdio) connector runs for that agent in its sidecar, with the secret only on the pipe, never in the start fingerprint", async () => {
    const c = fakeContainers();
    const s = await setup({ containers: c.containers });
    const r = await s.call("POST", "/api/mcp-connectors/local/refresh", { agentId: s.agent.id, secrets: { API_KEY: { entry: await s.vault() } } });
    expect(r.status).toBe(200);
    expect(r.text).not.toContain(SECRET);
    expect(c.st.starts.map(([id]) => id)).toEqual([s.agent.id]);
    expect(JSON.stringify(c.st.starts)).not.toContain(SECRET);
    expect(JSON.parse(c.st.firstLines[0]!)).toMatchObject({ command: "npx", env: { API_KEY: SECRET } });
  });

  // Gap (§9, by decision): connectors are ticked per agent only; there are no team-level connectors.
  it.fails("2c: the owner ticks a connector for a whole team", async () => {
    const s = await setup();
    await s.connectNotes();
    const r = await s.call("PUT", "/api/teams/default/mcp-connectors", { connectors: [{ server: "notes", tools: ["search"] }] });
    expect(r.status).toBe(200);
  });

  it("3: the connector's vault secret never reaches the agent: not in the offer, the prompt, the answer or the owner's list", async () => {
    const s = await setup();
    await s.connectNotes();
    const t = await s.turn(s.agent.dmId, [{ name: "mcp__notes__search", args: { q: "plan" } }]);
    expect(t.toolResults[0]).toMatchObject({ ok: true, out: 'found {"q":"plan"} for Bearer [hidden]' });
    expect(JSON.stringify([t.prompt, t.connectorTools, t.toolResults])).not.toContain(SECRET);
    expect((await s.call("GET", "/api/local/mcp")).text).not.toContain(SECRET);
  });

  it("4: connector output is untrusted: after one call, the next connector call in the same turn is refused; an unticked tool is refused", async () => {
    const s = await setup();
    await s.connectNotes();
    const t = await s.turn(s.agent.dmId, [{ name: "mcp__notes__write", args: {} }, { name: "mcp__notes__search", args: { q: "a" } }, { name: "mcp__notes__search", args: { q: "b" } }]);
    expect(t.toolResults.map((r) => [r.name, r.ok])).toEqual([["mcp__notes__write", false], ["mcp__notes__search", true], ["mcp__notes__search", false]]);
    expect(t.toolResults[0]!.out).toMatch(/not turned on/);
    expect(t.toolResults[2]!.out).toMatch(/untrusted input/);
  });
});
