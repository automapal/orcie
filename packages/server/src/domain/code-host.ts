// The code-host credential (spec 02.5 and 07.6, D66; scenario 29; contract proto/orcie/v1/vault.proto "Code-host credential").
// A vault entry of kind code_host holds a token for one host. Who gets it is decided here, at every use:
//   - never the HR agent, and never an agent whose turns don't run in an agent container (external and host-session agents):
//     only the providers in `containerProviders` count, so a new kind of agent gets nothing until it is added on purpose;
//   - never an agent whose name starts with one of the entry's exclusion prefixes (an exclusion beats every grant);
//   - otherwise an agent granted by id, or whose name starts with a grant prefix. An id grant beats a prefix grant; two entries
//     for one host at the same level is ambiguous and refused (fail closed), never picked from, unless the repository path git
//     sends (credential.useHttpPath) tells them apart (#1704): see pickCodeHostEntry.
// The token goes only to git's credential helper in that agent's own container, over the running turn's stream; never into a
// tool result, the turn's text or a file. Every ask is audited codehost.use with the entry id and host, never the token.
import { codeHostPathMatch, codeHostRepoPath, codeHostSudoTokenKind, isCodeHost, type GitlabSudoCheck, type VaultEntryView } from "@orcie/contract";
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

/** The longest of the entry's grant prefixes this agent's name starts with (trimmed); 0 for none. */
const grantSpecificity = (e: VaultEntryView, name: string) => {
  const n = name.toLowerCase();
  return Math.max(0, ...e.grantPrefixes.map((p) => p.trim().toLowerCase()).filter((p) => p !== "" && n.startsWith(p)).map((p) => p.length));
};

/** pickCodeHost's answer: the one entry, the entries tied for it (refused "ambiguous"), "no_match", or undefined (none granted). */
export type CodeHostPick = { readonly entry: VaultEntryView } | { readonly ambiguous: readonly VaultEntryView[] } | "no_match" | undefined;

/**
 * The one entry for this agent among one host's entries (contract vault.proto "Several tokens for one host", #1704). Only the
 * entries granted at the best level count: by id, else by prefix. With a repository path (normalised, codeHostRepoPath), an
 * entry counts when the path is its path or under it, whole segments; an entry with no path counts for any path; the longest
 * wins. Among prefix grants tied there, or all of them when no path was sent (gh), the most specific grant wins: the longest
 * grant prefix the agent's name starts with (#1264). Ambiguous, with the tied entries: a tie that is left. "no_match": none
 * counts for the path. `pathOf` is an entry's path: its GitLab project or group from the last check, else the owner's repo scope.
 */
export function pickCodeHost(entries: readonly VaultEntryView[], agent: Pick<AgentRow, "id" | "name">, path?: string,
  pathOf: (e: VaultEntryView) => string | undefined = (e) => e.checkedPath ?? e.repoScope): CodeHostPick {
  const byId = entries.filter((e) => codeHostGrant(e, agent) === "id");
  const at = byId.length > 0 ? byId : entries.filter((e) => codeHostGrant(e, agent) === "prefix");
  if (at.length === 0) return undefined;
  let picked: VaultEntryView[] = at;
  if (path !== undefined) {
    let best = -1;
    picked = [];
    for (const e of at) {
      const n = codeHostPathMatch(pathOf(e), path);
      if (n > best) { best = n; picked = [e]; } else if (n === best && n >= 0) picked.push(e);
    }
    if (best < 0) return "no_match";
  }
  if (picked.length > 1 && byId.length === 0) {
    // #1264: several tokens equally near the path (or no path, gh), all granted by prefix: the most specific grant wins
    // ("dev-web-" over "dev-").
    const most = Math.max(...picked.map((e) => grantSpecificity(e, agent.name)));
    picked = picked.filter((e) => grantSpecificity(e, agent.name) === most);
  }
  return picked.length === 1 ? { entry: picked[0]! } : { ambiguous: picked };
}

/** pickCodeHost as one entry or its refusal code. */
export function pickCodeHostEntry(entries: readonly VaultEntryView[], agent: Pick<AgentRow, "id" | "name">, path?: string,
  pathOf?: (e: VaultEntryView) => string | undefined): VaultEntryView | "ambiguous" | "no_match" | undefined {
  const p = pickCodeHost(entries, agent, path, pathOf);
  return p === undefined || p === "no_match" ? p : "entry" in p ? p.entry : "ambiguous";
}

/** At most this many entries are named in an "ambiguous" refusal (by service name, the owner's label; never id or token). */
export const CODE_HOST_NAMED_MAX = 5;

