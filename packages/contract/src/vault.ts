// The owner's password vault (spec 07.2, D37). Generated from proto/orcie/v1/vault.proto; the comments there are the contract.
import type { ToolDecisionJson, VaultEntryCreateJson, VaultEntryUpdateJson, VaultEntryViewJson, VaultGrantsJson, VaultToolEntryJson, VaultToolGetJson } from "../gen/orcie/v1/vault_pb.js";
import type { VaultRefusalError } from "../gen/rules.js";
import type { Wire } from "./wire.js";

export type VaultEntryView = Omit<Wire<VaultEntryViewJson>, "url" | "host" | "access" | "allowApi" | "sudoCheck" | "kind" | "grantPrefixes" | "excludePrefixes" | "lastUsedAt" | "lastUsedBy" | "repoScope" | "checkedPath" | "allowUnscoped" | "unscopedAgents"> & {
  readonly url?: string;
  /** D122: when an agent last got (vault_get) or had filled (vault_fill) this entry's secret; left out when never used. */
  readonly lastUsedAt?: string;
  /** D122: that agent's id, always with lastUsedAt (it may have been laid off since). */
  readonly lastUsedBy?: string;
  /** D66: "code_host" is a code-host token for git (never given to the model); "login" a password for vault_get. */
  readonly kind: VaultEntryKind;
  /** code_host only: the host, lower case. */
  readonly host?: string;
  /** code_host only: the owner's label; the token's real reach is the code host's. */
  readonly access?: CodeHostAccess;
  /** code_host only (#1017): the owner allows a GitLab token with the `api` scope to go to an agent with sudo. Left out: false. */
  readonly allowApi?: boolean;
  /** code_host with a GitLab token only (#1017): the server's last check of it with that GitLab (see GitlabSudoCheck). */
  readonly sudoCheck?: GitlabSudoCheck;
  /** code_host only (#1704): the repository path the owner says the token reaches (a GitHub owner, or a path prefix). */
  readonly repoScope?: string;
  /** code_host with a GitLab project or group token only (#1704): its project's or group's path, as the server's last check saw it. */
  readonly checkedPath?: string;
  /** code_host only (#1704): the owner's "allow anyway": the token may go to an agent with sudo whatever its kind. Left out: false. */
  readonly allowUnscoped?: boolean;
  /** code_host only (#1704): the agents with sudo that allowUnscoped covers (granted with sudo when a full owner set it). Empty: none. */
  readonly unscopedAgents: readonly string[];
  readonly grantPrefixes: readonly string[];
  readonly excludePrefixes: readonly string[];
};
export type VaultEntryKind = "login" | "code_host";
export type CodeHostAccess = "read" | "write";
/** The user name git sends with a code-host token when the owner gives none (GitHub accepts any; this is its documented one). */
export const CODE_HOST_DEFAULT_ACCOUNT = "x-access-token";
/** The user name for a GitLab token (#1017): GitLab documents "oauth2" for a project, group or personal access token over https. */
export const CODE_HOST_GITLAB_ACCOUNT = "oauth2";
/**
 * A code host (the proto's pattern, #1017): lower-case DNS labels with at least one dot, or an IPv4 address; then an optional
 * ":port" (1-65535, no leading zero). git's credential helper asks with the same host[:port], so an entry matches one port only.
 * An all-numeric name that is not a real IPv4 address ("1.2.3", "999.1.1.1") is neither.
 */
export const CODE_HOST_PATTERN = /^((?![0-9.]+(:|$))[a-z0-9]([a-z0-9-]{0,62}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,62}[a-z0-9])?)+|((25[0-5]|2[0-4][0-9]|1[0-9]{2}|[1-9]?[0-9])\.){3}(25[0-5]|2[0-4][0-9]|1[0-9]{2}|[1-9]?[0-9]))(:([1-9][0-9]{0,3}|[1-5][0-9]{4}|6[0-4][0-9]{3}|65[0-4][0-9]{2}|655[0-2][0-9]|6553[0-5]))?$/;
/**
 * D66: GitHub refuses account passwords for git over https; a code_host entry for github.com must hold a token: a fine-grained
 * one (github_pat_) as the Passwords page asks, or a classic one (ghp_). Other hosts are not checked.
 */
export const GITHUB_TOKEN_PATTERN = /^(github_pat_|ghp_)[A-Za-z0-9_]{20,}$/;
/**
 * D73: a token that may go to an agent with sudo (which can read it as root) must be limited to chosen repositories: a GitHub
 * fine-grained token (github_pat_). A classic (ghp_) or OAuth (gho_) token reaches every repository of the account, so it is
 * refused (`token_scope`), failing closed. The D73 amendment (#1017) adds GitLab: see codeHostSudoTokenKind.
 */
