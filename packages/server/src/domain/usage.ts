// D120: who used which agent. One counter per (UTC day, person, agent, provider and model): turns and tokens, bumped once at the end of each turn by
// the code that bumps agent_usage. Counts only: no message text, no conversation id, no tool arguments.
//
// Who a turn counts to: the person whose message started it, read from the newest line of the turn's batch that isn't a notice.
//   - the owner (or a co-owner, D115) or a member: their person key (a member's DM counts to that member);
//   - a guest's line in a shared room (C4, senderOrg set): "guest:<org>", never a person on our side;
//   - another agent's line: whoever the turn that posted it counted to, so a chain counts to the person who started it. Kept per
//     (agent, conversation) in memory: a turn's own reply is exact; a line a tool posts elsewhere takes the agent's turn running
//     there, else its latest running turn. After a restart an older chain counts to Agents and reminders (backend on d43bb5eb);
//   - nothing but reminders or wakes: "system" (Agents and reminders).
import { usageCost, usageLegacyTokens, usagePricedInputTokens, usagePricedTokens, usageSameModel, type UsageAgentView, type UsageBuckets, type UsageLineView, type UsageModelView, type UsagePairView, type UsageRange, usageRangeDays, USAGE_PRICES_DATE, type UsageTokens, type UsageView, withUsageTotals } from "@orcie/contract";
import { utcDay } from "./budget.js";

export const USAGE_SYSTEM = "system";
export const USAGE_KEEP_DAYS = 31;
/** D114's host agents' provider id; their model tunnel goes to Claude. */
export const USAGE_HOST_PROVIDER = "host";

export interface UsageLine { readonly senderId: string; readonly senderRole: "owner" | "member" | "agent" | "system" | "guest"; readonly senderOrg?: string }
/** `providerId` and `model` are the agent's when the turn ran, so each row is priced by its own model (lead on d43bb5eb); "" on a
 * row counted before the model was kept, priced by the agent's model now. */
export interface UsageRow extends UsageBuckets { readonly day: string; readonly personKey: string; readonly agentId: string; readonly providerId: string; readonly model: string; readonly providerAccountId?: string; readonly turns: number; readonly estTurns: number }
export interface UsageStore {
  add(r: UsageRow): void;
  /** Rows from `fromDay` (inclusive, YYYY-MM-DD) on. */
  rows(fromDay: string): UsageRow[];
  /** The first day any row was counted, if any. */
  firstDay(): string | undefined;
  prune(beforeDay: string): void;
  /** A person's name as last seen, so a removed person keeps their rows under it. */
  setName(personKey: string, name: string): void;
  names(): ReadonlyMap<string, string>;
}

export interface UsageCounter {
  /** Who this batch, in `conversationId`, counts to (see above). */
  payer(conversationId: string, lines: readonly UsageLine[]): string;
  /** A turn of `agentId` in `conversationId`, counted to `payer`, has started: its reply there counts the same. */
  started(agentId: string, conversationId: string, payer: string): void;
  /** That turn ended. */
  ended(agentId: string, conversationId: string): void;
  /** The agent posted in `conversationId` outside its own reply (a tool's message): the line counts to the turn behind it. */
  posted(agentId: string, conversationId: string): void;
  /** End of a turn: `turn` false for a retry of a turn already counted. Tokens are what this attempt used. */
  count(c: { agentId: string; providerId: string; model: string; providerAccountId?: string; payer: string; inputTokens: number; cacheWriteTokens?: number; cacheReadTokens?: number; outputTokens: number; estimated: boolean; turn: boolean }): void;
}

