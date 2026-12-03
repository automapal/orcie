import type { Access, HttpMethod, RoutePolicy } from "@orcie/contract";

export interface MountedRoute {
  readonly method: HttpMethod;
  readonly pattern: string;
}

const key = (m: string, p: string) => `${m} ${p}`;

function matches(pattern: string, path: string): boolean {
  const a = pattern.split("/");
  const b = path.split("/");
  if (a.length !== b.length) return false;
  return a.every((seg, i) => seg.startsWith(":") ? (b[i] ?? "") !== "" : seg === b[i]);
}

export interface RouteRegistry {
  register(policy: RoutePolicy): void;
  /** Unregistered routes resolve to owner-only (default deny). */
  resolve(method: HttpMethod, path: string): { access: Access; registered: boolean };
  /** Throws if any mounted route has no policy entry. */
  assertCovers(mounted: readonly MountedRoute[]): void;
}

export function createRouteRegistry(): RouteRegistry {
  const policies = new Map<string, RoutePolicy>();
  return {
    register(policy) {
      const k = key(policy.method, policy.pattern);
      if (policies.has(k)) throw new Error(`duplicate route policy: ${k}`);
      policies.set(k, policy);
    },
    resolve(method, path) {
      for (const p of policies.values()) {
        if (p.method === method && matches(p.pattern, path)) {
          return { access: p.access, registered: true };
        }
      }
      return { access: "owner", registered: false };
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
}

const LOOPBACK = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"]);
const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);
const PROXY_HEADERS = [
  "forwarded",
  "via",
  "x-real-ip",
  "x-forwarded-for",
  "x-forwarded-host",
  "x-forwarded-proto",
  "x-forwarded-port",
];

/** Loopback socket, local Host header, and no proxy or forwarded headers (spec 04 section 4). */
export function isLocalRequest(req: LocalRequestInfo): boolean {
  if (!req.remoteAddress || !LOOPBACK.has(req.remoteAddress)) return false;
  if (!req.host) return false;
  const hostname = req.host.replace(/:\d+$/, "");
  if (!LOCAL_HOSTS.has(hostname)) return false;
  return !PROXY_HEADERS.some((h) => req.headers[h] !== undefined);
}
