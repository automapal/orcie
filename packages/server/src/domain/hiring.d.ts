import type { AuditLog, Clock, Store } from "../ports.js";
import type { HiringTools } from "./agent-tools.js";
import type { HostResources } from "./resources.js";
/** Spec 02.3: a cap on total agents and on hires per hour. Both are configurable defaults (00.4.9). */
export declare const HIRE_CAPS: {
    readonly maxAgents: 40;
    readonly perHour: 10;
    readonly perTurn: 3;
};
export type HireCaps = {
    maxAgents: number;
    perHour: number;
    perTurn?: number;
};
/** Why a hire must be refused now, or undefined. Shared by HR's tool and the web route. */
export declare function checkHireCaps(store: Pick<Store, "agents" | "agentsCreatedBetween">, now: Date, caps?: HireCaps): string | undefined;
/** Which cap a hire hits now: "total" (the workspace is full) or "rate" (too many this hour). */
export declare function hireCapHit(store: Pick<Store, "agents" | "agentsCreatedBetween">, now: Date, caps?: HireCaps): {
    cap: "total" | "rate";
    reason: string;
} | undefined;
export declare function createHiring(d: {
    store: Store;
    providerIds: () => readonly string[];
    /** P0: only a signed-in provider can be hired for. */
    signedIn: (providerId: string) => Promise<boolean>;
    host: HostResources;
    audit: AuditLog;
    clock: Clock;
    /** Starts a hired agent's container (fire and forget). */
    started?: (agentId: string) => void;
    caps?: HireCaps;
}): HiringTools;
