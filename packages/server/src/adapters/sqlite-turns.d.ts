import type { TurnLog } from "../ports.js";
/** Turns in flight (G4): see TurnLog in ports.ts. Same database file as the rest of the workspace's state. */
export declare function openSqliteTurns(dataDir: string, workspaceId: string): TurnLog & {
    close(): void;
};
