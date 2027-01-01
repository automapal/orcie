// #393: the Agents overview, owner only. One row per agent (active first, then retired ones that used tokens in the range): its
// provider and model with an inline switch (the same PUT /resources, confirmation and errors as the agent's settings), paused or
// running, token use for today / 7 days / 30 days with a per-day sparkline, and a "Work done" column that waits for the
// activity endpoint. Counts only. Author: automapal-orcie-frontend.
import { Fragment, useEffect, useId, useMemo, useState } from "react";
import { SignedOutError, type Api, type ProviderModels, type UsageLine, type UsageReport } from "./api";
import { USAGE_RANGES, type AgentActivityRow, type UsageRange } from "./contract";
import { endpointOptions, pickEndpoint } from "./localModels";
import { useFocusAfter } from "./focusAfter";
import { useBusy } from "./busy";
import { modelLabel, ownThenSignedIn, resourcesErrorText, type SizeChange } from "./ResourcesDialog";
import { compact, RanModel, totalTokensText, USAGE_TEXT } from "./UsageSection";
import { t, useT } from "./i18n";
import { rich } from "./i18n/rich";
import { ConnectorStatusChip, connectorOf } from "./ConnectedAgents";

export interface OverviewAgent { readonly id: string; readonly name: string; readonly providerId?: string | undefined; readonly model?: string | undefined; /** #558/#474: the account (for a local model, the endpoint) the agent is on. */ readonly providerAccountId?: string | undefined; readonly paused?: boolean | undefined; readonly status?: string | undefined; /** #229: a connected agent's service tag and sign-in status. */ readonly connector?: unknown }
export interface OverviewRow { readonly key: string; readonly name: string; readonly agent?: OverviewAgent; readonly lines: Partial<Record<UsageRange, UsageLine>> }

const priced = (l: UsageLine | undefined) => l?.pricedTokens ?? 0;
/** Active agents first (each with its usage, or none), then the retired ones that used tokens in any range. Both sorted by 30-day priced use. */
export function overviewRows(agents: readonly OverviewAgent[], reports: Partial<Record<UsageRange, UsageReport>>): OverviewRow[] {
  const line = (r: UsageRange, key: string) => reports[r]?.agents.find((l) => l.key === key);
  const lines = (key: string) => Object.fromEntries(USAGE_RANGES.flatMap((r) => { const l = line(r, key); return l ? [[r, l] as const] : []; })) as OverviewRow["lines"];
  const byUse = (a: OverviewRow, b: OverviewRow) => priced(b.lines["30d"]) - priced(a.lines["30d"]) || priced(b.lines["7d"]) - priced(a.lines["7d"]) || a.name.localeCompare(b.name);
  const ids = new Set(agents.map((a) => a.id));
  const active = agents.map((a): OverviewRow => ({ key: a.id, name: a.name, agent: a, lines: lines(a.id) })).sort(byUse);
  const keys = new Set(USAGE_RANGES.flatMap((r) => (reports[r]?.agents ?? []).map((l) => l.key)));
  const retired = [...keys].filter((k) => !ids.has(k)).map((k): OverviewRow => ({ key: k, name: USAGE_RANGES.map((r) => line(r, k)?.name).find(Boolean) ?? k, lines: lines(k) })).sort(byUse);
  return [...active, ...retired];
}

/** The per-day priced tokens as bars, oldest first; nothing when the server sends no daily series. */
export function Sparkline({ days, label }: { days: readonly { day: string; pricedTokens: number }[] | undefined; label: string }) {
  if (!days || days.length === 0) return null;
  const max = Math.max(1, ...days.map((d) => d.pricedTokens));
  const w = 4, gap = 1, h = 24, n = days.length;
  return (
    <svg className="spark" viewBox={`0 0 ${n * (w + gap) - gap} ${h}`} width={n * (w + gap) - gap} height={h} role="img" aria-label={label} data-testid="overview-spark">
      {days.map((d, i) => { const bh = d.pricedTokens === 0 ? 1 : Math.max(2, Math.round((d.pricedTokens / max) * h)); return <rect key={d.day} x={i * (w + gap)} y={h - bh} width={w} height={bh} rx={1}><title>{`${d.day}: ${compact(d.pricedTokens)}`}</title></rect>; })}
    </svg>
  );
}

