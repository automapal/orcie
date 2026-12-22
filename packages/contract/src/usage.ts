// D120: the usage view (Settings → Usage, owners only). Who used which agent: turns, tokens and an estimated cost, per person and
// per agent, for today, 7 days and 30 days (UTC days, as the per-agent daily budgets). Counts only; no message text anywhere.

export const USAGE_RANGES = ["today", "7d", "30d"] as const;
export type UsageRange = (typeof USAGE_RANGES)[number];
export const usageRangeDays = (r: UsageRange): number => (r === "today" ? 1 : r === "7d" ? 7 : 30);

/**
 * USD per million input and output tokens, for providers billed by API key (D112 OpenRouter). Subscription sign-ins (Claude, Codex,
 * Gemini sign-in) show "included" instead. From OpenRouter's public model list on the date below; a model not listed shows no cost.
 */
export const USAGE_PRICES_DATE = "2026-12-14";
export const USAGE_PRICES: Readonly<Record<string, Readonly<Record<string, { readonly input: number; readonly output: number }>>>> = {
  openrouter: {
    "anthropic/claude-sonnet-4.5": { input: 3, output: 15 },
    "openai/gpt-5": { input: 1.25, output: 10 },
    "deepseek/deepseek-chat-v3.1": { input: 0.25, output: 0.95 },
  },
  // D138: DeepSeek's own prices from its pricing page on 2026-12-17: cache-miss input and output at the PEAK rate (the dearer one, so
  // the estimate never under-reports), USD per million tokens.
  deepseek: {
    "deepseek-flash": { input: 0.3, output: 1.2 },
    "deepseek-v4-pro": { input: 1.32, output: 3.96 },
  },
};
/** Providers whose tokens are billed per use (so a cost can be shown); every other one is a subscription sign-in. */
export const USAGE_API_KEY_PROVIDERS: readonly string[] = ["openrouter", "deepseek"];

/**
 * The cost in USD, `null` when there is no price for that model, or `"included"` for a subscription sign-in.
 * `inputTokens` is the uncached input plus cache tokens weighted by the model's cache rates (see usagePricedInputTokens).
 */
export function usageCost(providerId: string, model: string, inputTokens: number, outputTokens: number): number | null | "included" {
  if (providerId === "local") return 0; // #558: a model on the owner's own machine: tokens counted, priced at 0
  if (!USAGE_API_KEY_PROVIDERS.includes(providerId)) return "included";
  const p = USAGE_PRICES[providerId]?.[model];
  return p ? (inputTokens * p.input + outputTokens * p.output) / 1_000_000 : null;
}

/** #374: the four token buckets a runner reports: uncached input, cache write, cache read, output. */
export interface UsageBuckets {
  readonly inputTokens: number;
  readonly cacheWriteTokens: number;
  readonly cacheReadTokens: number;
  readonly outputTokens: number;
}
/** The cache tokens' weight at input rates: cache writes 1.25x, cache reads 0.1x, rounded to a whole token. */
export const usageCacheTokens = (t: Pick<UsageBuckets, "cacheWriteTokens" | "cacheReadTokens">): number =>
  Math.round(1.25 * t.cacheWriteTokens + 0.1 * t.cacheReadTokens);
/** Legacy-style total: input + output + cache write (cache reads are not counted). */
export const usageLegacyTokens = (t: Pick<UsageBuckets, "inputTokens" | "cacheWriteTokens" | "outputTokens">): number =>
  t.inputTokens + t.outputTokens + t.cacheWriteTokens;
/** Weighted input tokens for costing: uncached input plus cache writes/reads at 1.25x/0.1x their input rate. */
export const usagePricedInputTokens = (t: UsageBuckets): number => t.inputTokens + usageCacheTokens(t);
/** Priced total used by daily budgets and the Usage view: input + output + 1.25*cacheWrite + 0.1*cacheRead (integer). */
export const usagePricedTokens = (t: UsageBuckets): number => t.inputTokens + t.outputTokens + usageCacheTokens(t);
/** The four buckets plus both derived totals. */
export interface UsageTokens extends UsageBuckets {
  readonly legacyTokens: number;
  readonly pricedTokens: number;
}
export const withUsageTotals = (t: UsageBuckets): UsageTokens => ({ ...t, legacyTokens: usageLegacyTokens(t), pricedTokens: usagePricedTokens(t) });

