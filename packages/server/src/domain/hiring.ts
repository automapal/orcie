// HR's hire_agent, set_agent_org (#206) and create_room (D33, spec 02.3, scenario 31). Only the HR agent may use them, and only in a turn the router
// marked ownerOnly: its own owner DM, every delivered message written by the owner, nothing tainted. The agent cannot claim it.
import type { AuditLog, Clock, Store, ToolContext } from "../ports.js";
import type { HiringTools } from "./agent-tools.js";
import { agentNameKey, parseCreateAgent, parseCreateRoom } from "./agents.js";
import type { HostResources } from "./resources.js";
import { defaultModel, modelSupported, PROVIDER_ORDER } from "@orcie/contract";
import { checkModelFor, listsWith, providerNotSignedIn } from "./provider-models.js";
import { parseHirePlan, type HirePlans } from "./hire-plan.js";
import type { RoomPrincipal } from "./room-owner-tools.js";

/** Spec 02.3: a cap on total agents and on hires per hour. Both are configurable defaults (00.4.9). Owner #495: no cap per turn, so one request can hire a whole team. */
export const HIRE_CAPS = { maxAgents: 40, perHour: 10 } as const;
/** D125 (lead): the most active agents one member manager may have hired; a lay-off frees a place. Inside the owner's HIRE_CAPS. */
export const MANAGER_HIRE_CAP = 5;
export type HireCaps = { maxAgents: number; perHour: number };

/** Why a hire must be refused now, or undefined. Shared by HR's tool and the web route. */
export function checkHireCaps(store: Pick<Store, "agents" | "agentsCreatedBetween">, now: Date, caps: HireCaps = HIRE_CAPS): string | undefined {
  return hireCapHit(store, now, caps)?.reason;
}

/** Which cap a hire hits now: "total" (the workspace is full) or "rate" (too many this hour). */
export function hireCapHit(store: Pick<Store, "agents" | "agentsCreatedBetween">, now: Date, caps: HireCaps = HIRE_CAPS): { cap: "total" | "rate"; reason: string } | undefined {
  if (store.agents().length >= caps.maxAgents) return { cap: "total", reason: `this workspace can have at most ${caps.maxAgents} agents` };
  if (store.agentsCreatedBetween(new Date(now.getTime() - 3600_000), now) >= caps.perHour) return { cap: "rate", reason: `at most ${caps.perHour} agents can be hired per hour; try again later` };
  return undefined;
}

/** D148: a hire with no provider named, while no AI provider is signed in. Names no provider. */
export const NO_PROVIDER_SIGNED_IN = { error: "Sign in to an AI provider to start.", code: "no_provider_signed_in" } as const;