export const GITHUB_FINE_GRAINED_PATTERN = /^github_pat_[A-Za-z0-9_]{20,}$/;
/** A GitLab access token (personal, project or group: all start glpat-). Which of them it is only GitLab can say. */
export const GITLAB_TOKEN_PATTERN = /^glpat-[A-Za-z0-9_.-]{20,}$/;
/**
 * D73 amendment (#1017): the scopes a GitLab token for an agent with sudo may have; `api` only when the owner ticks it.
 * read_api (GET requests only) is what lets the server read the token's own user (/user, /users/:id) to see it is a bot.
 */
export const GITLAB_SUDO_SCOPES = ["read_repository", "write_repository", "read_api"] as const;
export const GITLAB_API_SCOPE = "api";
/**
 * The server's check of a GitLab token (#1017, the proto's VaultEntryView.sudo_check). "ok": may go to an agent with sudo.
 * "pending": not checked yet, or out of date (refused until it passes). Anything else: why it is refused. The last five (owner
 * #1674) say why a self-hosted GitLab gave no usable answer: an untrusted certificate, plain http only, a proxy that refused, a
 * redirect, or an answer that isn't GitLab's API.
 */
export const GITLAB_SUDO_CHECKS = ["ok", "pending", "personal", "scopes", "inactive", "rejected", "unreachable", "unverified", "certificate", "no_https", "proxy", "redirect", "not_gitlab"] as const;
export type GitlabSudoCheck = (typeof GITLAB_SUDO_CHECKS)[number];
/** Only the static part: a GitHub fine-grained token for github.com. A GitLab token also needs the server's check (codeHostSudoTokenKind). */
export const codeHostSudoScopeOk = (host: string, secret: string): boolean => host === "github.com" && GITHUB_FINE_GRAINED_PATTERN.test(secret);
/**
 * D73 as amended (#1017): which kind of token an agent with sudo might be given. "github": a fine-grained token for github.com,
 * fine as it is. "gitlab": a glpat- token for any other host, given only after the server has asked that host's GitLab
 * (/api/v4/personal_access_tokens/self) that it is a project or group token (a bot user's) with narrow scopes. undefined: never.
 */
export const codeHostSudoTokenKind = (host: string, secret: string): "github" | "gitlab" | undefined =>
  codeHostSudoScopeOk(host, secret) ? "github" : host !== "github.com" && GITLAB_TOKEN_PATTERN.test(secret) ? "gitlab" : undefined;
/** The user name git sends when the owner gives none: "oauth2" for a GitLab token (#1017), else GitHub's "x-access-token". */
export const codeHostDefaultAccount = (secret: string): string => GITLAB_TOKEN_PATTERN.test(secret) ? CODE_HOST_GITLAB_ACCOUNT : CODE_HOST_DEFAULT_ACCOUNT;
export const codeHostSecretOk = (host: string, secret: string): boolean => host !== "github.com" || GITHUB_TOKEN_PATTERN.test(secret);
export const isCodeHost = (v: unknown): v is string => typeof v === "string" && v.length <= 253 && CODE_HOST_PATTERN.test(v);
/** An agent name prefix in a code-host grant or exclusion: 1 to 64 characters, no control characters. */
export const isAgentPrefix = (v: unknown): v is string => typeof v === "string" && v.trim().length > 0 && v.length <= 64 && !/[\0-\x1f\x7f]/.test(v);
/**
 * #1704: a repository path as git's credential helper sends it with credential.useHttpPath ("group/sub/repo.git"), or as an
 * entry's repo scope: 1 to 20 segments of letters, digits, ".", "_" and "-", never "." or "..". Normalised for matching: lower
 * case (GitHub and GitLab paths are case-insensitive), a trailing "/" and ".git" dropped. undefined when it isn't one.
 */
export function codeHostRepoPath(raw: unknown): string | undefined {
  if (typeof raw !== "string" || raw.length === 0 || raw.length > 1024) return undefined;
  const p = raw.replace(/\/+$/, "").replace(/\.git$/i, "").toLowerCase();
  if (!CODE_HOST_REPO_SCOPE_PATTERN.test(p)) return undefined;
  return p.split("/").some((s) => s === "." || s === "..") ? undefined : p;
}
/** The proto's VaultEntryView.repo_scope pattern. */
export const CODE_HOST_REPO_SCOPE_PATTERN = /^[A-Za-z0-9._-]{1,100}(\/[A-Za-z0-9._-]{1,100}){0,19}$/;
/** #1704: how much of `path` an entry's path covers: its segment count when `path` is it or under it, else -1. No entry path: 0. */
export function codeHostPathMatch(entryPath: string | undefined, path: string): number {
  if (entryPath === undefined) return 0;
  const e = entryPath.toLowerCase();
  return path === e || path.startsWith(e + "/") ? e.split("/").length : -1;
}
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
