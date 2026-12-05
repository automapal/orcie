import { type ServerKey } from "./server-key.js";
import { type VaultEntryView } from "@orcie/contract";
export type VaultRefusalCode = "secret_too_short" | "duplicate_service" | "not_found" | "bad_request";
/** A refusal the routes map to the contract's {error}. The message is the code; it never holds a value. */
export declare class VaultRefused extends Error {
    readonly code: VaultRefusalCode;
    constructor(code: VaultRefusalCode);
}
/** The store cannot be opened or an entry cannot be read. Fixed messages only. */
export declare class VaultUnavailable extends Error {
    constructor(message: string);
}
export declare const VAULT_ID_MISSING = "vault id missing while entries exist; restore the data folder";
export declare const VAULT_FP_MISSING = "vault key fingerprint missing while entries exist; restore the data folder";
export declare const VAULT_KEY_CHANGED = "the server key is not the one the vault was sealed with; restore the server key";
export declare const VAULT_ENTRY_UNREADABLE = "a vault entry could not be decrypted";
export interface VaultEntryInput {
    service: string;
    account: string;
    secret: string;
    url?: string;
}
export interface VaultEntryPatch {
    account?: string;
    secret?: string;
    url?: string;
}
export interface VaultStore {
    list(): VaultEntryView[];
    get(id: string): VaultEntryView | undefined;
    create(e: VaultEntryInput): VaultEntryView;
    update(id: string, p: VaultEntryPatch): VaultEntryView;
    remove(id: string): void;
    /** Replaces the agents that may get this entry. A short secret cannot be granted. */
    setGrants(id: string, agentIds: readonly string[]): VaultEntryView;
    /** Lay-off: removes every grant of this agent; the entries stay. Returns how many grants went. */
    removeAgentGrants(agentId: string): number;
    /** Entries granted to this agent, without secrets. */
    grantedTo(agentId: string): VaultEntryView[];
    /** The one entry granted to this agent for this service (case-insensitive), or undefined. Never says whether it exists otherwise. */
    grantedEntry(agentId: string, service: string): VaultEntryView | undefined;
    /** Opens one secret. Throws VaultUnavailable(VAULT_ENTRY_UNREADABLE) if the value was changed, truncated or moved. */
    secretFor(id: string): string;
    /** Every grantable (8+ character) secret in the workspace, opened, with whether it is granted to this agent: the turn's
     *  redaction list (07.3). An entry that cannot be opened is left out: secretFor fails on it too, so it was never handed out. */
    redactionSecrets(agentId: string): {
        service: string;
        secret: string;
        granted: boolean;
    }[];
    close(): void;
}
export declare function sealSecret(key: Buffer, vaultId: string, entryId: string, secret: string): string;
export declare function openSecret(key: Buffer, vaultId: string, entryId: string, sealed: string): string;
/** The vault database and its WAL files, all mode 0600 (QA, 1a). */
/** The one lower-casing for service names: fills service_lc and every lookup (QA: the two must never disagree). */
export declare const serviceKey: (service: string) => string;
/**
 * The plus-tag fallback for vault_get (lead, 2026-12-05): "it+prod@x" also finds the entry "it@x". Only the requested name is
 * stripped, never a stored one. Exactly one "@", exactly one "+" before it, and a non-empty local part and tag; anything else
 * (a name that isn't an email, "a+b+c@x", "+tag@x", "it+@x", two "@") gets no fallback.
 */
export declare function plusTagBase(requested: string): string | undefined;
export declare const vaultDbPath: (dataDir: string) => string;
export declare function openSqliteVault(opts: {
    dataDir: string;
    workspaceId: string;
    serverKey: ServerKey;
    now?: () => Date;
}): VaultStore;
