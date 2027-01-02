// People (spec 04 section 1, L2.2): the owner and everyone who signed in with Google. Bound by Google's account id (sub), never
// by email. #1632 slice 1: a sign-in is found through `identity_links` by (source, tenant, sub); `google_sub` is still written for
// one release (so an older build still finds everyone) and migrated into the links at every start.
import { createRequire } from "node:module";
import { LEGACY_SOURCES, legacySubOf, linkKeyOf, type LinkKey } from "./signin-source.js";
import { beginSetup } from "./sqlite-setup.js";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { randomBytes } from "node:crypto";

/** #1672 slice 4: a stored role mark is a built-in non-owner role or a custom role name (d1672 §8 grammar). */
const ROLE_NAME = /^[a-z][a-z0-9-]{1,30}$/;

const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");

export type PersonState = "pending" | "approved" | "disabled";
export interface Person {
  id: string; displayName: string; email: string; state: PersonState; role: "owner" | "member" | "viewer";
  googleSub: string | null; createdAt: string; lastSeenAt: string | null;
  /** L2.3: the owner's per-person "can send" grant. Default off. Meaningless for the owner and for viewers. */
  canSend: boolean;
  /** D78: when the owner last approved them (members only); a member without two-step 14 days later goes back to pending. */
  approvedAt: string | null;
  /** D140: the language the person chose ("en" or "zh-CN"); absent until they pick one. */
  locale?: Locale;
  /** D153: a scoped owner's scope; absent for a full owner and for everyone who is not an owner. */
  ownerScope?: OwnerScope;
  /** #1632 slice 4 [automapal-orcie-be-4]: the role was set by hand (invite, approval with another role, owner edit); the group map leaves it alone. */
  roleByHand?: true;
  /** #1632 slice 4: the role given at approval, the fallback when no mapped group is left. */
  admitRole?: string;
  /** #1632 slice 4: pending only, the role the group map suggests for the asks-to-join card. */
  suggestedRole?: string;
  /** #1672 slice 4 [automapal-orcie-be-3] (d1672 §2): the custom role the person holds; `role` is then its base. */
  customRole?: string;
}
/** D153: the agents a scoped owner runs: explicit agent ids, org nodes (each with everyone under it), and the vault entries they may grant. */
export interface OwnerScope { agents: string[]; orgNodes: string[]; vault: string[] }
export type Locale = "en" | "zh-CN";
export const LOCALES: readonly Locale[] = ["en", "zh-CN"];
/** L2.3: what a member may see. Rooms give access; an agent grant only lets them address that agent in a room they can see. */
export interface Grants { rooms: string[]; agents: string[] }

