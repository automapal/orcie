// D107 (design docs/design/d107-tailscale.md): the pure parts of the Tailscale listener. What `tailscale serve status --json`
// says about funnel and our port, the client address tailscaled wrote, the status gate that fails closed, and the sign-in cap for
// the whole listener. Nothing here runs a process or opens a socket. Author: automapal-backend-dev.

/**
 * The port a serve handler's proxy target points at on this machine, or undefined. Tailscale writes the target as
 * `http://127.0.0.1:N`, `http://localhost:N`, `127.0.0.1:N`, `localhost:N` or a bare `N` (QA on 2fba7f1b: normalise first).
 */
export function proxyPort(target: unknown): number | undefined {
  if (typeof target !== "string") return undefined;
  let t = target.trim().toLowerCase();
  if (/^\d{1,5}$/.test(t)) return Number(t);
  t = t.replace(/^https?(\+insecure)?:\/\//, "");
  t = t.replace(/\/.*$/, "");
  const m = /^(127\.0\.0\.1|localhost|\[::1\]):(\d{1,5})$/.exec(t);
  return m ? Number(m[2]) : undefined;
}

type Rec = Record<string, unknown>;
const obj = (v: unknown): Rec | undefined => (v && typeof v === "object" && !Array.isArray(v) ? (v as Rec) : undefined);

/** Every "host:port" whose web handlers proxy to `port` on this machine, from the serve config's `Web` map. */
export function servedPointsAt(status: unknown, port: number): string[] {
  const web = obj(obj(status)?.["Web"]);
  if (!web) return [];
  const out: string[] = [];
  for (const [hostPort, v] of Object.entries(web)) {
    const handlers = obj(obj(v)?.["Handlers"]);
    if (!handlers) continue;
    if (Object.values(handlers).some((h) => proxyPort(obj(h)?.["Proxy"]) === port)) out.push(hostPort);
  }
  return out;
}

/**
 * Funnel reaches us when any `AllowFunnel` entry that is on names a host:port whose handlers proxy to our port: 443, 8443, 10000
 * or any other (QA on ffb1c190). A funnel on a port that proxies elsewhere doesn't count.
 */
export function funnelReaches(status: unknown, port: number): boolean {
  const allow = obj(obj(status)?.["AllowFunnel"]);
  if (!allow) return false;
  const ours = new Set(servedPointsAt(status, port));
  return Object.entries(allow).some(([hostPort, on]) => on === true && ours.has(hostPort));
}

/** `tailscale serve` points `name:443` at our port. */
export function pointsHere(status: unknown, name: string, port: number): boolean {
  return servedPointsAt(status, port).includes(`${name}:443`);
}

/** The client address tailscaled wrote: the last `X-Forwarded-For` entry, never an earlier one the visitor sent. */
export function clientFromForwarded(h: string | string[] | undefined): string | undefined {
  const all = (Array.isArray(h) ? h.join(",") : h ?? "").split(",").map((s) => s.trim()).filter((s) => s !== "");
  const last = all[all.length - 1];
  return last !== undefined && /^[0-9A-Fa-f:.]{2,45}$/.test(last) ? last : undefined;
}

/** Identity headers tailscaled adds. Dropped before the handler sees a request, so nothing can come to trust them. */
/** A tailnet MagicDNS name (`<machine>.<tailnet>.ts.net`), lower case: the only Host the listener answers. */
export const TAILSCALE_NAME_RE = /^(?=.{8,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.){2,}ts\.net$/;

export const TAILSCALE_IDENTITY_HEADERS = ["tailscale-user-login", "tailscale-user-name", "tailscale-user-profile-pic", "tailscale-headers-info"] as const;

export type TailscaleBlock = "tailscale_funnel_on" | "tailscale_status_unknown";

/**
 * The status gate. Funnel reaching our port blocks at once; failed reads block after `failsToBlock` in a row (a request
 * arriving proves tailscaled is up, so a failed read can't mean funnel is off). One good read clears both.
 */
export function createStatusGate(o: { port: number; name: string; failsToBlock?: number }) {
  const failsToBlock = o.failsToBlock ?? 2;
  let fails = 0, funnel = false, here: boolean | undefined;
  return {
    /** A read: the parsed status JSON, or undefined when the read failed (missing CLI, denied, timed out, bad JSON). */
    note(status: unknown | undefined): void {
      if (status === undefined || obj(status) === undefined) { fails++; return; }
      fails = 0;
      funnel = funnelReaches(status, o.port);
      here = pointsHere(status, o.name, o.port);
    },
    blocked(): TailscaleBlock | undefined {
      if (funnel) return "tailscale_funnel_on";
      if (fails >= failsToBlock) return "tailscale_status_unknown";
      return undefined;
    },
    view(): { funnel: boolean; statusUnknown: boolean; pointsHere: boolean | null } {
      return { funnel, statusUnknown: fails >= failsToBlock, pointsHere: here ?? null };
    },
  };
}

/**
 * The listener-wide sign-in cap (design § 3, lead's decision): `max` failures within `windowMs` lock sign-in on this listener for
 * `lockMs`, for everyone. A forged X-Forwarded-For can't get past it, since it counts every failure on the listener.
 */
export function createSigninCap(o: { max?: number; windowMs?: number; lockMs?: number } = {}) {
  const max = o.max ?? 30, windowMs = o.windowMs ?? 15 * 60_000, lockMs = o.lockMs ?? 15 * 60_000;
  let fails: number[] = [];
  let lockedUntil = 0;
  return {
    lockedUntil(now: number): number | undefined { return now < lockedUntil ? lockedUntil : undefined; },
    fail(now: number): void {
      fails = fails.filter((t) => now - t < windowMs);
      fails.push(now);
      if (fails.length >= max) { lockedUntil = now + lockMs; fails = []; }
    },
  };
}
