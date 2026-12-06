// The hold's cache and service-worker overrides (nocache.mjs).
export interface HoldSession { send(method: string, params?: Record<string, unknown>): Promise<unknown>; close(): Promise<unknown> }
export declare const COVERED: ReadonlySet<string>;
export declare function createCacheHold(o: { open(targetId: string): Promise<HoldSession>; targets(): Promise<{ targetId: string; type: string }[]> }): {
  held(): boolean; add(targetId: string, type?: string): Promise<void>; sweep(): Promise<void>; on(): Promise<void>; off(): Promise<void>; gone(targetId: string): void; reset(): void; size(): number;
};
