import type { AuditLog, Clock, ControlStore, DeliveryStore, Store } from "../../ports.js";
import type { Router } from "../../domain/conversation-router.js";
import type { ExternalStore } from "../sqlite-external.js";
/** Loopback or a private-network address only (07.5): never 0.0.0.0, ::, or a public address. */
export declare function allowedExternalHost(h: string): boolean;
export interface ExternalApiDeps {
    host: string;
    port: number;
    uiPort: number;
    store: Store;
    delivery: DeliveryStore;
    router: Router;
    control: ControlStore;
    external: ExternalStore;
    audit: AuditLog;
    clock: Clock;
}
export interface ExternalApi {
    readonly host: string;
    readonly port: number;
    stop(): Promise<void>;
}
export declare function startExternalApi(d: ExternalApiDeps): Promise<ExternalApi>;
