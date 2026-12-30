// D131 slice 3: import of an agents bundle (design `docs/design/d131-export-import.md` rules 4-5, § Import checks 2-5).
// `planImport` reads an unpacked bundle folder (unpack() already checked every path, type and size against the manifest) and
// this Orcie's database, and checks every row before anything is written: unknown tables, columns or members, a value of the
// wrong type, a field over the routes' limits, or a reference to something not in the bundle refuse the whole import
// (`bad_entry`). It returns the preview and the rows as they will be inserted: new ids where one is taken here (one map for the
// whole import), "Name (imported)" where a name is, every agent paused, queued tasks held, each DM's session tainted.
// `applyImport` writes the rows in one transaction, then moves the /data folders and DM files in. Author: automapal-backend-dev.
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { AGENT_NAME_PATTERN, AUTONOMY_LEVELS, FILE_LIMITS, ORG_LIMITS, PROFILE_LIMITS, isValidId, type ImportPreview } from "@orcie/contract";
import { agentNameKey, isReservedAgentName } from "../domain/agents.js";
import { AGENT_TABLES, DM_TABLES } from "./bundle-export.js";

export class ImportRefused extends Error {
  constructor(readonly code: "bad_entry", readonly why: string) { super(`${code}: ${why}`); }
}
const refuse = (why: string): never => { throw new ImportRefused("bad_entry", why); };

type Row = Record<string, unknown>;
type Col = { name: string; type: string; notnull: boolean; hasDefault: boolean };
const TABLES = [...AGENT_TABLES, ...DM_TABLES] as const;
type Table = (typeof TABLES)[number];
/** Imported message text: agents post longer than the 8000 a member may send; this is the most one stored row may hold here. */
export const IMPORT_TEXT_MAX = 200_000;
const NOTES_MAX = 1_000_000;

export interface ImportPlan {
  preview: Omit<ImportPreview, "id">;
  /** Rows to insert, per table, with every id already mapped (workspace_id added at apply). */
  rows: Record<string, Row[]>;
  /** Extra rows: the pause, the tainted session and the delivery position of each agent's DM. */
  pause: Array<{ agentId: string }>;
  sessions: Array<{ agentId: string; conversationId: string; providerId: string }>;
  positions: Array<{ agentId: string; conversationId: string; seq: number }>;
  /** Folders and files to move in after the rows commit: from the unpacked folder to the data folder. */
  moves: Array<{ from: string; to: string }>;
  result: { agents: Array<{ sourceId: string; id: string; name: string; dmId: string }>; messages: number; schedulesPaused: number };
}

export interface ImportHost {
  /** Signed-in providers here (a warning only: provider sign-ins never travel). */
  providerSignedIn: (providerId: string) => boolean;
  /** The machine's size: an agent's cpus and memory are brought down to what this machine can give. */
  host: { cpus: number; memoryMb: number };
  now: Date;
}

const columnsOf = (db: DatabaseSync, t: string): Col[] =>
  (db.prepare(`PRAGMA table_info(${t})`).all() as Array<{ name: string; type: string; notnull: number; dflt_value: unknown }>)
    .map((c) => ({ name: c.name, type: c.type.toUpperCase(), notnull: c.notnull === 1, hasDefault: c.dflt_value !== null }));

/** One row from a bundle, checked against this database's columns: no unknown column, the right type, NOT NULL filled. */
function typedRow(t: string, raw: unknown, cols: Col[]): Row {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) refuse(`${t}: a row is not an object`);
  const o = raw as Row, out: Row = {};
  const byName = new Map(cols.map((c) => [c.name, c]));
  for (const [k, v] of Object.entries(o)) {
    const c = byName.get(k);
    if (!c || k === "workspace_id") refuse(`${t}: unknown column ${k}`);
    if (v === null) { if (c!.notnull) refuse(`${t}.${k} may not be empty`); out[k] = null; continue; }
    if (c!.type === "TEXT" && typeof v !== "string") refuse(`${t}.${k} must be text`);
    if (c!.type === "INTEGER" && !(typeof v === "number" && Number.isSafeInteger(v))) refuse(`${t}.${k} must be a whole number`);
    if (c!.type === "REAL" && !(typeof v === "number" && Number.isFinite(v))) refuse(`${t}.${k} must be a number`);
    if (c!.type === "BLOB") refuse(`${t}.${k}: no carried table has blobs`);
    out[k] = v;
  }
  for (const c of cols) if (c.name !== "workspace_id" && c.notnull && !c.hasDefault && !(c.name in out)) refuse(`${t}.${c.name} is missing`);
  return out;
}

