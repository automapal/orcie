import type { AuditLog, BrowserOff, Clock, Store } from "../ports.js";
export declare function createBrowserOffNotice(d: {
    store: Pick<Store, "agent" | "append">;
    audit: AuditLog;
    clock: Clock;
}): (agentId: string, off: BrowserOff | undefined) => void;