export interface PeopleStore {
  get(id: string): Person | undefined;
  /** The person an old-style sub (a Google sub, `cloud:…` or `idp:…`) belongs to, found through its link. */
  bySub(sub: string): Person | undefined;
  /** #1632 §2: the person a sign-in belongs to, by (source, tenant, sub) only. */
  byLink(k: LinkKey): Person | undefined;
  /** The person's links, oldest first. */
  links(id: string): Array<LinkKey & { createdAt: string; lastUsedAt: string | null }>;
  /** D109: the person with this email (case-insensitive), if any. Emails of password members are unique among people. */
  byEmail(email: string): Person | undefined;
  list(): Person[];
  /** A new person, pending, as a member. */
  create(p: { displayName: string; email: string; googleSub: string | null }, at: Date): Person;
  /**
   * #1632 slice 3 [automapal-orcie-be-4]: a new person, pending, as a member, found later only through `link` (a plugin source's
   * (source, tenant, sub)); `google_sub` stays NULL. The person and the link are written in one transaction, so a link someone else
   * already holds throws and writes nothing.
   */
  createLinked(p: { displayName: string; email: string }, link: LinkKey, at: Date): Person;
  /** #1632 slice 3: records the link's last use. */
  touchLink(link: LinkKey, at: Date): void;
  /** Approving also records `approvedAt` and clears `requested_at`, so a person approved through the public flow is never swept as a request. */
  setState(id: string, state: PersonState, at: Date): void;
  /** Binds (or with null, removes) the Google account of a person. */
  /** `name` (D115) replaces the placeholder name "Owner" only: every owner has a name of their own. */
  setSub(id: string, sub: string | null, email?: string, name?: string): void;
  seen(id: string, at: Date): void;
  /** D140: saves the person's language; only a listed locale is stored. */
  setLocale(id: string, locale: Locale): void;
  grants(id: string): Grants;
  /** Replaces the member's grants, can-send and role (member or viewer) in one transaction. Never touches the owner record. */
  /** D115: makes an approved-or-new person a co-owner (role owner, approved). Never the first owner's row. */
  makeOwner(id: string, scope?: OwnerScope): boolean;
  /** D153: sets (or with null, clears) a co-owner's scope. Never the first owner, never a non-owner. */
  setOwnerScope(id: string, scope: OwnerScope | null): boolean;
  /** D115: a co-owner back to a member with no grants. Never the first owner. */
  demoteOwner(id: string): boolean;
  /** #1672 slice 4: `customRole` a name sets it (role is then its base), null clears it, absent leaves it. */
  setAccess(id: string, a: { role: "member" | "viewer"; customRole?: string | null; canSend: boolean; rooms: readonly string[]; agents: readonly string[] }): boolean;
  /** #1632 slice 4 [automapal-orcie-be-4]: changes only the role (grants untouched; a viewer never sends, so canSend goes off); false for an owner or an unknown id. */
  setRole(id: string, role: "member" | "viewer", customRole?: string | null): boolean;
  /** #1632 slice 4: sets the role marks given; null (or byHand false) clears one, an absent key leaves it. */
  setRoleMarks(id: string, m: { byHand?: boolean; admitRole?: string | null; suggestedRole?: string | null }): void;
  /** #1639 [automapal-orcie-be-4]: the person's pinned conversation ids, in their order. */
  pins(id: string): string[];
  /** #1639: replaces the person's whole pin list (only theirs). */
  setPins(id: string, ids: readonly string[]): void;
  /**
   * L2.4: counts one member post against the person's durable limits (rows survive a restart). Returns undefined when the post is
   * allowed and recorded, or the seconds to wait when a limit is used up; a refused post is not recorded.
   */
  takePost(id: string, at: Date, limits: ReadonlyArray<{ max: number; windowMs: number }>): number | undefined;
  /** D116: the member's daily limit of agent turns in their DMs (counted across them): the owner's setting, or 50. */
  dmCap(id: string): number;
  setDmCap(id: string, perDay: number | null): void;
  /** D116: counts one turn for `day` ("YYYY-MM-DD", the server's local day). `ok` while under the cap; past it, nothing is counted and `notify` is true once for that day. */
  takeDmTurn(id: string, day: string): { ok: boolean; notify: boolean };
  /** D78 part (b): the pending requests. A denial blocks the same person until `until`; the row stays so the waiting page can say so. */
  denial(id: string, now: Date): number | undefined;
  deny(id: string, until: Date): void;
  /** Marks a person as created by a public access request. Only such rows are ever swept. */
  markRequested(id: string, at: Date): void;
  clearDenial(id: string): void;
  /**
   * D110: binds the owner to Google account `sub` in one transaction. Another person holding it refuses (a member, or a blocked
   * person), except a pending or denied request: the owner's own earlier visit, removed first (`tookOver` names it). A refusal
   * or a failure rolls back the whole step: no request removed without the bind, no bind while anyone else holds `sub`.
   */
  bindOwner(sub: string, email: string): { ok: true; tookOver?: string } | { ok: false; code: "google_account_is_member" | "google_account_disabled" };
  /**
   * D149: deletes the pending (or denied) request held by `sub`, with its grants, denial and posts, in one transaction; never an
   * approved person, a co-owner or the owner. Returns the removed id. For the owner's own stray request from before they were recognised.
   */
  removePending(sub: string): string | undefined;
  /**
   * D3667 slice 2 [automapal-orcie-be-2] (§3, Remove from space) and Q187 [automapal-orcie-fe-2]: deletes a person for good, with their
   * grants, denial, posts, DM turns and cap, pins and sign-in links, in one transaction. Never the first owner's row. Returns false for an
   * unknown id or the first owner. Their past messages are not here (they stay, shown as "Removed person").
   */
  remove(id: string): boolean;
  /** Pending people who are not denied: the ones holding one of the owner's request slots. */
  pendingOpen(now: Date): Person[];
  /**
   * Deletes pending people older than `pendingMaxMs`, and denied ones whose denial ended, with their grants. Returns their ids so the
   * caller can end their sessions and close their two-step store. Never touches approved people or the owner.
   */
  sweepRequests(now: Date, pendingMaxMs: number): string[];
  /** Durable limit on first sign-ins that create a person, per client address: true when this one is allowed and recorded. */
  takeSignup(client: string, at: Date, max: number, windowMs: number): boolean;
  close(): void;
}

export const OWNER_ID = "owner";

/** D153: a stored scope; a row that does not parse fails closed as a scope with nothing in it, never as a full owner. */
function parseScope(s: string): OwnerScope {
  try {
    const v = JSON.parse(s) as Record<string, unknown>;
    const ids = (x: unknown) => (Array.isArray(x) ? x.filter((y): y is string => typeof y === "string") : []);
    return { agents: ids(v["agents"]), orgNodes: ids(v["orgNodes"]), vault: ids(v["vault"]) };
  } catch { return { agents: [], orgNodes: [], vault: [] }; }
}

