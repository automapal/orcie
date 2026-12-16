// D135: which linked Orcies checked in, counted without keeping people's history. Author: automapal-backend-dev-2.
//
// `activity_days` is the only table that holds an instance id with a day, and its rows live ACTIVITY_KEEP_DAYS. A nightly fold turns
// them into counts that carry no id (`active_counts`, `cohort_counts`, `client_counts`). Nothing else is recorded: no name, email,
// address or content. The instance id is the random one in `instances`; it joins to the approver's Google id there, which is why
// the per-day rows are short-lived.
import { DatabaseSync } from "node:sqlite";

export const ACTIVITY_KEEP_DAYS = 35;
const DAY_MS = 86_400_000;
export type Via = "poll" | "tunnel";
const OSES = new Set(["darwin", "linux", "win32"]);
const VERSION = /^\d{1,3}\.\d{1,3}\.\d{1,3}(-[a-z0-9.]{1,16})?$/;
/** The version and OS an Orcie reports: anything else is stored as "" (unknown), never as sent. */
export function cleanClient(version: unknown, os: unknown): { version: string; os: string } {
  return { version: typeof version === "string" && VERSION.test(version) ? version : "", os: typeof os === "string" && OSES.has(os) ? os : "" };
}
export const dayOf = (ms: number): string => new Date(ms).toISOString().slice(0, 10);
const addDays = (day: string, n: number): string => dayOf(Date.parse(`${day}T00:00:00Z`) + n * DAY_MS);
/** The Monday of the UTC week a day is in. */
export const weekOf = (day: string): string => { const d = new Date(`${day}T00:00:00Z`).getUTCDay(); return addDays(day, -((d + 6) % 7)); };
const weeksBetween = (a: string, b: string): number => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / (7 * DAY_MS));

export class Activity {
  private readonly db: DatabaseSync;
  private readonly nowMs: () => number;
  private seen = new Set<string>(); // "day|inst|via|version|os" already written today: a poll costs a lookup
  private seenDay = "";
  private nightlyDay = "";

