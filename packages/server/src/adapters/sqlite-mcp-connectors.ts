// #642 slice 2: the owner's remote MCP connectors and which of their tools each agent may use (docs/design/agent-skills-mcp.md §3).
// A connector row keeps the URL, the header-to-vault-entry mapping (never a secret value) and the tool list from the last Refresh.
// Author: [automapal-orcie-be-3].
import { createRequire } from "node:module";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { McpToolApproval, McpToolLabel, McpToolWho } from "@orcie/contract";
import { parseWho } from "../domain/mcp-permissions.js";
import type { OAuthAuth } from "../domain/mcp-oauth.js";
import type { OpenApiStoredOp } from "../domain/mcp-openapi.js";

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
 * applies to it); `openapi` is one imported from an OpenAPI spec (#1364 slice 5 [automapal-orcie-be-4]: same guard, its `url` is
 * the pinned base URL and `openapi` holds what a call needs; the spec itself is not kept).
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
  /** #1364 slice 5: an `openapi` row's import (the `mcp_connectors.openapi` column). */
  readonly openapi?: OpenApiImport;
}
/**
 * #1364 slice 1 [automapal-orcie-be-2]: `who` holds the ticks the owner set a who for; a tool without one is an old-shape tick
 * and its who is the default for its label at call time. A stored who that no longer parses reads as `owners`.
 */
export interface AgentConnector {
  readonly server: string; readonly tools: readonly string[]; readonly who?: Readonly<Record<string, McpToolWho>>;
  /** #1604 [automapal-orcie-be]: the ticks the owner set an approval for; a tool without one takes its label's default at call time. */
  readonly approval?: Readonly<Record<string, McpToolApproval>>;
  /** #1601 §4.5 [automapal-orcie-be-3]: a plugin's tools the owner let answer the plugin's own posts; read back only when exactly `true`. */
  readonly ownReplies?: Readonly<Record<string, true>>;
  /**
   * #463 [automapal-orcie-be-3] (plugin-agent-ports.md §4.1): on a plugin's pick, the install it was ticked under (the
   * `agent_mcp.install_id` column). A pick under an earlier install never applies to a new one. Absent on a connector's pick.
   */
  readonly installId?: string;
}
/** The spec's hash at import, the base URL picked from its `servers[]`, and the picked operations. */
export interface OpenApiImport { readonly specHash: string; readonly baseUrl: string; readonly ops: readonly OpenApiStoredOp[] }
/** #1364 slice 1: the owner's read/write override for one tool. */
export interface ToolLabelRow { readonly label: McpToolLabel; readonly setBy: string; readonly setAt: string }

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
  /**
   * #1364 slice 5 [automapal-orcie-be-4]: after a re-import, each agent keeps only the ticks for this connector that are in
   * `keep` (a changed or removed operation goes unticked). The agents whose ticks changed.
   */
  keepTicks(server: string, keep: readonly string[]): string[];
  /** #1601 §5 [automapal-orcie-be-4]: the agents with at least one tick for this server, in id order (no connector row needed). */
  tickedAgents(server: string): string[];
  /** #1601 §5: drops every agent's ticks and the label overrides for this server (a removed plugin has no connector row). The agents that had ticks. */
  dropServer(server: string): string[];
  /** #463 [automapal-orcie-be-3]: a plugin's picks stored before `install_id` existed take this install (rows that have one keep it). */
  adoptInstall(server: string, installId: string): void;
  /** #1364 slice 3: the workspace's `mcp.allowPrivate` switch (off by default). */
  allowPrivate(): boolean;
  setAllowPrivate(on: boolean): void;
  /** #1364 slice 1: the owner's label overrides for a connector's tools, by tool name. */
  labels(server: string): Record<string, ToolLabelRow>;
  /** Sets (or, with null, drops) the override for one tool. */
  setLabel(server: string, tool: string, label: McpToolLabel | null, by: string, at: string): void;
  close(): void;
}