export interface CodeHostCredential { readonly username: string; readonly password: string }

export interface CodeHost {
  /** The credential for git in this turn's container, or a refusal with its code for git's helper to show (#1017). Audited either way. */
  credential(ctx: ToolContext, host: unknown, path?: unknown): CodeHostCredential | Extract<CodeHostAnswer, { refused: string }>;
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
  /** #1704: an entry's repository path for choosing among several (default: checkedPath, else repoScope). */
  pathOf?: (entry: VaultEntryView) => string | undefined;
  /**
   * D66: true while any in-flight turn of the agent handles tainted input (D30). Required: the agent's turns share one container
   * and user, so a tainted turn's shell can read a clean turn's hook token from /proc and ask for the credential as that turn.
   */
  agentTainted: (agentId: string) => boolean;
  audit: AuditLog; clock: Clock;
}): CodeHost {
  const eligible = (a: AgentRow) => codeHostEligibility(a, { containerProviders: o.containerProviders });
  return {
    eligible,
    credential(ctx, rawHost, rawPath) {
      const host = typeof rawHost === "string" ? rawHost.toLowerCase() : "";
      const record = (detail: string) => o.audit.record({ kind: "codehost.use", agentId: ctx.agentId, conversationId: ctx.conversationId, detail }, o.clock.now());
      // The asked host is the agent's text: logged only once it is a plain host name.
      if (!isCodeHost(host)) { record("refused bad_host"); return { refused: "bad_host" }; }
      // #1704: the repository path, when git sent one (credential.useHttpPath). Logged only once it is a plain repository path.
      const path = rawPath === undefined || rawPath === "" ? undefined : codeHostRepoPath(rawPath);
      if (rawPath !== undefined && rawPath !== "" && path === undefined) { record(`${host} refused bad_path`); return { refused: "bad_path" }; }
      const where = path === undefined ? host : `${host}/${path}`;
      const refuse = (why: string) => { record(`${where} refused ${why}`); return { refused: why }; };
      if (!o.enabled) return refuse("vault_off");
      if (guarded(ctx)) return refuse("tainted"); // D102: not in relaxed mode (already audited as codehost.use refused)
      // Agent-wide, like the tool gate's GATED rule: another turn of this agent is tainted, so this turn's hook token may be in
      // that turn's hands. Lifted in relaxed mode, as the turn's own taint is (D102, browser-state.ts reads it the same way).
      if (ctx.relaxed !== true && o.agentTainted(ctx.agentId)) return refuse("agent_tainted");
      const agent = o.agent(ctx.agentId);
      if (!agent) return refuse("no_agent");
      const el = eligible(agent);
      if (!el.ok) return refuse(el.reason);
      const v = o.vault();
      if (!v) return refuse("vault_closed");
      const p = pickCodeHost(v.codeHostEntries(host), agent, path, o.pathOf);
      if (p === "no_match") return refuse(p);
      if (!p) return refuse("not_granted");
      // #1264: say which entries tie, so the turn can tell the owner which to give a repository path or remove.
      if ("ambiguous" in p) {
        const entries = p.ambiguous.map((e) => e.service).sort().slice(0, CODE_HOST_NAMED_MAX);
        return { ...refuse("ambiguous"), entries };
      }
      const e = p.entry;
      let password: string;
      try { password = v.secretFor(e.id); } catch { return refuse("unreadable"); }
      const sudo = o.sudo?.(agent) === true;
      // D73: root in the container can read the token, so an agent with sudo gets only one limited to chosen repositories,
      // unless the owner allowed this entry anyway (#1704, allowUnscoped; audited vault.grant_unscoped when set) for this agent:
      // allow anyway covers only the agents that had sudo when a full owner set it, not one that gets sudo or the grant later.
      const unscoped = sudo && e.allowUnscoped === true && (v.unscopedAgents?.(e.id) ?? []).includes(agent.id);
      if (sudo && !unscoped) {
        const kind = codeHostSudoTokenKind(host, password);
        if (kind === undefined) return refuse("token_scope:not_allowed");
        if (kind === "gitlab") {
          const check = o.gitlabCheck?.(e, password) ?? "pending";
          if (check !== "ok") return refuse(`token_scope:${check}`);
        }
      }
      record(`${e.id} ${where} given ${e.access ?? "read"}${unscoped ? " (sudo, unscoped)" : sudo ? " (sudo)" : ""}`); // never the token
      return { username: e.account, password };
    },
  };
}
