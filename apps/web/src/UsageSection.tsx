// D120: Settings → Usage, owners only. Who used which agent: turns, tokens and an estimated cost per person and per agent, for
// today, 7 days or 30 days (UTC days). Each row opens the other split (a person's agents, an agent's people). Counts only:
// the server keeps no text for this. Phones show the tables as cards.
import { Fragment, useCallback, useEffect, useState } from "react";
import { SignedOutError, type Api, type UsageLine, type UsagePair, type UsageReport } from "./api";
import { USAGE_RANGES, type UsageRange } from "./contract";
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
  get tokens() { return t("settings.usage.tokens"); },
  get cost() { return t("settings.usage.cost"); },
};

/** 1234 → "1.2k", 2_500_000 → "2.5M". */
export function compact(n: number): string {
  if (n < 1000) return String(n);
  if (n < 1_000_000) return `${(n / 1000).toFixed(n < 10_000 ? 1 : 0).replace(/\.0$/, "")}k`;
  return `${(n / 1_000_000).toFixed(n < 10_000_000 ? 1 : 0).replace(/\.0$/, "")}M`;
}
export function tokensText(l: { inputTokens: number; outputTokens: number; estTurns: number }): string {
  return t("settings.usage.tokensText", { in: compact(l.inputTokens), out: compact(l.outputTokens) }) + (l.estTurns > 0 ? t("settings.usage.est") : "");
}
/** D120: a cost from estimated tokens is marked "est." too. */
export function costText(l: { costUsd?: number | null; included?: boolean; estTurns?: number }): string {
  const est = (l.estTurns ?? 0) > 0 ? t("settings.usage.est") : "";
  const money = l.costUsd === undefined ? undefined : l.costUsd === null ? t("settings.usage.noPrice") : (l.costUsd < 0.01 && l.costUsd > 0 ? t("settings.usage.underCent") : `$${l.costUsd.toFixed(2)}`) + est;
  if (money && l.included) return t("settings.usage.plusIncluded", { money });
  return money ?? (l.included ? t("settings.usage.included") : "—");
}

export function UsageSection({ api, onSignedOut }: { api: Api; onSignedOut: () => void }) {
  const tr = useT();
  const [range, setRange] = useState<UsageRange>("today");
  const [report, setReport] = useState<UsageReport | undefined | null>(null); // null: loading; undefined: failed
  const [open, setOpen] = useState<string | undefined>(undefined);
  const load = useCallback((r: UsageRange) => {
    let live = true;
    setReport(null);
    Promise.resolve().then(() => api.usage(r)).then((v) => { if (live) setReport(v); }, (e) => { if (!live) return; if (e instanceof SignedOutError) onSignedOut(); else setReport(undefined); });
    return () => { live = false; };
  }, [api, onSignedOut]);
  useEffect(() => load(range), [load, range]);

  const names = (rows: readonly UsageLine[]) => new Map(rows.map((r) => [r.key, r.name]));
  return (
    <section className="usage-section" data-testid="usage-section" aria-labelledby="usage-title">
      <h2 id="usage-title">{USAGE_TEXT.title}</h2>
      <p className="admin-sub">{USAGE_TEXT.intro}</p>
      <div className="seg usage-range" role="radiogroup" aria-label={tr("settings.usage.rangeLabel")}>
        {USAGE_RANGES.map((r) => (
          <button key={r} type="button" role="radio" aria-checked={range === r} data-testid={`usage-range-${r}`} onClick={() => { setOpen(undefined); setRange(r); }}>{USAGE_TEXT.ranges[r]}</button>
        ))}
      </div>
      {report === null ? <p className="admin-sub" data-testid="usage-loading">{tr("settings.usage.loading")}</p>
        : report === undefined ? <p className="error" role="alert" data-testid="usage-error">{USAGE_TEXT.failed}</p>
        : (
          <>
            {report.since ? <p className="admin-sub" data-testid="usage-since">{USAGE_TEXT.since(report.since)}</p> : null}
            {report.people.length === 0 && report.agents.length === 0 ? <p className="admin-sub" data-testid="usage-empty">{USAGE_TEXT.empty}</p> : (
              <>
                <UsageTable title={tr("settings.usage.byPerson")} testId="usage-people" first={USAGE_TEXT.person} rows={report.people} open={open} prefix="p:" setOpen={setOpen}
                  detail={(key) => report.pairs.filter((x) => x.person === key)} detailName={(p) => names(report.agents).get(p.agent) ?? p.agent} />
                <UsageTable title={tr("settings.usage.byAgent")} testId="usage-agents" first={USAGE_TEXT.agent} rows={report.agents} open={open} prefix="a:" setOpen={setOpen}
                  detail={(key) => report.pairs.filter((x) => x.agent === key)} detailName={(p) => names(report.people).get(p.person) ?? p.person} />
              </>
            )}
            <p className="admin-sub" data-testid="usage-note">{USAGE_TEXT.note(report.pricesDate)}</p>
          </>
        )}
    </section>
  );
}

function UsageTable({ title, testId, first, rows, open, prefix, setOpen, detail, detailName }: {
  title: string; testId: string; first: string; rows: readonly UsageLine[]; open: string | undefined; prefix: string;
  setOpen: (k: string | undefined) => void; detail: (key: string) => readonly UsagePair[]; detailName: (p: UsagePair) => string;
}) {
  return (
    <div className="usage-block">
      <h3>{title}</h3>
      <table className="usage-table" data-testid={testId}>
        <thead><tr><th scope="col">{first}</th><th scope="col">{USAGE_TEXT.turns}</th><th scope="col">{USAGE_TEXT.tokens}</th><th scope="col">{USAGE_TEXT.cost}</th></tr></thead>
        <tbody>
          {rows.map((r) => {
            const id = prefix + r.key, isOpen = open === id;
            return (
              <Fragment key={r.key}>
                <tr data-testid={`${testId}-row`}>
                  <th scope="row" data-label={first}>
                    <button type="button" className="link usage-open" aria-expanded={isOpen} data-testid={`${testId}-open`} onClick={() => setOpen(isOpen ? undefined : id)}>{r.name}</button>
                  </th>
                  <td data-label={USAGE_TEXT.turns}>{r.turns}</td>
                  <td data-label={USAGE_TEXT.tokens}>{tokensText(r)}</td>
                  <td data-label={USAGE_TEXT.cost}>{costText(r)}</td>
                </tr>
                {isOpen ? detail(r.key).map((p) => (
                  <tr key={`${p.person}/${p.agent}`} className="usage-detail" data-testid={`${testId}-detail`}>
                    <th scope="row" data-label={first === USAGE_TEXT.person ? USAGE_TEXT.agent : USAGE_TEXT.person}>{detailName(p)}</th>
                    <td data-label={USAGE_TEXT.turns}>{p.turns}</td>
                    <td data-label={USAGE_TEXT.tokens}>{tokensText(p)}</td>
                    <td data-label={USAGE_TEXT.cost}>{costText(p)}</td>
                  </tr>
                )) : null}
              </Fragment>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
