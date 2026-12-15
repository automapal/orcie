// C1 traffic cap (cloud-connect.md, "Hosting and the traffic cap"; lead's numbers). Everything counts against one monthly
// allowance: the relay's own bytes out and the VM's whole interface (/proc/net/dev), whichever is higher, so package updates,
// logs and the cloud's replies count too. Kept on disk, so it survives a restart and a reboot; reset on the 1st of each month
// (UTC). Per name: a third of the global cap; traffic without a session: 50 MB a month per name, 30 requests a minute per IP,
// and 256 KB per response (hashed /assets excepted). 80% of the global cap or of a name's share is told down that name's tunnel.
import { readFileSync, writeFileSync } from "node:fs";
import { renameWithRetry } from "./rename.js";

export interface CapConfig {
  readonly globalBytes: number;      // 900 MB
  readonly perNameBytes: number;     // a third of the global cap
  readonly unauthNameBytes: number;  // 50 MB a month per name
  readonly unauthPerMinute: number;  // 30 requests a minute per IP
  readonly unauthResponseBytes: number; // 256 KB per response
  /** 0.0.102: page loads without a session (GET/HEAD outside /api: the app shell, its assets, the icon) per IP a minute, counted
   *  apart from unauthPerMinute so loading the sign-in page can't use up the API's allowance. Default 120. */
  readonly unauthPagePerMinute?: number;
}
export const DEFAULT_UNAUTH_PAGE_PER_MINUTE = 120;
export const MB = 1024 * 1024;
export const DEFAULT_CAP: CapConfig = { globalBytes: 900 * MB, perNameBytes: 300 * MB, unauthNameBytes: 50 * MB, unauthPerMinute: 30, unauthResponseBytes: 256 * 1024 };

interface State {
  month: string;              // "2026-12"
  relay: number;              // bytes the relay sent and received this month
  perName: Record<string, number>;
  unauth: Record<string, number>; // per name, without a session
  iface: { last: number; month: number }; // /proc/net/dev: last raw counter seen, bytes counted this month
  warned: string[];           // "global" and names already warned at 80% this month
}
export const monthOf = (now: Date): string => now.toISOString().slice(0, 7);

/** The sum of transmit and receive bytes of every interface but loopback, from /proc/net/dev text. */
export function ifaceBytes(text: string): number | undefined {
  let sum = 0, seen = false;
  for (const line of text.split("\n").slice(2)) {
    const m = /^\s*([^:\s]+):\s*(.*)$/.exec(line);
    if (!m || m[1] === "lo") continue;
    const f = m[2]!.trim().split(/\s+/).map(Number);
    if (f.length < 16 || f.some((x) => !Number.isFinite(x))) continue;
    sum += f[0]! + f[8]!; seen = true; // receive bytes, transmit bytes
  }
  return seen ? sum : undefined;
}

/** `hashed /assets` (D: exempt from the per-response size limit): Vite's content-hashed build output only. */
export const hashedAsset = (path: string): boolean => /^\/assets\/[A-Za-z0-9._-]+-[A-Za-z0-9_-]{8,}\.(js|css|woff2?|svg|png|webp|ico)$/.test(path.split("?")[0] ?? "");

