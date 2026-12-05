import type { Clock, Store } from "../ports.js";
/** `seedEcho: false` (a real-provider setup, D33): no echo test agent; one left from an earlier fake setup is removed. */
export declare function openSqliteStore(dataDir: string, clock: Clock, workspaceId: string, opts?: {
    seedEcho?: boolean;
}): Store;