  constructor(o: { dbPath: string; nowMs?: () => number }) {
    this.nowMs = o.nowMs ?? Date.now;
    this.db = new DatabaseSync(o.dbPath);
    this.db.exec("PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000");
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS activity_days (day TEXT NOT NULL, instance_id TEXT NOT NULL, via TEXT NOT NULL, version TEXT NOT NULL DEFAULT '', os TEXT NOT NULL DEFAULT '', PRIMARY KEY (day, instance_id, via));
      CREATE TABLE IF NOT EXISTS active_counts (day TEXT PRIMARY KEY, d1 INTEGER NOT NULL, d7 INTEGER NOT NULL, d30 INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS cohort_counts (link_week TEXT NOT NULL, week_offset INTEGER NOT NULL, n INTEGER NOT NULL, PRIMARY KEY (link_week, week_offset));
      CREATE TABLE IF NOT EXISTS client_counts (day TEXT NOT NULL, version TEXT NOT NULL, os TEXT NOT NULL, n INTEGER NOT NULL, PRIMARY KEY (day, version, os));
      CREATE TABLE IF NOT EXISTS activity_fold (k TEXT PRIMARY KEY, v TEXT NOT NULL);
    `);
  }
  close(): void { this.db.close(); }

  /** An authenticated Orcie checked in (a mailbox call), or the relay saw its tunnel. Unknown ids are ignored. */
  note(inst: string, via: Via, client?: { version?: unknown; os?: unknown }): void {
    const now = this.nowMs(), day = dayOf(now);
    if (day !== this.seenDay) { this.seen.clear(); this.seenDay = day; }
    const c = cleanClient(client?.version, client?.os);
    const key = `${inst}|${via}|${c.version}|${c.os}`;
    if (this.seen.has(key)) return;
    if (!this.db.prepare("SELECT 1 FROM instances WHERE instance_id = ? AND revoked = 0").get(inst)) return;
    this.db.prepare("INSERT INTO activity_days (day, instance_id, via, version, os) VALUES (?,?,?,?,?) ON CONFLICT(day, instance_id, via) DO UPDATE SET version = excluded.version, os = excluded.os WHERE excluded.version <> ''")
      .run(day, inst, via, c.version, c.os);
    this.seen.add(key);
    if (this.nightlyDay !== day) this.nightly();
  }

  /** The fold and the sweep, once a day (idempotent; a rerun, or a missed night, changes nothing it shouldn't). */
  nightly(): void {
    const today = dayOf(this.nowMs());
    this.nightlyDay = today;
    this.db.exec("BEGIN");
    try {
      this.foldDays(today); this.foldWeeks(today);
      this.db.prepare("DELETE FROM activity_days WHERE day < ?").run(addDays(today, -ACTIVITY_KEEP_DAYS));
      this.db.exec("DELETE FROM activity_days WHERE instance_id NOT IN (SELECT instance_id FROM instances WHERE revoked = 0)"); // revoked or removed: gone at once
      this.db.exec("COMMIT");
    } catch (e) { this.db.exec("ROLLBACK"); throw e; }
  }

  private fold(k: string): string | undefined { return (this.db.prepare("SELECT v FROM activity_fold WHERE k = ?").get(k) as { v: string } | undefined)?.v; }
  private setFold(k: string, v: string): void { this.db.prepare("INSERT INTO activity_fold (k, v) VALUES (?,?) ON CONFLICT(k) DO UPDATE SET v = excluded.v").run(k, v); }

  /** Each finished day since the last fold: how many instances that day, the trailing 7 and 30 days, and the client mix. A day whose
   *  30-day window is no longer fully kept is not counted (it would be low), so a long gap leaves a gap, not a wrong number. */
  private foldDays(today: string): void {
    const first = addDays(today, -(ACTIVITY_KEEP_DAYS - 29)), last = addDays(today, -1);
    const folded = this.fold("day"), earliest = (this.db.prepare("SELECT MIN(day) AS d FROM activity_days").get() as { d: string | null }).d;
    if (!folded && !earliest) return; // nothing seen yet: no run of zero days is written
    let d = folded ? addDays(folded, 1) : earliest!;
    if (d < first) d = first;
    for (; d <= last; d = addDays(d, 1)) {
      const n = (from: string): number => (this.db.prepare("SELECT COUNT(DISTINCT instance_id) AS n FROM activity_days WHERE day >= ? AND day <= ?").get(from, d) as { n: number }).n;
      this.db.prepare("INSERT OR IGNORE INTO active_counts (day, d1, d7, d30) VALUES (?,?,?,?)").run(d, n(d), n(addDays(d, -6)), n(addDays(d, -29)));
      const mix = this.db.prepare("SELECT version, os, COUNT(DISTINCT instance_id) AS n FROM activity_days WHERE day = ? AND via = 'poll' GROUP BY version, os").all(d) as Array<{ version: string; os: string; n: number }>;
      for (const m of mix) this.db.prepare("INSERT OR IGNORE INTO client_counts (day, version, os, n) VALUES (?,?,?,?)").run(d, m.version, m.os, m.n);
      this.setFold("day", d);
    }
  }

  /** Each finished UTC week whose days are still kept: of the instances first linked in week L, how many were seen in week W. */
  private foldWeeks(today: string): void {
    const thisWeek = weekOf(today), keepFrom = addDays(today, -ACTIVITY_KEEP_DAYS);
    let w = this.fold("week") ? addDays(this.fold("week")!, 7) : addDays(thisWeek, -7);
    while (w < keepFrom) w = addDays(w, 7);
    for (; w < thisWeek; w = addDays(w, 7)) {
      // Group by link week in code (the week's Monday, UTC), not in SQL: the boundaries stay in one place.
      const per = new Map<string, number>();
      for (const r of this.db.prepare(`SELECT DISTINCT a.instance_id AS id, i.created AS created FROM activity_days a JOIN instances i ON i.instance_id = a.instance_id WHERE a.day >= ? AND a.day < ?`).all(w, addDays(w, 7)) as Array<{ id: string; created: number }>) {
        const lw = weekOf(dayOf(r.created * 1000));
        per.set(lw, (per.get(lw) ?? 0) + 1);
      }
      for (const [lw, n] of per) this.db.prepare("INSERT OR IGNORE INTO cohort_counts (link_week, week_offset, n) VALUES (?,?,?)").run(lw, weeksBetween(lw, w), n);
      this.setFold("week", w);
    }
  }
}