export class TrafficCap {
  private s: State;
  private readonly hits = new Map<string, number[]>();
  constructor(private readonly o: { file: string; cfg?: CapConfig; now?: () => Date; readIface?: () => string | undefined; warn?: (scope: "global" | string, pct: number) => void }) {
    this.s = this.load();
  }
  get cfg(): CapConfig { return this.o.cfg ?? DEFAULT_CAP; }
  private now() { return (this.o.now ?? (() => new Date()))(); }
  private load(): State {
    const fresh = (): State => ({ month: monthOf(this.now()), relay: 0, perName: {}, unauth: {}, iface: { last: -1, month: 0 }, warned: [] });
    try {
      const j = JSON.parse(readFileSync(this.o.file, "utf8")) as State;
      if (typeof j.month !== "string" || typeof j.relay !== "number" || typeof j.iface?.last !== "number") return fresh();
      return { ...fresh(), ...j };
    } catch { return fresh(); }
  }
  /** Writes the state (atomically: a temp file renamed over it). */
  save(): void {
    const tmp = `${this.o.file}.tmp`;
    writeFileSync(tmp, JSON.stringify(this.s), { mode: 0o600 });
    renameWithRetry(tmp, this.o.file);
  }
  /** A new month starts every count again. */
  private roll(): void {
    const m = monthOf(this.now());
    if (m !== this.s.month) this.s = { month: m, relay: 0, perName: {}, unauth: {}, iface: { last: this.s.iface.last, month: 0 }, warned: [] };
  }
  /** Reads the interface counter: a counter lower than the last one seen means a reboot, so it counts from zero again. */
  sampleIface(): void {
    this.roll();
    const raw = this.o.readIface ? this.o.readIface() : (() => { try { return readFileSync("/proc/net/dev", "utf8"); } catch { return undefined; } })();
    const now = raw === undefined ? undefined : ifaceBytes(raw);
    if (now === undefined) return;
    const last = this.s.iface.last;
    this.s.iface.month += last < 0 ? 0 : now >= last ? now - last : now;
    this.s.iface.last = now;
    this.check("global");
  }
  /** Whichever is higher: the relay's own count or the interface's. */
  used(): number { this.roll(); return Math.max(this.s.relay, this.s.iface.month); }
  usedBy(name: string): number { this.roll(); return this.s.perName[name] ?? 0; }
  /** Whether a new connection or request for `name` may start. */
  open(name: string): boolean {
    return this.used() < this.cfg.globalBytes && this.usedBy(name) < this.cfg.perNameBytes;
  }
  /** Whether traffic without a session may still go to `name` this month. */
  openUnauth(name: string): boolean { this.roll(); return (this.s.unauth[name] ?? 0) < this.cfg.unauthNameBytes; }
  /** 30 requests a minute per IP without a session. True: allowed (and counted). */
  /** One request without a session from `ip`: "api" (the default, and anything with a body) or "page" (a GET/HEAD outside /api). */
  allowUnauthRequest(ip: string, kind: "api" | "page" = "api"): boolean {
    const t = this.now().getTime();
    const key = kind === "page" ? `page ${ip}` : ip;
    const max = kind === "page" ? this.cfg.unauthPagePerMinute ?? DEFAULT_UNAUTH_PAGE_PER_MINUTE : this.cfg.unauthPerMinute;
    const list = (this.hits.get(key) ?? []).filter((x) => x > t - 60_000);
    if (list.length >= max) { this.hits.set(key, list); return false; }
    list.push(t); this.hits.set(key, list);
    if (this.hits.size > 10_000) for (const [k, v] of this.hits) if (v.every((x) => x <= t - 60_000)) this.hits.delete(k);
    return true;
  }
  /** Counts bytes for a name (both directions); `session: false` counts them against the name's budget without a session too. */
  add(name: string, bytes: number, session: boolean): void {
    if (bytes <= 0) return;
    this.roll();
    this.s.relay += bytes;
    this.s.perName[name] = (this.s.perName[name] ?? 0) + bytes;
    if (!session) this.s.unauth[name] = (this.s.unauth[name] ?? 0) + bytes;
    this.check("global"); this.check(name);
  }
  /** Bytes that belong to no name (D74: the cloud's own host): the global count only. */
  addGlobal(bytes: number): void {
    if (bytes <= 0) return;
    this.roll();
    this.s.relay += bytes;
    this.check("global");
  }
  private check(scope: string): void {
    const [used, cap] = scope === "global" ? [this.used(), this.cfg.globalBytes] : [this.usedBy(scope), this.cfg.perNameBytes];
    if (used >= cap * 0.8 && !this.s.warned.includes(scope)) { this.s.warned.push(scope); this.o.warn?.(scope, Math.floor((used / cap) * 100)); }
  }
  /** What GET /api/cloud's `traffic` shows for a name: this month, the name's share and the global count. */
  view(name: string): { month: string; usedBytes: number; shareBytes: number; globalUsedBytes: number; globalCapBytes: number } {
    return { month: this.s.month, usedBytes: this.usedBy(name), shareBytes: this.cfg.perNameBytes, globalUsedBytes: this.used(), globalCapBytes: this.cfg.globalBytes };
  }
}
