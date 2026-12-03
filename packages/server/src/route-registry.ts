import type { Access, HttpMethod, RoutePolicy } from "@orcie/contract";

export interface MountedRoute {
  readonly method: HttpMethod;
  readonly pattern: string;
}

const key = (m: string, p: string) => `${m} ${p}`;

/** Pattern shape with parameter names erased, so "/a/:id" and "/a/:name" collide. */
const shape = (pattern: string) =>
  pattern.split("/").map((s) => (s.startsWith(":") ? ":" : s)).join("/");

const isParam = (seg: string | undefined) => (seg ?? "").startsWith(":");

/** Some path matches both patterns. */
function overlaps(a: string, b: string): boolean {
  const sa = a.split("/");
  const sb = b.split("/");
  if (sa.length !== sb.length) return false;
  return sa.every((x, i) => isParam(x) || isParam(sb[i]) || x === sb[i]);
}

/** `a` is at least as specific as `b` in every position, so `a` can safely win. */
function dominates(a: string, b: string): boolean {
  const sa = a.split("/");
  const sb = b.split("/");
  return sa.every((x, i) => x === sb[i] || (!isParam(x) && isParam(sb[i])) || (isParam(x) && isParam(sb[i])));
}

/** More literal segments win; on a tie the leftmost literal wins. */
function compareSpecificity(a: string, b: string): number {
  const sa = a.split("/");
  const sb = b.split("/");
  for (let i = 0; i < sa.length; i++) {
    const la = !(sa[i] ?? ":").startsWith(":");
    const lb = !(sb[i] ?? ":").startsWith(":");
    if (la !== lb) return la ? -1 : 1;
  }
  return 0;
}

function matches(pattern: string, path: string): boolean {
  const a = pattern.split("/");
  const b = path.split("/");
  if (a.length !== b.length) return false;
  return a.every((seg, i) => seg.startsWith(":") ? (b[i] ?? "") !== "" : seg === b[i]);
}

/**
 * True when every segment is a plain segment. Dot segments, encoded dots, encoded or
 * literal backslashes, encoded slashes, NUL and malformed escapes are refused, so the
 * path used for the policy lookup is the exact path used for dispatch.
 */
export function isSafePath(path: string): boolean {
  if (!path.startsWith("/") || path.includes("\\") || path.includes("\0")) return false;
  for (const seg of path.split("/").slice(1)) {
    if (/%(?![0-9a-fA-F]{2})/.test(seg)) return false;
    if (/%(2f|5c|00)/i.test(seg)) return false;
    let decoded: string;
    try {
      decoded = decodeURIComponent(seg);
    } catch {
      return false;
    }
    if (decoded === "." || decoded === ".." || decoded.includes("\\") || decoded.includes("\0")) return false;
  }
  return true;
}

export interface RouteHit {
  readonly policy: RoutePolicy;
  readonly params: Readonly<Record<string, string>>;
}

export interface RouteRegistry {
  register(policy: RoutePolicy): void;
  /** The most specific matching policy and its path parameters, or undefined. Unsafe paths never match. */
  lookup(method: HttpMethod, path: string): RouteHit | undefined;
  /** Unregistered routes resolve to owner-only (default deny). */
  resolve(method: HttpMethod, path: string): { access: Access; registered: boolean };
  /** Throws if any mounted route has no policy entry. */
  assertCovers(mounted: readonly MountedRoute[]): void;
}

export function createRouteRegistry(): RouteRegistry {
  const policies = new Map<string, RoutePolicy>();
  const shapes = new Set<string>();
  return {
    register(policy) {
      const k = key(policy.method, policy.pattern);
      if (policies.has(k)) throw new Error(`duplicate route policy: ${k}`);
      const sk = key(policy.method, shape(policy.pattern));
      if (shapes.has(sk)) throw new Error(`ambiguous route policy: ${k}`);
      for (const other of policies.values()) {
        if (other.method !== policy.method || other.access === policy.access) continue;
        if (!overlaps(other.pattern, policy.pattern)) continue;
        if (dominates(other.pattern, policy.pattern) || dominates(policy.pattern, other.pattern)) continue;
        throw new Error(`crossing route policies: ${k} and ${key(other.method, other.pattern)}`);
      }
      shapes.add(sk);
      policies.set(k, policy);
    },
    lookup(method, path) {
      if (!isSafePath(path)) return undefined;
      let best: RoutePolicy | undefined;
      for (const p of policies.values()) {
        if (p.method !== method || !matches(p.pattern, path)) continue;
        if (!best || compareSpecificity(p.pattern, best.pattern) < 0) best = p;
      }
      if (!best) return undefined;
      const params: Record<string, string> = {};
      const pp = best.pattern.split("/");
      const ps = path.split("/");
      pp.forEach((seg, i) => {
        if (seg.startsWith(":")) params[seg.slice(1)] = decodeURIComponent(ps[i] ?? "");
      });
      return { policy: best, params };
    },
    resolve(method, path) {
      if (!isSafePath(path)) return { access: "owner", registered: false };
      let best: RoutePolicy | undefined;
      for (const p of policies.values()) {
        if (p.method !== method || !matches(p.pattern, path)) continue;
        if (!best || compareSpecificity(p.pattern, best.pattern) < 0) best = p;
      }
      return best
        ? { access: best.access, registered: true }
        : { access: "owner", registered: false };
    },
    assertCovers(mounted) {
      const missing = mounted.filter((r) => !policies.has(key(r.method, r.pattern)));
      if (missing.length > 0) {
        throw new Error(
          `routes without a policy entry: ${missing.map((r) => key(r.method, r.pattern)).join(", ")}`,
        );
      }
    },
  };
}

export interface LocalRequestInfo {
  readonly remoteAddress: string | undefined;
  readonly host: string | undefined;
  readonly headers: Readonly<Record<string, string | string[] | undefined>>;
  /** Node's flat [name, value, ...] list; needed because duplicates collapse in `headers`. */
  readonly rawHeaders: readonly string[];
  /** The request target as sent (origin-form is expected). */
  readonly requestTarget: string;
}

const LOOPBACK = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"]);
const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);
const PROXY_HEADERS = [
  "forwarded",
  "via",
  "x-real-ip",
  "cf-connecting-ip",
  "true-client-ip",
  "x-original-host",
];
const isProxyHeader = (name: string) =>
  PROXY_HEADERS.includes(name) || name.startsWith("x-forwarded-");

/** Loopback socket, local Host header, and no proxy or forwarded headers (spec 04 section 4). */
export function isLocalRequest(req: LocalRequestInfo): boolean {
  if (!req.remoteAddress || !LOOPBACK.has(req.remoteAddress)) return false;
  if (!req.host) return false;
  // Fail closed: a caller that cannot supply the raw request line and headers is not local.
  if (typeof req.requestTarget !== "string" || !req.requestTarget.startsWith("/")) return false;
  if (!Array.isArray(req.rawHeaders)) return false;
  let hosts = 0;
  for (let i = 0; i < req.rawHeaders.length; i += 2) {
    if ((req.rawHeaders[i] ?? "").toLowerCase() === "host") hosts++;
  }
  if (hosts > 1) return false;
  const hostname = req.host.replace(/:\d+$/, "");
  if (!LOCAL_HOSTS.has(hostname)) return false;
  return !Object.keys(req.headers).some((h) => isProxyHeader(h.toLowerCase()));
}