// An option's value is `provider/model`, or `local#endpoint/model` for a local endpoint's model (#558): the model may hold "/"
// and ":", the provider and endpoint ids never do.
const split = (v: string): [string, string, string | undefined] => {
  const i = v.indexOf("/"); const head = v.slice(0, i); const h = head.indexOf("#");
  return h < 0 ? [head, v.slice(i + 1), undefined] : [head.slice(0, h), v.slice(i + 1), head.slice(h + 1)];
};
const valueOf = (provider: string, model: string, endpoint?: string) => `${provider}${endpoint !== undefined ? `#${endpoint}` : ""}/${model}`;

function ModelSwitch({ agent, providers, onSet, onSignedOut }: { agent: OverviewAgent; providers: readonly ProviderModels[]; onSet: (id: string, c: SizeChange) => Promise<unknown>; onSignedOut: () => void }) {
  const tr = useT();
  const own = agent.providerId ?? "claude";
  const ownBy = providers.find((p) => p.id === own)?.byAccount;
  // #558: a local agent's endpoint is its account; one the list doesn't know (or an older agent with none) falls back to the first.
  const ownEndpoint = ownBy !== undefined ? pickEndpoint(ownBy, agent.providerAccountId) : undefined;
  const current = valueOf(own, agent.model ?? "", ownBy !== undefined && agent.providerAccountId !== undefined && ownBy[agent.providerAccountId] !== undefined ? agent.providerAccountId : undefined);
  const [pick, setPick] = useState(current);
  // [automapal-orcie-fe-3] Lead #373: Save and Cancel are aria-disabled while saving (focus stays on Save); a second press does nothing.
  const { busy, start, end } = useBusy();
  const [error, setError] = useState<string | undefined>(undefined);
  const [said, setSaid] = useState("");
  const errorId = useId();
  useEffect(() => { setPick(current); }, [current]);
  // #558 a11y [automapal-orcie-fe]: Save and Cancel hide themselves; focus goes back to this agent's model picker, not the page.
  const focusAfter = useFocusAfter();
  const back = () => focusAfter({ testid: `overview-model-${agent.id}` });
  const list = ownThenSignedIn(providers, own);
  const [pp, pm, pe] = split(pick);
  const moving = pp !== own;
  const endpointMoving = !moving && pe !== undefined && pe !== (agent.providerAccountId ?? ownEndpoint);
  const target = providers.find((p) => p.id === pp);
  const to = pe !== undefined && target?.byAccount?.[pe] ? `${target.name} · ${target.byAccount[pe]!.label}` : target?.name ?? pp;
  async function save() {
    if (!start()) return;
    setError(undefined); setSaid("");
    const account = pe !== undefined ? { providerAccountId: pe } : {};
    try { await onSet(agent.id, moving ? { providerId: pp, model: pm, ...account } : endpointMoving ? { model: pm, ...account } : { model: pm }); setSaid(tr("overview.saved", { name: agent.name, model: modelLabel(pm) })); back(); }
    catch (e) { if (e instanceof SignedOutError) { onSignedOut(); return; } setError(resourcesErrorText(e)); setPick(current); back(); }
    finally { end(); }
  }
  const cancel = () => { if (busy) return; back(); setPick(current); };
  const known = list.some((p) => p.id === own && (p.byAccount !== undefined
    ? Object.entries(p.byAccount).some(([id, e]) => e.models.includes(agent.model ?? "") && current === valueOf(own, agent.model ?? "", id))
    : p.models.includes(agent.model ?? "")));
  return (
    <div className="ov-model">
      <select data-testid={`overview-model-${agent.id}`} aria-label={tr("overview.modelFor", { name: agent.name })} aria-describedby={error ? errorId : undefined} value={pick} disabled={busy || list.length === 0} onChange={(e) => { setPick(e.target.value); setError(undefined); setSaid(""); }}>
        {!known && agent.model ? <option value={current}>{modelLabel(agent.model)}</option> : null}
        {list.flatMap((p) => {
          const off = !p.signedIn && p.id !== own;
          const label = (name: string) => (off ? `${name} ${tr("overview.signInFirst")}` : name);
          // #558: a local provider lists each endpoint as its own group, its models marked when the tool probe failed (shown, not blocked).
          if (p.byAccount !== undefined) {
            return Object.entries(p.byAccount).map(([id, e]) => (
              <optgroup key={`${p.id}#${id}`} label={label(`${p.name} · ${e.label}`)} data-testid={`overview-endpoint-${agent.id}-${id}`}>
                {endpointOptions(e, tr, modelLabel).map((o) => <option key={o.value} value={valueOf(p.id, o.value, id)} disabled={off}>{o.label}</option>)}
              </optgroup>
            ));
          }
          return [
            <optgroup key={p.id} label={label(p.name)}>
              {p.models.map((m) => <option key={m} value={valueOf(p.id, m)} disabled={off}>{modelLabel(m)}</option>)}
            </optgroup>,
          ];
        })}
      </select>
      {pick !== current ? (
        // [automapal-orcie-fe-3] Lead #373: the ask is a group named for its agent (every row has a Save), Save is described by the
        // restart note, and Escape cancels like Cancel.
        <div className="ov-confirm" role="group" aria-label={tr("overview.changeFor", { name: agent.name })} data-testid={`overview-confirm-${agent.id}`}
          onKeyDown={(ev) => { if (ev.key === "Escape" && !ev.defaultPrevented) { ev.preventDefault(); cancel(); } }}>
          {/* #558 [automapal-orcie-fe]: another endpoint of the same local provider restarts the agent too (the server's switchProvider). */}
          {moving || endpointMoving ? <p className="res-note" id={`overview-move-${agent.id}`} data-testid={`overview-move-${agent.id}`}>{tr("res.move", { name: agent.name, to })}</p> : null}
          <div className="row">
            <button type="button" className="primary" data-testid={`overview-save-${agent.id}`} aria-disabled={busy || undefined} aria-describedby={moving || endpointMoving ? `overview-move-${agent.id}` : undefined} onClick={() => void save()}>{busy ? tr("res.saving") : tr("res.save")}</button>
            <button type="button" aria-disabled={busy || undefined} data-testid={`overview-cancel-${agent.id}`} onClick={cancel}>{tr("common.cancel")}</button>
          </div>
        </div>
      ) : null}
      {/* #453 [automapal-orcie-fe-4]: focus comes back to the picker after a failed save; the picker is described by why. */}
      {error ? <p className="error" role="alert" id={errorId} data-testid={`overview-error-${agent.id}`}>{error}</p> : null}
      <p className="sr-only" role="status" data-testid={`overview-status-${agent.id}`}>{busy ? tr("res.saving") : said}</p>
    </div>
  );
}

