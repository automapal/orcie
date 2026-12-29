// D1660 §2 (#1660 slice 2) [automapal-orcie-be-4]: the session policy. `source = '*'` is the workspace row; any other row is an
// override for that source id. A NULL field in an override means "use the workspace row"; with no workspace row, the built-in
// defaults apply. The rows are read once and cached; `replace` (PUT /api/settings/sessions) drops the cache, so a change applies
// to every session at its next request.
import { createRequire } from "node:module";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { beginSetup } from "./sqlite-setup.js";
import {
  SESSION_WORKSPACE_SOURCE, effectiveSessionPolicy,
  type SessionGeo, type SessionPolicy, type SessionPolicyOverride, type SessionPolicySettings, type SessionPolicyWorkspace,
} from "@orcie/contract";

const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");

export interface SessionPolicyStore {
  /** The stored rows: `workspace` is absent until the first PUT. */
  get(): { workspace?: SessionPolicyWorkspace; overrides: SessionPolicyOverride[] };
  /** Replaces the workspace row and every override in one transaction. */
  replace(settings: SessionPolicySettings, now: Date): void;
  /** The effective policy for one session source, field by field: override, workspace row, `defaults`. */
  effective(source: string, defaults: SessionPolicy): SessionPolicy;
  close(): void;
}

const num = (v: unknown): number | undefined => (v === null || v === undefined ? undefined : Number(v));

export function openSqliteSessionPolicy(dataDir: string, workspaceId: string): SessionPolicyStore {
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(join(dataDir, "orcie.db"));
  const setupDone = beginSetup(db);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS session_policy (workspace_id TEXT NOT NULL, source TEXT NOT NULL, idle_ms INTEGER, max_ms INTEGER,
      renew INTEGER, recheck_ms INTEGER, grace_ms INTEGER, geo TEXT, updated_at TEXT NOT NULL, PRIMARY KEY (workspace_id, source));
  `);
  const q = (sql: string) => db.prepare(sql);
  setupDone();
  let cache: ReturnType<SessionPolicyStore["get"]> | undefined;
  const read = (): ReturnType<SessionPolicyStore["get"]> => {
    if (cache) return cache;
    let workspace: SessionPolicyWorkspace | undefined;
    const overrides: SessionPolicyOverride[] = [];
    for (const r of q("SELECT * FROM session_policy WHERE workspace_id=? ORDER BY source").all(workspaceId) as any[]) {
      const renew = r.renew === null || r.renew === undefined ? undefined : Number(r.renew) === 1;
      if (r.source === SESSION_WORKSPACE_SOURCE) {
        workspace = {
          idleMs: Number(r.idle_ms), maxMs: Number(r.max_ms), renew: renew ?? true, recheckMs: Number(r.recheck_ms),
          graceMs: Number(r.grace_ms), geo: (r.geo === "local" ? "local" : "off") as SessionGeo,
        };
        continue;
      }
      const o: { -readonly [K in keyof SessionPolicyOverride]: SessionPolicyOverride[K] } = { source: String(r.source) };
      if (num(r.idle_ms) !== undefined) o.idleMs = num(r.idle_ms);
      if (num(r.max_ms) !== undefined) o.maxMs = num(r.max_ms);
      if (renew !== undefined) o.renew = renew;
      if (num(r.recheck_ms) !== undefined) o.recheckMs = num(r.recheck_ms);
      if (num(r.grace_ms) !== undefined) o.graceMs = num(r.grace_ms);
      overrides.push(o);
    }
    cache = { ...(workspace ? { workspace } : {}), overrides };
    return cache;
  };
  return {
    get: () => { const c = read(); return { ...c, overrides: [...c.overrides] }; },
    replace(settings, now) {
      const at = now.toISOString(), w = settings.workspace;
      db.exec("BEGIN IMMEDIATE");
      try {
        q("DELETE FROM session_policy WHERE workspace_id=?").run(workspaceId);
        const ins = q("INSERT INTO session_policy (workspace_id, source, idle_ms, max_ms, renew, recheck_ms, grace_ms, geo, updated_at) VALUES (?,?,?,?,?,?,?,?,?)");
        ins.run(workspaceId, SESSION_WORKSPACE_SOURCE, w.idleMs, w.maxMs, w.renew ? 1 : 0, w.recheckMs, w.graceMs, w.geo, at);
        for (const o of settings.overrides) {
          ins.run(workspaceId, o.source, o.idleMs ?? null, o.maxMs ?? null, o.renew === undefined ? null : o.renew ? 1 : 0,
            o.recheckMs ?? null, o.graceMs ?? null, null, at);
        }
        db.exec("COMMIT");
      } catch (e) { db.exec("ROLLBACK"); throw e; } finally { cache = undefined; }
    },
    effective(source, defaults) {
      const c = read();
      return effectiveSessionPolicy(c.workspace, c.overrides.find((o) => o.source === source), defaults);
    },
    close() { db.close(); },
  };
}
