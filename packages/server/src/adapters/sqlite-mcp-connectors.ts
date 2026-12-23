// #642 slice 2: the owner's remote MCP connectors and which of their tools each agent may use (docs/design/agent-skills-mcp.md §3).
// A connector row keeps the URL, the header-to-vault-entry mapping (never a secret value) and the tool list from the last Refresh.
// Author: [automapal-orcie-be-3].
import { createRequire } from "node:module";
import { mkdirSync } from "node:fs";
import { join } from "node:path";

const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");

/** A header the server sends, built from a vault entry at call time: `{ entry, bearer }` gives "Bearer <secret>". */
export interface HeaderSecret { readonly entry: string; readonly bearer?: boolean }
export interface ConnectorTool { readonly name: string; readonly description?: string; readonly inputSchema: unknown; readonly annotations?: unknown }
export interface ConnectorRow { readonly name: string; readonly url: string; readonly headers: Readonly<Record<string, HeaderSecret>>; readonly tools: readonly ConnectorTool[]; readonly refreshedAt: string }
export interface AgentConnector { readonly server: string; readonly tools: readonly string[] }

export interface McpConnectorStore {
  get(name: string): ConnectorRow | undefined;
  list(): ConnectorRow[];
  put(row: ConnectorRow): void;
  /** The agent's ticked tools, per server, in name order. */
  agent(agentId: string): AgentConnector[];
  /** Replaces the agent's whole pick (an empty list removes it). */
  setAgent(agentId: string, pick: readonly AgentConnector[]): void;
  /** The agent is laid off: its picks go. */
  removeAgent(agentId: string): void;
  /** #642 [automapal-orcie-be-3]: forgets a connector and every agent's ticks for it. The agents that had ticks, or undefined if unknown. */
  remove(name: string): string[] | undefined;
  close(): void;
}

const json = <T>(t: string, fallback: T): T => { try { return JSON.parse(t) as T; } catch { return fallback; } }; // a bad row: nothing
type Raw = { name: string; url: string; headers: string; tools: string; refreshed_at: string };
const toRow = (r: Raw): ConnectorRow => {
  const tools = json<unknown>(r.tools, []);
  const headers = json<unknown>(r.headers, {});
  return {
    name: r.name, url: r.url, refreshedAt: r.refreshed_at,
    tools: Array.isArray(tools) ? (tools as ConnectorTool[]).filter((t) => typeof t?.name === "string") : [],
    headers: typeof headers === "object" && headers !== null && !Array.isArray(headers) ? (headers as Record<string, HeaderSecret>) : {},
  };
};

export function openSqliteMcpConnectors(dataDir: string): McpConnectorStore {
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(join(dataDir, "orcie.db"));
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS mcp_connectors (name TEXT PRIMARY KEY, url TEXT NOT NULL, headers TEXT NOT NULL DEFAULT '{}', tools TEXT NOT NULL DEFAULT '[]',
      refreshed_at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS agent_mcp (agent_id TEXT NOT NULL, server TEXT NOT NULL, tools TEXT NOT NULL, PRIMARY KEY (agent_id, server));
  `);
  const getQ = db.prepare("SELECT name, url, headers, tools, refreshed_at FROM mcp_connectors WHERE name=?");
  const listQ = db.prepare("SELECT name, url, headers, tools, refreshed_at FROM mcp_connectors ORDER BY name");
  const agentQ = db.prepare("SELECT server, tools FROM agent_mcp WHERE agent_id=? ORDER BY server");
  return {
    get: (n) => { const r = getQ.get(n) as Raw | undefined; return r ? toRow(r) : undefined; },
    list: () => (listQ.all() as Raw[]).map(toRow),
    put: (row) => {
      db.prepare("INSERT OR REPLACE INTO mcp_connectors (name, url, headers, tools, refreshed_at) VALUES (?,?,?,?,?)")
        .run(row.name, row.url, JSON.stringify(row.headers), JSON.stringify(row.tools), row.refreshedAt);
    },
    agent: (a) => (agentQ.all(a) as { server: string; tools: string }[]).map((r) => {
      const t = json<unknown>(r.tools, []);
      return { server: r.server, tools: Array.isArray(t) ? t.filter((x): x is string => typeof x === "string").sort() : [] };
    }).filter((c) => c.tools.length > 0),
    setAgent: (a, pick) => {
      db.exec("BEGIN");
      try {
        db.prepare("DELETE FROM agent_mcp WHERE agent_id=?").run(a);
        const ins = db.prepare("INSERT INTO agent_mcp (agent_id, server, tools) VALUES (?,?,?)");
        for (const c of pick) if (c.tools.length > 0) ins.run(a, c.server, JSON.stringify([...new Set(c.tools)].sort()));
        db.exec("COMMIT");
      } catch (e) { db.exec("ROLLBACK"); throw e; }
    },
    removeAgent: (a) => { db.prepare("DELETE FROM agent_mcp WHERE agent_id=?").run(a); },
    remove: (n) => {
      db.exec("BEGIN");
      try {
        if (!getQ.get(n)) { db.exec("ROLLBACK"); return undefined; }
        const had = (db.prepare("SELECT agent_id, tools FROM agent_mcp WHERE server=? ORDER BY agent_id").all(n) as { agent_id: string; tools: string }[])
          .filter((r) => { const t = json<unknown>(r.tools, []); return Array.isArray(t) && t.length > 0; }).map((r) => r.agent_id);
        db.prepare("DELETE FROM agent_mcp WHERE server=?").run(n);
        db.prepare("DELETE FROM mcp_connectors WHERE name=?").run(n);
        db.exec("COMMIT");
        return had;
      } catch (e) { db.exec("ROLLBACK"); throw e; }
    },
    close: () => db.close(),
  };
}