type Tr = ReturnType<typeof useT>;
/** One range's counts for one agent: "Last 7 days: Messages 12 · Turns 4 · Actions 9 · Tasks done 3 · PRs linked —"; zero everywhere when it did nothing. */
const WORK_COUNTS = { today: "overview.work.counts.today", "7d": "overview.work.counts", "30d": "overview.work.counts.30d" } as const satisfies Record<UsageRange, string>;
function workLine(a: AgentActivityRow | undefined, key: string, range: UsageRange, tr: Tr) {
  // #453 [automapal-orcie-fe-4]: a screen reader heard "…" (or nothing) while the counts load; it now hears "Loading…".
  const n = (x: number) => String(x);
  // #393: each label stays with its number on one line (never "Actions" / "0", or a Chinese label split mid-word).
  const count = (text: string) => <span className="ov-count">{text}</span>;
  // Q103 [automapal-orcie-fe-3]: the 7-day line keeps its testid (e2e and spec 08); today and 30 days add the range.
  return <span className="ov-work-line" data-testid={range === "7d" ? `overview-work-text-${key}` : `overview-work-text-${key}-${range}`}>{rich(tr(WORK_COUNTS[range]), {
    messages: count(tr("overview.work.messages", { n: n(a?.messages ?? 0) })),
    turns: count(tr("overview.work.turns", { n: n(a?.turns ?? 0) })),
    actions: count(tr("overview.work.actions", { n: n(a?.actions ?? 0) })),
    tasks: count(tr("overview.work.tasks", { n: n(a?.tasksDone ?? 0) })),
    prs: count(tr("overview.work.prs", { n: a?.prsLinked == null ? "—" : n(a.prsLinked) })),
  })}</span>;
}

