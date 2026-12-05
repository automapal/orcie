import type { ControlStore } from "../ports.js";
export declare function openSqliteControl(dataDir: string, workspaceId: string): ControlStore & {
    close(): void;
};
