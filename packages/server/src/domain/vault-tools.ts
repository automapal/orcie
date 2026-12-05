// The agent's vault tools (spec 07.2, D37; contract VaultToolList and VaultToolGet in proto/orcie/v1/vault.proto).
// vault_list: the services granted to the calling agent, never a secret. vault_get {service}: that entry with its secret.
// Both are gated (refused in a tainted turn, D30), and refused with "the vault is not switched on yet" while VAULT_ENABLED
// is false. A refusal never says whether a service exists. Every get, allowed or refused, is audited as vault.get, never with
// the value.
import type { AuditLog, Clock, ToolContext } from "../ports.js";
import type { VaultStore } from "../adapters/sqlite-vault.js";
import type { Held } from "./vault-egress.js";
import { httpsHost } from "./vault-egress.js";

export const VAULT_OFF = "the vault is not switched on yet";
export const VAULT_NO_ENTRY = "no login for that service is granted to you";

/** a+tag@x.y is the same mailbox as a@x.y (local-capabilities.md, V). */
export const baseEmail = (v: string) => v.trim().toLowerCase().replace(/^([^@+\s]+)\+[^@\s]*@/, "$1@");

export interface VaultTools {
  call(ctx: ToolContext, name: "vault_list" | "vault_get", args: unknown): string;
}

export function createVaultTools(d: {
  enabled: boolean; vault: () => VaultStore | undefined; audit: AuditLog; clock: Clock;
  /**
   * Whether the agent's provider asks the server before every call it runs itself (Claude's PreToolUse hook, the fake provider).
   * A provider that does not (Codex decides its exec in the container) could not be held to the egress rules: no vault for it.
   */
  serverDecides: (agentId: string) => boolean;
  /** Called after a successful get, before the secret is returned: the egress rules start here. */
  onGet: (ctx: ToolContext, held: Held) => void;
}): VaultTools {
  const closed = (args: unknown, keys: readonly string[]) => {
    if (typeof args !== "object" || args === null || Array.isArray(args) || Object.keys(args).some((k) => !keys.includes(k))) throw new Error("bad arguments");
    return args as Record<string, unknown>;
  };
  return {
    call(ctx, name, args) {
      const now = d.clock.now();
      if (!d.enabled) { d.audit.record({ kind: "vault.off", agentId: ctx.agentId, conversationId: ctx.conversationId, detail: name }, now); throw new Error(VAULT_OFF); }
      if (!d.serverDecides(ctx.agentId)) throw new Error("the vault is not available to agents on this AI provider yet");
      const v = d.vault();
      if (!v) throw new Error("the vault is not available right now");
      if (name === "vault_list") {
        closed(args, []);
        return JSON.stringify({ entries: v.grantedTo(ctx.agentId).filter((e) => !e.short).map((e) => ({ service: e.service, account: e.account, ...(e.url ? { url: e.url } : {}) })) });
      }
      const a = closed(args, ["service"]);
      const want = typeof a["service"] === "string" ? a["service"].trim() : "";
      const refuse = (): never => {
        d.audit.record({ kind: "vault.get", agentId: ctx.agentId, conversationId: ctx.conversationId, detail: `refused: ${want.slice(0, 64)}` }, now);
        throw new Error(VAULT_NO_ENTRY);
      };
      if (!want || want.length > 254) return refuse();
      // Forgiving where it is safe: the service name in any case, else an email (+tag ignored) matching a granted entry's
      // service or account. Only entries granted to this agent are ever looked at.
      const mine = v.grantedTo(ctx.agentId);
      const e = mine.find((x) => x.service.toLowerCase() === want.toLowerCase())
        ?? (want.includes("@") ? mine.find((x) => baseEmail(x.service) === baseEmail(want) || baseEmail(x.account) === baseEmail(want)) : undefined);
      if (!e || e.short) return refuse();
      const secret = v.secretFor(e.id);
      d.onGet(ctx, { service: e.service, secret, host: e.url ? httpsHost(e.url) : undefined });
      d.audit.record({ kind: "vault.get", agentId: ctx.agentId, conversationId: ctx.conversationId, detail: `allowed: ${e.service}` }, now);
      return JSON.stringify({ service: e.service, account: e.account, secret, ...(e.url ? { url: e.url } : {}) });
    },
  };
}