/** `personKey` maps a line's sender id to a person key (the first owner's lines carry "owner"). */
export function createUsageCounter(d: { store: UsageStore; now: () => Date; personKey: (senderId: string) => string; personName?: (personKey: string) => string | undefined }): UsageCounter {
  const lineKey = (agentId: string, conversationId: string) => `${agentId}\u0000${conversationId}`;
  const lines = new Map<string, string>(); // (agent, conversation) → who that agent's latest line there counts to
  const running = new Map<string, Map<string, string>>(); // agent → its running turns: conversation → payer, in start order
  const remember = (k: string, v: string) => { lines.delete(k); lines.set(k, v); if (lines.size > 5000) lines.delete(lines.keys().next().value!); };
  let prunedOn = "";
  return {
    payer(conversationId, batch) {
      for (let i = batch.length - 1; i >= 0; i--) {
        const m = batch[i]!;
        if (m.senderRole === "system") continue;
        if (m.senderOrg) return `guest:${m.senderOrg}`;
        if (m.senderRole === "agent") return lines.get(lineKey(m.senderId, conversationId)) ?? USAGE_SYSTEM;
        return d.personKey(m.senderId);
      }
      return USAGE_SYSTEM;
    },
    started(agentId, conversationId, payer) {
      const r = running.get(agentId) ?? new Map<string, string>();
      r.delete(conversationId); r.set(conversationId, payer);
      running.set(agentId, r);
      remember(lineKey(agentId, conversationId), payer);
    },
    ended(agentId, conversationId) {
      const r = running.get(agentId);
      if (!r) return;
      r.delete(conversationId);
      if (r.size === 0) running.delete(agentId);
    },
    posted(agentId, conversationId) {
      const r = running.get(agentId);
      if (!r || r.size === 0) return;
      const payer = r.get(conversationId) ?? [...r.values()].pop()!;
      remember(lineKey(agentId, conversationId), payer);
    },
    count({ agentId, providerId, model, providerAccountId, payer, inputTokens, cacheWriteTokens, cacheReadTokens, outputTokens, estimated, turn }) {
      const now = d.now();
      const day = utcDay(now);
      const n = (v: number) => (Number.isFinite(v) && v > 0 ? Math.round(v) : 0);
      const name = payer === USAGE_SYSTEM || payer.startsWith("guest:") ? undefined : d.personName?.(payer);
      if (name) d.store.setName(payer, name);
      d.store.add({ day, personKey: payer, agentId, providerId: providerId.slice(0, 40), model: model.slice(0, 120), providerAccountId: (providerAccountId ?? "default").slice(0, 40), turns: turn ? 1 : 0,
        inputTokens: n(inputTokens), cacheWriteTokens: n(cacheWriteTokens ?? 0), cacheReadTokens: n(cacheReadTokens ?? 0), outputTokens: n(outputTokens), estTurns: turn && estimated ? 1 : 0 });
      if (prunedOn !== day) { prunedOn = day; d.store.prune(utcDay(new Date(now.getTime() - (USAGE_KEEP_DAYS - 1) * 86_400_000))); }
    },
  };
}

/**
 * #374: scales a turn's usage buckets up to `target` priced tokens while keeping the derived priced total exact. Retries use it
 * when the killed attempt charged more than the retry itself used; uncached input takes the rounding remainder.
 */
export function fitUsageBuckets(b: UsageBuckets, target: number): UsageBuckets {
  const raw = usagePricedTokens(b);
  if (raw <= 0) return target > 0 ? { inputTokens: Math.max(0, Math.round(target)), cacheWriteTokens: 0, cacheReadTokens: 0, outputTokens: 0 } : b;
  if (!(target > raw)) return b;
  const factor = target / raw;
  let cacheWriteTokens = Math.max(0, Math.round(b.cacheWriteTokens * factor));
  let cacheReadTokens = Math.max(0, Math.round(b.cacheReadTokens * factor));
  let outputTokens = Math.max(0, Math.round(b.outputTokens * factor));
  let cache = usagePricedTokens({ inputTokens: 0, cacheWriteTokens, cacheReadTokens, outputTokens: 0 });
  while (outputTokens + cache > target) {
    if (outputTokens > 0) outputTokens -= Math.min(outputTokens, outputTokens + cache - target);
    else if (cacheReadTokens > 0) cacheReadTokens -= 1;
    else if (cacheWriteTokens > 0) cacheWriteTokens -= 1;
    else break;
    cache = usagePricedTokens({ inputTokens: 0, cacheWriteTokens, cacheReadTokens, outputTokens: 0 });
  }
  return { inputTokens: target - outputTokens - cache, cacheWriteTokens, cacheReadTokens, outputTokens };
}

