// #642 slice 2: the owner's remote MCP connectors and which of their tools each agent may use (docs/design/agent-skills-mcp.md §3).
// A connector row keeps the URL, the header-to-vault-entry mapping (never a secret value) and the tool list from the last Refresh.
// Author: [automapal-orcie-be-3].
import { createRequire } from "node:module";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { OAuthAuth } from "../domain/mcp-oauth.js";

const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");

/** A header the server sends, built from a vault entry at call time: `{ entry, bearer }` gives "Bearer <secret>". */
export interface HeaderSecret { readonly entry: string; readonly bearer?: boolean }
export interface ConnectorTool { readonly name: string; readonly description?: string; readonly inputSchema: unknown; readonly annotations?: unknown }
/**
 * #642 slice 3: a local (stdio) connector as the owner approved it: the command, its args, each env name's vault entry (never a
 * value) and the pin of {command, args, env names}. A stdio row has url "". Author: [automapal-orcie-be-2].
 */
export interface StdioDef { readonly command: string; readonly args: readonly string[]; readonly env: Readonly<Record<string, { readonly entry: string }>>; readonly pin: string }
/**
 * #1364 slice 3 [automapal-orcie-be-2]: where a connector came from. `config` (the default, and every row from before) is one
 * found in the owner's ~/.claude.json or a folder; `workspace` is one the owner added by URL in Orcie (the private-address guard
 * applies to it); `openapi` is reserved for a later slice.
 */
export type ConnectorSource = "config" | "workspace" | "openapi";
/** How a connector signs in: `none`, or `header` (a token from the vault in the row's `headers` mapping). No OAuth yet. */
/** #1364 slice 4: an oauth row keeps entry ids and the server's endpoints, never a token. */
export type ConnectorAuth = { readonly kind: "none" } | { readonly kind: "header" } | OAuthAuth;
export interface ConnectorRow {
  readonly name: string; readonly url: string; readonly headers: Readonly<Record<string, HeaderSecret>>; readonly tools: readonly ConnectorTool[]; readonly refreshedAt: string; readonly stdio?: StdioDef;
  /** #1364: absent reads as `config`. `addedBy` is the person id; `allowPrivate` was set when the workspace switch was on (re-checked at call time). */
  readonly source?: ConnectorSource; readonly auth?: ConnectorAuth; readonly addedBy?: string; readonly allowPrivate?: boolean;
  /**
   * [automapal-orcie-be-2] the URL was the one in the owner's config (~/.claude.json or a folder) when last refreshed. A row
   * without it (a body url, or one from before this flag) gets the private-address check at call time, as a workspace row does.
   */
  readonly fromConfig?: boolean;
}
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
  /** #1364 slice 3: the workspace's `mcp.allowPrivate` switch (off by default). */
  allowPrivate(): boolean;
  setAllowPrivate(on: boolean): void;
  close(): void;
}

