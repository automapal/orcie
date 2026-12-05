import type { AuditLog, Clock } from "../ports.js";
import type { TwoFactorStore } from "../adapters/sqlite-twofa.js";
import { type ServerKey } from "../adapters/server-key.js";
export declare const LOCK_WINDOW_MS: number;
export declare const LIMITS: {
    readonly account: 5;
    readonly session: 5;
    readonly client: 10;
};
export type Scopes = {
    session: string;
    client: string;
};
export type Refusal = "bad_code" | "too_many_attempts" | "not_enrolled" | "already_enrolled" | "2fa_key_unavailable";
export interface TwoFactor {
    enrolled(): boolean;
    /** Configured, public mode, or enrolled: from then on every owner session must pass it. */
    required(): boolean;
    recoveryCodesLeft(): number;
    enroll(): {
        ok: true;
        secret: string;
        otpauthUri: string;
    } | {
        ok: false;
        refusal: Refusal;
    };
    confirm(code: unknown, scopes: Scopes): {
        ok: true;
        recoveryCodes: string[];
    } | {
        ok: false;
        refusal: Refusal;
    };
    verify(body: unknown, scopes: Scopes): {
        ok: true;
        method: "code" | "recovery";
    } | {
        ok: false;
        refusal: Refusal;
    };
    reset(): void;
}
export declare function createTwoFactor(d: {
    store: TwoFactorStore;
    key: ServerKey;
    clock: Clock;
    audit: AuditLog;
    alwaysRequired: boolean;
}): TwoFactor;
