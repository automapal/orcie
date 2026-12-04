// The owner's password vault (spec 07.2, D37). Generated from proto/orcie/v1/vault.proto; the comments there are the contract.
import type { ToolDecisionJson, VaultEntryCreateJson, VaultEntryUpdateJson, VaultEntryViewJson, VaultGrantsJson } from "../gen/orcie/v1/vault_pb.js";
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
export type ToolDecision = Omit<Wire<ToolDecisionJson>, "reason"> & { readonly reason?: string };
