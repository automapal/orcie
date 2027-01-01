// Requests for input and approvals (spec 05, G1). Times are UTC ISO strings, compared as text (same format, so order holds).
// Ids are integers that increase per workspace. A grant lives on its approval's row; redeeming it is one conditional UPDATE, so
// two concurrent redemptions cannot both succeed (spec 05.4).
import { createRequire } from "node:module";
import { beginSetup } from "./sqlite-setup.js";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { REQUEST_LIMITS, type RequestAnswer, type RequestDownload, type RequestMcp, type RequestState, type RequestView } from "@orcie/contract";
import type { RequestStore } from "../ports.js";
import { actionHash, APPROVAL_OPTIONS, APPROVAL_TTL_MS, FYI_LIMITS, openOrder, type Ask } from "../domain/requests.js";

const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");

type Row = {
  id: number; agent_id: string; conversation_id: string; kind: string; state: string; urgency: string; title: string; body: string | null;
  options: string | null; action: string | null; action_hash: string | null; tainted: number; created_at: string; expires_at: string | null;
  snoozed_until: string | null; answer: string | null; answered_at: string | null; answered_by?: string | null; grant_expires_at: string | null; grant_used_at: string | null;
  site: string | null; detail: string | null; download: string | null; mcp?: string | null;
};
/** D122: what a password request's answer says (it is the server's, never the owner's typed text). */
export const PASSWORD_SAVED_ANSWER = "login saved in Passwords";
const HOUR = 3600_000;
/** The server's own notices are asked as this agent id (a reserved name, never an agent's). */
const PLATFORM = "platform";