/** #393: one UTC day of an agent's priced tokens (sparkline). */
export interface UsageDay { readonly day: string; readonly pricedTokens: number }
/** An agent row; for the 7d and 30d ranges `daily` has one entry per UTC day, oldest first, gaps 0. */
export interface UsageAgentView extends UsageLineView {
  readonly daily?: readonly UsageDay[];
  /** #454: the agent's tokens in the range per (model, provider) that ran them (the model the CLI reported; the agent's own model when it matched), most priced tokens first. Absent when no row says which provider ran. */
  readonly models?: readonly UsageModelView[];
  /** #454: true when a turn ran on a model other than the one the agent is set to in the last 24 hours (audited as `turn.model_mismatch`), not the range; absent otherwise. */
  readonly ranMismatch24h?: boolean;
  /** #454: the model and provider the agent ran on in the range: those of its latest day with turns (the row with the most turns that day), not strictly the last turn; absent when nothing ran, or the rows predate the provider being kept; `ranModel` alone is absent when the model was "" (the provider's default). */
  readonly ranModel?: string;
  readonly ranProviderId?: string;
  /** #454: true when that is not the model the agent is set to now (the server compares, see `usageSameModel`); absent when it matches or is unknown. */
  readonly ranDiffers?: boolean;
}

/** #454: one model's share of an agent's range. `turns` counts a turn once, under the model that wrote most of it (so a model that only helped can show tokens and 0 turns). `providerId` is absent for rows from before it was kept. */
export interface UsageModelView { readonly model: string; /** "" for rows from before it was kept. */ readonly providerId: string; readonly tokens: UsageTokens; readonly turns: number }

/** A model's name for comparing: lower case, without a "vendor/" prefix, dots as dashes ("anthropic/claude-sonnet-4.5" is "claude-sonnet-4-5"). */
export function usageModelKey(model: string): string {
  const m = model.trim().toLowerCase();
  return m.slice(m.lastIndexOf("/") + 1).replace(/\./g, "-");
}
const usageBareAlias = /^(sonnet|opus|haiku)$/;
/** The host agents' (D114) provider reaches Claude, so it is the same provider as "claude". */
const usageProviderFamily = (id: string): string => (id === "host" ? "claude" : id);
/** #454: are these the same provider and model, aliases aside? An empty model (the provider's default) is not comparable, so counts as the same. */
export function usageSameModel(a: { providerId: string; model: string }, b: { providerId: string; model: string }): boolean {
  if (usageProviderFamily(a.providerId) !== usageProviderFamily(b.providerId)) return false;
  if (a.model === "" || b.model === "") return true;
  const x = usageModelKey(a.model), y = usageModelKey(b.model);
  if (x === y) return true;
  // only a bare alias stands for every version of its family; two full ids that differ (even by version) differ
  const fam = (k: string) => usageBareAlias.test(k) ? k : /^(?:claude-)?(sonnet|opus|haiku)-/.exec(k)?.[1];
  return (usageBareAlias.test(x) || usageBareAlias.test(y)) && fam(x) !== undefined && fam(x) === fam(y);
}

/** One row of the person or agent table, or one (person, agent) pair. */
export interface UsageLineView extends UsageTokens {
  /** A person's id, `system` (Agents and reminders) or `guest:<org>`; an agent's id in `agents`. */
  readonly key: string;
  readonly name: string;
  readonly turns: number;
  /** Turns whose tokens are estimates (characters / 4): the page marks the tokens "est." when this is above 0. */
  readonly estTurns: number;
  /** #474: set on agent rows: the provider account the usage was on. */
  readonly providerAccountId?: string;
  /** USD; `null` when part of it has no price; absent when everything is "included" (subscriptions). */
  readonly costUsd?: number | null;
  /** True when some of it is a subscription sign-in (shown as "included"). */
  readonly included?: boolean;
}
export interface UsagePairView extends UsageTokens { readonly person: string; readonly agent: string; readonly turns: number; readonly estTurns: number; readonly costUsd?: number | null; readonly included?: boolean }

/** GET /api/usage?range=today|7d|30d (owner). `since` is the first day counted per person (YYYY-MM-DD), absent when none yet. */
export interface UsageView {
  readonly range: UsageRange;
  readonly since?: string;
  readonly people: readonly UsageLineView[];
  readonly agents: readonly UsageAgentView[];
  readonly pairs: readonly UsagePairView[];
  readonly pricesDate: string;
}
