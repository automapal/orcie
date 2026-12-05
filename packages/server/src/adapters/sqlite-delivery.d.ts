import type { DeliveryStore } from "../ports.js";
export declare function openSqliteDelivery(dataDir: string, workspaceId: string): DeliveryStore & {
    close(): void;
};