export function createHiring(d: {
  store: Store;
  providerIds: () => readonly string[];
  /** P0: only a signed-in provider can be hired for. */
  signedIn: (providerId: string) => Promise<boolean>;
  /** The provider's models offered now (per account); without it, the built-in list. */
  models?: (providerId: string) => Promise<readonly string[]>;
  host: HostResources;
  audit: AuditLog;
  clock: Clock;
  /** #474: provider accounts. check = the refusal for a pick (account_not_for_provider / provider_not_signed_in); first = the account used with no pick. */
  accounts?: { check: (providerId: string, accountId: string) => Promise<{ code: string; error: string } | undefined>; first: (providerId: string) => Promise<string | undefined> };
  /** Starts a hired agent's container (fire and forget). */
  started?: (agentId: string) => void;
  caps?: HireCaps;
  /**
   * #206: sets an agent's team, manager (agent id, "" = the owner) and responsibilities with the owner's PATCH rules (D125);
   * the reason it was refused, or undefined. Without it, hire_agent's org and set_agent_org are refused.
   */
  setOrg?: (agentId: string, org: { team?: string; manager?: string; responsibilities?: string }) => string | undefined;
  /** HR's proposed plans (propose_plan); without it the tool is unknown. */
  plans?: HirePlans;
  /** The owners' ids and names (display name, room label), so "reports to <owner's name>" means the owner, not an unknown agent. */
  ownerNames?: () => readonly string[];
  /**
   * D3667 slice 6 (Q197) [automapal-orcie-be]: the room-owner model's create hook (the creating agent becomes the room's first
   * room owner). With it, create_room is open to every agent, not only HR.
   */
  roomCreated?: (roomId: string, creator: RoomPrincipal) => void;
}): HiringTools {
  const refuse = (ctx: ToolContext, name: string, reason: string): never => {
    d.audit.record({ kind: "hr.refused", agentId: ctx.agentId, conversationId: ctx.conversationId, detail: `${name}: ${reason}` }, d.clock.now());
    throw new Error(reason);
  };
  /** D148: HR's own provider if it is signed in, else the first signed-in one in PROVIDER_ORDER (then any other offered), else none. */
  const defaultProvider = async (own: string): Promise<string | undefined> => {
    if (await d.signedIn(own)) return own;
    const ids = d.providerIds();
    for (const pid of [...PROVIDER_ORDER.filter((p) => ids.includes(p)), ...ids.filter((p) => !PROVIDER_ORDER.includes(p))]) if (pid !== own && await d.signedIn(pid)) return pid;
    return undefined;
  };
  /** #206: HR's org object (team, manager by name or id, responsibilities), with the manager resolved to an id; or why not. */
  const orgArg = (v: unknown, self?: string): { ok: true; org: { team?: string; manager?: string; responsibilities?: string } } | { ok: false; error: string } => {
    if (typeof v !== "object" || v === null || Array.isArray(v)) return { ok: false, error: "org must be an object" };
    const o = v as Record<string, unknown>, out: { team?: string; manager?: string; responsibilities?: string } = {};
    for (const k of Object.keys(o)) {
      if (k === "managerPerson") return { ok: false, error: "only the owner can make a person an agent's manager" };
      if (k !== "team" && k !== "manager" && k !== "responsibilities") return { ok: false, error: `org: unknown field ${k.slice(0, 40)}` };
      if (typeof o[k] !== "string") return { ok: false, error: `org.${k} must be text` };
    }
    if (typeof o["team"] === "string") out.team = o["team"];
    if (typeof o["responsibilities"] === "string") out.responsibilities = o["responsibilities"];
    if (typeof o["manager"] === "string") {
      const m = o["manager"].trim();
      const asAgent = d.store.agents().find((x) => x.id === m) ?? d.store.agents().find((x) => agentNameKey(x.name) === agentNameKey(m));
      const owner = (d.ownerNames?.() ?? []).some((n) => n.trim().toLowerCase() === m.toLowerCase() || n.trim().toLowerCase() === m.replace(/ \(owner\)$/i, "").toLowerCase());
      if (m === "" || (!asAgent && (["owner", "the owner", "none"].includes(m.toLowerCase()) || owner))) out.manager = "";
      else {
        const a = asAgent;
        if (!a) return { ok: false, error: `no agent named ${m.slice(0, 40)}; for the owner, give "owner" or an empty manager` };
        if (a.id === self) return { ok: false, error: "an agent can't report to itself" };
        out.manager = a.id;
      }
    }
    if (Object.keys(out).length === 0) return { ok: false, error: "org: give team, manager or responsibilities" };
    return { ok: true, org: out };
  };
  /** create_room, for HR (in the owner's own message) or, with `joins`, any agent, which is put in the room it makes. */
  const createRoom = (ctx: ToolContext, name: string, args: unknown, joins: boolean): string => {
    const parsed = parseCreateRoom(args);
    if (!parsed.ok) return refuse(ctx, name, parsed.error);
    // #229: only the owner can agree to send a room's messages to a connected agent's service.
    if (parsed.value.connectorConsent !== undefined || parsed.value.agentIds.some((x) => d.store.agent(x)?.providerId === "connected")) return refuse(ctx, name, "a connected agent joins a room only when the owner adds it");
    const agentIds = joins && !parsed.value.agentIds.includes(ctx.agentId) ? [ctx.agentId, ...parsed.value.agentIds] : parsed.value.agentIds;
    const room = d.store.createRoom({ ...parsed.value, agentIds });
    if (room === "no-agent") return refuse(ctx, name, "an agent in agentIds does not exist");
    d.roomCreated?.(room.id, { kind: "agent", id: ctx.agentId });
    d.audit.record({ kind: joins ? "agent.room_created" : "hr.room_created", agentId: ctx.agentId, conversationId: ctx.conversationId, detail: `created ${room.title}` }, d.clock.now());
    d.store.publishEvent({ type: "conversation", conversationId: room.id, unread: 0 });
    return `created room ${room.title} (id ${room.id})${d.roomCreated ? "; you are its room owner: manage_room adds and removes members" : ""}`;
  };
  return {
    call(ctx, name, args) {
      const caller = d.store.agent(ctx.agentId);
      // D3667 slice 6 (Q197) [automapal-orcie-be]: any agent can create a room and becomes its room owner; the taint gate
      // (GATED) still refuses it while handling untrusted input. Hiring and the org stay HR's, in the owner's own message.
      if (name === "create_room" && caller && caller.role !== "hr" && d.roomCreated) {
        if (ctx.tainted || ctx.memberDm === true) return refuse(ctx, name, "not available in this conversation");
        return createRoom(ctx, name, args, true);
      }
      if (caller?.role !== "hr") return refuse(ctx, name, "only the HR agent can do that");
      if (name === "propose_plan") {
        // A plan hires nothing: allowed in any turn of HR's own DM, marked tainted when the turn is.
        if (!d.plans) return refuse(ctx, name, "unknown tool");
        if (ctx.conversationId !== caller.dmId && ctx.relaxed !== true) return refuse(ctx, name, "only in HR's direct message with the owner"); // D145: any conversation in relaxed mode
        const p = parseHirePlan(args);
        if (!p.ok) return refuse(ctx, name, p.error);
        d.plans.propose({ conversationId: caller.dmId, agentId: caller.id, plan: p.plan, at: d.clock.now().toISOString(), tainted: ctx.tainted });
        d.audit.record({ kind: "hr.plan", agentId: ctx.agentId, conversationId: ctx.conversationId, detail: Object.keys(p.plan).join(",") }, d.clock.now());
        return "the plan is shown to the owner beside this chat; they edit it and send it back to you when it's right";
      }
      // D145 (owner): in relaxed mode HR hires and makes rooms on a request from any conversation (another agent's DM, a room). The
      // HR-only rule above, the caps and the audit row per call stay.
      if (ctx.relaxed !== true && (ctx.conversationId !== caller.dmId || ctx.ownerOnly !== true)) return refuse(ctx, name, "only for a request in the owner's own message in HR's direct message");
      if (name === "hire_agent") {
        // Same closed body and bounds as POST /api/agents; the provider defaults to HR's own.
        // Web access is the owner's to grant (agent-browser B1): HR cannot set it, even to off.
        if (typeof args === "object" && args !== null && "web" in args) return refuse(ctx, name, "only the owner can switch web access");
        if (typeof args === "object" && args !== null && "browser" in args) return refuse(ctx, name, "only the owner can switch the browser");
        // #206: the org (team, manager, responsibilities) is checked first and set right after the hire, with the owner's rules.
        const { org: orgRaw, providerAccountId: acctRaw, ...rest } = typeof args === "object" && args !== null && !Array.isArray(args) ? (args as Record<string, unknown>) : { org: undefined, providerAccountId: undefined };
        if (acctRaw !== undefined && (typeof acctRaw !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(acctRaw))) return refuse(ctx, name, "account_not_for_provider: providerAccountId is not a valid id");
        const org = orgRaw === undefined ? undefined : orgArg(orgRaw);
        if (org && !org.ok) return refuse(ctx, name, org.error);
        if (org && !d.setOrg) return refuse(ctx, name, "org can't be set on this Orcie");
        // D148 (owner, 2026-12-18: "no need to default to claude"): with no provider named, HR's own if it is signed in, else the
        // first signed-in one in PROVIDER_ORDER; with none signed in the hire is refused without naming a provider.
        const named = typeof args === "object" && args !== null && !Array.isArray(args) && "providerId" in args;
        return (named ? Promise.resolve(caller.providerId) : defaultProvider(caller.providerId)).then((def) => {
        if (def === undefined) return refuse(ctx, name, `${NO_PROVIDER_SIGNED_IN.code}: ${NO_PROVIDER_SIGNED_IN.error}`);
        const raw = typeof args === "object" && args !== null && !Array.isArray(args) ? { providerId: def, ...rest } : args;
        const parsed = parseCreateAgent(raw, d.providerIds(), d.host);
        if (!parsed.ok) return refuse(ctx, name, parsed.error);
        // P0: the same refusals as the web route, as tool errors with the code first.
        const pid = parsed.value.providerId;
        return (d.models?.(pid) ?? Promise.resolve(undefined)).then((offered) => {
        const model = parsed.value.model ?? (pid === caller.providerId ? caller.model : offered?.find((m) => modelSupported(pid, m)) ?? offered?.[0] ?? defaultModel(pid) ?? caller.model);
        const wrong = checkModelFor(pid, model, offered ? listsWith(pid, offered) : undefined);
        if (wrong) return refuse(ctx, name, `${wrong.code}: ${wrong.error}`);
        return d.signedIn(pid).then(async (ok) => {
        if (!ok) { const r = providerNotSignedIn(pid); return refuse(ctx, name, `${r.code}: ${r.error}`); }
        let account: string | undefined;
        if (d.accounts) {
          if (typeof acctRaw === "string") { const bad = await d.accounts.check(pid, acctRaw); if (bad) return refuse(ctx, name, `${bad.code}: ${bad.error}`); account = acctRaw; }
          else account = await d.accounts.first(pid);
        }
        if (d.store.agents().some((a) => agentNameKey(a.name) === agentNameKey(parsed.value.name))) return refuse(ctx, name, "an agent with that name exists");
        const capped = checkHireCaps(d.store, d.clock.now(), d.caps);
        if (capped) return refuse(ctx, name, capped);
        const a = d.store.createAgent({ ...(account ? { providerAccountId: account } : {}), name: parsed.value.name, providerId: parsed.value.providerId, model, ...(parsed.value.resources ?? {}), ...(parsed.value.profile ? { profile: parsed.value.profile } : {}) });
        d.audit.record({ kind: "hr.hired", agentId: ctx.agentId, conversationId: ctx.conversationId, detail: `hired ${a.name}` }, d.clock.now());
        // The sidebar learns of the new agent and its DM at once (the client refetches on an id it doesn't know).
        d.store.publishEvent({ type: "agent", agentId: a.id, status: "idle", workingIn: [] });
        d.store.publishEvent({ type: "conversation", conversationId: a.dmId, unread: 0 });
        d.started?.(a.id);
        const orgRefused = org?.ok ? d.setOrg!(a.id, org.org) : undefined;
        const orgLine = !org?.ok ? "" : orgRefused ? `; its org was not set: ${orgRefused}` : org.org.manager === undefined ? "; org set" : `; reports to ${org.org.manager ? d.store.agent(org.org.manager)?.name ?? org.org.manager : "the owner"}`;
        return `hired ${a.name} (id ${a.id}, ${a.cpus} CPU, ${a.memoryMb} MB); the owner can talk to it in its direct message ${a.dmId}${orgLine}`;
        });
        });
        });
      }
      if (name === "set_agent_org") {
        // #206: change an existing agent's team, manager or responsibilities, under the same rule as a hire (above).
        if (!d.setOrg) return refuse(ctx, name, "unknown tool");
        if (typeof args !== "object" || args === null || Array.isArray(args)) return refuse(ctx, name, "give agent and org");
        const { agent: who, ...orgFields } = args as Record<string, unknown>;
        if (typeof who !== "string" || !who.trim()) return refuse(ctx, name, "agent must be the agent's name or id");
        const target = d.store.agents().find((x) => x.id === who) ?? d.store.agents().find((x) => agentNameKey(x.name) === agentNameKey(who));
        if (!target) return refuse(ctx, name, `no agent named ${who.slice(0, 40)}`);
        const org = orgArg(orgFields, target.id);
        if (!org.ok) return refuse(ctx, name, org.error);
        const why = d.setOrg(target.id, org.org);
        if (why) return refuse(ctx, name, why);
        d.audit.record({ kind: "hr.org_set", agentId: ctx.agentId, conversationId: ctx.conversationId, detail: `${target.name}: ${Object.keys(org.org).join(",")}` }, d.clock.now());
        const m = org.org.manager;
        return `${target.name}: ${Object.keys(org.org).join(", ")} updated${m === undefined ? "" : `; reports to ${m ? d.store.agent(m)?.name ?? m : "the owner"}`}`;
      }
      return createRoom(ctx, name, args, false);
    },
  };
}