/** The first day of a range ending today (UTC). */
export const usageFromDay = (range: UsageRange, now: Date) => utcDay(new Date(now.getTime() - (usageRangeDays(range) - 1) * 86_400_000));

/** A person key's name: Agents and reminders, Guests from <org>, the person's current or last-seen name. */
export function usagePersonName(key: string, current: (key: string) => string | undefined, lastSeen: ReadonlyMap<string, string>): string {
  if (key === USAGE_SYSTEM) return "Agents and reminders";
  if (key.startsWith("guest:")) return `Guests from ${key.slice(6)}`;
  return current(key) ?? lastSeen.get(key) ?? "A removed person";
}

/**
 * The page's view: rows summed per person, per agent and per pair, most turns first. Each row is priced by the provider and model
 * it ran on (a row from before that was kept: the agent's now); a subscription is "included", a model with no price makes the
 * cost null.
 */
export function usageView(range: UsageRange, rows: readonly UsageRow[], since: string | undefined,
  agent: (id: string) => { name: string; providerId: string; model: string } | undefined, person: (key: string) => string, now?: Date, mismatch24h?: ReadonlySet<string>): UsageView {
  type Acc = { turns: number; inputTokens: number; cacheWriteTokens: number; cacheReadTokens: number; outputTokens: number; estTurns: number; cost: number; noPrice: boolean; included: boolean; billed: boolean };
  const zero = (): Acc => ({ turns: 0, inputTokens: 0, cacheWriteTokens: 0, cacheReadTokens: 0, outputTokens: 0, estTurns: 0, cost: 0, noPrice: false, included: false, billed: false });
  const pairs = new Map<string, Acc & { person: string; agent: string }>();
  for (const r of rows) {
    const k = `${r.personKey}\u0000${r.agentId}`;
    const a = pairs.get(k) ?? { ...zero(), person: r.personKey, agent: r.agentId };
    const b: UsageBuckets = { inputTokens: r.inputTokens, cacheWriteTokens: r.cacheWriteTokens, cacheReadTokens: r.cacheReadTokens, outputTokens: r.outputTokens };
    a.turns += r.turns; a.inputTokens += b.inputTokens; a.cacheWriteTokens += b.cacheWriteTokens; a.cacheReadTokens += b.cacheReadTokens; a.outputTokens += b.outputTokens; a.estTurns += r.estTurns;
    const ag = r.providerId ? { providerId: r.providerId, model: r.model } : agent(r.agentId);
    // A host agent (D114) takes the cost rule of the provider behind its model tunnel: Claude (2229b0a2).
    const c = ag ? usageCost(ag.providerId === USAGE_HOST_PROVIDER ? "claude" : ag.providerId, ag.model, usagePricedInputTokens(b), b.outputTokens) : null;
    if (c === "included") a.included = true; else if (c === null) { a.noPrice = true; a.billed = true; } else { a.cost += c; a.billed = true; }
    pairs.set(k, a);
  }
  const add = (into: Acc, p: Acc) => { into.turns += p.turns; into.inputTokens += p.inputTokens; into.cacheWriteTokens += p.cacheWriteTokens; into.cacheReadTokens += p.cacheReadTokens; into.outputTokens += p.outputTokens; into.estTurns += p.estTurns; into.cost += p.cost; into.noPrice ||= p.noPrice; into.included ||= p.included; into.billed ||= p.billed; };
  const byPerson = new Map<string, Acc>(), byAgent = new Map<string, Acc>();
  for (const p of pairs.values()) {
    add(byPerson.get(p.person) ?? (byPerson.set(p.person, zero()), byPerson.get(p.person)!), p);
    add(byAgent.get(p.agent) ?? (byAgent.set(p.agent, zero()), byAgent.get(p.agent)!), p);
  }
  const totals = (a: Acc): UsageTokens => ({ inputTokens: a.inputTokens, cacheWriteTokens: a.cacheWriteTokens, cacheReadTokens: a.cacheReadTokens, outputTokens: a.outputTokens, legacyTokens: usageLegacyTokens(a), pricedTokens: usagePricedTokens(a) });
  const money = (a: Acc) => ({ ...(a.billed ? { costUsd: a.noPrice ? null : Math.round(a.cost * 10_000) / 10_000 } : {}), ...(a.included ? { included: true } : {}) });
  const line = (key: string, name: string, a: Acc): UsageLineView => ({ key, name, turns: a.turns, ...totals(a), estTurns: a.estTurns, ...money(a) });
  // #393: per-agent priced tokens per UTC day (7d and 30d only), oldest first, zero-filled.
  const days: string[] = [];
  if (now && range !== "today") for (let i = usageRangeDays(range) - 1; i >= 0; i--) days.push(utcDay(new Date(now.getTime() - i * 86_400_000)));
  const perDay = new Map<string, Map<string, number>>();
  if (days.length) for (const r of rows) {
    const m = perDay.get(r.agentId) ?? (perDay.set(r.agentId, new Map()), perDay.get(r.agentId)!);
    m.set(r.day, (m.get(r.day) ?? 0) + usagePricedTokens(r));
  }
  // #454: the provider and model of each agent's latest row (rows come oldest day first; within a day the one with most turns), and
  // whether that is what the agent is set to now. Rows from before the model was kept ("") say nothing.
  const ran = new Map<string, UsageRow>();
  for (const r of rows) {
    if (!r.providerId || r.turns <= 0) continue;
    const c = ran.get(r.agentId);
    if (!c || r.day > c.day || (r.day === c.day && r.turns > c.turns)) ran.set(r.agentId, r);
  }
  // #454: per agent, per (provider, model) from the rows' own model, most output first.
  const models = new Map<string, Map<string, UsageModelView>>();
  for (const r of rows) {
    if (!r.providerId && !r.model) continue;
    const m = models.get(r.agentId) ?? (models.set(r.agentId, new Map()), models.get(r.agentId)!);
    const key = `${r.providerId}\u0000${r.model}`, c = m.get(key);
    const t: UsageBuckets = { inputTokens: (c?.tokens.inputTokens ?? 0) + r.inputTokens, cacheWriteTokens: (c?.tokens.cacheWriteTokens ?? 0) + r.cacheWriteTokens, cacheReadTokens: (c?.tokens.cacheReadTokens ?? 0) + r.cacheReadTokens, outputTokens: (c?.tokens.outputTokens ?? 0) + r.outputTokens };
    m.set(key, { model: r.model, providerId: r.providerId ?? "", tokens: withUsageTotals(t), turns: (c?.turns ?? 0) + r.turns });
  }
  const agentLine = (k: string, a: Acc): UsageAgentView => ({ ...line(k, agent(k)?.name ?? "A laid-off agent", a),
    ...(() => { const r = ran.get(k), set = agent(k); return r ? { ...(r.model ? { ranModel: r.model } : {}), ranProviderId: r.providerId, ...(r.providerAccountId ? { providerAccountId: r.providerAccountId } : {}), ...(set && r.providerId !== "local" && !usageSameModel(r, set) ? { ranDiffers: true } : {}) } : {}; })(),
    ...(models.has(k) ? { models: [...models.get(k)!.values()].sort((x, y) => y.tokens.pricedTokens - x.tokens.pricedTokens || y.turns - x.turns) } : {}),
    ...(mismatch24h?.has(k) ? { ranMismatch24h: true } : {}),
    ...(days.length ? { daily: days.map((day) => ({ day, pricedTokens: perDay.get(k)?.get(day) ?? 0 })) } : {}) });
  const order = (x: { turns: number; name?: string }, y: { turns: number; name?: string }) => y.turns - x.turns || (x.name ?? "").localeCompare(y.name ?? "");
  return {
    range, ...(since ? { since } : {}), pricesDate: USAGE_PRICES_DATE,
    people: [...byPerson].map(([k, a]) => line(k, person(k), a)).sort(order),
    agents: [...byAgent].map(([k, a]) => agentLine(k, a)).sort(order),
    pairs: [...pairs.values()].map((p): UsagePairView => ({ person: p.person, agent: p.agent, turns: p.turns, ...totals(p), estTurns: p.estTurns, ...money(p) })).sort((x, y) => y.turns - x.turns),
  };
}
