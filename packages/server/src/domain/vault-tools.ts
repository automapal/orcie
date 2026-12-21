// The agent's vault tools, vault_list and vault_get (spec 07.2, D37; contract proto/orcie/v1/vault.proto).
// While VAULT_ENABLED is false (D39), both are refused and audited vault.off, whatever the grants say.
import type { VaultToolEntry, VaultToolGet, VaultToolList } from "@orcie/contract";
import { guarded } from "./taint-guard.js";
import type { AuditLog, Clock, ToolContext } from "../ports.js";
import type { VaultStore } from "../adapters/sqlite-vault.js";
import { httpsHost, type Held } from "./vault-egress.js";

export const VAULT_TOOLS: ReadonlySet<string> = new Set(["vault_list", "vault_get"]);

/** The one refusal for a service that is not granted, does not exist, or is short: it never says which (vault.proto). */
export const VAULT_NOT_GRANTED = "no vault entry with that name is granted to you";
export const VAULT_OFF = "the vault is not available on this Orcie yet";
export const VAULT_TAINTED = "not available while handling untrusted input";

export interface VaultTools {
  call(ctx: ToolContext, name: "vault_list" | "vault_get", args: unknown): string;
  call(ctx: ToolContext, name: "vault_fill", args: unknown): Promise<string>;
  call(ctx: ToolContext, name: "vault_list" | "vault_get" | "vault_fill", args: unknown): string | Promise<string>;
}
/** vault_fill's refusal codes (D67), the only thing the agent learns besides "filled". */
export const FILL_CODES = ["origin_mismatch", "form_mismatch", "no_field", "owner_holds", "no_site", "no_browser", "page_scripted", "failed"] as const;

