// D69: the sidecar's hold rule (hold.mjs).
export declare const SAFE_AFTER_GET: readonly string[];
export declare function httpsHost(v: unknown): string | undefined;
export declare function holdAllows(hosts: readonly string[] | null, name: unknown, args: unknown): { allow: boolean; reason?: string };
export declare function holdHosts(v: unknown): string[] | undefined;
