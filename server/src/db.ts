import { DatabaseSync } from "node:sqlite";

export function openDb(path: string) {
  const db = new DatabaseSync(path);
  db.exec(`
    pragma journal_mode = wal;
    create table if not exists agents (name text primary key, model text not null, container text not null, created text not null, profile text);
    create table if not exists conversations (id text primary key, kind text not null, title text not null, mode text, created text not null);
    create table if not exists members (conv text not null, name text not null, primary key (conv, name));
    create table if not exists messages (conv text not null, seq integer not null, sender text not null, text text not null, at text not null, hop integer, activity text, primary key (conv, seq));
    create index if not exists messages_at on messages (at);
    create table if not exists cursors (conv text not null, agent text not null, seq integer not null, primary key (conv, agent));
    create virtual table if not exists messages_fts using fts5(text, conv unindexed, seq unindexed, sender unindexed, tokenize = 'porter unicode61');
  `);
  for (const col of ["kind text not null default 'claude'", "last_seen text", "last_reply text", "res text", "autonomy text not null default 'off'"]) { try { db.exec(`alter table agents add column ${col}`); } catch {  } }
  for (const ddl of ["alter table messages add column addr text", "alter table conversations add column meta text", "alter table messages add column files text"]) { try { db.exec(ddl); } catch {  } }
  db.exec("create table if not exists promises (id integer primary key autoincrement, agent text not null, text text not null, conv text, status text not null default 'active', note text, created text not null, updated text not null)");
  db.exec("create table if not exists reminders (id integer primary key autoincrement, agent text not null, conv text, note text not null, due text not null, status text not null default 'pending', auto integer not null default 0, created text not null, fired text)");
  db.exec("create table if not exists vault (id integer primary key autoincrement, service text not null unique, account text not null default '', secret text not null, url text not null default '', notes text not null default '', agents text not null default '[]', created text not null, updated text not null)");
  db.exec("create table if not exists vault_log (id integer primary key autoincrement, at text not null, agent text not null, service text not null, ok integer not null)");
  db.exec("create table if not exists files (id text primary key, name text not null, size integer not null, type text not null, by text not null, at text not null)");
  db.exec("create table if not exists memstate (agent text not null, conv text not null, at text not null, hash text not null, primary key (agent, conv))");
  db.exec("create table if not exists pending (agent text not null, conv text not null, primary key (agent, conv))");
  db.exec("create table if not exists settings (k text primary key, v text not null)");
  db.exec("create table if not exists agent_ctl (agent text primary key, paused integer not null default 0, paused_by text, paused_at text, daily_tokens integer, daily_actions integer)");
  db.exec("create table if not exists agent_usage (agent text not null, day text not null, tokens integer not null default 0, actions integer not null default 0, primary key (agent, day))");
  db.exec("create table if not exists tasks (id integer primary key autoincrement, agent text not null, source text not null check (source in ('schedule','ci','pr','reminder','user','agent')), state text not null check (state in ('queued','running','done','failed','blocked')), attempts integer not null default 0, due text, title text not null, body text not null default '', result text, evidence text, held text, created text not null, updated text not null)");
  try { db.exec("alter table tasks add column cancelled integer not null default 0"); } catch (e) { if (!/duplicate column/i.test(String((e as Error).message))) throw e; } 
  db.exec("create index if not exists tasks_agent_state on tasks (agent, state)");
  db.exec("create table if not exists requests (id integer primary key autoincrement, agent text not null, kind text not null check (kind in ('decision','approval','input','fyi')), state text not null check (state in ('open','snoozed','answered','dismissed','expired','fyi')), urgency text not null check (urgency in ('low','normal','high')), title text not null, body text not null default '', options text not null default '[]', action text, ref text, source text not null default 'agent', tainted integer not null default 0, created text not null, expires text not null, snoozed_until text, choice text, answer_text text, answered_at text, answered_by integer, action_hash text, granted_at text, used_at text)");
  db.exec("create index if not exists requests_agent_state on requests (agent, state)");
  const q = (sql: string) => db.prepare(sql);
  const tx = (fn: () => void) => { db.exec("begin"); try { fn(); db.exec("commit"); } catch (e) { db.exec("rollback"); throw e; } };

  const putAgent = q("insert into agents (name, model, container, created, profile, kind, last_seen, last_reply, res) values (?, ?, ?, ?, ?, ?, ?, ?, ?) on conflict(name) do update set model = excluded.model, container = excluded.container, profile = excluded.profile, kind = excluded.kind, last_seen = excluded.last_seen, last_reply = excluded.last_reply, res = excluded.res");
  const putConv = q("insert into conversations (id, kind, title, mode, created) values (?, ?, ?, ?, ?) on conflict(id) do update set title = excluded.title, mode = excluded.mode");
  const addMember = q("insert or ignore into members (conv, name) values (?, ?)");
  const addMsg = q("insert or replace into messages (conv, seq, sender, text, at, hop, activity) values (?, ?, ?, ?, ?, ?, ?)");
  const addFts = q("insert into messages_fts (text, conv, seq, sender) values (?, ?, ?, ?)");
  const setCur = q("insert into cursors (conv, agent, seq) values (?, ?, ?) on conflict(conv, agent) do update set seq = excluded.seq");

  const ftsQuery = (s: string) => (s.match(/[\p{L}\p{N}_-]+/gu) ?? []).map((t) => `"${t.replace(/"/g, "")}"*`).join(" ");

  return {
    loadAll() {
      const agents: Record<string, any> = {}, convs: Record<string, any> = {};
      for (const r of q("select * from agents").all() as any[]) agents[r.name] = { name: r.name, model: r.model, container: r.container, port: 0, created: r.created, kind: r.kind ?? 'claude', ...(r.last_seen ? { lastSeen: r.last_seen } : {}), ...(r.last_reply ? { lastReply: r.last_reply } : {}), ...(r.profile ? { profile: JSON.parse(r.profile) } : {}), ...(r.res ? { res: JSON.parse(r.res) } : {}) };
      for (const r of q("select * from conversations order by created").all() as any[]) convs[r.id] = { id: r.id, kind: r.kind, title: r.title, mode: r.mode ?? undefined, members: [], messages: [], cursor: {}, ...(r.meta ? JSON.parse(r.meta) : {}) };
      for (const r of q("select * from members").all() as any[]) convs[r.conv]?.members.push(r.name);
      for (const r of q("select * from messages order by conv, seq").all() as any[])
        convs[r.conv]?.messages.push({ seq: r.seq, from: r.sender, text: r.text, at: r.at, ...(r.hop != null ? { hop: r.hop } : {}), ...(r.activity ? { activity: JSON.parse(r.activity) } : {}), ...(r.addr ? JSON.parse(r.addr) : {}), ...(r.files ? { files: JSON.parse(r.files) } : {}) });
      for (const r of q("select * from cursors").all() as any[]) if (convs[r.conv]) convs[r.conv].cursor[r.agent] = r.seq;
      return { agents, convs };
    },
    putAgent: (a: any) => void putAgent.run(a.name, a.model, a.container, a.created, a.profile ? JSON.stringify(a.profile) : null, a.kind ?? 'claude', a.lastSeen ?? null, a.lastReply ?? null, a.res ? JSON.stringify(a.res) : null),
    memGet: (agent: string, conv: string) => (q("select at, hash from memstate where agent = ? and conv = ?").get(agent, conv) as { at: string; hash: string } | undefined) ?? null,
    memSet: (agent: string, conv: string, at: string, hash: string) => void q("insert into memstate (agent, conv, at, hash) values (?, ?, ?, ?) on conflict(agent, conv) do update set at = excluded.at, hash = excluded.hash").run(agent, conv, at, hash),
    delMember: (conv: string, name: string) => void q("delete from members where conv = ? and name = ?").run(conv, name),
    delMemstate: (agent: string) => void q("delete from memstate where agent = ?").run(agent),
    addPromise: (agent: string, text: string, conv: string | null, note: string | null) => { const now = new Date().toISOString(); return Number(q("insert into promises (agent, text, conv, status, note, created, updated) values (?, ?, ?, 'active', ?, ?, ?)").run(agent, text, conv, note, now, now).lastInsertRowid); },
    listPromises: (agent?: string, status?: string) => q(`select * from promises where (? is null or agent = ?) and (? is null or status = ?) order by id desc limit 500`).all(agent ?? null, agent ?? null, status ?? null, status ?? null) as any[],
    getPromise: (id: number) => (q("select * from promises where id = ?").get(id) as any) ?? null,
    setPromise: (id: number, status: string, note: string | null) => void q("update promises set status = ?, note = coalesce(?, note), updated = ? where id = ?").run(status, note, new Date().toISOString(), id),
    addReminder: (agent: string, conv: string | null, note: string, due: string, auto: boolean) => Number(q("insert into reminders (agent, conv, note, due, status, auto, created) values (?, ?, ?, ?, 'pending', ?, ?)").run(agent, conv, note, due, auto ? 1 : 0, new Date().toISOString()).lastInsertRowid),
    listReminders: (agent?: string, status?: string) => q("select * from reminders where (? is null or agent = ?) and (? is null or status = ?) order by due asc limit 500").all(agent ?? null, agent ?? null, status ?? null, status ?? null) as any[],
    getReminder: (id: number) => (q("select * from reminders where id = ?").get(id) as any) ?? null,
    dueReminders: (now: string) => q("select * from reminders where status = 'pending' and due <= ? order by due asc").all(now) as any[],
    setReminder: (id: number, status: string) => void q("update reminders set status = ?, fired = ? where id = ?").run(status, status === "fired" ? new Date().toISOString() : null, id),
    vaultAll: () => q("select * from vault order by service collate nocase").all() as any[],
    vaultGet: (id: number) => (q("select * from vault where id = ?").get(id) as any) ?? null,
    vaultByService: (service: string) => (q("select * from vault where lower(service) = lower(?)").get(service) as any) ?? null,
    vaultAdd: (e: { service: string; account: string; secret: string; url: string; notes: string; agents: string[] }) => { const t = new Date().toISOString(); return Number(q("insert into vault (service, account, secret, url, notes, agents, created, updated) values (?, ?, ?, ?, ?, ?, ?, ?)").run(e.service, e.account, e.secret, e.url, e.notes, JSON.stringify(e.agents), t, t).lastInsertRowid); },
    vaultSet: (id: number, e: { service: string; account: string; secret: string; url: string; notes: string; agents: string[] }) => void q("update vault set service = ?, account = ?, secret = ?, url = ?, notes = ?, agents = ?, updated = ? where id = ?").run(e.service, e.account, e.secret, e.url, e.notes, JSON.stringify(e.agents), new Date().toISOString(), id),
    vaultDel: (id: number) => void q("delete from vault where id = ?").run(id),
    vaultLog: (agent: string, service: string, ok: boolean) => void q("insert into vault_log (at, agent, service, ok) values (?, ?, ?, ?)").run(new Date().toISOString(), agent, service, ok ? 1 : 0),
    vaultLogs: (limit = 100) => q("select * from vault_log order by id desc limit ?").all(limit) as any[],
    delReminders: (agent: string) => void q("delete from reminders where agent = ?").run(agent),
    addFile: (f: { id: string; name: string; size: number; type: string; by: string }) => void q("insert into files (id, name, size, type, by, at) values (?, ?, ?, ?, ?, ?)").run(f.id, f.name, f.size, f.type, f.by, new Date().toISOString()),
    getFile: (id: string) => (q("select * from files where id = ?").get(id) as any) ?? null,
    addPending: (agent: string, conv: string) => void q('insert or ignore into pending (agent, conv) values (?, ?)').run(agent, conv),
    delPending: (agent: string, conv: string) => void q('delete from pending where agent = ? and conv = ?').run(agent, conv),
    loadPending: () => (q('select agent, conv from pending').all() as any[]),
    getSetting: (k: string) => ((q("select v from settings where k = ?").get(k) as { v: string } | undefined)?.v ?? null),
    setSetting: (k: string, v: string | null) => void (v === null ? q("delete from settings where k = ?").run(k) : q("insert into settings (k, v) values (?, ?) on conflict(k) do update set v = excluded.v").run(k, v)),
    delConv: (id: string) => tx(() => { 
      for (const sql of ["delete from messages_fts where conv = ?", "delete from messages where conv = ?", "delete from members where conv = ?", "delete from cursors where conv = ?", "delete from memstate where conv = ?", "delete from pending where conv = ?", "delete from conversations where id = ?"]) q(sql).run(id);
    }),
    delAgent: (name: string) => void q("delete from agents where name = ?").run(name),
    getAutonomy: (name: string): string => ((q("select autonomy from agents where name = ?").get(name) as { autonomy: string } | undefined)?.autonomy ?? "off"),
    setAutonomy: (name: string, v: string) => void q("update agents set autonomy = ? where name = ?").run(v, name),
    ctlGet: (agent: string) => { const r = q("select * from agent_ctl where agent = ?").get(agent) as any; return { paused: !!r?.paused, pausedBy: (r?.paused_by as string | null) ?? null, pausedAt: (r?.paused_at as string | null) ?? null, dailyTokens: (r?.daily_tokens as number | null) ?? null, dailyActions: (r?.daily_actions as number | null) ?? null }; },
    ctlSetPaused: (agent: string, paused: boolean, by: string | null) => void q("insert into agent_ctl (agent, paused, paused_by, paused_at) values (?, ?, ?, ?) on conflict(agent) do update set paused = excluded.paused, paused_by = excluded.paused_by, paused_at = excluded.paused_at").run(agent, paused ? 1 : 0, paused ? by : null, paused ? new Date().toISOString() : null),
    ctlSetBudget: (agent: string, dailyTokens: number | null, dailyActions: number | null) => void q("insert into agent_ctl (agent, daily_tokens, daily_actions) values (?, ?, ?) on conflict(agent) do update set daily_tokens = excluded.daily_tokens, daily_actions = excluded.daily_actions").run(agent, dailyTokens, dailyActions),
    usageGet: (agent: string, day: string) => { const r = q("select tokens, actions from agent_usage where agent = ? and day = ?").get(agent, day) as { tokens: number; actions: number } | undefined; return { tokens: r?.tokens ?? 0, actions: r?.actions ?? 0 }; },
    usageAdd: (agent: string, day: string, tokens: number, actions: number) => void q("insert into agent_usage (agent, day, tokens, actions) values (?, ?, ?, ?) on conflict(agent, day) do update set tokens = tokens + excluded.tokens, actions = actions + excluded.actions").run(agent, day, Math.max(0, Math.floor(tokens)), Math.max(0, Math.floor(actions))),
    delCtl: (agent: string) => { q("delete from agent_ctl where agent = ?").run(agent); q("delete from agent_usage where agent = ?").run(agent); },
    taskAdd: (agent: string, source: string, title: string, body: string, due: string | null, held: string | null): number => { const n = new Date().toISOString(); return Number(q("insert into tasks (agent, source, state, due, title, body, held, created, updated) values (?,?,?,?,?,?,?,?,?)").run(agent, source, held ? "blocked" : "queued", due, title, body, held, n, n).lastInsertRowid); },
    taskGet: (id: number) => q("select * from tasks where id = ?").get(id) as any,
    taskList: (agent: string, limit = 100) => q("select * from tasks where agent = ? order by id desc limit ?").all(agent, limit) as any[],
    taskOpenCount: (agent: string) => (q("select count(*) c from tasks where agent = ? and state in ('queued','running','blocked')").get(agent) as any).c as number,
    taskClaim: (agent: string, nowIso: string) => { db.exec("begin immediate"); try { const t = q("select * from tasks where agent = ? and state = 'queued' and held is null and (due is null or due <= ?) order by id limit 1").get(agent, nowIso) as any; if (t) q("update tasks set state = 'running', attempts = attempts + 1, updated = ? where id = ?").run(nowIso, t.id); db.exec("commit"); return t ? { ...t, state: "running", attempts: t.attempts + 1 } : null; } catch (e) { db.exec("rollback"); throw e; } },
    taskSet: (id: number, from: string[], state: string, result: string | null, evidence: string | null, held: boolean | null = null): boolean => { const r = q(`update tasks set state = ?, result = coalesce(?, result), evidence = coalesce(?, evidence), held = ${held === false ? "null" : "held"}, updated = ? where id = ? and state in (${from.map(() => "?").join(",")})`).run(state, result, evidence, new Date().toISOString(), id, ...from); return Number(r.changes) === 1; },
    reqAdd: (r: { agent: string; kind: string; urgency: string; title: string; body: string; options: unknown[]; action: string | null; actionHash?: string | null; ref: string | null; tainted: boolean; expires: string; fyi?: boolean }): number => Number(q("insert into requests (agent, kind, state, urgency, title, body, options, action, action_hash, ref, tainted, created, expires) values (?,?,?,?,?,?,?,?,?,?,?,?,?)").run(r.agent, r.kind, r.fyi ? "fyi" : "open", r.urgency, r.title, r.body, JSON.stringify(r.options), r.action, r.actionHash ?? null, r.ref, r.tainted ? 1 : 0, new Date().toISOString(), r.expires).lastInsertRowid),
    reqGet: (id: number) => q("select * from requests where id = ?").get(id) as any,
    reqOpenCount: (agent: string) => (q("select count(*) c from requests where agent = ? and state in ('open','snoozed')").get(agent) as any).c as number,
    reqAsksSince: (agent: string, sinceIso: string) => (q("select count(*) c from requests where agent = ? and kind != 'fyi' and created >= ?").get(agent, sinceIso) as any).c as number,
    reqStatusSince: (agent: string, sinceIso: string) => (q("select count(*) c from requests where agent = ? and kind = 'fyi' and created >= ?").get(agent, sinceIso) as any).c as number,
    reqSameTitle: (agent: string, title: string) => q("select id, state from requests where agent = ? and title = ? and kind != 'fyi' and state in ('open','snoozed') order by id limit 1").get(agent, title) as { id: number; state: string } | undefined,
    reqList: (where: string, args: unknown[], order: string, limit: number) => q(`select * from requests where ${where} order by ${order} limit ?`).all(...(args as any[]), limit) as any[],
    reqCountOpen: (agent?: string) => (agent ? q("select count(*) c from requests where state = 'open' and agent = ?").get(agent) : q("select count(*) c from requests where state = 'open'").get() as any).c as number,
    reqOpenByAgent: () => q("select agent, count(*) c from requests where state = 'open' group by agent").all() as { agent: string; c: number }[],
    reqAnswer: (id: number, choice: string | null, text: string | null, userId: number, nowIso: string): boolean => Number(q("update requests set state = 'answered', choice = ?, answer_text = ?, answered_at = ?, answered_by = ?, granted_at = case when kind = 'approval' and ? = 'approve' then ? else null end, snoozed_until = null where id = ? and state in ('open','snoozed') and expires > ?").run(choice, text, nowIso, userId, choice, nowIso, id, nowIso).changes) === 1,
    reqUse: (id: number, hash: string, nowIso: string, notBeforeIso: string): boolean => Number(q("update requests set used_at = ? where id = ? and kind = 'approval' and state = 'answered' and choice = 'approve' and tainted = 0 and used_at is null and granted_at is not null and granted_at > ? and action_hash = ?").run(nowIso, id, notBeforeIso, hash).changes) === 1,
    reqSetState: (id: number, from: string[], state: string): boolean => Number(q(`update requests set state = ?, snoozed_until = null where id = ? and state in (${from.map(() => "?").join(",")})`).run(state, id, ...from).changes) === 1,
    reqSnooze: (id: number, untilIso: string): boolean => Number(q("update requests set state = 'snoozed', snoozed_until = ? where id = ? and state in ('open','snoozed') and expires > ?").run(untilIso, id, new Date().toISOString()).changes) === 1,
    reqMaintain: (nowIso: string): { woken: number; expired: { id: number; agent: string; kind: string }[]; dropped: number } => { const woken = Number(q("update requests set state = 'open', snoozed_until = null where state = 'snoozed' and snoozed_until <= ?").run(nowIso).changes); const expired = q("select id, agent, kind from requests where state in ('open','snoozed') and expires <= ?").all(nowIso) as any[]; if (expired.length) q("update requests set state = 'expired', snoozed_until = null where state in ('open','snoozed') and expires <= ?").run(nowIso); const dropped = Number(q("delete from requests where kind = 'fyi' and expires <= ?").run(nowIso).changes); return { woken, expired, dropped }; },
    reqTrimStatus: (agent: string, keep: number) => void q("delete from requests where kind = 'fyi' and agent = ? and id not in (select id from requests where kind = 'fyi' and agent = ? order by id desc limit ?)").run(agent, agent, keep),
    reqDismissAll: (agent: string): number => Number(q("update requests set state = 'dismissed', snoozed_until = null where agent = ? and state in ('open','snoozed')").run(agent).changes),
    delRequests: (agent: string) => void q("delete from requests where agent = ?").run(agent),
    taskResetAttempts: (id: number) => void q("update tasks set attempts = 0, cancelled = 0 where id = ?").run(id),
    taskCancel: (id: number): boolean => Number(q("update tasks set state = 'failed', result = 'cancelled by the owner', cancelled = 1, held = null, updated = ? where id = ? and state in ('queued','running','blocked')").run(new Date().toISOString(), id).changes) === 1,
    delTasks: (agent: string) => void q("delete from tasks where agent = ?").run(agent),
    allAutonomy: () => Object.fromEntries((q("select name, autonomy from agents").all() as { name: string; autonomy: string }[]).map((r) => [r.name, r.autonomy])) as Record<string, string>,
    putConv: (c: any) => tx(() => { putConv.run(c.id, c.kind, c.title, c.mode ?? null, new Date().toISOString()); for (const m of c.members) addMember.run(c.id, m); if (c.origin || c.async) q("update conversations set meta = ? where id = ?").run(JSON.stringify({ ...(c.origin ? { origin: c.origin } : {}), ...(c.async ? { async: true } : {}) }), c.id); }),
    addMsg: (conv: string, m: any) => tx(() => {
      addMsg.run(conv, m.seq, m.from, m.text, m.at, m.hop ?? null, m.activity ? JSON.stringify(m.activity) : null);
      if (m.files) q("update messages set files = ? where conv = ? and seq = ?").run(JSON.stringify(m.files), conv, m.seq);
      if (m.to || m.mentions || m.sender || m.tainted || m.parentId) q("update messages set addr = ? where conv = ? and seq = ?").run(JSON.stringify({ ...(m.to ? { to: m.to } : {}), ...(m.mentions ? { mentions: m.mentions } : {}), ...(m.sender ? { sender: m.sender } : {}), ...(m.tainted ? { tainted: true } : {}), ...(m.parentId ? { parentId: m.parentId } : {}) }), conv, m.seq); 
      if (m.from !== "system") addFts.run(m.text, conv, m.seq, m.from);
    }),
    setCursor: (conv: string, agent: string, seq: number) => void setCur.run(conv, agent, seq),
    count: () => (q("select count(*) n from conversations").get() as any).n as number,
    search(text: string, limit = 30) {
      const fq = ftsQuery(text); if (!fq) return [];
      return q(`select f.conv, f.seq, f.sender as "from", m.at, c.title, c.kind, snippet(messages_fts, 0, '[[', ']]', '…', 14) as snippet
                from messages_fts f join messages m on m.conv = f.conv and m.seq = f.seq join conversations c on c.id = f.conv
                where messages_fts match ? order by rank limit ?`).all(fq, limit);
    },
  };
}
