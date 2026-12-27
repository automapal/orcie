// D120: Settings → Usage, owners only. Who used which agent: turns, tokens and an estimated cost per person and per agent, for
// today, 7 days or 30 days (UTC days). Each row opens the other split (a person's agents, an agent's people).
// #375: both token totals are shown (Legacy-style and Priced) and each open detail row shows the four buckets (uncached input,
// cache write, cache read, output). Counts only: the server keeps no text for this. Phones show the tables as cards.
import { Fragment, useCallback, useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import { modelLabel } from "./ResourcesDialog";
import { SignedOutError, type Api, type UsageLine, type UsageModel, type UsagePair, type UsageReport } from "./api";
import { USAGE_RANGES, type ProviderAccount, type UsageRange } from "./contract";
import { t, useT } from "./i18n";

// D140: every word is read from the catalogs when asked, so it follows the chosen language.
export const USAGE_TEXT = {
  get title() { return t("settings.usage.title"); },
  get intro() { return t("settings.usage.intro"); },
  ranges: Object.defineProperties({} as Record<UsageRange, string>, Object.fromEntries((["today", "7d", "30d"] as const).map((r) => [r, { enumerable: true, get: () => t(`settings.usage.range.${r}` as const) }]))) as Record<UsageRange, string>,
  since: (day: string) => t("settings.usage.since", { day }),
  get empty() { return t("settings.usage.empty"); },
  get failed() { return t("settings.usage.failed"); },
  note: (date: string) => t("settings.usage.note", { date }),
  get person() { return t("settings.usage.person"); },
  get agent() { return t("settings.usage.agent"); },
  get turns() { return t("settings.usage.turns"); },
  get legacy() { return t("settings.usage.legacy"); },
  get priced() { return t("settings.usage.priced"); },
  get formula() { return t("settings.usage.formula"); },
  get legacyHint() { return t("settings.usage.legacyHint"); },
  get pricedHint() { return t("settings.usage.pricedHint"); },
  get uncachedInput() { return t("settings.usage.uncachedInput"); },
  get cacheWrite() { return t("settings.usage.cacheWrite"); },
  get cacheRead() { return t("settings.usage.cacheRead"); },
  get output() { return t("settings.usage.output"); },
  buckets: (name: string) => t("settings.usage.buckets", { name }),
  get cost() { return t("settings.usage.cost"); },
  account: (account: string) => t("settings.usage.account", { account }),
};

/** #454: the model that ran, and whether it is not the set one: the server's verdict (`ranDiffers`, aliases normalised); no flag without a set model to name. */
export function ranModelOf(l: { ranModel?: string | undefined; ranDiffers?: boolean | undefined } | undefined, set: string | undefined): { ran: string; differs: boolean } | undefined {
  return l?.ranModel ? { ran: l.ranModel, differs: l.ranDiffers === true && !!set } : undefined;
}
/** #454: "Ran X" and, when it is not the set model, a flag naming both the set and the ran model. */
export function RanModel({ line, set, testId }: { line: { ranModel?: string | undefined; ranDiffers?: boolean | undefined } | undefined; set: string | undefined; testId: string }) {
  const tr = useT();
  const r = ranModelOf(line, set);
  if (!r) return null;
  return (
    <span className="ran-model" data-testid={testId}>
      {r.differs
        ? <span className="tag ran-differs" role="note" data-testid={`${testId}-differs`}>{tr("usage.ranDiffers", { set: modelLabel(set!), ran: modelLabel(r.ran) })}</span>
        : <span className="ran-model-name">{tr("usage.ran", { model: modelLabel(r.ran) })}</span>}
    </span>
  );
}
/** #454: the tokens of each model that actually ran for this agent, most tokens first as the server sends them. */
export function RanModels({ models, name }: { models: readonly UsageModel[] | undefined; name: string }) {
  const tr = useT();
  if (!models || models.length === 0) return null;
  return (
    <ul className="usage-models" data-testid="usage-agents-models" aria-label={tr("settings.usage.modelsLabel", { name })}>
      {models.map((m) => (
        <li key={`${m.providerId ?? ""}\u0000${m.model}`} data-testid="usage-agents-model" data-model={m.model}>
          <span className="usage-model-name">{modelLabel(m.model)}</span>
          <span className="usage-model-tokens" data-testid="usage-agents-model-tokens" title={tr("settings.usage.pricedHint")}>{tr("settings.usage.modelTokens", { tokens: compact(m.tokens.pricedTokens) })}</span>
        </li>
      ))}
    </ul>
  );
}

/** 1234 → "1.2k", 2_500_000 → "2.5M". */
export function compact(n: number): string {
  if (n < 1000) return String(n);
  if (n < 1_000_000) return `${(n / 1000).toFixed(n < 10_000 ? 1 : 0).replace(/\.0$/, "")}k`;
  return `${(n / 1_000_000).toFixed(n < 10_000_000 ? 1 : 0).replace(/\.0$/, "")}M`;
}
/** #375: a token total, marked "est." when some turns were estimated from text length. */
export function totalTokensText(n: number, estTurns: number): string {
  return compact(n) + (estTurns > 0 ? t("settings.usage.est") : "");
}
/** D120: a cost from estimated tokens is marked "est." too. */
export function costText(l: { costUsd?: number | null; included?: boolean; estTurns?: number }): string {
  const est = (l.estTurns ?? 0) > 0 ? t("settings.usage.est") : "";
  const money = l.costUsd === undefined ? undefined : l.costUsd === null ? t("settings.usage.noPrice") : (l.costUsd < 0.01 && l.costUsd > 0 ? t("settings.usage.underCent") : `$${l.costUsd.toFixed(2)}`) + est;
  if (money && l.included) return t("settings.usage.plusIncluded", { money });
  return money ?? (l.included ? t("settings.usage.included") : "—");
}

export function UsageSection({ api, onSignedOut, setModels }: { api: Api; onSignedOut: () => void; /** #454: each agent's set model by id, to flag a turn that ran on another. */ setModels?: ReadonlyMap<string, string> | undefined }) {
  const tr = useT();
  const [range, setRange] = useState<UsageRange>("today");
  const [report, setReport] = useState<UsageReport | undefined | null>(null); // null: not answered yet; undefined: failed
  // #911: a reload keeps the last answer shown (marked busy) under the loading line, so the rows are not taken away and a
  // focused name button keeps its focus instead of dropping it to the page. [automapal-orcie-fe]
  const [loading, setLoading] = useState(true);
  const [open, setOpen] = useState<string | undefined>(undefined);
  const [accountLabels, setAccountLabels] = useState<Readonly<Record<string, string>>>({});
  // #226 [automapal-orcie-frontend]: ids from useId, and Retry hands focus to the chosen range. The range is always shown, so
  // Retry focuses it at once, before the loading render takes Retry away (waiting for that render raced: focus fell to the page).
  const id = useId();
  const [attempt, setAttempt] = useState(0);
  // #278 [automapal-orcie-frontend]: an always-mounted status says what an answer holds once it comes (the loading line is
  // removed then, and a quiet aria-busy change is not read), so a range change ends in words, not silence.
  const [said, setSaid] = useState("");
  const load = useCallback((r: UsageRange) => {
    let live = true;
    setLoading(true); setSaid("");
    Promise.resolve().then(() => api.usage(r)).then((v) => {
      if (!live) return;
      setReport(v); setLoading(false);
      setSaid(v.people.length === 0 && v.agents.length === 0 ? USAGE_TEXT.empty
        : t("settings.usage.shown", { range: USAGE_TEXT.ranges[r], people: String(v.people.length), agents: String(v.agents.length) }));
    }, (e) => {
      if (!live) return;
      setLoading(false);
      if (e instanceof SignedOutError) onSignedOut(); else setReport(undefined);
    });
    return () => { live = false; };
  }, [api, onSignedOut]);
  useEffect(() => load(range), [load, range, attempt]);

  // #474 slice 2: an agent usage row carries the provider account id; read the provider's account labels (one request per
  // provider) so the row names the account in words. A failed or absent accounts route leaves the id / Default. [automapal-orcie-fe-4]
  useEffect(() => {
    const rows = report?.agents.filter((a) => a.providerAccountId && a.ranProviderId) ?? [];
    const loadAccounts = (api as { providerAccounts?: (providerId: string) => Promise<readonly ProviderAccount[]> }).providerAccounts;
    if (rows.length === 0 || typeof loadAccounts !== "function") { setAccountLabels((cur) => (Object.keys(cur).length === 0 ? cur : {})); return; }
    const pids = [...new Set(rows.map((a) => a.ranProviderId!))];
    let live = true;
    Promise.all(pids.map(async (pid) => [pid, await loadAccounts.call(api, pid).catch((e: unknown) => {
      if (live && e instanceof SignedOutError) onSignedOut();
      return [] as readonly ProviderAccount[];
    })] as const)).then((entries) => {
      if (!live) return;
      const map: Record<string, string> = {};
      for (const [pid, accounts] of entries) for (const a of accounts) map[`${pid}\u0000${a.id}`] = a.label;
      setAccountLabels(map);
    });
    return () => { live = false; };
  }, [api, onSignedOut, report]);

  const accountLabel = (r: UsageLine): string | undefined => {
    if (!r.providerAccountId) return undefined;
    const label = r.ranProviderId ? accountLabels[`${r.ranProviderId}\u0000${r.providerAccountId}`] : undefined;
    return label ?? (r.providerAccountId === "default" ? tr("settings.usage.defaultAccount") : r.providerAccountId);
  };
  const names = (rows: readonly UsageLine[]) => new Map(rows.map((r) => [r.key, r.name]));
  // Next 2 (a11y): the range is one radio group, so it is one tab stop (the chosen range) and the arrow keys, Home and End move
  // the choice and the focus along it, as a radio group does. [automapal-orcie-fe]
  const radios = useRef<Partial<Record<UsageRange, HTMLButtonElement | null>>>({});
  const pick = (r: UsageRange) => { setOpen(undefined); setRange(r); };
  const onRangeKey = (e: KeyboardEvent<HTMLButtonElement>) => {
    const i = USAGE_RANGES.indexOf(range), n = USAGE_RANGES.length;
    const to = { ArrowRight: i + 1, ArrowDown: i + 1, ArrowLeft: i - 1, ArrowUp: i - 1, Home: 0, End: n - 1 }[e.key];
    if (to === undefined || e.altKey || e.ctrlKey || e.metaKey) return;
    e.preventDefault();
    const next = USAGE_RANGES[(to + n) % n]!;
    if (next !== range) pick(next);
    radios.current[next]?.focus();
  };
  return (
    <section className="usage-section" data-testid="usage-section" aria-labelledby={`${id}-title`}>
      <h2 id={`${id}-title`}>{USAGE_TEXT.title}</h2>
      <p className="admin-sub">{USAGE_TEXT.intro}</p>
      <div className="seg usage-range" role="radiogroup" aria-label={tr("settings.usage.rangeLabel")}>
        {USAGE_RANGES.map((r) => (
          <button key={r} ref={(el) => { radios.current[r] = el; }} type="button" role="radio" aria-checked={range === r} tabIndex={range === r ? 0 : -1}
            data-testid={`usage-range-${r}`} onClick={() => pick(r)} onKeyDown={onRangeKey}>{USAGE_TEXT.ranges[r]}</button>
        ))}
      </div>
      <p className="sr-only" role="status" data-testid="usage-result">{said}</p>
      {loading ? <p className="admin-sub" role="status" data-testid="usage-loading">{tr("settings.usage.loading")}</p> : null}
      {report === null ? null
        : report === undefined ? (loading ? null : <p className="error" role="alert" data-testid="usage-error">{USAGE_TEXT.failed} <button type="button" className="link" data-testid="usage-retry" onClick={() => { radios.current[range]?.focus(); setAttempt((n) => n + 1); }}>{tr("common.retry")}</button></p>)
        : (
          <div className="usage-report" aria-busy={loading}>
            {report.since ? <p className="admin-sub" data-testid="usage-since">{USAGE_TEXT.since(report.since)}</p> : null}
            {report.people.length === 0 && report.agents.length === 0 ? <p className="admin-sub" data-testid="usage-empty">{USAGE_TEXT.empty}</p> : (
              <>
                <p className="admin-sub usage-formula" id={`${id}-formulas`} data-testid="usage-formulas">{USAGE_TEXT.formula}</p>
                <UsageTable title={tr("settings.usage.byPerson")} testId="usage-people" first={USAGE_TEXT.person} rows={report.people} open={open} prefix="p:" setOpen={setOpen} formulas={`${id}-formulas`}
                  detail={(key) => report.pairs.filter((x) => x.person === key)} detailName={(p) => names(report.agents).get(p.agent) ?? p.agent} />
                <UsageTable title={tr("settings.usage.byAgent")} testId="usage-agents" first={USAGE_TEXT.agent} rows={report.agents} open={open} prefix="a:" setOpen={setOpen} formulas={`${id}-formulas`} setModels={setModels}
                  detail={(key) => report.pairs.filter((x) => x.agent === key)} detailName={(p) => names(report.people).get(p.person) ?? p.person} accountLabel={accountLabel} />
              </>
            )}
            <p className="admin-sub" data-testid="usage-note">{USAGE_TEXT.note(report.pricesDate)}</p>
          </div>
        )}
    </section>
  );
}

function UsageTable({ title, testId, first, rows, open, prefix, setOpen, formulas, detail, detailName, accountLabel, setModels }: {
  title: string; formulas: string; testId: string; first: string; rows: readonly UsageLine[]; open: string | undefined; prefix: string;
  setOpen: (k: string | undefined) => void; detail: (key: string) => readonly UsagePair[]; detailName: (p: UsagePair) => string;
  accountLabel?: ((r: UsageLine) => string | undefined) | undefined; setModels?: ReadonlyMap<string, string> | undefined;
}) {
  const titleId = useId();
  // #278 [automapal-orcie-frontend]: a name button says what it opens (its name stays the visible name) and controls the
  // detail rows it shows.
  const openHint = `${titleId}-open`;
  return (
    <div className="usage-block">
      <h3 id={titleId}>{title}</h3>
      <span className="sr-only" id={openHint}>{t(first === USAGE_TEXT.person ? "settings.usage.openPerson" : "settings.usage.openAgent")}</span>
      <table className="usage-table" data-testid={testId} aria-labelledby={titleId}>
        <thead><tr>
          <th scope="col">{first}</th><th scope="col">{USAGE_TEXT.turns}</th>
          <th scope="col" title={USAGE_TEXT.legacyHint} aria-describedby={formulas}>{USAGE_TEXT.legacy}</th>
          <th scope="col" title={USAGE_TEXT.pricedHint} aria-describedby={formulas}>{USAGE_TEXT.priced}</th>
          <th scope="col">{USAGE_TEXT.cost}</th>
        </tr></thead>
        <tbody>
          {rows.map((r, ri) => {
            const id = prefix + r.key, isOpen = open === id, pairs = isOpen ? detail(r.key) : [];
            const rowId = (i: number) => `${titleId}-${ri}-${i}`; // indexes: a key may hold a space
            return (
              <Fragment key={r.key}>
                <tr data-testid={`${testId}-row`}>
                  <th scope="row" data-label={first}>
                    <div className="usage-who">
                      <button type="button" className="link usage-open" aria-expanded={isOpen} aria-describedby={openHint}
                        aria-controls={isOpen && pairs.length > 0 ? pairs.flatMap((_, i) => [rowId(i), `${rowId(i)}-b`]).join(" ") : undefined} data-testid={`${testId}-open`} onClick={() => setOpen(isOpen ? undefined : id)}
                        onKeyDown={(e) => { if (e.key === "Escape" && isOpen) { e.preventDefault(); setOpen(undefined); } }}>{r.name}</button>
                      {(() => { const acct = accountLabel?.(r); return acct ? <span className="usage-account" data-testid="usage-account">{USAGE_TEXT.account(acct)}</span> : null; })()}
                      {setModels ? <RanModel line={r} set={setModels.get(r.key)} testId={`${testId}-ran`} /> : null}
                      <RanModels models={r.models} name={r.name} />
                    </div>
                  </th>
                  <td data-label={USAGE_TEXT.turns}>{r.turns}</td>
                  <td data-label={USAGE_TEXT.legacy}>{totalTokensText(r.legacyTokens, r.estTurns)}</td>
                  <td data-label={USAGE_TEXT.priced}>{totalTokensText(r.pricedTokens, r.estTurns)}</td>
                  <td data-label={USAGE_TEXT.cost}>{costText(r)}</td>
                </tr>
                {isOpen ? pairs.map((p, i) => (
                  <Fragment key={`${p.person}/${p.agent}`}>
                    <tr className="usage-detail" id={rowId(i)} data-testid={`${testId}-detail`}>
                      <th scope="row" data-label={first === USAGE_TEXT.person ? USAGE_TEXT.agent : USAGE_TEXT.person}>{detailName(p)}</th>
                      <td data-label={USAGE_TEXT.turns}>{p.turns}</td>
                      <td data-label={USAGE_TEXT.legacy}>{totalTokensText(p.legacyTokens, p.estTurns)}</td>
                      <td data-label={USAGE_TEXT.priced}>{totalTokensText(p.pricedTokens, p.estTurns)}</td>
                      <td data-label={USAGE_TEXT.cost}>{costText(p)}</td>
                    </tr>
                    <tr className="usage-detail usage-buckets" id={`${rowId(i)}-b`} data-testid={`${testId}-buckets`}>
                      <td colSpan={5}>
                        <dl className="usage-bucket-list" aria-label={USAGE_TEXT.buckets(detailName(p))}>
                          <div><dt>{USAGE_TEXT.uncachedInput}</dt><dd>{compact(p.inputTokens)}</dd></div>
                          <div><dt>{USAGE_TEXT.cacheWrite}</dt><dd>{compact(p.cacheWriteTokens)}</dd></div>
                          <div><dt>{USAGE_TEXT.cacheRead}</dt><dd>{compact(p.cacheReadTokens)}</dd></div>
                          <div><dt>{USAGE_TEXT.output}</dt><dd>{compact(p.outputTokens)}</dd></div>
                        </dl>
                      </td>
                    </tr>
                  </Fragment>
                )) : null}
              </Fragment>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
