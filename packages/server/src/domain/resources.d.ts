import type { AgentResources, ResourceHostView } from "@orcie/contract";
export declare const DEFAULT_RESOURCES: AgentResources;
export declare const MIN_CPUS = 0.25;
export declare const MIN_MEMORY_MB = 256;
/** One agent may take at most this share of the host's memory, so a hire cannot starve the machine. */
export declare const MAX_MEMORY_SHARE = 0.75;
export interface HostResources {
    readonly cpus: number;
    readonly memoryMb: number;
}
export type Checked = {
    ok: true;
    value: AgentResources;
} | {
    ok: false;
    error: string;
};
/** GET /api/resources (R): the engine's totals, what one agent may be given after hire, and the presets that fit. */
export declare function hostView(engine: HostResources): ResourceHostView;
export type CheckedChange = {
    ok: true;
    value: {
        cpus?: number;
        memoryMb?: number;
        model?: string;
    };
} | {
    ok: false;
    error: string;
};
/** PUT /api/agents/:id/resources (R): closed body, at least one field, whole CPUs and whole GB, a model from the allowlist exactly. */
export declare function checkResourceChange(raw: unknown, engine: HostResources, models: readonly string[]): CheckedChange;
export declare function checkResources(raw: unknown, host: HostResources): Checked;