export function openSqliteRequests(dataDir: string, workspaceId: string): RequestStore & { close(): void } {
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(join(dataDir, "orcie.db"));
  const setupDone = beginSetup(db);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS requests (workspace_id TEXT NOT NULL, id INTEGER NOT NULL, agent_id TEXT NOT NULL, conversation_id TEXT NOT NULL,
      kind TEXT NOT NULL, state TEXT NOT NULL, urgency TEXT NOT NULL, title TEXT NOT NULL, body TEXT, options TEXT, action TEXT, action_hash TEXT,
      tainted INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, expires_at TEXT, snoozed_until TEXT, answer TEXT, answered_at TEXT,
      grant_expires_at TEXT, grant_used_at TEXT, PRIMARY KEY (workspace_id, id));
    CREATE INDEX IF NOT EXISTS requests_state ON requests (workspace_id, state);
    CREATE INDEX IF NOT EXISTS requests_agent ON requests (workspace_id, agent_id, created_at);
  `);
  // D122: vault_request's site, added in place.
  if (!(db.prepare("PRAGMA table_info(requests)").all() as Array<{ name: string }>).some((c) => c.name === "site")) db.exec("ALTER TABLE requests ADD COLUMN site TEXT");
  // C4: a server-made notice's detail (JSON), added in place.
  if (!(db.prepare("PRAGMA table_info(requests)").all() as Array<{ name: string }>).some((c) => c.name === "detail")) db.exec("ALTER TABLE requests ADD COLUMN detail TEXT");
  // #633: the big-download approval's facts (JSON), added in place.
  if (!(db.prepare("PRAGMA table_info(requests)").all() as Array<{ name: string }>).some((c) => c.name === "download")) db.exec("ALTER TABLE requests ADD COLUMN download TEXT");
  // #1604 [automapal-orcie-be]: a connector write-tool approval's facts (JSON), added in place.
  if (!(db.prepare("PRAGMA table_info(requests)").all() as Array<{ name: string }>).some((c) => c.name === "mcp")) db.exec("ALTER TABLE requests ADD COLUMN mcp TEXT");
  // #1317: the D125 manager who answered (a person id), added in place; NULL when an owner answered.
  if (!(db.prepare("PRAGMA table_info(requests)").all() as Array<{ name: string }>).some((c) => c.name === "answered_by")) db.exec("ALTER TABLE requests ADD COLUMN answered_by TEXT");
  const q = (sql: string) => db.prepare(sql);
  const view = (r: Row): RequestView => {
    const answer = r.answer ? (JSON.parse(r.answer) as RequestAnswer) : undefined;
    return {
      id: r.id, agentId: r.agent_id, conversationId: r.conversation_id, kind: r.kind as RequestView["kind"], state: r.state as RequestState,
      urgency: r.urgency as RequestView["urgency"], title: r.title, ...(r.body !== null ? { body: r.body } : {}),
      ...(r.kind === "approval" ? { options: [...APPROVAL_OPTIONS] } : r.options !== null ? { options: JSON.parse(r.options) as string[] } : {}),
      ...(r.action !== null ? { action: r.action } : {}), ...(r.kind === "password" && r.site ? { site: r.site } : {}),
      ...(r.agent_id === PLATFORM && r.detail ? { detail: JSON.parse(r.detail) as Record<string, unknown> } : {}),
      ...(r.kind === "approval" && r.download ? { download: JSON.parse(r.download) as RequestDownload } : {}),
      ...(r.kind === "approval" && r.mcp ? { mcp: JSON.parse(r.mcp) as RequestMcp } : {}), ...(r.tainted ? { tainted: true as const } : {}), createdAt: r.created_at,
      ...(r.expires_at !== null ? { expiresAt: r.expires_at } : {}), ...(r.state === "snoozed" && r.snoozed_until !== null ? { snoozedUntil: r.snoozed_until } : {}),
      ...(answer ? { answer } : {}), ...(r.answered_at !== null ? { answeredAt: r.answered_at } : {}),
      ...(r.answered_by ? { answeredByMember: r.answered_by } : {}),
      ...(r.grant_expires_at !== null ? { grant: { used: r.grant_used_at !== null, expiresAt: r.grant_expires_at } } : {}),
    };
  };
  const row = (id: number) => q("SELECT * FROM requests WHERE workspace_id=? AND id=?").get(workspaceId, id) as Row | undefined;
  const tx = <T>(f: () => T): T => {
    db.exec("BEGIN IMMEDIATE");
    try { const r = f(); db.exec("COMMIT"); return r; } catch (e) { db.exec("ROLLBACK"); throw e; }
  };
  const iso = (d: Date) => d.toISOString();

  setupDone();
  return {
    ask(agentId, conversationId, a: Ask, tainted, now) {
      return tx(() => {
        const t = iso(now);
        // The minute is for agents' status updates; the server's own notices (an invite, then "Shared room from", then an org
        // added, often seconds apart) are each one owner-facing event and must not drop one another.
        if (a.kind === "fyi" && agentId !== PLATFORM) {
          const last = q("SELECT MAX(created_at) AS t FROM requests WHERE workspace_id=? AND agent_id=? AND kind='fyi'").get(workspaceId, agentId) as { t: string | null };
          if (last.t !== null && Date.parse(last.t) > now.getTime() - 60_000 / FYI_LIMITS.perMinute) return { refused: "rate", error: "a status update at most once a minute" };
        } else {
          const same = q("SELECT * FROM requests WHERE workspace_id=? AND agent_id=? AND kind<>'fyi' AND state IN ('open','snoozed') AND title=? ORDER BY id LIMIT 1")
            .get(workspaceId, agentId, a.title) as Row | undefined;
          if (same) {
            // Same title must be the same question: kind and exact action too, else the agent would be handed a request
            // (and a grant) for something other than what it just asked (QA on #49).
            const hash = a.action !== undefined ? actionHash(a.action) : null;
            const opts = a.options ? JSON.stringify(a.options) : null;
            if (same.kind !== a.kind || (same.action_hash ?? null) !== hash || (same.options ?? null) !== opts || (same.site ?? null) !== (a.site ?? null)) return { refused: "conflict", error: `an open request with that title (#${same.id}) asks something different; wait for its answer or use another title` };
            // Tainted is sticky: a tainted repeat marks the open request, so the owner sees the warning (clean never clears it).
            if (tainted && !same.tainted) {
              q("UPDATE requests SET tainted=1 WHERE workspace_id=? AND id=?").run(workspaceId, same.id);
              return { request: view(row(same.id)!), existing: true, marked: true };
            }
            return { request: view(same), existing: true };
          }
          // [automapal-orcie-be-3] #474 5b: these limits are an agent's; the server's own open cards (one per signed-out agent) skip them.
          if (agentId !== PLATFORM) {
            const open = (q("SELECT COUNT(*) AS n FROM requests WHERE workspace_id=? AND agent_id=? AND state IN ('open','snoozed')").get(workspaceId, agentId) as { n: number }).n;
            if (open >= REQUEST_LIMITS.openPerAgent) return { refused: "limit", error: `you already have ${REQUEST_LIMITS.openPerAgent} open requests; wait for answers first` };
            const hour = (q("SELECT COUNT(*) AS n FROM requests WHERE workspace_id=? AND agent_id=? AND kind<>'fyi' AND created_at>?").get(workspaceId, agentId, iso(new Date(now.getTime() - HOUR))) as { n: number }).n;
            if (hour >= REQUEST_LIMITS.asksPerHour) return { refused: "rate", error: `at most ${REQUEST_LIMITS.asksPerHour} requests an hour` };
          }
        }
        const id = (q("SELECT COALESCE(MAX(id),0)+1 AS n FROM requests WHERE workspace_id=?").get(workspaceId) as { n: number }).n;
        q(`INSERT INTO requests (workspace_id, id, agent_id, conversation_id, kind, state, urgency, title, body, options, action, action_hash, tainted, created_at, expires_at, site, detail, download, mcp)
           VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(workspaceId, id, agentId, conversationId, a.kind, a.kind === "fyi" ? "fyi" : "open", a.urgency, a.title,
          a.body ?? null, a.options ? JSON.stringify(a.options) : null, a.action ?? null, a.action !== undefined ? actionHash(a.action) : null, tainted ? 1 : 0, t,
          a.kind === "approval" ? iso(new Date(now.getTime() + APPROVAL_TTL_MS)) : null, a.kind === "password" ? (a.site ?? null) : null,
          agentId === PLATFORM && a.detail ? JSON.stringify(a.detail) : null, a.kind === "approval" && a.download ? JSON.stringify(a.download) : null,
          a.kind === "approval" && a.mcp ? JSON.stringify(a.mcp) : null);
        if (a.kind === "fyi") {
          q(`DELETE FROM requests WHERE workspace_id=? AND agent_id=? AND kind='fyi' AND id NOT IN
             (SELECT id FROM requests WHERE workspace_id=? AND agent_id=? AND kind='fyi' ORDER BY id DESC LIMIT ?)`).run(workspaceId, agentId, workspaceId, agentId, FYI_LIMITS.kept);
        }
        return { request: view(row(id)!), existing: false };
      });
    },
    get(id) { const r = row(id); return r ? view(r) : undefined; },
    list(state, agentId) {
      const f = agentId !== undefined ? " AND agent_id=?" : ""; const args: (string | number)[] = agentId !== undefined ? [workspaceId, agentId] : [workspaceId];
      const rows = (sql: string, limit: number) => (q(`SELECT * FROM requests WHERE workspace_id=?${f} ${sql} LIMIT ${limit}`).all(...args) as Row[]).map(view);
      switch (state) {
        case "open": return rows("AND state='open'", 500).sort(openOrder);
        case "snoozed": return rows("AND state='snoozed' ORDER BY snoozed_until, id", 500);
        case "history": return rows("AND state IN ('answered','dismissed','expired') ORDER BY COALESCE(answered_at, created_at) DESC, id DESC", REQUEST_LIMITS.historyMax);
        case "fyi": return rows("AND state='fyi' ORDER BY id DESC", 500);
        case "all": return rows("ORDER BY id DESC", 500);
      }
    },
    openCount() { return (q("SELECT COUNT(*) AS n FROM requests WHERE workspace_id=? AND state='open'").get(workspaceId) as { n: number }).n; },
    answer(id, a, now, byMember) {
      return tx(() => {
        const r = row(id);
        if (!r) return "not_found";
        if (r.state !== "open" && r.state !== "snoozed") return "already_answered";
        const approved = r.kind === "approval" && "option" in a && a.option === 0;
        q("UPDATE requests SET state='answered', answer=?, answered_at=?, answered_by=?, snoozed_until=NULL, grant_expires_at=? WHERE workspace_id=? AND id=?")
          .run(JSON.stringify(a), iso(now), byMember ?? null, approved ? iso(new Date(now.getTime() + APPROVAL_TTL_MS)) : null, workspaceId, id);
        return view(row(id)!);
      });
    },
    passwordSaved(agentId, site, now) {
      // D122: the owner saved or granted a login for this site to this agent: its open password requests for the site are done.
      return tx(() => {
        const ids = q("SELECT id FROM requests WHERE workspace_id=? AND agent_id=? AND kind='password' AND site=? AND state IN ('open','snoozed')").all(workspaceId, agentId, site) as { id: number }[];
        for (const { id } of ids) q("UPDATE requests SET state='answered', answer=?, answered_at=?, snoozed_until=NULL WHERE workspace_id=? AND id=?").run(JSON.stringify({ text: PASSWORD_SAVED_ANSWER }), iso(now), workspaceId, id);
        return ids.map(({ id }) => view(row(id)!));
      });
    },
    snooze(id, minutes, now) {
      return tx(() => {
        const r = row(id);
        if (!r) return "not_found" as const;
        if (r.state !== "open") return "not_open" as const;
        q("UPDATE requests SET state='snoozed', snoozed_until=? WHERE workspace_id=? AND id=? AND state='open'").run(iso(new Date(now.getTime() + minutes * 60_000)), workspaceId, id);
        return view(row(id)!);
      });
    },
    dismiss(id) {
      return tx(() => {
        const r = row(id);
        if (!r) return "not_found" as const;
        if (r.state === "answered") return "answered" as const;
        // Already closed without an answer: dismissed, or expired (the agent was told then). No change, no second notice.
        if (r.state === "dismissed" || r.state === "expired") return { request: view(r), changed: false };
        q("UPDATE requests SET state='dismissed', snoozed_until=NULL WHERE workspace_id=? AND id=? AND state NOT IN ('answered','dismissed','expired')").run(workspaceId, id);
        return { request: view(row(id)!), changed: true };
      });
    },
    redeem(agentId, id, action, now) {
      const t = iso(now);
      const ok = q(`UPDATE requests SET grant_used_at=? WHERE workspace_id=? AND id=? AND agent_id=? AND kind='approval' AND state='answered'
        AND grant_expires_at IS NOT NULL AND grant_used_at IS NULL AND grant_expires_at>? AND action_hash=?`).run(t, workspaceId, id, agentId, t, actionHash(action));
      if (Number(ok.changes) === 1) return "used";
      const r = row(id);
      if (!r || r.agent_id !== agentId) return "not_yours";
      if (r.kind !== "approval") return "not_an_approval";
      if (r.state !== "answered") return r.state === "open" || r.state === "snoozed" ? "not_answered" : "not_approved";
      if (r.grant_expires_at === null) return "denied";
      if (r.grant_used_at !== null) return "already_used";
      if (r.grant_expires_at <= t) return "grant_expired";
      return "action_differs";
    },
    latestApproval(agentId, action) {
      const r = q("SELECT * FROM requests WHERE workspace_id=? AND agent_id=? AND kind='approval' AND action_hash=? ORDER BY id DESC LIMIT 1")
        .get(workspaceId, agentId, actionHash(action)) as Row | undefined;
      return r && r.action === action ? view(r) : undefined;
    },
    sweep(now) {
      return tx(() => {
        const t = iso(now);
        const expired = q("SELECT id FROM requests WHERE workspace_id=? AND kind='approval' AND state IN ('open','snoozed') AND expires_at<=?").all(workspaceId, t) as { id: number }[];
        for (const { id } of expired) q("UPDATE requests SET state='expired', snoozed_until=NULL WHERE workspace_id=? AND id=?").run(workspaceId, id);
        const woken = q("SELECT id FROM requests WHERE workspace_id=? AND state='snoozed' AND snoozed_until<=?").all(workspaceId, t) as { id: number }[];
        for (const { id } of woken) q("UPDATE requests SET state='open', snoozed_until=NULL WHERE workspace_id=? AND id=?").run(workspaceId, id);
        return { expired: expired.map((x) => view(row(x.id)!)), woken: woken.map((x) => view(row(x.id)!)) };
      });
    },
    close() { db.close(); },
  };
}
