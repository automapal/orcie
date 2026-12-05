import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { User } from "./authz.ts";

const sha = (s: string) => createHash("sha256").update(s).digest("hex");
export const SESSION_IDLE_MS = 7 * 86400e3, SESSION_ABS_MS = 30 * 86400e3;
export const safeEq = (a: string, b: string) => { const x = Buffer.from(a), y = Buffer.from(b); return x.length === y.length && timingSafeEqual(x, y); };
export const cleanPicture = (u: unknown) => { try { const p = new URL(String(u)); return p.protocol === "https:" && p.hostname === "lh3.googleusercontent.com" ? p.href : ""; } catch { return ""; } };
export const cleanName = (n: unknown) => String(n ?? "").replace(/[\p{C}\p{Z}]+/gu, " ").replace(/[<>\[\]:]/g, "").trim().slice(0, 40) || "user";
const LOOKALIKE: Record<string, string> = Object.fromEntries(Object.entries({ a: "аα", b: "ьвβ", c: "сϲ", d: "ԁ", e: "еёєε", h: "нһ", i: "іїιı", j: "ј", k: "кκ", l: "ӏ1", m: "м", n: "ηπ", o: "оοσ0", p: "рρ", s: "ѕ", t: "тτ", u: "υ", v: "νѵ", w: "ԝ", x: "хχ", y: "уγ" }).flatMap(([latin, set]) => [...set].map((ch) => [ch, latin])));
export const skeleton = (x: string) => [...x.normalize("NFD").replace(/\p{M}/gu, "").normalize("NFKC").toLowerCase()].map((ch) => LOOKALIKE[ch] ?? ch).join("");
export const mixedScriptWord = (n: string) => n.split(/\s+/).some((w) => /\p{Script=Latin}/u.test(w) && /[\p{Script=Cyrillic}\p{Script=Greek}]/u.test(w));
export const safeName = (n: unknown, reserved: string[] = []) => { const c = cleanName(n); if (mixedScriptWord(c)) return "member (name changed)"; return ["user", "system", "owner", "admin", ...reserved].some((r) => skeleton(r) === skeleton(c)) ? `${c} (member)` : c; };
export function accounts(db: DatabaseSync, now = () => Date.now()) {
  db.exec(`
    create table if not exists users (id integer primary key autoincrement, google_sub text unique, email text not null, name text not null, picture text not null default '',
      role text not null default 'member' check (role in ('owner','member')), status text not null default 'pending' check (status in ('pending','approved','disabled')),
      read_only integer not null default 0, totp_secret text, created integer not null, last_login integer);
    create table if not exists grants (user_id integer not null references users(id) on delete cascade, kind text not null check (kind in ('agent','room')), target text not null, primary key (user_id, kind, target));
    create table if not exists sessions (id_hash text primary key, user_id integer not null references users(id) on delete cascade, csrf text not null, created integer not null, last_seen integer not null, ip text, ua text, mfa_ok integer not null default 0, revoked integer not null default 0);
    create table if not exists owner_links (hash text primary key, created integer not null, expires integer not null, used integer not null default 0);
    create table if not exists audit_log (id integer primary key autoincrement, ts integer not null, actor text not null, action text not null, target text, ip text, detail text);
    create trigger if not exists audit_no_update before update on audit_log begin select raise(abort, 'audit log is append-only'); end;
    create trigger if not exists audit_no_delete before delete on audit_log begin select raise(abort, 'audit log is append-only'); end;
  `);
  const addColumn = (ddl: string) => { try { db.exec(ddl); } catch (e) { if (!/duplicate column name/i.test(String((e as Error).message))) console.error(`accounts: migration failed (${ddl}): ${(e as Error).message}`); } };
  addColumn("alter table sessions add column sid text"); addColumn("alter table users add column can_send integer not null default 0"); 
  addColumn("alter table users add column totp_pending text"); addColumn("alter table users add column totp_enrolled integer not null default 0"); addColumn("alter table users add column totp_last_step integer not null default 0");
  db.exec(`create table if not exists totp_recovery (user_id integer not null references users(id) on delete cascade, hash text not null, used integer not null default 0, primary key (user_id, hash));
    create table if not exists login_failures (key text not null, ts integer not null); create index if not exists login_failures_key on login_failures (key, ts);`);
  const q = (s: string) => db.prepare(s);
  const audit = (actor: string, action: string, target?: string, ip?: string, detail?: string) => void q("insert into audit_log (ts, actor, action, target, ip, detail) values (?,?,?,?,?,?)").run(now(), actor, action, target ?? null, ip ?? null, detail ?? null);

  const load = (id: number): User | null => {
    const r = q("select * from users where id = ?").get(id) as any; if (!r) return null;
    const g = q("select kind, target from grants where user_id = ?").all(id) as any[];
    return { id: r.id, role: r.role, status: r.status, readOnly: !!r.read_only, canSend: !!r.can_send, mfaOk: false, agents: g.filter((x) => x.kind === "agent").map((x) => x.target), rooms: g.filter((x) => x.kind === "room").map((x) => x.target) };
  };
  return {
    audit, load,
    ownerNames: () => (q("select name from users where role = 'owner'").all() as any[]).map((r) => r.name as string),
    name: (id: number) => ((q("select name from users where id = ?").get(id) as any)?.name as string | undefined) ?? "user",
    upsertGoogle(p: { sub: string; email: string; emailVerified: boolean; name: string; picture?: string }, ownerEmail: string | undefined, reserved: string[] = []) {
      if ((p.emailVerified as unknown) !== true || !p.sub) return null; 
      let r = q("select * from users where google_sub = ?").get(p.sub) as any;
      if (!r && ownerEmail && p.email.toLowerCase() === ownerEmail.toLowerCase()) { 
        const pre = q("select id from users where role = 'owner' and google_sub is null and lower(email) = ?").get(ownerEmail.toLowerCase()) as any;
        if (pre) { q("update users set google_sub = ? where id = ?").run(p.sub, pre.id); audit(`user:${pre.id}`, "owner.bound", "google_sub"); r = { id: pre.id }; }
      }
      if (!r) {
        const hasOwner = !!q("select 1 from users where role = 'owner'").get();
        const isOwner = !!ownerEmail && !hasOwner && p.email.toLowerCase() === ownerEmail.toLowerCase();
        const id = Number(q("insert into users (google_sub, email, name, picture, role, status, created) values (?,?,?,?,?,?,?)").run(p.sub, p.email, isOwner ? cleanName(p.name) : safeName(p.name, reserved), cleanPicture(p.picture), isOwner ? "owner" : "member", isOwner ? "approved" : "pending", now()).lastInsertRowid);
        audit(`user:${id}`, isOwner ? "owner.bound" : "user.registered"); r = { id };
      }
      q("update users set last_login = ?, name = case when role = 'owner' then ? else ? end, picture = ? where id = ?").run(now(), cleanName(p.name), safeName(p.name, reserved), cleanPicture(p.picture), r.id);
      return load(r.id);
    },
    createSession(userId: number, o: { ip?: string; ua?: string; mfaOk?: boolean } = {}) {
      const token = randomBytes(32).toString("base64url"), csrf = randomBytes(24).toString("base64url");
      q("update sessions set revoked = 1 where id_hash in (select id_hash from sessions where user_id = ? and revoked = 0 order by last_seen desc limit -1 offset 9)").run(userId); 
      q("insert into sessions (id_hash, user_id, csrf, created, last_seen, ip, ua, mfa_ok, sid) values (?,?,?,?,?,?,?,?,?)").run(sha(token), userId, csrf, now(), now(), o.ip ?? null, (o.ua ?? "").slice(0, 200), o.mfaOk ? 1 : 0, randomBytes(8).toString("hex"));
      return { token, csrf };
    },
    rotateSession(token: string, o: { mfaOk?: boolean } = {}) {
      const s = q("select * from sessions where id_hash = ? and revoked = 0").get(sha(token)) as any; if (!s) return null;
      q("update sessions set revoked = 1 where id_hash = ?").run(s.id_hash);
      return this.createSession(s.user_id, { ip: s.ip, ua: s.ua, mfaOk: o.mfaOk ?? !!s.mfa_ok });
    },
    resolve(token: string | undefined): { user: User; csrf: string; hash: string } | null {
      if (!token) return null;
      const s = q("select * from sessions where id_hash = ? and revoked = 0").get(sha(token)) as any; if (!s) return null;
      if (now() - s.last_seen > SESSION_IDLE_MS || now() - s.created > SESSION_ABS_MS) { q("update sessions set revoked = 1 where id_hash = ?").run(s.id_hash); return null; }
      const user = load(s.user_id); if (!user || user.status === "disabled") return null;
      q("update sessions set last_seen = ? where id_hash = ?").run(now(), s.id_hash);
      return { user: { ...user, mfaOk: !!s.mfa_ok }, csrf: s.csrf, hash: s.id_hash };
    },
    createOwnerLink(ownerEmail: string | undefined, ttlMs = 5 * 60e3): { token: string } | null {
      let o = q("select id from users where role = 'owner' limit 1").get() as any;
      if (!o) { if (!ownerEmail) return null; o = { id: Number(q("insert into users (google_sub, email, name, role, status, created) values (NULL, ?, 'Owner', 'owner', 'approved', ?)").run(ownerEmail, now()).lastInsertRowid) }; audit("service", "owner.created", `user:${o.id}`); }
      const token = randomBytes(32).toString("base64url"); q("insert into owner_links (hash, created, expires) values (?,?,?)").run(sha(token), now(), now() + ttlMs);
      audit("service", "owner-link.created", `user:${o.id}`); return { token };
    },
    redeemOwnerLink(token: string, ip?: string): User | null {
      const r = q("select * from owner_links where hash = ?").get(sha(String(token))) as any;
      if (!r || r.used || r.expires < now()) { audit("anonymous", "owner-link.denied", undefined, ip); return null; }
      if (Number(q("update owner_links set used = 1 where hash = ? and used = 0").run(r.hash).changes) !== 1) return null; 
      const o = q("select id from users where role = 'owner' and status = 'approved' limit 1").get() as any; if (!o) return null;
      audit(`user:${o.id}`, "owner-link.redeemed", undefined, ip); return load(o.id);
    },
    listUsers() {
      return (q("select * from users order by case status when 'pending' then 0 when 'approved' then 1 else 2 end, created desc").all() as any[]).map((r) => { const l = load(r.id)!;
        return { id: r.id, name: r.name, email: r.email, picture: r.picture, role: r.role, status: r.status, readOnly: !!r.read_only, canSend: !!r.can_send, agents: l.agents, rooms: l.rooms, createdAt: r.created, lastLogin: r.last_login ?? null }; });
    },
    userView(id: number) { return this.listUsers().find((u) => u.id === id) ?? null; },
    updateAccess(userId: number, o: { status?: "approved" | "disabled"; readOnly?: boolean; canSend?: boolean; agents?: string[]; rooms?: string[] }, actor: string): "ok" | "notfound" | "owner" {
      const u = q("select role, status from users where id = ?").get(userId) as any; if (!u) return "notfound"; if (u.role === "owner") return "owner";
      if (o.readOnly !== undefined) q("update users set read_only = ? where id = ?").run(o.readOnly ? 1 : 0, userId);
      if (o.canSend !== undefined) { const was = !!(q("select can_send from users where id = ?").get(userId) as any).can_send; q("update users set can_send = ? where id = ?").run(o.canSend ? 1 : 0, userId); if (was !== o.canSend) audit(actor, "access.sendgrant", `user:${userId}`, undefined, JSON.stringify({ from: was, to: o.canSend })); }
      if (o.agents !== undefined || o.rooms !== undefined) {
        if (o.agents !== undefined) { q("delete from grants where user_id = ? and kind = 'agent'").run(userId); for (const a of o.agents) q("insert or ignore into grants values (?, 'agent', ?)").run(userId, a); }
        if (o.rooms !== undefined) { q("delete from grants where user_id = ? and kind = 'room'").run(userId); for (const r of o.rooms) q("insert or ignore into grants values (?, 'room', ?)").run(userId, r); }
      }
      if (o.status === "approved") q("update users set status = 'approved' where id = ?").run(userId);
      if (o.status === "disabled") { q("update users set status = 'disabled' where id = ?").run(userId); q("update sessions set revoked = 1 where user_id = ?").run(userId); }
      audit(actor, "user.updated", `user:${userId}`, undefined, JSON.stringify({ from: u.status, ...o })); return "ok";
    },
    listSessions(userId: number, currentHash?: string) {
      for (const r of q("select id_hash from sessions where user_id = ? and sid is null").all(userId) as any[]) q("update sessions set sid = ? where id_hash = ?").run(randomBytes(8).toString("hex"), r.id_hash);
      return (q("select id_hash, sid, created, last_seen, ip, ua from sessions where user_id = ? and revoked = 0 order by last_seen desc").all(userId) as any[])
        .map((r) => ({ sid: String(r.sid), label: String(r.ua ?? "").slice(0, 120), ip: r.ip ?? "", createdAt: r.created, lastSeen: r.last_seen, current: !!currentHash && r.id_hash === currentHash }));
    },
    revokeSid(userId: number, sid: string, actor: string): boolean {
      if (!/^[0-9a-f]{16}$/.test(sid)) return false;
      const n = Number(q("update sessions set revoked = 1 where user_id = ? and revoked = 0 and sid = ?").run(userId, sid).changes); if (n === 1) audit(actor, "session.revoked", `user:${userId}`); return n === 1;
    },
    revokeAll(userId: number, actor: string) { const n = Number(q("update sessions set revoked = 1 where user_id = ? and revoked = 0").run(userId).changes); audit(actor, "sessions.revoked-all", `user:${userId}`, undefined, String(n)); return n; },
    userExists: (id: number) => !!q("select 1 from users where id = ?").get(id),
    recentAudit(limit: number) { return (q("select ts, actor, action, target, ip from audit_log order by id desc limit ?").all(Math.min(Math.max(Math.floor(limit) || 100, 1), 500)) as any[]); },
    isEnrolled: (userId: number) => !!(q("select totp_enrolled e from users where id = ?").get(userId) as any)?.e,
    totpSecret: (userId: number) => ((q("select totp_secret s from users where id = ?").get(userId) as any)?.s as string | null) ?? null,
    totpPending: (userId: number) => ((q("select totp_pending s from users where id = ?").get(userId) as any)?.s as string | null) ?? null,
    totpStartEnroll(userId: number, sealedPending: string, actor: string) { q("update users set totp_pending = ? where id = ?").run(sealedPending, userId); audit(actor, "mfa.enroll.started", `user:${userId}`); },
    totpConfirm(userId: number, step: number, recoveryHashes: string[], actor: string): boolean {
      const u = q("select totp_pending p from users where id = ?").get(userId) as any; if (!u?.p) return false;
      q("update users set totp_secret = totp_pending, totp_pending = NULL, totp_enrolled = 1, totp_last_step = ? where id = ?").run(step, userId);
      q("delete from totp_recovery where user_id = ?").run(userId); for (const h of recoveryHashes) q("insert or ignore into totp_recovery (user_id, hash) values (?, ?)").run(userId, h);
      audit(actor, "mfa.enrolled", `user:${userId}`, undefined, `${recoveryHashes.length} recovery codes`); return true;
    },
    totpUseStep: (userId: number, step: number) => Number(q("update users set totp_last_step = ? where id = ? and totp_last_step < ?").run(step, userId, step).changes) === 1,
    useRecovery: (userId: number, hash: string) => Number(q("update totp_recovery set used = 1 where user_id = ? and hash = ? and used = 0").run(userId, hash).changes) === 1,
    recoveryLeft: (userId: number) => Number((q("select count(*) c from totp_recovery where user_id = ? and used = 0").get(userId) as any).c),
    resetTotp(userId: number, actor: string) { q("update users set totp_secret = NULL, totp_pending = NULL, totp_enrolled = 0, totp_last_step = 0 where id = ?").run(userId); q("delete from totp_recovery where user_id = ?").run(userId); this.revokeUser(userId); audit(actor, "mfa.reset", `user:${userId}`); },
    revokeUnverifiedOthers(userId: number, keepToken: string) { q("update sessions set revoked = 1 where user_id = ? and id_hash != ? and mfa_ok = 0").run(userId, sha(keepToken)); },
    revokeOthers(userId: number, keepToken: string) { q("update sessions set revoked = 1 where user_id = ? and id_hash != ?").run(userId, sha(keepToken)); },
    statusOf: (id: number) => ((q("select status from users where id = ?").get(id) as any)?.status as string | undefined) ?? null,
    rosterUsers(): { user: User; name: string }[] { return (q("select id, name from users where status = 'approved'").all() as any[]).map((r) => ({ user: load(r.id)!, name: String(r.name) })); },
    ownerId: () => ((q("select id from users where role = 'owner' limit 1").get() as any)?.id as number | undefined) ?? null,
    emailOf: (id: number) => ((q("select email from users where id = ?").get(id) as any)?.email as string | undefined) ?? "owner",
    addFailure: (key: string) => void q("insert into login_failures (key, ts) values (?, ?)").run(key, now()),
    lockedFor(key: string, max: number, windowMs: number) {
      q("delete from login_failures where ts < ?").run(now() - 24 * 3600e3);
      const rows = q("select ts from login_failures where key = ? and ts > ? order by ts desc limit ?").all(key, now() - windowMs, max) as any[];
      return rows.length >= max ? Math.max(1, Math.ceil((rows[rows.length - 1].ts + windowMs - now()) / 1000)) : 0;
    },
    clearFailures: (key: string) => void q("delete from login_failures where key = ?").run(key),
    revokeUser(userId: number) { q("update sessions set revoked = 1 where user_id = ?").run(userId); },
    revokeSession(hash: string) { q("update sessions set revoked = 1 where id_hash = ?").run(hash); },
    approve(userId: number, o: { agents?: string[]; rooms?: string[]; readOnly?: boolean; canSend?: boolean }, actor = "owner") { 
      const u = q("select role from users where id = ?").get(userId) as any; if (!u || u.role === "owner") return false;
      q("update users set status = 'approved', read_only = ?, can_send = ? where id = ?").run(o.readOnly ? 1 : 0, o.canSend ? 1 : 0, userId);
      q("delete from grants where user_id = ?").run(userId);
      for (const a of o.agents ?? []) q("insert or ignore into grants values (?, 'agent', ?)").run(userId, String(a));
      for (const r of o.rooms ?? []) q("insert or ignore into grants values (?, 'room', ?)").run(userId, String(r));
      audit(actor, "user.approved", `user:${userId}`, undefined, JSON.stringify({ agents: o.agents ?? [], rooms: o.rooms ?? [], readOnly: !!o.readOnly, canSend: !!o.canSend })); return true;
    },
    disable(userId: number, actor = "owner") { 
      const u = q("select role from users where id = ?").get(userId) as any; if (!u || u.role === "owner") return false;
      q("update users set status = 'disabled' where id = ?").run(userId); this.revokeUser(userId); audit(actor, "user.disabled", `user:${userId}`); return true;
    },
  };
}