const json = <T>(t: string, fallback: T): T => { try { return JSON.parse(t) as T; } catch { return fallback; } }; // a bad row: nothing
type Raw = { name: string; url: string; headers: string; tools: string; refreshed_at: string; stdio: string | null; source: string | null; auth: string | null; added_by: string | null; allow_private: number | null; from_config: number | null; openapi: string | null };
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
const toOpenApi = (t: string | null): OpenApiImport | undefined => {
  const v = t ? json<unknown>(t, undefined) : undefined;
  if (typeof v !== "object" || v === null) return undefined;
  const d = v as Record<string, unknown>;
  if (typeof d["specHash"] !== "string" || typeof d["baseUrl"] !== "string" || !Array.isArray(d["ops"])) return undefined;
  const ops = (d["ops"] as unknown[]).filter((o): o is OpenApiStoredOp => typeof o === "object" && o !== null && typeof (o as Record<string, unknown>)["tool"] === "string"
    && typeof (o as Record<string, unknown>)["method"] === "string" && typeof (o as Record<string, unknown>)["pathTemplate"] === "string"
    && Array.isArray((o as Record<string, unknown>)["params"]) && typeof (o as Record<string, unknown>)["blocked"] === "object");
  return { specHash: d["specHash"], baseUrl: d["baseUrl"], ops };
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
    ...(toOpenApi(r.openapi) ? { openapi: toOpenApi(r.openapi)! } : {}),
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
  for (const [c, def] of [["stdio", "TEXT"], ["source", "TEXT NOT NULL DEFAULT 'config'"], ["auth", "TEXT"], ["added_by", "TEXT"], ["allow_private", "INTEGER NOT NULL DEFAULT 0"], ["from_config", "INTEGER NOT NULL DEFAULT 0"], ["openapi", "TEXT"]] as const) {
    if (!cols().has(c)) db.exec(`ALTER TABLE mcp_connectors ADD COLUMN ${c} ${def}`);
  }
  // #463 [automapal-orcie-be-3]: the install a plugin's pick was made under, null for a connector's pick (and for older rows).
  if (!(db.prepare("PRAGMA table_info(agent_mcp)").all() as { name: string }[]).some((c) => c.name === "install_id")) db.exec("ALTER TABLE agent_mcp ADD COLUMN install_id TEXT");
  db.exec("CREATE TABLE IF NOT EXISTS mcp_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
  // #1364 slice 1 [automapal-orcie-be-2]: the owner's read/write label per tool, when it differs from the annotations.
  db.exec("CREATE TABLE IF NOT EXISTS mcp_tool_labels (server TEXT NOT NULL, tool TEXT NOT NULL, label TEXT NOT NULL, set_by TEXT NOT NULL, set_at TEXT NOT NULL, PRIMARY KEY (server, tool))");
  // #1364 slice 5 [automapal-orcie-be-4]: openapi, null for every other source.
  const COLS = "name, url, headers, tools, refreshed_at, stdio, source, auth, added_by, allow_private, from_config, openapi";
  const getQ = db.prepare(`SELECT ${COLS} FROM mcp_connectors WHERE name=?`);
  const listQ = db.prepare(`SELECT ${COLS} FROM mcp_connectors ORDER BY name`);
  const agentQ = db.prepare("SELECT server, tools, install_id FROM agent_mcp WHERE agent_id=? ORDER BY server");
  const ticked = (n: string) => (db.prepare("SELECT agent_id, tools FROM agent_mcp WHERE server=? ORDER BY agent_id").all(n) as { agent_id: string; tools: string }[])
    .filter((r) => { const t = json<unknown>(r.tools, []); return Array.isArray(t) && t.length > 0; }).map((r) => r.agent_id);
  return {
    get: (n) => { const r = getQ.get(n) as Raw | undefined; return r ? toRow(r) : undefined; },
    list: () => (listQ.all() as Raw[]).map(toRow),
    put: (row) => {
      db.prepare(`INSERT OR REPLACE INTO mcp_connectors (${COLS}) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`)
        .run(row.name, row.url, JSON.stringify(row.headers), JSON.stringify(row.tools), row.refreshedAt, row.stdio ? JSON.stringify(row.stdio) : null,
          row.source ?? "config", row.auth ? JSON.stringify(row.auth) : null, row.addedBy ?? null, row.allowPrivate ? 1 : 0, row.fromConfig ? 1 : 0, row.openapi ? JSON.stringify(row.openapi) : null);
    },
    agent: (a) => (agentQ.all(a) as { server: string; tools: string; install_id: string | null }[]).map((r): AgentConnector => {
      const t = json<unknown>(r.tools, []);
      const names = new Set<string>(); const who: Record<string, McpToolWho> = {}; const approval: Record<string, McpToolApproval> = {}; const own: Record<string, true> = {};
      for (const x of Array.isArray(t) ? t : []) {
        if (typeof x === "string") { names.add(x); continue; }
        // #1364 slice 1: a new-shape tick, `{ name, who }`.
        const n = typeof x === "object" && x !== null ? (x as Record<string, unknown>)["name"] : undefined;
        if (typeof n !== "string") continue;
        names.add(n);
        // #1604 [automapal-orcie-be]: a tick may carry only an approval, so who is read only when it was stored.
        const o = x as Record<string, unknown>;
        if ((!("approval" in o) && !("ownReplies" in o)) || "who" in o) who[n] = parseWho(o["who"]) ?? "owners";
        // A stored approval that no longer parses reads as always (fail closed).
        if ("approval" in o) approval[n] = o["approval"] === "never" ? "never" : "always";
        // #1601 §4.5 [automapal-orcie-be-3]: anything but `true` (a string, 1, a nested object) reads as off.
        if (o["ownReplies"] === true) own[n] = true;
      }
      return {
        server: r.server, tools: [...names].sort(), ...(Object.keys(who).length > 0 ? { who } : {}), ...(Object.keys(approval).length > 0 ? { approval } : {}),
        ...(Object.keys(own).length > 0 ? { ownReplies: own } : {}), ...(r.install_id !== null ? { installId: r.install_id } : {}),
      };
    }).filter((c) => c.tools.length > 0),
    setAgent: (a, pick) => {
      db.exec("BEGIN");
      try {
        db.prepare("DELETE FROM agent_mcp WHERE agent_id=?").run(a);
        const ins = db.prepare("INSERT INTO agent_mcp (agent_id, server, tools, install_id) VALUES (?,?,?,?)");
        for (const c of pick) {
          if (c.tools.length === 0) continue;
          // An old-shape tick stays a bare name; one with a who is `{ name, who }`.
          // #1604 [automapal-orcie-be]: and an approval the owner chose is stored on it too.
          const own = (n: string) => c.ownReplies?.[n] === true;
          const ticks = [...new Set(c.tools)].sort().map((n) => (c.who?.[n] !== undefined || c.approval?.[n] !== undefined || own(n)
            ? {
              name: n, ...(c.who?.[n] !== undefined ? { who: c.who[n] } : {}), ...(c.approval?.[n] !== undefined ? { approval: c.approval[n] } : {}),
              ...(own(n) ? { ownReplies: true as const } : {}),
            } : n));
          ins.run(a, c.server, JSON.stringify(ticks), c.installId ?? null);
        }
        db.exec("COMMIT");
      } catch (e) { db.exec("ROLLBACK"); throw e; }
    },
    removeAgent: (a) => { db.prepare("DELETE FROM agent_mcp WHERE agent_id=?").run(a); },
    remove: (n) => {
      db.exec("BEGIN");
      try {
        if (!getQ.get(n)) { db.exec("ROLLBACK"); return undefined; }
        const had = ticked(n);
        db.prepare("DELETE FROM agent_mcp WHERE server=?").run(n);
        db.prepare("DELETE FROM mcp_tool_labels WHERE server=?").run(n);
        db.prepare("DELETE FROM mcp_connectors WHERE name=?").run(n);
        db.exec("COMMIT");
        return had;
      } catch (e) { db.exec("ROLLBACK"); throw e; }
    },
    keepTicks: (n, keep) => {
      const k = new Set(keep), changed: string[] = [];
      db.exec("BEGIN");
      try {
        for (const r of db.prepare("SELECT agent_id, tools FROM agent_mcp WHERE server=? ORDER BY agent_id").all(n) as { agent_id: string; tools: string }[]) {
          const t = json<unknown>(r.tools, []);
          // #1364 slice 1 [automapal-orcie-be-2]: a `{ name, who }` tick is kept by its name, with its who.
          const tickName = (x: unknown): string | undefined => typeof x === "string" ? x : typeof x === "object" && x !== null && typeof (x as Record<string, unknown>)["name"] === "string" ? (x as Record<string, string>)["name"] : undefined;
          const was = Array.isArray(t) ? t.filter((x) => tickName(x) !== undefined) : [];
          const now = was.filter((x) => k.has(tickName(x)!));
          if (now.length === was.length) continue;
          if (now.length) db.prepare("UPDATE agent_mcp SET tools=? WHERE agent_id=? AND server=?").run(JSON.stringify(now.sort((a, b) => tickName(a)!.localeCompare(tickName(b)!))), r.agent_id, n);
          else db.prepare("DELETE FROM agent_mcp WHERE agent_id=? AND server=?").run(r.agent_id, n);
          changed.push(r.agent_id);
        }
        db.exec("COMMIT");
        return changed;
      } catch (e) { db.exec("ROLLBACK"); throw e; }
    },
    tickedAgents: (n) => ticked(n),
    adoptInstall: (n, installId) => { db.prepare("UPDATE agent_mcp SET install_id=? WHERE server=? AND install_id IS NULL").run(installId, n); },
    dropServer: (n) => {
      db.exec("BEGIN");
      try {
        const had = ticked(n);
        db.prepare("DELETE FROM agent_mcp WHERE server=?").run(n);
        db.prepare("DELETE FROM mcp_tool_labels WHERE server=?").run(n);
        db.exec("COMMIT");
        return had;
      } catch (e) { db.exec("ROLLBACK"); throw e; }
    },
    allowPrivate: () => (db.prepare("SELECT value FROM mcp_settings WHERE key='allowPrivate'").get() as { value: string } | undefined)?.value === "1",
    setAllowPrivate: (on) => { db.prepare("INSERT OR REPLACE INTO mcp_settings (key, value) VALUES ('allowPrivate', ?)").run(on ? "1" : "0"); },
    labels: (server) => Object.fromEntries((db.prepare("SELECT tool, label, set_by, set_at FROM mcp_tool_labels WHERE server=? ORDER BY tool").all(server) as { tool: string; label: string; set_by: string; set_at: string }[])
      .filter((r) => r.label === "read" || r.label === "write").map((r) => [r.tool, { label: r.label as McpToolLabel, setBy: r.set_by, setAt: r.set_at }])),
    setLabel: (server, tool, label, by, at) => {
      if (label === null) db.prepare("DELETE FROM mcp_tool_labels WHERE server=? AND tool=?").run(server, tool);
      else db.prepare("INSERT OR REPLACE INTO mcp_tool_labels (server, tool, label, set_by, set_at) VALUES (?,?,?,?,?)").run(server, tool, label, by, at);
    },
    close: () => db.close(),
  };
}
