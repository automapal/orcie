import type { ReminderStore } from "../ports.js";
export declare function openSqliteReminders(dataDir: string, workspaceId: string): ReminderStore & {
    close(): void;
};
