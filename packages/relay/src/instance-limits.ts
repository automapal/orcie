// D97(a) slice 2, piece 3: the limits the relay used to enforce on traffic without a session, now kept by the instance that ends the
// TLS itself (the relay sees only encrypted bytes for such a name). Same numbers as the relay's TrafficCap: 30 API requests and 120
// page loads a minute per address, 256 KB per response (hashed assets excepted), 50 MB a month per name. Author: automapal-backend-dev-2.
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { renameWithRetry } from "./rename.js";
import { dirname } from "node:path";
import { DEFAULT_CAP, DEFAULT_UNAUTH_PAGE_PER_MINUTE } from "./cap.js";

/** A body without a session goes at most this far before the listener says it is a session's; the same figures the relay used. */
export const PRE_SESSION_BODY = 256 * 1024;
export const PRE_SESSION_UPGRADE = 16 * 1024;
export const PRE_SESSION_WAIT_MS = 10_000;

export interface InstanceLimitsOptions {
  readonly now?: () => Date;
  readonly apiPerMinute?: number;
  readonly pagePerMinute?: number;
  readonly responseBytes?: number;
  readonly monthlyBytes?: number;
  /** Where the month's count is kept, so a restart doesn't hand a name its budget back (the relay kept it in traffic.json). */
  readonly file?: string;
  /** At most one write this often (default 5 s); `flush()` writes at once. */
  readonly saveMs?: number;
}

export class InstanceLimits {
  readonly responseBytes: number;
  private readonly hits = new Map<string, number[]>();
  private month = "";
  private used = 0;
  private readonly now: () => Date;
  private readonly file: string | undefined;
  private readonly saveMs: number;
  private lastSave = 0;
  private dirty = false;
  private readonly apiMax: number;
  private readonly pageMax: number;
  private readonly monthMax: number;
  constructor(o: InstanceLimitsOptions = {}) {
    this.now = o.now ?? (() => new Date());
    this.apiMax = o.apiPerMinute ?? DEFAULT_CAP.unauthPerMinute;
    this.pageMax = o.pagePerMinute ?? DEFAULT_UNAUTH_PAGE_PER_MINUTE;
    this.responseBytes = o.responseBytes ?? DEFAULT_CAP.unauthResponseBytes;
    this.monthMax = o.monthlyBytes ?? DEFAULT_CAP.unauthNameBytes;
    this.file = o.file; this.saveMs = o.saveMs ?? 5_000;
    if (this.file) {
      try {
        const v = JSON.parse(readFileSync(this.file, "utf8")) as { month?: unknown; used?: unknown };
        if (typeof v.month === "string" && /^\d{4}-\d{2}$/.test(v.month) && typeof v.used === "number" && Number.isFinite(v.used) && v.used >= 0) { this.month = v.month; this.used = v.used; }
      } catch { /* no file, or one that isn't ours: start from zero */ }
    }
  }
  /** Writes the count now (atomically, mode 600). */
  flush(): void {
    if (!this.file || !this.dirty) return;
    this.dirty = false; this.lastSave = this.now().getTime();
    try {
      mkdirSync(dirname(this.file), { recursive: true, mode: 0o700 });
      const tmp = `${this.file}.${process.pid}.tmp`;
      writeFileSync(tmp, JSON.stringify({ month: this.month, used: this.used }), { mode: 0o600 });
      chmodSync(tmp, 0o600); renameWithRetry(tmp, this.file);
    } catch { this.dirty = true; /* try again at the next add */ }
  }
  private roll() { const m = this.now().toISOString().slice(0, 7); if (m !== this.month) { this.month = m; this.used = 0; } }
  /** One request without a session from `ip`. True: allowed (and counted). */
  allowRequest(ip: string, kind: "api" | "page"): boolean {
    const t = this.now().getTime();
    const key = `${kind} ${ip}`;
    const list = (this.hits.get(key) ?? []).filter((x) => x > t - 60_000);
    if (list.length >= (kind === "page" ? this.pageMax : this.apiMax)) { this.hits.set(key, list); return false; }
    list.push(t); this.hits.set(key, list);
    if (this.hits.size > 10_000) for (const [k, v] of this.hits) if (v.every((x) => x <= t - 60_000)) this.hits.delete(k);
    return true;
  }
  /** Whether traffic without a session may still be answered this month. */
  open(): boolean { this.roll(); return this.used < this.monthMax; }
  add(bytes: number): void {
    if (bytes <= 0) return;
    this.roll(); this.used += bytes; this.dirty = true;
    if (this.now().getTime() - this.lastSave >= this.saveMs) this.flush();
  }
}
