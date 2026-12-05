export interface TwoFactorRow {
    secretEnc: string | null;
    pendingEnc: string | null;
    keyFp: string | null;
    enrolled: boolean;
    lastStep: number;
}
export interface TwoFactorStore {
    get(): TwoFactorRow;
    setPending(pendingEnc: string, keyFp: string): void;
    /** Makes the pending secret the enrolled one and stores the recovery-code hashes, in one transaction. */
    confirm(lastStep: number, recoveryHashes: readonly string[]): void;
    /** Moves the last used step forward only (never back), so a step is never accepted twice, also after a restart. */
    useStep(step: number): boolean;
    unusedRecovery(): string[];
    useRecovery(hash: string, at: number): boolean;
    failures(scope: "account" | "session" | "client", key: string, since: number): number;
    recordFailure(keys: ReadonlyArray<["account" | "session" | "client", string]>, at: number): void;
    purgeAttempts(before: number): void;
    /** Removes the enrollment, recovery codes and attempts (orcie 2fa-reset). */
    reset(): void;
    close(): void;
}
export declare function openSqliteTwoFactor(dataDir: string, workspaceId: string): TwoFactorStore;
