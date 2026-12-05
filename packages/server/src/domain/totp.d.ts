export declare const TOTP_STEP_MS = 30000;
export declare function base32Encode(buf: Buffer): string;
export declare function base32Decode(s: string): Buffer;
/** A new secret: 20 random bytes, 32 base32 characters. */
export declare const newTotpSecret: () => string;
export declare const stepAt: (ms: number) => number;
export declare function codeAt(secret: Buffer, step: number): string;
/**
 * The step that `code` matches among the previous, current and next step, and that is later than `lastUsedStep`; undefined if
 * none. Every candidate is compared, in constant time, so the timing does not show which step matched.
 */
export declare function matchStep(secret: Buffer, code: string, nowMs: number, lastUsedStep: number): number | undefined;
export declare function otpauthUri(secret: string, account: string): string;