export function createVaultTools(o: {
  enabled: boolean; vault: () => VaultStore | undefined; audit: AuditLog; clock: Clock;
  /** D67's own switch (VAULT_FILL_ENABLED). Absent: on (tests). Off: vault_fill is refused with "disabled" before anything is read. */
  fillEnabled?: boolean;
  /**
   * Whether the agent's provider asks the server before every call it runs itself (Claude's PreToolUse hook, the fake provider).
   * A provider that does not (Codex decides its exec in the container) could not be held to the egress rules: no vault for it.
   * Absent: every provider counts as asking (tests).
   */
  serverDecides?: (agentId: string, tool: string) => boolean;
  /** D71/D152: whether the agent has sudo in its container; it still gets its passwords, and vault.get / vault.fill are audited "(sudo)". */
  sudo?: (agentId: string) => boolean;
  /** D152: whether the agent's sudo container had a tampered /etc/ld.so.preload at this turn's start; the vault is refused (`vault.refused tampered`). */
  tampered?: (agentId: string) => boolean;
  /**
   * Called after a successful get, before the secret is returned: the D37 egress rules start here, and (D69) the agent's browser
   * sidecar is held. A throw or a rejection refuses the get: the secret is not returned.
   */
  onGet?: (ctx: ToolContext, held: Held) => void | Promise<void>;
  /**
   * D67 rule 3: called before vault_fill sends the value to the sidecar, with the entry's host. The agent's browser and its proxy
   * are held there (D69), as after a get. A throw or a rejection refuses the fill (`hold_failed`): nothing is sent.
   */
  onFill?: (ctx: ToolContext, held: Held & { readonly fill: true }) => void | Promise<void>;
  /** D67: the agent's browser sidecar puts a login into its open page (`fill` control command); undefined: no browser. */
  fill?: (agentId: string, cmd: { cmd: "fill"; origin: string; account: string; secret: string }) => Promise<Record<string, unknown> | undefined>;
  /**
   * D100: whether the agent's provider can have a browser (only Claude). False: vault_fill is refused no_browser before the
   * secret is read, even if a sidecar from before a provider switch is still running. Absent: true.
   */
  hasBrowser?: (agentId: string) => boolean;
}): VaultTools {
  const record = (ctx: ToolContext, kind: string, detail: string) =>
    o.audit.record({ kind, agentId: ctx.agentId, conversationId: ctx.conversationId, detail: (kind === "vault.get" || kind === "vault.fill") && o.sudo?.(ctx.agentId) ? `${detail} (sudo)` : detail }, o.clock.now());
  const args0 = (v: unknown, keys: readonly string[]): Record<string, unknown> => {
    if (typeof v !== "object" || v === null || Array.isArray(v) || Object.keys(v).some((k) => !keys.includes(k))) throw new Error("bad arguments");
    return v as Record<string, unknown>;
  };
  /**
   * D67: the secret goes from here to the agent's browser sidecar and never into the turn, so this works in a tainted turn. Only
   * for Claude agents (serverDecides), like the other vault tools. The sidecar fills only a page whose origin is the entry's own, into a form that submits there too.
   */
  const fillCall = async (ctx: ToolContext, args: unknown): Promise<string> => {
    // Lead's ruling on QA's report: no vault tool for an agent off Claude, whatever its tool list says (its turn token is
    // readable inside its container, so the server is the guard). Before the vault is opened or the entry looked up.
    if (o.serverDecides && !o.serverDecides(ctx.agentId, "vault_fill")) { record(ctx, "vault.off", "vault_fill: provider"); throw new Error("the vault is not available to agents on this AI provider yet"); }
    const v = o.vault();
    if (!v) { record(ctx, "vault.off", "vault_fill: vault closed"); throw new Error(VAULT_OFF); }
    const a = args0(args, ["service"]);
    const e = typeof a["service"] === "string" ? v.grantedEntry(ctx.agentId, a["service"]) : undefined;
    if (!e || e.short) { record(ctx, "vault.fill", "refused not_granted"); throw new Error(VAULT_NOT_GRANTED); }
    let origin = "";
    try { const u = new URL(e.url ?? ""); if (u.protocol === "https:" || u.protocol === "http:") origin = u.origin; } catch { /* none */ }
    const done = (result: string) => record(ctx, "vault.fill", `${e.id} ${e.service} ${origin || "-"} ${result}`); // never the value
    if (!origin) { done("no_site"); throw new Error("no_site: this entry has no sign-in site saved; ask the owner to add it"); }
    if (!o.fill || o.hasBrowser?.(ctx.agentId) === false) { done("no_browser"); throw new Error("no_browser: you have no browser"); }
    // D67 rule 3: the browser is held to the entry's host before the value goes anywhere; no hold, no fill.
    try { await o.onFill?.(ctx, { service: e.service, secret: "", host: new URL(origin).hostname.toLowerCase(), fill: true }); }
    catch { done("hold_failed"); throw new Error("hold_failed: your browser could not be held to the login's site; try again"); }
    const r = await o.fill(ctx.agentId, { cmd: "fill", origin, account: e.account, secret: v.secretFor(e.id) }).catch(() => undefined);
    if (r && r["filled"] === true) {
      done("filled");
      v.markUsed?.(e.id, ctx.agentId); // D122
      return JSON.stringify({ filled: true, password: r["password"] === true, account: r["account"] === true });
    }
    const code = typeof r?.["error"] === "string" && (FILL_CODES as readonly string[]).includes(r["error"]) ? r["error"] : r ? "failed" : "no_browser";
    done(code);
    throw new Error(code);
  };
  return {
    call: ((ctx: ToolContext, name: "vault_list" | "vault_get" | "vault_fill", args: unknown): string | Promise<string> => {
      // The flag first: while it is off, nothing below runs, so grants and entries are never even looked at.
      if (!o.enabled) { record(ctx, "vault.off", name); throw new Error(VAULT_OFF); }
      if (o.tampered?.(ctx.agentId)) { record(ctx, "vault.refused", `${name} tampered`); const m = "refused: this container's library preload was changed, so the vault is closed for this turn"; if (name === "vault_fill") return Promise.reject(new Error(m)); throw new Error(m); }
      if (name === "vault_fill") {
        if (o.fillEnabled === false) { record(ctx, "vault.fill", "disabled"); return Promise.reject(new Error("disabled")); }
        return fillCall(ctx, args);
      }
      // The gate (GATED) refuses a tainted call first and audits it tool.refused; this is the same refusal if the gate is ever bypassed.
      if (guarded(ctx)) { record(ctx, "tool.refused", `${name}: tainted`); throw new Error(VAULT_TAINTED); }
      if (o.serverDecides && !o.serverDecides(ctx.agentId, name)) { record(ctx, "vault.off", `${name}: provider`); throw new Error("the vault is not available to agents on this AI provider yet"); }
      const v = o.vault();
      if (!v) { record(ctx, "vault.off", `${name}: vault closed`); throw new Error(VAULT_OFF); }
      if (name === "vault_list") {
        args0(args, []);
        const entries: VaultToolEntry[] = v.grantedTo(ctx.agentId).filter((e) => !e.short)
          .map((e) => ({ service: e.service, account: e.account, ...(e.url ? { url: e.url } : {}) }));
        record(ctx, "vault.list", `${entries.length} entries`);
        return JSON.stringify({ entries } satisfies VaultToolList);
      }
      const a = args0(args, ["service"]);
      const asked = a["service"];
      // grantedEntry searches only this agent's grants (exact name, then the plus-tag fallback); secretFor never runs without it.
      const e = typeof asked === "string" ? v.grantedEntry(ctx.agentId, asked) : undefined;
      if (!e || e.short) { record(ctx, "vault.get", "refused"); throw new Error(VAULT_NOT_GRANTED); } // the asked name is the agent's text: not logged
      // No https sign-in site: after a get the turn may reach only the entry's host, so with none it could reach nothing and the
      // secret would be of no use. Refused before the secret is read, and the turn isn't held (owner's Gmail report, 0.0.78).
      const host = httpsHost(e.url);
      if (!host) { record(ctx, "vault.get", `${e.id} ${e.service} no_site`); throw new Error("no_site: this entry has no sign-in site; ask the owner to set its Site in Passwords"); }
      const out: VaultToolGet = { service: e.service, account: e.account, secret: v.secretFor(e.id), ...(e.url ? { url: e.url } : {}) };
      const refused = (err: unknown): never => {
        record(ctx, "vault.get", `${e.id} ${e.service} hold_failed`);
        throw new Error(err instanceof Error && /^refused: /.test(err.message) ? err.message.slice(0, 200) : "refused: the password could not be held to its site; try again");
      };
      // D122: last used is set with the audit line, only once the secret is really handed out.
      const give = () => { record(ctx, "vault.get", `${e.id} ${e.service}`); v.markUsed?.(e.id, ctx.agentId); return JSON.stringify(out); }; // never the value
      let pending: void | Promise<void>;
      try { pending = o.onGet?.(ctx, { service: e.service, secret: out.secret, host }); } catch (err) { return refused(err); } // before the secret leaves
      return pending instanceof Promise ? pending.then(give, refused) : give();
    }) as VaultTools["call"],
  };
}
