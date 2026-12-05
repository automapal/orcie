export declare const utcDay: (now: Date) => string;
export declare const nextReset: (now: Date) => string;
export declare const effectiveLimits: (l: {
    dailyTokens: number | null;
    dailyActions: number | null;
}) => {
    tokens: number;
    actions: number;
};
/** Which limit is reached, actions first (the reliable one). */
export declare function overLimit(used: {
    tokens: number;
    actions: number;
}, lim: {
    tokens: number;
    actions: number;
}): "tokens" | "actions" | undefined;
/** Estimate when the runtime reports no usage: 4 characters per token. */
export declare const estimateTokens: (chars: number) => number;
export type CheckedLimits = {
    ok: true;
    value: {
        dailyTokens?: number | null;
        dailyActions?: number | null;
    };
} | {
    ok: false;
    error: string;
};
/** PUT /api/agents/:id/limits: closed body, at least one field, whole numbers in bounds or null. */
export declare function checkLimitsBody(raw: unknown): CheckedLimits;
