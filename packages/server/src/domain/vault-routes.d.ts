import type { VaultEntryInput, VaultEntryPatch } from "../adapters/sqlite-vault.js";
export type Parsed<T> = {
    ok: true;
    value: T;
} | {
    ok: false;
};
/**
 * A login address the egress rule can pin to (D37): https only, a host, and no user-info part, since
 * "https://login.example@evil.example/" would show one host and reach another. Port and path are allowed.
 */
export declare function vaultUrlOk(v: unknown): v is string;
/** POST /api/vault: {service, account, secret, url?}. */
export declare function parseVaultCreate(raw: unknown): Parsed<VaultEntryInput>;
/** PATCH /api/vault/:id: any of {account, secret, url}; url "" clears it. At least one field. */
export declare function parseVaultUpdate(raw: unknown): Parsed<VaultEntryPatch>;
/** PUT /api/vault/:id/grants: {agentIds}, the full list. */
export declare function parseVaultGrants(raw: unknown): Parsed<string[]>;
