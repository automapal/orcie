// #229: connected agents' records (connectors, connector_sessions, connector_consents). The credential itself is only in a mode-600
// file named by `credentialRef` under the data dir; no row and no API answer ever holds it. Author: automapal-orcie-be.
import { createRequire } from "node:module";
import { beginSetup } from "./sqlite-setup.js";
import { chmodSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { randomBytes } from "node:crypto";

const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");

export type ConnectorStatusRow = "connected" | "login expired";
export interface ConnectorRow { readonly agentId: string; readonly service: string; readonly url: string; readonly host: string; readonly credentialRef: string; readonly status: ConnectorStatusRow; readonly createdBy: string; readonly createdAt: string }

export interface ConnectorStore {
  add(r: { agentId: string; service: string; url: string; host: string; createdBy: string }, now: Date): ConnectorRow;
  get(agentId: string): ConnectorRow | undefined;
  setStatus(agentId: string, s: ConnectorStatusRow): void;
  /** Writes the credential to its own mode-600 file (replacing the old one). */
  setCredential(agentId: string, secret: string): void;
  /** Read at call time by the adapter only. */
  credential(agentId: string): string | undefined;
  remove(agentId: string): void;
  session(agentId: string, conversationId: string): string | undefined;
  putSession(agentId: string, conversationId: string, ref: string): void;
  dropSession(agentId: string, conversationId: string): string | undefined;
  /** Every open session of this agent, so the service can be told they ended. */
  sessions(agentId: string): Array<{ conversationId: string; ref: string }>;
  /** Consent: the owner agreed that this conversation's messages are sent to the service (who, when). */
  consent(agentId: string, conversationId: string, by: string, now: Date): void;
  hasConsent(agentId: string, conversationId: string): boolean;
  revokeConsent(agentId: string, conversationId: string): void;
}

export function openSqliteConnectors(dataDir: string, workspaceId: string): ConnectorStore & { close(): void } {
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const dir = join(dataDir, "connectors");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(join(dataDir, "orcie.db"));
  const setupDone = beginSetup(db);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS connectors (workspace_id TEXT NOT NULL, agent_id TEXT NOT NULL, service TEXT NOT NULL, url TEXT NOT NULL, host TEXT NOT NULL, credential_ref TEXT NOT NULL, status TEXT NOT NULL, created_by TEXT NOT NULL, created_at TEXT NOT NULL, PRIMARY KEY (workspace_id, agent_id));
    CREATE TABLE IF NOT EXISTS connector_sessions (workspace_id TEXT NOT NULL, agent_id TEXT NOT NULL, conversation_id TEXT NOT NULL, session_ref TEXT NOT NULL, PRIMARY KEY (workspace_id, agent_id, conversation_id));
    CREATE TABLE IF NOT EXISTS connector_consents (workspace_id TEXT NOT NULL, agent_id TEXT NOT NULL, conversation_id TEXT NOT NULL, given_by TEXT NOT NULL, given_at TEXT NOT NULL, PRIMARY KEY (workspace_id, agent_id, conversation_id));
  `);
  const q = (sql: string) => db.prepare(sql);
  const row = (a: string): ConnectorRow | undefined => {
    const r = q("SELECT * FROM connectors WHERE workspace_id=? AND agent_id=?").get(workspaceId, a) as Record<string, string> | undefined;
    return r ? { agentId: r["agent_id"]!, service: r["service"]!, url: r["url"]!, host: r["host"]!, credentialRef: r["credential_ref"]!, status: r["status"] as ConnectorStatusRow, createdBy: r["created_by"]!, createdAt: r["created_at"]! } : undefined;
  };
  const file = (ref: string) => join(dir, ref);
  setupDone();
  return {
    add(r, now) {
      const credentialRef = `${randomBytes(12).toString("hex")}.cred`;
      q("INSERT INTO connectors (workspace_id, agent_id, service, url, host, credential_ref, status, created_by, created_at) VALUES (?,?,?,?,?,?,?,?,?)")
        .run(workspaceId, r.agentId, r.service, r.url, r.host, credentialRef, "login expired", r.createdBy, now.toISOString());
      return row(r.agentId)!;
    },
    get: row,
    setStatus(a, s) { q("UPDATE connectors SET status=? WHERE workspace_id=? AND agent_id=?").run(s, workspaceId, a); },
    setCredential(a, secret) {
      const r = row(a); if (!r) return;
      writeFileSync(file(r.credentialRef), secret, { mode: 0o600 });
      chmodSync(file(r.credentialRef), 0o600);
    },
    credential(a) {
      const r = row(a); if (!r) return undefined;
      try { const s = readFileSync(file(r.credentialRef), "utf8"); return s === "" ? undefined : s; } catch { return undefined; }
    },
    remove(a) {
      const r = row(a);
      if (r) rmSync(file(r.credentialRef), { force: true });
      for (const t of ["connectors", "connector_sessions", "connector_consents"]) q(`DELETE FROM ${t} WHERE workspace_id=? AND agent_id=?`).run(workspaceId, a);
    },
    session(a, c) { return (q("SELECT session_ref FROM connector_sessions WHERE workspace_id=? AND agent_id=? AND conversation_id=?").get(workspaceId, a, c) as { session_ref: string } | undefined)?.session_ref; },
    putSession(a, c, ref) { q("INSERT OR REPLACE INTO connector_sessions (workspace_id, agent_id, conversation_id, session_ref) VALUES (?,?,?,?)").run(workspaceId, a, c, ref); },
    sessions(a) { return (q("SELECT conversation_id, session_ref FROM connector_sessions WHERE workspace_id=? AND agent_id=?").all(workspaceId, a) as Array<{ conversation_id: string; session_ref: string }>).map((r) => ({ conversationId: r.conversation_id, ref: r.session_ref })); },
    dropSession(a, c) {
      const ref = (q("SELECT session_ref FROM connector_sessions WHERE workspace_id=? AND agent_id=? AND conversation_id=?").get(workspaceId, a, c) as { session_ref: string } | undefined)?.session_ref;
      q("DELETE FROM connector_sessions WHERE workspace_id=? AND agent_id=? AND conversation_id=?").run(workspaceId, a, c);
      return ref;
    },
    consent(a, c, by, now) { q("INSERT OR REPLACE INTO connector_consents (workspace_id, agent_id, conversation_id, given_by, given_at) VALUES (?,?,?,?,?)").run(workspaceId, a, c, by, now.toISOString()); },
    hasConsent(a, c) { return q("SELECT 1 FROM connector_consents WHERE workspace_id=? AND agent_id=? AND conversation_id=?").get(workspaceId, a, c) !== undefined; },
    revokeConsent(a, c) { q("DELETE FROM connector_consents WHERE workspace_id=? AND agent_id=? AND conversation_id=?").run(workspaceId, a, c); },
    close() { db.close(); },
  };
}
