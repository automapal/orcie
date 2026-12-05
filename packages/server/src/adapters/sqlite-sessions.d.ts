import type { SessionStore } from "../ports.js";
export declare function openSqliteSessions(dataDir: string, workspaceId: string): SessionStore & {
    close(): void;
};
