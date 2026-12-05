import type { RequestStore } from "../ports.js";
export declare function openSqliteRequests(dataDir: string, workspaceId: string): RequestStore & {
    close(): void;
};