export function openSqlitePeople(dataDir: string, workspaceId: string, now: Date): PeopleStore {
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(join(dataDir, "orcie.db"));
  const setupDone = beginSetup(db);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS people (
      workspace_id TEXT NOT NULL, id TEXT NOT NULL, display_name TEXT NOT NULL, email TEXT NOT NULL, state TEXT NOT NULL, role TEXT NOT NULL,
      google_sub TEXT, created_at TEXT NOT NULL, last_seen_at TEXT, PRIMARY KEY (workspace_id, id));
    CREATE UNIQUE INDEX IF NOT EXISTS people_sub ON people (workspace_id, google_sub) WHERE google_sub IS NOT NULL;
    CREATE TABLE IF NOT EXISTS people_grants (
      workspace_id TEXT NOT NULL, person_id TEXT NOT NULL, kind TEXT NOT NULL CHECK (kind IN ('room','agent')), target_id TEXT NOT NULL,
      PRIMARY KEY (workspace_id, person_id, kind, target_id));
    CREATE TABLE IF NOT EXISTS member_dm_turns (workspace_id TEXT NOT NULL, person_id TEXT NOT NULL, day TEXT NOT NULL, n INTEGER NOT NULL DEFAULT 0, noticed INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (workspace_id, person_id, day));
    CREATE TABLE IF NOT EXISTS member_posts (workspace_id TEXT NOT NULL, person_id TEXT NOT NULL, at_ms INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS people_denials (workspace_id TEXT NOT NULL, person_id TEXT NOT NULL, until_ms INTEGER NOT NULL, PRIMARY KEY (workspace_id, person_id));
    CREATE TABLE IF NOT EXISTS signups (workspace_id TEXT NOT NULL, client TEXT NOT NULL, at_ms INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS signups_by_client ON signups (workspace_id, client, at_ms);
    CREATE TABLE IF NOT EXISTS people_pins (workspace_id TEXT NOT NULL, person_id TEXT NOT NULL, room_id TEXT NOT NULL, pos INTEGER NOT NULL, PRIMARY KEY (workspace_id, person_id, room_id));
    CREATE INDEX IF NOT EXISTS member_posts_by_person ON member_posts (workspace_id, person_id, at_ms);
    CREATE TABLE IF NOT EXISTS identity_links (
      workspace_id TEXT NOT NULL, source_id TEXT NOT NULL, tenant TEXT NOT NULL, sub TEXT NOT NULL, person_id TEXT NOT NULL,
      created_at TEXT NOT NULL, last_used_at TEXT, PRIMARY KEY (workspace_id, source_id, tenant, sub));
    CREATE INDEX IF NOT EXISTS identity_links_by_person ON identity_links (workspace_id, person_id);
  `);
  try { db.exec("ALTER TABLE people ADD COLUMN dm_cap INTEGER"); } catch { /* already there */ }
  try { db.exec("ALTER TABLE people ADD COLUMN requested_at TEXT"); } catch { /* already there */ }
  try { db.exec("ALTER TABLE people ADD COLUMN approved_at TEXT"); } catch { /* already there */ }
  // People approved before this column existed get their 14 days from now, not from the past.
  db.prepare("UPDATE people SET approved_at=? WHERE workspace_id=? AND state='approved' AND role<>'owner' AND approved_at IS NULL").run(now.toISOString(), workspaceId);
  try { db.exec("ALTER TABLE people ADD COLUMN locale TEXT"); } catch { /* already there */ }
  try { db.exec("ALTER TABLE people ADD COLUMN can_send INTEGER NOT NULL DEFAULT 0"); } catch { /* already there */ }
  try { db.exec("ALTER TABLE people ADD COLUMN owner_scope TEXT"); } catch { /* already there */ }
  try { db.exec("ALTER TABLE people ADD COLUMN role_by_hand INTEGER NOT NULL DEFAULT 0"); } catch { /* already there */ }
  try { db.exec("ALTER TABLE people ADD COLUMN admit_role TEXT"); } catch { /* already there */ }
  try { db.exec("ALTER TABLE people ADD COLUMN suggested_role TEXT"); } catch { /* already there */ }
  try { db.exec("ALTER TABLE people ADD COLUMN custom_role TEXT"); } catch { /* already there */ } // #1672 slice 4 [automapal-orcie-be-3]
  const q = (sql: string) => db.prepare(sql);
  // The owner always exists, approved; its record is never changed through the API.
  q("INSERT OR IGNORE INTO people (workspace_id, id, display_name, email, state, role, created_at) VALUES (?, ?, 'Owner', '', 'approved', 'owner', ?)").run(workspaceId, OWNER_ID, now.toISOString());
  const row = (r: any): Person => ({ id: r.id, displayName: r.display_name, email: r.email, state: r.state, role: r.role, googleSub: r.google_sub ?? null, createdAt: r.created_at, lastSeenAt: r.last_seen_at ?? null, canSend: r.can_send === 1, approvedAt: r.approved_at ?? null, ...(r.locale === "en" || r.locale === "zh-CN" ? { locale: r.locale as Locale } : {}), ...(r.role === "owner" && r.id !== OWNER_ID && typeof r.owner_scope === "string" ? { ownerScope: parseScope(r.owner_scope) } : {}), ...(r.role_by_hand === 1 ? { roleByHand: true as const } : {}), ...(typeof r.admit_role === "string" && ROLE_NAME.test(r.admit_role) ? { admitRole: r.admit_role } : {}), ...(typeof r.suggested_role === "string" && ROLE_NAME.test(r.suggested_role) ? { suggestedRole: r.suggested_role } : {}), ...(r.role !== "owner" && typeof r.custom_role === "string" && ROLE_NAME.test(r.custom_role) ? { customRole: r.custom_role } : {}) });
  migrateLinks(db, workspaceId, now);
  setupDone();
  const legacyIn = `(${LEGACY_SOURCES.map((x) => `'${x}'`).join(",")})`;
  /** Points the person's old-style link at `sub` (or removes it), in the caller's transaction. */
  const relink = (id: string, sub: string | null, at: Date) => {
    q(`DELETE FROM identity_links WHERE workspace_id=? AND person_id=? AND source_id IN ${legacyIn}`).run(workspaceId, id);
    if (sub !== null) { const k = linkKeyOf(sub); q("INSERT INTO identity_links (workspace_id, source_id, tenant, sub, person_id, created_at) VALUES (?,?,?,?,?,?)").run(workspaceId, k.source, k.tenant, k.sub, id, at.toISOString()); }
  };
  const dropLinks = (id: string) => q("DELETE FROM identity_links WHERE workspace_id=? AND person_id=?").run(workspaceId, id);
  const tx = <T>(f: () => T): T => {
    db.exec("BEGIN IMMEDIATE");
    try { const v = f(); db.exec("COMMIT"); return v; } catch (e) { db.exec("ROLLBACK"); throw e; }
  };
  return {
    get(id) { const r = q("SELECT * FROM people WHERE workspace_id=? AND id=?").get(workspaceId, id); return r ? row(r) : undefined; },
    bySub(sub) { return this.byLink(linkKeyOf(sub)); },
    byLink(k) {
      const r = q("SELECT p.* FROM identity_links l JOIN people p ON p.workspace_id=l.workspace_id AND p.id=l.person_id WHERE l.workspace_id=? AND l.source_id=? AND l.tenant=? AND l.sub=?")
        .get(workspaceId, k.source, k.tenant, k.sub);
      return r ? row(r) : undefined;
    },
    links(id) {
      return (q("SELECT source_id, tenant, sub, created_at, last_used_at FROM identity_links WHERE workspace_id=? AND person_id=? ORDER BY created_at, source_id, tenant, sub").all(workspaceId, id) as any[])
        .map((r) => ({ source: r.source_id, tenant: r.tenant, sub: r.sub, createdAt: r.created_at, lastUsedAt: r.last_used_at ?? null }));
    },
    byEmail(email) { const e = email.trim().toLowerCase(); if (e === "") return undefined; const r = q("SELECT * FROM people WHERE workspace_id=? AND lower(email)=? ORDER BY created_at LIMIT 1").get(workspaceId, e); return r ? row(r) : undefined; },
    list() { return (q("SELECT * FROM people WHERE workspace_id=? ORDER BY role='owner' DESC, created_at, id").all(workspaceId) as any[]).map(row); },
    create(p, at) {
      const id = `p_${randomBytes(9).toString("base64url")}`;
      tx(() => {
        q("INSERT INTO people (workspace_id, id, display_name, email, state, role, google_sub, created_at) VALUES (?,?,?,?, 'pending', 'member', ?, ?)")
          .run(workspaceId, id, p.displayName, p.email, p.googleSub, at.toISOString());
        if (p.googleSub !== null) relink(id, p.googleSub, at);
      });
      return this.get(id)!;
    },
    createLinked(p, link, at) {
      const id = `p_${randomBytes(9).toString("base64url")}`;
      tx(() => {
        q("INSERT INTO people (workspace_id, id, display_name, email, state, role, google_sub, created_at) VALUES (?,?,?,?, 'pending', 'member', NULL, ?)")
          .run(workspaceId, id, p.displayName, p.email, at.toISOString());
        q("INSERT INTO identity_links (workspace_id, source_id, tenant, sub, person_id, created_at) VALUES (?,?,?,?,?,?)")
          .run(workspaceId, link.source, link.tenant, link.sub, id, at.toISOString());
      });
      return this.get(id)!;
    },
    touchLink(link, at) {
      q("UPDATE identity_links SET last_used_at=? WHERE workspace_id=? AND source_id=? AND tenant=? AND sub=?").run(at.toISOString(), workspaceId, link.source, link.tenant, link.sub);
    },
    setState(id, state, at) {
      if (state === "approved") q("UPDATE people SET state='approved', approved_at=?, requested_at=NULL WHERE workspace_id=? AND id=? AND id<>?").run(at.toISOString(), workspaceId, id, OWNER_ID);
      else q("UPDATE people SET state=? WHERE workspace_id=? AND id=? AND id<>?").run(state, workspaceId, id, OWNER_ID); // D115: a co-owner can be disabled; the first owner never
    },
    setSub(id, sub, email, name) {
      tx(() => {
        // Only a person that exists gets a link (an UPDATE of no row binds nothing, as before).
        if (Number(q("UPDATE people SET google_sub=? WHERE workspace_id=? AND id=?").run(sub, workspaceId, id).changes) === 1) relink(id, sub, new Date());
      });
      if (name !== undefined && name.trim()) q("UPDATE people SET display_name=? WHERE workspace_id=? AND id=? AND lower(display_name)='owner'").run(name.trim().slice(0, 60), workspaceId, id);
      if (email !== undefined) q("UPDATE people SET email=? WHERE workspace_id=? AND id=?").run(email, workspaceId, id);
    },
    dmCap: (id) => (q("SELECT dm_cap FROM people WHERE workspace_id=? AND id=?").get(workspaceId, id) as { dm_cap: number | null } | undefined)?.dm_cap ?? 50,
    setDmCap(id, perDay) { q("UPDATE people SET dm_cap=? WHERE workspace_id=? AND id=?").run(perDay, workspaceId, id); },
    takeDmTurn(id, day) {
      const cap = this.dmCap(id);
      q("INSERT OR IGNORE INTO member_dm_turns (workspace_id, person_id, day) VALUES (?,?,?)").run(workspaceId, id, day);
      const r = q("SELECT n, noticed FROM member_dm_turns WHERE workspace_id=? AND person_id=? AND day=?").get(workspaceId, id, day) as { n: number; noticed: number };
      if (r.n < cap) { q("UPDATE member_dm_turns SET n=n+1 WHERE workspace_id=? AND person_id=? AND day=?").run(workspaceId, id, day); return { ok: true, notify: false }; }
      if (r.noticed === 0) { q("UPDATE member_dm_turns SET noticed=1 WHERE workspace_id=? AND person_id=? AND day=?").run(workspaceId, id, day); return { ok: false, notify: true }; }
      return { ok: false, notify: false };
    },
    takePost(id, at, limits) {
      const now = at.getTime(), longest = Math.max(...limits.map((l) => l.windowMs));
      db.exec("BEGIN IMMEDIATE");
      try {
        q("DELETE FROM member_posts WHERE workspace_id=? AND person_id=? AND at_ms<=?").run(workspaceId, id, now - longest);
        for (const l of limits) {
          const rows = q("SELECT at_ms FROM member_posts WHERE workspace_id=? AND person_id=? AND at_ms>? ORDER BY at_ms").all(workspaceId, id, now - l.windowMs) as { at_ms: number }[];
          if (rows.length >= l.max) { db.exec("ROLLBACK"); return Math.max(1, Math.ceil((rows[rows.length - l.max]!.at_ms + l.windowMs - now) / 1000)); }
        }
        q("INSERT INTO member_posts (workspace_id, person_id, at_ms) VALUES (?,?,?)").run(workspaceId, id, now);
        db.exec("COMMIT");
        return undefined;
      } catch (e) { db.exec("ROLLBACK"); throw e; }
    },
    seen(id, at) { q("UPDATE people SET last_seen_at=? WHERE workspace_id=? AND id=?").run(at.toISOString(), workspaceId, id); },
    setLocale(id, locale) { q("UPDATE people SET locale=? WHERE workspace_id=? AND id=?").run(locale, workspaceId, id); },
    grants(id) {
      const rows = q("SELECT kind, target_id FROM people_grants WHERE workspace_id=? AND person_id=? ORDER BY target_id").all(workspaceId, id) as { kind: string; target_id: string }[];
      return { rooms: rows.filter((r) => r.kind === "room").map((r) => r.target_id), agents: rows.filter((r) => r.kind === "agent").map((r) => r.target_id) };
    },
    makeOwner(id, scope) {
      if (id === OWNER_ID) return false;
      return Number(q("UPDATE people SET role='owner', state='approved', can_send=0, custom_role=NULL, owner_scope=? WHERE workspace_id=? AND id=? AND role<>'owner'").run(scope ? JSON.stringify(scope) : null, workspaceId, id).changes) === 1;
    },
    setOwnerScope(id, scope) {
      if (id === OWNER_ID) return false;
      return Number(q("UPDATE people SET owner_scope=? WHERE workspace_id=? AND id=? AND role='owner'").run(scope ? JSON.stringify(scope) : null, workspaceId, id).changes) === 1;
    },
    demoteOwner(id) {
      if (id === OWNER_ID) return false;
      db.exec("BEGIN IMMEDIATE");
      try {
        const n = q("UPDATE people SET role='member', can_send=0, custom_role=NULL, owner_scope=NULL WHERE workspace_id=? AND id=? AND role='owner'").run(workspaceId, id).changes;
        if (Number(n) !== 1) { db.exec("ROLLBACK"); return false; }
        q("DELETE FROM people_grants WHERE workspace_id=? AND person_id=?").run(workspaceId, id);
        q("DELETE FROM people_pins WHERE workspace_id=? AND person_id=?").run(workspaceId, id); // #1639: a demoted owner keeps no pins it held as owner
        db.exec("COMMIT"); return true;
      } catch (e) { db.exec("ROLLBACK"); throw e; }
    },
    setRole(id, role, customRole) {
      const ok = Number(q("UPDATE people SET role=?, can_send=CASE WHEN ?='viewer' THEN 0 ELSE can_send END WHERE workspace_id=? AND id=? AND role<>'owner'").run(role, role, workspaceId, id).changes) === 1;
      if (ok && customRole !== undefined) q("UPDATE people SET custom_role=? WHERE workspace_id=? AND id=?").run(customRole, workspaceId, id);
      return ok;
    },
    setRoleMarks(id, m) {
      if (m.byHand !== undefined) q("UPDATE people SET role_by_hand=? WHERE workspace_id=? AND id=?").run(m.byHand ? 1 : 0, workspaceId, id);
      if (m.admitRole !== undefined) q("UPDATE people SET admit_role=? WHERE workspace_id=? AND id=?").run(m.admitRole, workspaceId, id);
      if (m.suggestedRole !== undefined) q("UPDATE people SET suggested_role=? WHERE workspace_id=? AND id=?").run(m.suggestedRole, workspaceId, id);
    },
    setAccess(id, a) {
      db.exec("BEGIN IMMEDIATE");
      try {
        const n = q("UPDATE people SET role=?, can_send=? WHERE workspace_id=? AND id=? AND role<>'owner'").run(a.role, a.canSend ? 1 : 0, workspaceId, id).changes;
        if (Number(n) !== 1) { db.exec("ROLLBACK"); return false; }
        if (a.customRole !== undefined) q("UPDATE people SET custom_role=? WHERE workspace_id=? AND id=?").run(a.customRole, workspaceId, id);
        // #1639: the room grants before this edit, so only a room grant taken away drops its pin. A pin that was never a room grant (the
        // person's own member DM, seen through memberDmOf) stays; GET /api/me/pins still hides anything the person can't see.
        const before = (q("SELECT target_id FROM people_grants WHERE workspace_id=? AND person_id=? AND kind='room'").all(workspaceId, id) as { target_id: string }[]).map((r) => r.target_id);
        q("DELETE FROM people_grants WHERE workspace_id=? AND person_id=?").run(workspaceId, id);
        const ins = q("INSERT OR IGNORE INTO people_grants (workspace_id, person_id, kind, target_id) VALUES (?,?,?,?)");
        for (const r of a.rooms) ins.run(workspaceId, id, "room", r);
        for (const g of a.agents) ins.run(workspaceId, id, "agent", g);
        // #1639: a room taken away drops its pin for good (giving the grant back does not bring the pin back).
        const keep = new Set(a.rooms), drop = q("DELETE FROM people_pins WHERE workspace_id=? AND person_id=? AND room_id=?");
        for (const r of before) if (!keep.has(r)) drop.run(workspaceId, id, r);
        db.exec("COMMIT"); return true;
      } catch (e) { db.exec("ROLLBACK"); throw e; }
    },
    pins(id) { return (q("SELECT room_id FROM people_pins WHERE workspace_id=? AND person_id=? ORDER BY pos").all(workspaceId, id) as { room_id: string }[]).map((r) => r.room_id); },
    setPins(id, ids) {
      db.exec("BEGIN IMMEDIATE");
      try {
        q("DELETE FROM people_pins WHERE workspace_id=? AND person_id=?").run(workspaceId, id);
        const ins = q("INSERT INTO people_pins (workspace_id, person_id, room_id, pos) VALUES (?,?,?,?)");
        ids.forEach((r, i) => ins.run(workspaceId, id, r, i));
        db.exec("COMMIT");
      } catch (e) { db.exec("ROLLBACK"); throw e; }
    },
    denial(id, now) {
      const r = q("SELECT until_ms FROM people_denials WHERE workspace_id=? AND person_id=?").get(workspaceId, id) as { until_ms: number } | undefined;
      return r && r.until_ms > now.getTime() ? r.until_ms : undefined;
    },
    markRequested(id, at) { q("UPDATE people SET requested_at=? WHERE workspace_id=? AND id=? AND role<>'owner'").run(at.toISOString(), workspaceId, id); },
    deny(id, until) { q("INSERT OR REPLACE INTO people_denials (workspace_id, person_id, until_ms) VALUES (?,?,?)").run(workspaceId, id, until.getTime()); },
    bindOwner(sub, email) {
      db.exec("BEGIN IMMEDIATE");
      try {
        const holder = this.bySub(sub);
        let tookOver: string | undefined;
        if (holder && holder.id !== OWNER_ID) {
          if (holder.state !== "pending" || holder.role === "owner") { db.exec("ROLLBACK"); return { ok: false, code: holder.state === "disabled" ? "google_account_disabled" : "google_account_is_member" }; }
          q("DELETE FROM people WHERE workspace_id=? AND id=? AND state='pending' AND role<>'owner'").run(workspaceId, holder.id);
          for (const t of ["people_grants", "people_denials", "member_posts", "people_pins"]) q(`DELETE FROM ${t} WHERE workspace_id=? AND person_id=?`).run(workspaceId, holder.id);
          dropLinks(holder.id);
          tookOver = holder.id;
        }
        // The unique index on google_sub, and the links' key, make this throw (and roll back, binding nothing) if anyone else still held it.
        q("UPDATE people SET google_sub=?, email=? WHERE workspace_id=? AND id=?").run(sub, email, workspaceId, OWNER_ID);
        relink(OWNER_ID, sub, new Date());
        db.exec("COMMIT");
        return tookOver ? { ok: true, tookOver } : { ok: true };
      } catch (e) { db.exec("ROLLBACK"); throw e; }
    },
    removePending(sub) {
      db.exec("BEGIN IMMEDIATE");
      try {
        const h = this.bySub(sub);
        const p = h && h.state === "pending" && h.role !== "owner" && h.id !== OWNER_ID ? { id: h.id } : undefined;
        if (p) {
          for (const t of ["people_grants", "people_denials", "member_posts", "people_pins"]) q(`DELETE FROM ${t} WHERE workspace_id=? AND person_id=?`).run(workspaceId, p.id);
          dropLinks(p.id);
          q("DELETE FROM people WHERE workspace_id=? AND id=? AND state='pending' AND role<>'owner'").run(workspaceId, p.id);
        }
        db.exec("COMMIT");
        return p?.id;
      } catch (e) { db.exec("ROLLBACK"); throw e; }
    },
    remove(id) {
      if (id === OWNER_ID) return false;
      db.exec("BEGIN IMMEDIATE");
      try {
        if (Number(q("DELETE FROM people WHERE workspace_id=? AND id=?").run(workspaceId, id).changes) !== 1) { db.exec("ROLLBACK"); return false; }
        for (const t of ["people_grants", "people_denials", "member_posts", "member_dm_turns", "people_pins"]) q(`DELETE FROM ${t} WHERE workspace_id=? AND person_id=?`).run(workspaceId, id);
        dropLinks(id);
        db.exec("COMMIT"); return true;
      } catch (e) { db.exec("ROLLBACK"); throw e; }
    },
    clearDenial(id) { q("DELETE FROM people_denials WHERE workspace_id=? AND person_id=?").run(workspaceId, id); },
    pendingOpen(now) {
      return (q("SELECT * FROM people WHERE workspace_id=? AND state='pending' AND role<>'owner' AND id NOT IN (SELECT person_id FROM people_denials WHERE workspace_id=? AND until_ms>?) ORDER BY created_at, id")
        .all(workspaceId, workspaceId, now.getTime()) as any[]).map(row);
    },
    sweepRequests(now, pendingMaxMs) {
      const t = now.getTime();
      const old = (q("SELECT id FROM people WHERE workspace_id=? AND state='pending' AND role<>'owner' AND requested_at IS NOT NULL AND requested_at<=? AND id NOT IN (SELECT person_id FROM people_denials WHERE workspace_id=? AND until_ms>?)")
        .all(workspaceId, new Date(t - pendingMaxMs).toISOString(), workspaceId, t) as Array<{ id: string }>).map((r) => r.id);
      const lapsed = (q("SELECT d.person_id AS id FROM people_denials d JOIN people p ON p.workspace_id=d.workspace_id AND p.id=d.person_id WHERE d.workspace_id=? AND d.until_ms<=? AND p.state='pending' AND p.requested_at IS NOT NULL")
        .all(workspaceId, t) as Array<{ id: string }>).map((r) => r.id);
      const ids = [...new Set([...old, ...lapsed])];
      db.exec("BEGIN IMMEDIATE");
      try {
        for (const id of ids) {
          q("DELETE FROM people_grants WHERE workspace_id=? AND person_id=?").run(workspaceId, id);
          q("DELETE FROM people_denials WHERE workspace_id=? AND person_id=?").run(workspaceId, id);
          q("DELETE FROM people_pins WHERE workspace_id=? AND person_id=?").run(workspaceId, id);
          if (Number(q("DELETE FROM people WHERE workspace_id=? AND id=? AND state='pending' AND role<>'owner'").run(workspaceId, id).changes) === 1) dropLinks(id);
        }
        db.exec("COMMIT");
      } catch (e) { db.exec("ROLLBACK"); throw e; }
      return ids;
    },
    takeSignup(client, at, max, windowMs) {
      const now = at.getTime();
      db.exec("BEGIN IMMEDIATE");
      try {
        q("DELETE FROM signups WHERE workspace_id=? AND at_ms<=?").run(workspaceId, now - windowMs);
        const n = Number((q("SELECT COUNT(*) AS n FROM signups WHERE workspace_id=? AND client=? AND at_ms>?").get(workspaceId, client, now - windowMs) as { n: number }).n);
        if (n >= max) { db.exec("ROLLBACK"); return false; }
        q("INSERT INTO signups (workspace_id, client, at_ms) VALUES (?,?,?)").run(workspaceId, client, now);
        db.exec("COMMIT");
        return true;
      } catch (e) { db.exec("ROLLBACK"); throw e; }
    },
    close() { db.close(); },
  };
}

/**
 * #1632 slice 1: brings `identity_links` in line with `people.google_sub`, in one transaction, at every start. It reads only each
 * person's id and `google_sub` (never an email), so it can never link anyone by email. Safe to run any number of times: a link
 * that is already right stays as it is (with its first and last use), and a second run changes nothing. While the column is still
 * written, it is the record for the old sources: an old-source link whose person is gone, or whose person's column says otherwise
 * (an older build changed it), is removed, so a sub an older build unbound never finds that person again.
 */
export function migrateLinks(db: InstanceType<typeof DatabaseSync>, workspaceId: string, now: Date): { added: number; removed: number } {
  const q = (sql: string) => db.prepare(sql);
  let added = 0, removed = 0;
  db.exec("BEGIN IMMEDIATE");
  try {
    const subs = new Map<string, string>();
    for (const r of q("SELECT id, google_sub FROM people WHERE workspace_id=? AND google_sub IS NOT NULL").all(workspaceId) as Array<{ id: string; google_sub: string }>) subs.set(r.id, r.google_sub);
    const legacy = new Set<string>(LEGACY_SOURCES);
    const del = q("DELETE FROM identity_links WHERE workspace_id=? AND source_id=? AND tenant=? AND sub=?");
    for (const l of q("SELECT source_id, tenant, sub, person_id FROM identity_links WHERE workspace_id=?").all(workspaceId) as Array<{ source_id: string; tenant: string; sub: string; person_id: string }>) {
      if (!legacy.has(l.source_id)) continue;
      if (subs.get(l.person_id) !== legacySubOf({ source: l.source_id, tenant: l.tenant, sub: l.sub })) { del.run(workspaceId, l.source_id, l.tenant, l.sub); removed++; }
    }
    const ins = q("INSERT INTO identity_links (workspace_id, source_id, tenant, sub, person_id, created_at) VALUES (?,?,?,?,?,?) ON CONFLICT DO NOTHING");
    for (const [id, sub] of subs) { const k = linkKeyOf(sub); added += Number(ins.run(workspaceId, k.source, k.tenant, k.sub, id, now.toISOString()).changes); }
    db.exec("COMMIT");
  } catch (e) { db.exec("ROLLBACK"); throw e; }
  return { added, removed };
}