const str = (r: Row, k: string) => (typeof r[k] === "string" ? (r[k] as string) : "");
const within = (t: string, r: Row, k: string, max: number) => { if ([...str(r, k)].length > max) refuse(`${t}.${k} is longer than ${max}`); };
const oneOf = (t: string, r: Row, k: string, ok: readonly unknown[]) => { if (r[k] !== undefined && !ok.includes(r[k])) refuse(`${t}.${k} is not one of ${ok.join(", ")}`); };

/** The first of base, base-2, base-3 ... (at most 64 characters) that is free in `taken`; reserved in it once chosen. */
function freeId(base: string, taken: Set<string>): string {
  for (let n = 1; ; n++) {
    const suffix = n === 1 ? "" : `-${n}`;
    const id = `${base.slice(0, 64 - suffix.length)}${suffix}`;
    if (!taken.has(id)) { taken.add(id); return id; }
  }
}

export function planImport(dataDir: string, workspaceId: string, unpacked: string, h: ImportHost): ImportPlan {
  // Members: rows/<table>.jsonl for the carried tables, rows/manifest-counts.json, files/<id>, agents/<id>/... Nothing else.
  for (const top of readdirSync(unpacked)) if (!["rows", "files", "agents"].includes(top)) refuse(`unknown part ${top}`);
  const rowFiles = existsSync(join(unpacked, "rows")) ? readdirSync(join(unpacked, "rows")) : [];
  for (const f of rowFiles) if (f !== "manifest-counts.json" && !(TABLES as readonly string[]).some((t) => f === `${t}.jsonl`)) refuse(`unknown table file ${f}`);

  const db = new DatabaseSync(join(dataDir, "orcie.db"), { readOnly: true });
  try {
    const cols = Object.fromEntries(TABLES.map((t) => [t, columnsOf(db, t)])) as Record<Table, Col[]>;
    const read = (t: Table): Row[] => {
      const p = join(unpacked, "rows", `${t}.jsonl`);
      if (!existsSync(p)) return [];
      if (cols[t].length === 0) refuse(`${t}: no such table here`);
      return readFileSync(p, "utf8").split("\n").filter((l) => l !== "").map((l) => {
        let v: unknown;
        try { v = JSON.parse(l); } catch { refuse(`${t}: a line is not JSON`); }
        return typedRow(t, v, cols[t]);
      });
    };
    const src = Object.fromEntries(TABLES.map((t) => [t, read(t)])) as Record<Table, Row[]>;
    const ids = (t: string, col = "id") => new Set((db.prepare(`SELECT ${col} AS v FROM ${t} WHERE workspace_id = ?`).all(workspaceId) as Array<{ v: unknown }>).map((r) => String(r.v)));
    const has = (t: string) => db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(t) !== undefined;
    // Retired agents keep their ids (store.agent finds them): every id here is taken, live or not.
    const taken = { agents: ids("agents"), conversations: ids("conversations"), files: ids("files"),
      reminders: has("reminders") ? ids("reminders") : new Set<string>(), promises: has("promises") ? ids("promises") : new Set<string>(), tasks: has("tasks") ? ids("tasks") : new Set<string>() };
    const names = new Set((db.prepare("SELECT name FROM agents WHERE workspace_id = ? AND retired = 0").all(workspaceId) as Array<{ name: string }>).map((r) => agentNameKey(r.name)));
    let nextRequest = has("requests") ? Number((db.prepare("SELECT COALESCE(MAX(id), 0) AS n FROM requests WHERE workspace_id = ?").get(workspaceId) as { n: number }).n) + 1 : 1;

    // Agents first: every other row must name one of them.
    const agentMap = new Map<string, string>(), convMap = new Map<string, string>(), fileMap = new Map<string, string>();
    const agentRows = src.agents;
    if (agentRows.length === 0) refuse("no agents");
    for (const a of agentRows) {
      const id = str(a, "id");
      if (!isValidId(id) || agentMap.has(id)) refuse("agents.id is not a valid, unique id");
      agentMap.set(id, ""); // filled below, once every source id is known
    }
    const srcConvs = new Map(src.conversations.map((c) => [str(c, "id"), c]));
    if (srcConvs.size !== src.conversations.length) refuse("conversations.id repeats");
    const outAgents: Row[] = [], preview: ImportPreview["agents"] = [], result: ImportPlan["result"]["agents"] = [];
    const warnings = new Set<ImportPreview["warnings"][number]>();
    const budgetOf = new Map(src.agent_budget.map((r) => [str(r, "agent_id"), { tokens: r["daily_tokens"], actions: r["daily_actions"] }]));
    const autonomyOf = new Map(src.agent_autonomy.map((r) => [str(r, "agent_id"), str(r, "level")]));
    for (const a of agentRows) {
      const t = "agents", sourceId = str(a, "id");
      const name = str(a, "name");
      if (!AGENT_NAME_PATTERN.test(name) || name.trim() === "" || isReservedAgentName(name)) refuse("agents.name fails the hire rules");
      if (a["retired"] !== undefined && a["retired"] !== 0) refuse("agents.retired: a laid-off agent is not exported");
      for (const [k, max] of [["profile_role", PROFILE_LIMITS.role], ["profile_description", PROFILE_LIMITS.description], ["profile_instructions", PROFILE_LIMITS.instructions],
        ["profile_skills", PROFILE_LIMITS.skills], ["profile_memory", PROFILE_LIMITS.startingMemory], ["org_team", ORG_LIMITS.team], ["org_responsibilities", ORG_LIMITS.responsibilities],
        ["provider_id", 40], ["model", 80], ["profile_by", 2000]] as const) within(t, a, k, max);
      if (str(a, "provider_id") === "") refuse("agents.provider_id is empty");
      for (const k of ["web_on", "browser_on", "shared_rooms_off", "sudo_on"]) oneOf(t, a, k, [0, 1]);
      oneOf(t, a, "role", ["worker", "hr"]);
      if (a["cpus"] !== undefined && (a["cpus"] as number) <= 0) refuse("agents.cpus must be above 0");
      if (a["memory_mb"] !== undefined && (a["memory_mb"] as number) < 256) refuse("agents.memory_mb is too small");
      if (a["disk_gb"] !== undefined && a["disk_gb"] !== null && ((a["disk_gb"] as number) < 1 || (a["disk_gb"] as number) > 4096)) refuse("agents.disk_gb is out of range");
      const dm = srcConvs.get(str(a, "dm_id"));
      if (!dm || dm["kind"] !== "owner-dm") refuse("agents.dm_id names no owner DM in the bundle");
      // New ids only where taken here; the DM follows its agent's new id when its own is taken too.
      const id = taken.agents.has(sourceId) ? freeId(`${sourceId}-imported`, taken.agents) : (taken.agents.add(sourceId), sourceId);
      agentMap.set(sourceId, id);
      const dmSrc = str(a, "dm_id");
      convMap.set(dmSrc, taken.conversations.has(dmSrc) ? freeId(`dm-${id}`, taken.conversations) : (taken.conversations.add(dmSrc), dmSrc));
      let newName = name;
      if (names.has(agentNameKey(newName))) {
        warnings.add("names_changed");
        // "Name imported" (the design's "Name (imported)": a bracket isn't a name character, so the hire rules would refuse it).
        const base = name.slice(0, 28).trimEnd();
        for (let n = 1; ; n++) { newName = n === 1 ? `${base} imported` : `${base} imported ${n}`; if (!names.has(agentNameKey(newName))) break; }
      }
      names.add(agentNameKey(newName));
      if (!h.providerSignedIn(str(a, "provider_id"))) warnings.add("provider_not_signed_in");
      outAgents.push({ ...a, id, name: newName, dm_id: convMap.get(dmSrc)!, role: "worker", retired: 0, created_at: str(a, "created_at"),
        cpus: Math.min(Number(a["cpus"] ?? 1), h.host.cpus), memory_mb: Math.min(Number(a["memory_mb"] ?? 2048), Math.floor(h.host.memoryMb * 0.75)) });
      const raised: ImportPreview["agents"][number]["raised"] = {};
      // QA on c2278c3d: every switch that arrives on is shown, web and the browser included (a fresh hire has them on too, but
      // the owner should see what the bundle turns on), and a daily budget the bundle sets.
      if (a["sudo_on"] === 1) raised.sudo = true;
      if (a["web_on"] === 1) raised.web = true;
      if (a["browser_on"] === 1) raised.browser = true;
      // agent_budget holds limits in tokens and actions, not money: dailyBudget stays for a money limit (lead, QA on e86fd972).
      const budget = budgetOf.get(sourceId);
      if (typeof budget?.tokens === "number") raised.dailyTokens = budget.tokens;
      if (typeof budget?.actions === "number") raised.dailyActions = budget.actions;
      if (a["disk_gb"] !== undefined && a["disk_gb"] !== null) raised.diskGb = a["disk_gb"] as number;
      const lvl = autonomyOf.get(sourceId);
      if (lvl !== undefined && lvl !== "off") raised.autonomy = true;
      preview.push({ name, ...(newName !== name ? { newName } : {}), conversations: 0, messages: 0, notes: 0, dataBytes: 0, browser: false, raised });
      result.push({ sourceId, id, name: newName, dmId: convMap.get(dmSrc)! });
    }
    // Second pass on agents: references between them (manager, hired by) follow the map or are cleared; a person isn't carried.
    for (const a of outAgents) {
      const m = str(a, "org_manager");
      a["org_manager"] = m && agentMap.has(m) ? agentMap.get(m)! : "";
      a["org_manager_person"] = "";
      const by = str(a, "hired_by");
      a["hired_by"] = by && agentMap.has(by) ? agentMap.get(by)! : "";
    }
    const agentOf = (t: string, r: Row, k = "agent_id") => { const v = str(r, k); if (!agentMap.has(v)) refuse(`${t}.${k} names no agent in the bundle`); return agentMap.get(v)!; };
    const idxOf = new Map(result.map((r, i) => [r.id, i]));

    // Conversations: only the agents' own DMs in this slice (rooms are slice 6). Never relaxed on arrival (D102: the owner turns it on here).
    const outConvs: Row[] = [];
    const dmOwner = new Map(agentRows.map((a) => [str(a, "dm_id"), str(a, "id")]));
    for (const c of src.conversations) {
      const t = "conversations", cid = str(c, "id");
      const owner = dmOwner.get(cid);
      if (!owner || c["kind"] !== "owner-dm") refuse("conversations: only the exported agents' own DMs are carried");
      if ((c["owner_person"] ?? null) !== null || (c["member_person"] ?? null) !== null) refuse("conversations: a co-owner's or member's DM is not carried");
      if (c["dm_agent"] !== undefined && c["dm_agent"] !== null && c["dm_agent"] !== owner) refuse("conversations.dm_agent is another agent");
      within(t, c, "title", 120); within(t, c, "purpose", 300);
      oneOf(t, c, "relaxed", ["default", "on", "off"]); oneOf(t, c, "reply_mode", ["parallel", "sequential"]); oneOf(t, c, "archived", [0, 1]);
      const agentId = agentMap.get(owner!)!;
      outConvs.push({ ...c, id: convMap.get(cid)!, title: result[idxOf.get(agentId)!]!.name, dm_agent: c["dm_agent"] == null ? null : agentId, relaxed: "default" });
      preview[idxOf.get(agentId)!]!.conversations++;
    }
    const convOf = (t: string, r: Row, k = "conversation_id", optional = false) => {
      const v = r[k];
      if (optional && (v === undefined || v === null)) return v ?? null;
      if (typeof v !== "string" || !convMap.has(v)) refuse(`${t}.${k} names no conversation in the bundle`);
      return convMap.get(v as string)!;
    };

    // Messages: history as it was, taint flags kept. Seqs unique per conversation; an agent sender follows the map.
    const outMsgs: Row[] = [], maxSeq = new Map<string, number>(), seen = new Set<string>();
    for (const m of src.messages) {
      const t = "messages";
      const conv = convOf(t, m) as string;
      const seq = m["seq"] as number;
      if (!(seq >= 1) || seen.has(`${conv}/${seq}`)) refuse("messages.seq must be a unique positive number per conversation");
      seen.add(`${conv}/${seq}`);
      within(t, m, "text", IMPORT_TEXT_MAX); within(t, m, "sender_name", 120); within(t, m, "client_message_id", 200);
      oneOf(t, m, "tainted", [0, 1]); oneOf(t, m, "taint_local", [0, 1]); oneOf(t, m, "sender_role", ["owner", "member", "agent", "system", "guest"]);
      const sender = str(m, "sender_id"), notice = m["notice_agent_id"];
      if (m["sender_role"] === "agent" && !agentMap.has(sender)) refuse("messages: an agent message from an agent not in the bundle");
      outMsgs.push({ ...m, conversation_id: conv, sender_id: agentMap.get(sender) ?? sender,
        ...(typeof notice === "string" ? { notice_agent_id: agentMap.get(notice) ?? null } : {}) });
      maxSeq.set(conv, Math.max(maxSeq.get(conv) ?? 0, seq));
      const owner = [...convMap].find(([, v]) => v === conv)![0];
      preview[idxOf.get(agentMap.get(dmOwner.get(owner)!)!)!]!.messages++;
    }

    // Files: the row and its bytes (a row whose bytes were gone at export stays a row, as at the source).
    const outFiles: Row[] = [], moves: ImportPlan["moves"] = [];
    for (const f of src.files) {
      const t = "files", fid = str(f, "id");
      if (!isValidId(fid) || fileMap.has(fid)) refuse("files.id is not a valid, unique id");
      within(t, f, "name", FILE_LIMITS.nameMax); within(t, f, "content_type", 200);
      if (!((f["size"] as number) >= 0 && (f["size"] as number) <= FILE_LIMITS.maxBytes)) refuse("files.size is out of range");
      const nid = taken.files.has(fid) ? freeId(`${fid}-i`, taken.files) : (taken.files.add(fid), fid);
      fileMap.set(fid, nid);
      const conv = convOf(t, f) as string;
      if (f["message_seq"] != null && !seen.has(`${conv}/${f["message_seq"] as number}`)) refuse("files.message_seq names no message in the bundle");
      const bytes = join(unpacked, "files", fid);
      if (existsSync(bytes)) {
        if (lstatSync(bytes).size !== f["size"]) refuse("files: the bytes and the row disagree on the size");
        moves.push({ from: bytes, to: join(dataDir, "files", nid) });
      }
      outFiles.push({ ...f, id: nid, conversation_id: conv });
    }
    if (existsSync(join(unpacked, "files"))) for (const n of readdirSync(join(unpacked, "files"))) if (!fileMap.has(n)) refuse("files: bytes with no row");

    // Each agent's own state.
    const one = (t: Table) => { const s = new Set<string>(); for (const r of src[t]) { const a = agentOf(t, r); if (s.has(a)) refuse(`${t}: two rows for one agent`); s.add(a); } };
    one("agent_notes"); one("agent_autonomy"); one("agent_budget");
    const outNotes = src.agent_notes.map((r) => { within("agent_notes", r, "notes", NOTES_MAX); const a = agentOf("agent_notes", r); if (str(r, "notes")) preview[idxOf.get(a)!]!.notes++; return { ...r, agent_id: a }; });
    const outAutonomy: Row[] = src.agent_autonomy.map((r) => { oneOf("agent_autonomy", r, "level", AUTONOMY_LEVELS); return { ...r, agent_id: agentOf("agent_autonomy", r) }; });
    const outBudget = src.agent_budget.map((r) => {
      for (const k of ["daily_tokens", "daily_actions"]) if (r[k] != null && (r[k] as number) < 0) refuse(`agent_budget.${k} is negative`);
      return { ...r, agent_id: agentOf("agent_budget", r) };
    });
    let schedules = outAutonomy.filter((r) => r["level"] !== "off").length;
    const idFor = (t: "reminders" | "promises" | "tasks", r: Row) => {
      const id = str(r, "id");
      if (!isValidId(id)) refuse(`${t}.id is not a valid id`);
      return taken[t].has(id) ? freeId(`${id}-i`, taken[t]) : (taken[t].add(id), id);
    };
    const outReminders = src.reminders.map((r) => {
      oneOf("reminders", r, "state", ["pending", "fired", "cancelled"]); within("reminders", r, "note", 4000);
      if (r["state"] === "pending") schedules++;
      return { ...r, id: idFor("reminders", r), agent_id: agentOf("reminders", r), ...("conversation_id" in r ? { conversation_id: convOf("reminders", r, "conversation_id", true) } : {}) };
    });
    const outPromises = src.promises.map((r) => { within("promises", r, "text", 4000); return { ...r, id: idFor("promises", r), agent_id: agentOf("promises", r) }; });
    // A queued task arrives held: it runs only once the owner releases it here (rule 5).
    const outTasks = src.tasks.map((r) => {
      within("tasks", r, "title", 200); within("tasks", r, "text", IMPORT_TEXT_MAX);
      const open = r["state"] === "queued" || r["state"] === "running";
      if (open) schedules++;
      return { ...r, id: idFor("tasks", r), agent_id: agentOf("tasks", r), ...(open ? { state: "queued", held: 1 } : {}) };
    });
    // Requests are history: new numbers here; an approval granted at the source is never usable here (used at import).
    const outRequests = src.requests.map((r) => {
      within("requests", r, "title", 200); within("requests", r, "body", 8000); within("requests", r, "action", 2000);
      const grant = r["grant_expires_at"] != null && r["grant_used_at"] == null;
      return { ...r, id: nextRequest++, agent_id: agentOf("requests", r), conversation_id: convOf("requests", r) as string,
        ...(grant ? { grant_used_at: h.now.toISOString() } : {}), ...(r["state"] === "open" || r["state"] === "snoozed" ? { state: "expired" } : {}) };
    });

    // /data: agents/<source id>/... for an agent in the bundle only.
    if (existsSync(join(unpacked, "agents"))) for (const n of readdirSync(join(unpacked, "agents"))) {
      if (!agentMap.has(n)) refuse("agents/: a folder for an agent not in the bundle");
      const to = agentMap.get(n)!;
      if (existsSync(join(dataDir, "agents", to))) refuse("agents/: the new agent's folder already exists here");
      moves.push({ from: join(unpacked, "agents", n), to: join(dataDir, "agents", to) });
      preview[idxOf.get(to)!]!.dataBytes = treeBytes(join(unpacked, "agents", n));
    }

    const sessions = result.map((r) => ({ agentId: r.id, conversationId: str(outAgents[idxOf.get(r.id)!]!, "dm_id"), providerId: str(outAgents[idxOf.get(r.id)!]!, "provider_id") }));
    return {
      preview: { agents: preview, rooms: [], vaultEntries: 0, people: 0, schedules, warnings: [...warnings] },
      rows: { agents: outAgents, conversations: outConvs, messages: outMsgs, files: outFiles, agent_notes: outNotes, agent_autonomy: outAutonomy,
        agent_budget: outBudget, reminders: outReminders, promises: outPromises, tasks: outTasks, requests: outRequests },
      pause: result.map((r) => ({ agentId: r.id })),
      sessions,
      positions: sessions.map((s) => ({ agentId: s.agentId, conversationId: s.conversationId, seq: maxSeq.get(s.conversationId) ?? 0 })),
      moves,
      result: { agents: result, messages: outMsgs.length, schedulesPaused: schedules },
    };
  } finally { db.close(); }
}