/** #393 gap 3 (Q103): Work done for today, 7 days and 30 days, the same ranges as usage; unavailable when the server has no activity. */
function workText(work: WorkByRange | null | undefined, key: string, tr: Tr) {
  // #453 [automapal-orcie-fe-4]: a screen reader heard "…" (or nothing) while the counts load; it now hears "Loading…".
  if (work === null) return <span className="muted" data-testid={`overview-work-loading-${key}`}><span aria-hidden="true">…</span><span className="sr-only">{tr("common.loading")}</span></span>;
  if (work === undefined) return <span className="muted">{tr("overview.work.soon")}</span>;
  return <>{USAGE_RANGES.map((x) => <Fragment key={x}>{workLine(work[x].get(key), key, x, tr)}</Fragment>)}</>;
}
type WorkByRange = Record<UsageRange, ReadonlyMap<string, AgentActivityRow>>;

/** #407: how the agent used its sense, counted since the server started (so not tied to the 7 days): NO_REPLY share of its reply turns, agent-only runs. */
function senseText(work: WorkByRange | null | undefined, key: string, tr: Tr) {
  if (!work) return null;
  const a = work["7d"].get(key);
  const rate = a?.noReplyRate == null ? "—" : `${Math.round(a.noReplyRate * 100)}%`;
  const turns = a?.replyTurns ?? 0;
  const vars = { rate, noReply: String(a?.noReplyTurns ?? 0), turns: String(turns), runs: String(a?.agentOnlyRuns ?? 0) };
  // #393: before any reply turn there is no share to show in parentheses: just NO_REPLY — and the other counts.
  const counts = turns === 0 ? tr("overview.sense.counts.zero", vars) : tr("overview.sense.counts", vars);
  return <div className="ov-work ov-sense" data-testid={`overview-sense-${key}`}><span className="ov-work-h">{tr("overview.sense")}</span> {counts}</div>;
}

