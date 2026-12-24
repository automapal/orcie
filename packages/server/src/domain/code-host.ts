// The code-host credential (spec 02.5 and 07.6, D66; scenario 29; contract proto/orcie/v1/vault.proto "Code-host credential").
// A vault entry of kind code_host holds a token for one host. Who gets it is decided here, at every use:
//   - never the HR agent, and never an agent whose turns don't run in an agent container (external and host-session agents):
//     only the providers in `containerProviders` count, so a new kind of agent gets nothing until it is added on purpose;
//   - never an agent whose name starts with one of the entry's exclusion prefixes (an exclusion beats every grant);
//   - otherwise an agent granted by id, or whose name starts with a grant prefix. An id grant beats a prefix grant; two entries
//     for one host at the same level is ambiguous and refused (fail closed), never picked from.
// The token goes only to git's credential helper in that agent's own container, over the running turn's stream; never into a
// tool result, the turn's text or a file. Every ask is audited codehost.use with the entry id and host, never the token.
import { codeHostSudoTokenKind, isCodeHost, type GitlabSudoCheck, type VaultEntryView } from "@orcie/contract";
import { guarded } from "./taint-guard.js";
import type { AgentRow, AuditLog, Clock, CodeHostAnswer, ToolContext } from "../ports.js";
import type { VaultStore } from "../adapters/sqlite-vault.js";

export type CodeHostRefusal = "hr" | "not_container";

/**
 * Whether this agent may ever be given a code-host credential; the reason when not. Sudo is not a refusal (owner, request #59):
 * an agent with sudo gets both, as legacy Orcie agents do. The owner accepted that root in the container can read the token
 * from the helper, so the Passwords page asks for a token limited to the repositories wanted, and each use is audited "(sudo)".
 * Passwords (vault_get) are also available to an agent with sudo (D152, audited "(sudo)"). D73 as amended (#1017): an agent with sudo
 * gets only a GitHub fine-grained token (github_pat_) for github.com, or a GitLab project or group token (glpat-) whose last check
 * with that GitLab passed (see gitlab-token-check.ts); anything else is refused `token_scope` at every use, with the reason
 * (`token_scope:personal`, `token_scope:pending`, ...; `token_scope:not_allowed` for any other token).
 */
export function codeHostEligibility(agent: AgentRow, o: { containerProviders: ReadonlySet<string> }): { ok: true } | { ok: false; reason: CodeHostRefusal } {
  if (agent.role === "hr") return { ok: false, reason: "hr" };
  if (!o.containerProviders.has(agent.providerId)) return { ok: false, reason: "not_container" };
  return { ok: true };
}

const startsWithAny = (name: string, prefixes: readonly string[]) => {
  const n = name.toLowerCase();
  return prefixes.some((p) => p.trim() !== "" && n.startsWith(p.trim().toLowerCase()));
};

/** Whether the entry's grants reach this agent: "id", "prefix", or undefined (not granted, or excluded). */
export function codeHostGrant(e: VaultEntryView, agent: Pick<AgentRow, "id" | "name">): "id" | "prefix" | undefined {
  if (e.kind !== "code_host" || e.short) return undefined;
  if (startsWithAny(agent.name, e.excludePrefixes)) return undefined;
  if (e.grantedTo.includes(agent.id)) return "id";
  if (startsWithAny(agent.name, e.grantPrefixes)) return "prefix";
  return undefined;
}

/** The one entry for this agent among one host's entries; "ambiguous" when two match at the same level. */
export function pickCodeHostEntry(entries: readonly VaultEntryView[], agent: Pick<AgentRow, "id" | "name">): VaultEntryView | "ambiguous" | undefined {
  const byId = entries.filter((e) => codeHostGrant(e, agent) === "id");
  if (byId.length > 0) return byId.length === 1 ? byId[0] : "ambiguous";
  const byPrefix = entries.filter((e) => codeHostGrant(e, agent) === "prefix");
  if (byPrefix.length > 0) return byPrefix.length === 1 ? byPrefix[0] : "ambiguous";
  return undefined;
}

export interface CodeHostCredential { readonly username: string; readonly password: string }

export interface CodeHost {
  /** The credential for git in this turn's container, or a refusal with its code for git's helper to show (#1017). Audited either way. */
  credential(ctx: ToolContext, host: unknown): CodeHostCredential | Extract<CodeHostAnswer, { refused: string }>;
  /** For the grant route: whether an agent may be named in a code-host grant. */
  eligible(agent: AgentRow): { ok: true } | { ok: false; reason: CodeHostRefusal };
}

export function createCodeHost(o: {
  /** VAULT_ENABLED: off, nothing is handed out. */
  enabled: boolean;
  vault: () => VaultStore | undefined;
  agent: (id: string) => AgentRow | undefined;
  /** Providers whose turns run in an agent container (D66). */
  containerProviders: ReadonlySet<string>;
  /** Agents with sudo in their container: given the credential (owner, #59), and the use is audited with "(sudo)". */
  sudo?: (agent: AgentRow) => boolean;
  /** #1017: the last check of a GitLab entry's token (gitlab-token-check.ts), for an agent with sudo; it may start a new one. */
  gitlabCheck?: (entry: VaultEntryView, secret: string) => GitlabSudoCheck;
  audit: AuditLog; clock: Clock;
}): CodeHost {
  const eligible = (a: AgentRow) => codeHostEligibility(a, { containerProviders: o.containerProviders });
  return {
    eligible,
    credential(ctx, rawHost) {
      const host = typeof rawHost === "string" ? rawHost.toLowerCase() : "";
      const record = (detail: string) => o.audit.record({ kind: "codehost.use", agentId: ctx.agentId, conversationId: ctx.conversationId, detail }, o.clock.now());
      // The asked host is the agent's text: logged only once it is a plain host name.
      if (!isCodeHost(host)) { record("refused bad_host"); return { refused: "bad_host" }; }
      const refuse = (why: string) => { record(`${host} refused ${why}`); return { refused: why }; };
      if (!o.enabled) return refuse("vault_off");
      if (guarded(ctx)) return refuse("tainted"); // D102: not in relaxed mode (already audited as codehost.use refused)
      const agent = o.agent(ctx.agentId);
      if (!agent) return refuse("no_agent");
      const el = eligible(agent);
      if (!el.ok) return refuse(el.reason);
      const v = o.vault();
      if (!v) return refuse("vault_closed");
      const e = pickCodeHostEntry(v.codeHostEntries(host), agent);
      if (e === "ambiguous") return refuse("ambiguous");
      if (!e) return refuse("not_granted");
      let password: string;
      try { password = v.secretFor(e.id); } catch { return refuse("unreadable"); }
      const sudo = o.sudo?.(agent) === true;
      // D73: root in the container can read the token, so an agent with sudo gets only one limited to chosen repositories.
      if (sudo) {
        const kind = codeHostSudoTokenKind(host, password);
        if (kind === undefined) return refuse("token_scope:not_allowed");
        if (kind === "gitlab") {
          const check = o.gitlabCheck?.(e, password) ?? "pending";
          if (check !== "ok") return refuse(`token_scope:${check}`);
        }
      }
      record(`${e.id} ${host} given ${e.access ?? "read"}${sudo ? " (sudo)" : ""}`); // never the token
      return { username: e.account, password };
    },
  };
}
