import type { ActivityLog } from "../ports.js";
/** The activity feed (U11). Only what the live event already shows is stored: tool label, safe summary, times and outcome. */
export declare function openSqliteActivity(dataDir: string, workspaceId: string): ActivityLog & {
    close(): void;
};
