// The owner's password vault (spec 07.2, D37). Generated from proto/orcie/v1/vault.proto; the comments there are the contract.
import type { ToolDecisionJson, VaultEntryCreateJson, VaultEntryUpdateJson, VaultEntryViewJson, VaultGrantsJson, VaultToolEntryJson, VaultToolGetJson } from "../gen/orcie/v1/vault_pb.js";
import type { VaultRefusalError } from "../gen/rules.js";
import type { Wire } from "./wire.js";

export type VaultEntryView = Omit<Wire<VaultEntryViewJson>, "url"> & { readonly url?: string };
export interface VaultListBody { readonly entries: readonly VaultEntryView[] }
export type VaultEntryCreate = Omit<Wire<VaultEntryCreateJson>, "url"> & { readonly url?: string };
export type VaultEntryUpdate = Readonly<VaultEntryUpdateJson>;
export type VaultGrants = Wire<VaultGrantsJson>;
export type VaultRefusal = VaultRefusalError;
/** Secrets shorter than this are kept for the owner but never granted (D37). */
export const VAULT_MIN_GRANTABLE = 8;
/** The longest secret the vault stores (ported from the old vault's limit). Redaction holds back at most this minus one. */
export const VAULT_SECRET_MAX = 2000;
export type ToolDecision = Omit<Wire<ToolDecisionJson>, "reason"> & { readonly reason?: string };

/** Agent tool `vault_list {}`: the calling agent's granted entries, never a secret (see vault.proto). */
export type VaultToolEntry = Omit<Wire<VaultToolEntryJson>, "url"> & { readonly url?: string };
export interface VaultToolList { readonly entries: readonly VaultToolEntry[] }
/** Agent tool `vault_get {service}`: the granted entry with its secret; the turn's egress rules apply from then on (D37). */
export type VaultToolGet = Omit<Wire<VaultToolGetJson>, "url"> & { readonly url?: string };
/** The two agent tool names. */
export const VAULT_TOOLS = ["vault_list", "vault_get"] as const;