function treeBytes(p: string): number {
  const st = lstatSync(p);
  if (st.isFile()) return st.size;
  if (!st.isDirectory()) return 0;
  return readdirSync(p).reduce((n, c) => n + treeBytes(join(p, c)), 0);
}

/**
 * Writes a plan: every row in one IMMEDIATE transaction (any failure rolls all of it back), then the files and /data folders
 * are moved into place. A failed move removes what was moved and deletes the rows again, so nothing half-imported is left.
 */
export function applyImport(dataDir: string, workspaceId: string, plan: ImportPlan, now: Date): void {
  const db = new DatabaseSync(join(dataDir, "orcie.db"));
  try {
    db.exec("PRAGMA busy_timeout = 5000");
    const insert = (t: string, r: Row) => {
      const ks = ["workspace_id", ...Object.keys(r)];
      db.prepare(`INSERT INTO ${t} (${ks.join(", ")}) VALUES (${ks.map(() => "?").join(", ")})`).run(workspaceId, ...Object.values(r) as Array<string | number | null>);
    };
    const order = ["agents", "conversations", "messages", "files", "agent_notes", "agent_autonomy", "agent_budget", "reminders", "promises", "tasks", "requests"];
    db.exec("BEGIN IMMEDIATE");
    try {
      for (const t of order) for (const r of plan.rows[t] ?? []) insert(t, r);
      for (const p of plan.pause) db.prepare("INSERT INTO agent_pause (workspace_id, agent_id, since) VALUES (?,?,?)").run(workspaceId, p.agentId, now.toISOString());
      for (const s of plan.sessions) db.prepare("INSERT INTO sessions (workspace_id, agent_id, conversation_id, provider_id, session_ref, taint_fresh) VALUES (?,?,?,?,'',1)").run(workspaceId, s.agentId, s.conversationId, s.providerId);
      for (const p of plan.positions) db.prepare("INSERT INTO delivery_positions (workspace_id, agent_id, conversation_id, seq) VALUES (?,?,?,?)").run(workspaceId, p.agentId, p.conversationId, p.seq);
      db.exec("COMMIT");
    } catch (e) { try { db.exec("ROLLBACK"); } catch { /* already rolled back */ } throw e; }
    const moved: string[] = [];
    try {
      for (const m of plan.moves) { mkdirSync(join(m.to, ".."), { recursive: true }); renameSync(m.from, m.to); moved.push(m.to); }
    } catch (e) {
      for (const p of moved) rmSync(p, { recursive: true, force: true });
      undoRows(db, workspaceId, plan);
      throw e;
    }
  } finally { db.close(); }
}

/** After a failed move: the plan's rows deleted again, in one transaction. */
function undoRows(db: DatabaseSync, ws: string, plan: ImportPlan): void {
  const agents = plan.result.agents.map((a) => a.id), convs = (plan.rows["conversations"] ?? []).map((c) => String(c["id"]));
  const del = (t: string, col: string, vs: unknown[]) => { for (const v of vs) db.prepare(`DELETE FROM ${t} WHERE workspace_id = ? AND ${col} = ?`).run(ws, v as string | number); };
  db.exec("BEGIN IMMEDIATE");
  try {
    for (const t of ["agent_notes", "agent_autonomy", "agent_budget", "reminders", "promises", "tasks", "requests", "agent_pause", "sessions", "delivery_positions"]) del(t, "agent_id", agents);
    for (const t of ["messages", "files"]) del(t, "conversation_id", convs);
    del("conversations", "id", convs); del("agents", "id", agents);
    db.exec("COMMIT");
  } catch { try { db.exec("ROLLBACK"); } catch { /* nothing to undo */ } }
}
