import type { AuditLog } from "../ports.js";
export declare function openSqliteAudit(dataDir: string, workspaceId: string): AuditLog & {
    close(): void;
};