export function AgentsOverview({ api, agents, onSet, onSignedOut, onBack }: {
  api: Api; agents: readonly OverviewAgent[]; onSet: (id: string, c: SizeChange) => Promise<unknown>; onSignedOut: () => void; onBack?: (() => void) | undefined;
}) {
  const tr = useT();
  const [reports, setReports] = useState<Partial<Record<UsageRange, UsageReport>> | null | undefined>(null); // null: loading; undefined: failed
  const [work, setWork] = useState<WorkByRange | null | undefined>(null); // null: loading; undefined: the server has no activity yet
  const [providers, setProviders] = useState<readonly ProviderModels[]>([]);
  useEffect(() => {
    let live = true;
    Promise.all(USAGE_RANGES.map((r) => api.usage(r))).then((all) => { if (live) setReports(Object.fromEntries(USAGE_RANGES.map((r, i) => [r, all[i]]))); },
      (e) => { if (!live) return; if (e instanceof SignedOutError) onSignedOut(); else setReports(undefined); });
    Promise.all(USAGE_RANGES.map((r) => api.agentActivity(r))).then((all) => {
      const byAgent = (i: number) => new Map((all[i] ?? []).map((a) => [a.agentId, a]));
      if (live) setWork({ today: byAgent(USAGE_RANGES.indexOf("today")), "7d": byAgent(USAGE_RANGES.indexOf("7d")), "30d": byAgent(USAGE_RANGES.indexOf("30d")) });
    },
      (e) => { if (!live) return; if (e instanceof SignedOutError) onSignedOut(); else setWork(undefined); });
    api.modelsByProvider().then((p) => { if (live) setProviders(p); }, (e) => { if (e instanceof SignedOutError && live) onSignedOut(); });
    return () => { live = false; };
  }, [api, onSignedOut]);
  const rows = useMemo(() => (reports ? overviewRows(agents, reports) : []), [agents, reports]);
  const shown = (r: OverviewRow) => r.agent !== undefined || USAGE_RANGES.some((x) => priced(r.lines[x]) > 0 || (r.lines[x]?.turns ?? 0) > 0);
  return (
    <section className="admin plans-page agents-overview" data-testid="agents-overview" aria-label={tr("side.agents")}>
      <h1 className="org-title">
        {onBack ? <button type="button" className="back" data-testid="back" onClick={onBack} aria-label={tr("gs.back")}>‹</button> : null}
        {tr("side.agents")}
      </h1>
      <p className="admin-sub page-lead">{tr("overview.lead")}</p>
      {/* [automapal-orcie-fe-3] Lead #373: always in the page, so a screen reader is listening before "Loading…" is put in it. */}
      <p className={reports === null ? "admin-sub" : "sr-only"} role="status" data-testid="overview-loading">{reports === null ? tr("settings.usage.loading") : ""}</p>
      {reports === undefined ? <p className="error" role="alert" data-testid="overview-failed">{USAGE_TEXT.failed}</p> : null}
      {reports ? (
        <ul className="ov-list" data-testid="overview-list">
          {rows.filter(shown).map((r) => {
            const a = r.agent;
            const week = r.lines["7d"];
            return (
              <li key={r.key} className={`ov-row${a ? "" : " retired"}`} data-testid={`overview-row-${r.key}`}>
                <div className="ov-who">
                  {/* Next 2 a11y [automapal-orcie-fe]: each agent is a heading under the page's h1, so a screen reader can jump row to row. */}
                  <h2 className="ov-name">{r.name}</h2>
                  {a ? <span className={`tag${a.paused ? " paused-agent-tag" : ""}`} data-testid={`overview-state-${r.key}`}>{a.paused ? tr("header.paused") : tr("tasks.state.running")}</span>
                    : <span className="tag" data-testid={`overview-state-${r.key}`}>{tr("overview.retired")}</span>}
                  {/* #229: a connected agent whose service sign-in lapsed says so on its card (Sign in again is in Settings → Safety). */}
                  {connectorOf(a)?.status === "login expired" ? <ConnectorStatusChip status="login expired" /> : null}
                  {a ? <ModelSwitch agent={a} providers={providers} onSet={onSet} onSignedOut={onSignedOut} /> : null}
                </div>
                {(() => {
                  const lines = [r.lines.today, r.lines["7d"], r.lines["30d"]];
                  const hasFlag = lines.some((l) => l?.ranMismatch24h !== undefined);
                  const mismatch = lines.some((l) => l?.ranMismatch24h === true);
                  const flagged = lines.find((l) => l?.ranMismatch24h === true && l.ranModel);
                  const shown = flagged ?? (r.lines.today?.ranModel ? r.lines.today : r.lines["7d"]?.ranModel ? r.lines["7d"] : r.lines["30d"]?.ranModel ? r.lines["30d"] : undefined);
                  if (!shown?.ranModel) return null;
                  // #454: the server's last-24h flag decides the Agents overview flag; an older server falls back to today's range.
                  const ranDiffers = hasFlag ? mismatch : r.lines.today?.ranDiffers === true;
                  return <div className="ov-ran"><RanModel line={{ ranModel: shown.ranModel, ranDiffers }} set={a?.model} testId={`overview-ran-${r.key}`} /></div>;
                })()}
                {/* Next 2 a11y: the sparkline sits beside the <dl>, not in it (a <dl> holds only dt/dd groups; axe definition-list). */}
                <div className="ov-use">
                <dl className="ov-usage" data-testid={`overview-usage-${r.key}`}>
                  {USAGE_RANGES.map((x) => {
                    const l = r.lines[x];
                    return (
                      <div key={x} className="ov-range" data-testid={`overview-usage-${r.key}-${x}`}>
                        <dt>{USAGE_TEXT.ranges[x]}</dt>
                        <dd>{l ? <><span className="ov-total">{totalTokensText(l.legacyTokens, l.estTurns)}</span> <span className="ov-priced" title={USAGE_TEXT.pricedHint}>{USAGE_TEXT.priced} {compact(l.pricedTokens)}<span className="sr-only" data-testid="ov-priced-hint"> ({USAGE_TEXT.pricedHint})</span></span></> : "—"}</dd>
                      </div>
                    );
                  })}
                </dl>
                {week?.daily?.length ? <div className="ov-spark"><Sparkline days={week.daily} label={tr("overview.sparkLabel", { name: r.name })} /></div> : null}
                </div>
                <div className="ov-work" data-testid={`overview-work-${r.key}`}><span className="ov-work-h">{tr("overview.work")}</span> {workText(work, r.key, tr)}</div>
                {senseText(work, r.key, tr)}
              </li>
            );
          })}
        </ul>
      ) : null}
    </section>
  );
}
