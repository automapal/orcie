import type { Access, HttpMethod, RoutePolicy } from "@orcie/contract";
export interface MountedRoute {
    readonly method: HttpMethod;
    readonly pattern: string;
}
/**
 * True when every segment is a plain segment. Dot segments, encoded dots, encoded or
 * literal backslashes, encoded slashes, NUL and malformed escapes are refused, so the
 * path used for the policy lookup is the exact path used for dispatch.
 */
export declare function isSafePath(path: string): boolean;
export interface RouteHit {
    readonly policy: RoutePolicy;
    readonly params: Readonly<Record<string, string>>;
}
export interface RouteRegistry {
    register(policy: RoutePolicy): void;
    /** The most specific matching policy and its path parameters, or undefined. Unsafe paths never match. */
    lookup(method: HttpMethod, path: string): RouteHit | undefined;
    /** Unregistered routes resolve to owner-only (default deny). */
    resolve(method: HttpMethod, path: string): {
        access: Access;
        registered: boolean;
    };
    /** Throws if any mounted route has no policy entry. */
    assertCovers(mounted: readonly MountedRoute[]): void;
}
export declare function createRouteRegistry(): RouteRegistry;
export interface LocalRequestInfo {
    readonly remoteAddress: string | undefined;
    readonly host: string | undefined;
    readonly headers: Readonly<Record<string, string | string[] | undefined>>;
    /** Node's flat [name, value, ...] list; needed because duplicates collapse in `headers`. */
    readonly rawHeaders: readonly string[];
    /** The request target as sent (origin-form is expected). */
    readonly requestTarget: string;
}
/** Loopback socket, local Host header, and no proxy or forwarded headers (spec 04 section 4). */
export declare function isLocalRequest(req: LocalRequestInfo): boolean;
