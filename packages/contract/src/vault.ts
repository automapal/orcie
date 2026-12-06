// The owner's password vault (spec 07.2, D37). Generated from proto/orcie/v1/vault.proto; the comments there are the contract.
import type { ToolDecisionJson, VaultEntryCreateJson, VaultEntryUpdateJson, VaultEntryViewJson, VaultGrantsJson, VaultToolEntryJson, VaultToolGetJson } from "../gen/orcie/v1/vault_pb.js";
import type { VaultRefusalError } from "../gen/rules.js";
import type { Wire } from "./wire.js";

export type VaultEntryView = Omit<Wire<VaultEntryViewJson>, "url" | "host" | "access" | "kind" | "grantPrefixes" | "excludePrefixes"> & {
  readonly url?: string;
  /** D66: "code_host" is a code-host token for git (never given to the model); "login" a password for vault_get. */
  readonly kind: VaultEntryKind;
  /** code_host only: the host, lower case. */
  readonly host?: string;
  /** code_host only: the owner's label; the token's real reach is the code host's. */
  readonly access?: CodeHostAccess;
  readonly grantPrefixes: readonly string[];
  readonly excludePrefixes: readonly string[];
};
export type VaultEntryKind = "login" | "code_host";
export type CodeHostAccess = "read" | "write";
/** The user name git sends with a code-host token when the owner gives none (GitHub accepts any; this is its documented one). */
export const CODE_HOST_DEFAULT_ACCOUNT = "x-access-token";
/** A code host's name: lower-case DNS labels, at least one dot (the proto's pattern). */
export const CODE_HOST_PATTERN = /^[a-z0-9]([a-z0-9-]{0,62}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,62}[a-z0-9])?)+$/;
/**
 * D66: GitHub refuses account passwords for git over https; a code_host entry for github.com must hold a token: a fine-grained
 * one (github_pat_) as the Passwords page asks, or a classic one (ghp_). Other hosts are not checked.
 */
export const GITHUB_TOKEN_PATTERN = /^(github_pat_|ghp_)[A-Za-z0-9_]{20,}$/;
export const codeHostSecretOk = (host: string, secret: string): boolean => host !== "github.com" || GITHUB_TOKEN_PATTERN.test(secret);
/**
 * D73: an agent with sudo can read its code-host token out of the container, so it gets only a token that can be limited to the
 * repositories wanted: on github.com a fine-grained token (github_pat_). A classic ghp_ token covers every repository of the
 * account and is refused (token_scope); so is any other host, whose token kind can't be told from its text.
 */
export const GITHUB_SCOPED_TOKEN_PATTERN = /^github_pat_[A-Za-z0-9_]{20,}$/;
export const codeHostTokenScoped = (host: string, secret: string): boolean => host === "github.com" && GITHUB_SCOPED_TOKEN_PATTERN.test(secret);
export const isCodeHost = (v: unknown): v is string => typeof v === "string" && v.length <= 253 && CODE_HOST_PATTERN.test(v);
/** An agent name prefix in a code-host grant or exclusion: 1 to 64 characters, no control characters. */
export const isAgentPrefix = (v: unknown): v is string => typeof v === "string" && v.trim().length > 0 && v.length <= 64 && !/[\0-\x1f\x7f]/.test(v);
export interface VaultListBody { readonly entries: readonly VaultEntryView[] }
export type VaultEntryCreate = Omit<Wire<VaultEntryCreateJson>, "url" | "kind" | "host" | "access"> & { readonly url?: string; readonly kind?: VaultEntryKind; readonly host?: string; readonly access?: CodeHostAccess };
export type VaultEntryUpdate = Readonly<VaultEntryUpdateJson>;
export type VaultGrants = Omit<Wire<VaultGrantsJson>, "grantPrefixes" | "excludePrefixes"> & { readonly grantPrefixes?: readonly string[]; readonly excludePrefixes?: readonly string[] };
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