const json = <T>(t: string, fallback: T): T => { try { return JSON.parse(t) as T; } catch { return fallback; } }; // a bad row: nothing
type Raw = { name: string; url: string; headers: string; tools: string; refreshed_at: string; stdio: string | null; source: string | null; auth: string | null; added_by: string | null; allow_private: number | null; from_config: number | null };
const SOURCES: ReadonlySet<string> = new Set(["config", "workspace", "openapi"]);
const toAuth = (t: string | null): ConnectorAuth | undefined => {
  const v = t ? json<unknown>(t, undefined) : undefined;
  const k = typeof v === "object" && v !== null ? (v as Record<string, unknown>)["kind"] : undefined;
  if (k === "none" || k === "header") return { kind: k };
  return k === "oauth" ? toOAuth(v as Record<string, unknown>) : undefined;
};
const toOAuth = (d: Record<string, unknown>): OAuthAuth | undefined => {
  const str = (x: unknown): x is string => typeof x === "string" && x !== "";
  const { issuer, tokenEndpoint, resource, scopes, accessEntry, refreshEntry, expiresAt, clientId, clientSecretEntry } = d;
  if (!str(issuer) || !str(tokenEndpoint) || !str(resource) || !str(accessEntry) || !str(clientId)) return undefined;
  if (!Array.isArray(scopes) || !scopes.every((x) => typeof x === "string")) return undefined;
  if ((refreshEntry !== undefined && !str(refreshEntry)) || (clientSecretEntry !== undefined && !str(clientSecretEntry))) return undefined;
  if (expiresAt !== undefined && (typeof expiresAt !== "number" || !Number.isFinite(expiresAt))) return undefined;
  return { kind: "oauth", issuer, tokenEndpoint, resource, scopes: scopes as string[], accessEntry, clientId,
    ...(refreshEntry !== undefined ? { refreshEntry } : {}), ...(expiresAt !== undefined ? { expiresAt } : {}), ...(clientSecretEntry !== undefined ? { clientSecretEntry } : {}) };
};
const toStdio = (t: string | null): StdioDef | undefined => {
  const v = t ? json<unknown>(t, undefined) : undefined;
  if (typeof v !== "object" || v === null) return undefined;
  const d = v as Record<string, unknown>;
  if (typeof d["command"] !== "string" || typeof d["pin"] !== "string" || !Array.isArray(d["args"]) || d["args"].some((a) => typeof a !== "string")) return undefined;
  const env = typeof d["env"] === "object" && d["env"] !== null && !Array.isArray(d["env"]) ? d["env"] as Record<string, { entry: string }> : {};
  return { command: d["command"], args: d["args"] as string[], pin: d["pin"], env: Object.fromEntries(Object.entries(env).filter(([, e]) => typeof e?.entry === "string")) };
};
const toRow = (r: Raw): ConnectorRow => {
  const tools = json<unknown>(r.tools, []);
  const headers = json<unknown>(r.headers, {});
  return {
    name: r.name, url: r.url, refreshedAt: r.refreshed_at,
    tools: Array.isArray(tools) ? (tools as ConnectorTool[]).filter((t) => typeof t?.name === "string") : [],
    headers: typeof headers === "object" && headers !== null && !Array.isArray(headers) ? (headers as Record<string, HeaderSecret>) : {},
    ...(toStdio(r.stdio) ? { stdio: toStdio(r.stdio)! } : {}),
    ...(r.source && r.source !== "config" && SOURCES.has(r.source) ? { source: r.source as ConnectorSource } : {}),
    ...(toAuth(r.auth) ? { auth: toAuth(r.auth)! } : {}),
    ...(r.added_by ? { addedBy: r.added_by } : {}),
    ...(r.allow_private === 1 ? { allowPrivate: true } : {}),
    ...(r.from_config === 1 ? { fromConfig: true } : {}),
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
  // #642 slice 3: the stdio definition, added to a slice 2 table in place.
  // #1364 slice 3 [automapal-orcie-be-2]: source, auth, added_by and allow_private, with defaults so an older row reads as before.
  const cols = () => new Set((db.prepare("PRAGMA table_info(mcp_connectors)").all() as { name: string }[]).map((c) => c.name));
  for (const [c, def] of [["stdio", "TEXT"], ["source", "TEXT NOT NULL DEFAULT 'config'"], ["auth", "TEXT"], ["added_by", "TEXT"], ["allow_private", "INTEGER NOT NULL DEFAULT 0"], ["from_config", "INTEGER NOT NULL DEFAULT 0"]] as const) {
    if (!cols().has(c)) db.exec(`ALTER TABLE mcp_connectors ADD COLUMN ${c} ${def}`);
  }
  db.exec("CREATE TABLE IF NOT EXISTS mcp_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
  const COLS = "name, url, headers, tools, refreshed_at, stdio, source, auth, added_by, allow_private, from_config";
  const getQ = db.prepare(`SELECT ${COLS} FROM mcp_connectors WHERE name=?`);
  const listQ = db.prepare(`SELECT ${COLS} FROM mcp_connectors ORDER BY name`);
  const agentQ = db.prepare("SELECT server, tools FROM agent_mcp WHERE agent_id=? ORDER BY server");
  return {
    get: (n) => { const r = getQ.get(n) as Raw | undefined; return r ? toRow(r) : undefined; },
    list: () => (listQ.all() as Raw[]).map(toRow),
    put: (row) => {
      db.prepare(`INSERT OR REPLACE INTO mcp_connectors (${COLS}) VALUES (?,?,?,?,?,?,?,?,?,?,?)`)
        .run(row.name, row.url, JSON.stringify(row.headers), JSON.stringify(row.tools), row.refreshedAt, row.stdio ? JSON.stringify(row.stdio) : null,
          row.source ?? "config", row.auth ? JSON.stringify(row.auth) : null, row.addedBy ?? null, row.allowPrivate ? 1 : 0, row.fromConfig ? 1 : 0);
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
    allowPrivate: () => (db.prepare("SELECT value FROM mcp_settings WHERE key='allowPrivate'").get() as { value: string } | undefined)?.value === "1",
    setAllowPrivate: (on) => { db.prepare("INSERT OR REPLACE INTO mcp_settings (key, value) VALUES ('allowPrivate', ?)").run(on ? "1" : "0"); },
    close: () => db.close(),
  };
}
