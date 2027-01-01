// byo-agents §9.7 [automapal-orcie-fe-3]: the status card of an external agent's open claim, shown beside the typing line.
// "task 3f9c1a2b" (the claim id's first 8 characters), the total time and the time on the current step, and "waiting for the
// session" with the queue behind it; "waiting for the owner" (an open ask_owner) and "offline, reconnecting" (#1631 gap 5). Both start times are the server's (the claim and its step, kept across a restart); the
// card only counts from them, so a reloaded page shows the same times. It is not a live region: the times tick every second,
// and the typing line's polite status already says who is working.
import { useEffect, useState } from "react";
import { t, useT } from "./i18n";
import type { ExternalCardView } from "./stream-state";

/** "12 s", "3 min", "2 h 5 min" from `fromIso` to `now`; empty without a time. A server clock ahead of this one counts as 0. */
export function cardTime(fromIso: string | undefined, now: number): string {
  if (!fromIso) return "";
  const at = Date.parse(fromIso);
  if (!Number.isFinite(at)) return "";
  const s = Math.max(0, Math.floor((now - at) / 1000));
  if (s < 60) return t("externalCard.s", { n: s });
  const min = Math.floor(s / 60);
  if (min < 60) return t("externalCard.min", { n: min });
  return t("externalCard.h", { h: Math.floor(min / 60), m: min % 60 });
}

/**
 * byo-agents §9.5 [automapal-orcie-fe-3]: whole minutes with no progress on a stalled claim, from `progressAt` (else the claim's
 * start). At least 1: the server marks a claim stalled only after stallMinutes (1 or more), so a clock behind the server's still
 * reads sensibly.
 */
export function stalledMinutes(c: ExternalCardView, now: number): number {
  const at = Date.parse(c.progressAt ?? c.claimAt ?? "");
  return Math.max(1, Number.isFinite(at) ? Math.floor((now - at) / 60_000) : 1);
}

export function ExternalCards({ cards, names }: { cards: Readonly<Record<string, ExternalCardView>>; names: Readonly<Record<string, string>> }) {
  const tr = useT();
  const ids = Object.keys(cards).sort((a, b) => (names[a] ?? a).localeCompare(names[b] ?? b));
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (ids.length === 0) return;
    setNow(Date.now());
    const tick = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(tick);
  }, [ids.length > 0]); // eslint-disable-line react-hooks/exhaustive-deps
  if (ids.length === 0) return null;
  return (
    <ul className="external-cards" data-testid="room-external-cards">
      {ids.map((id) => {
        const c = cards[id]!;
        const name = names[id] ?? id; // plain text
        const total = cardTime(c.claimAt, now), onStep = cardTime(c.stepAt, now);
        return (
          <li key={id} className="external-card" data-testid="room-external-card" data-agent={id} data-claim={c.claimId}>
            <span className="external-card-name">{name}</span>{" "}
            <span data-testid="room-external-card-task">{tr("externalCard.task", { id: c.claimId.slice(0, 8) })}</span>
            {total ? <> · <span data-testid="room-external-card-total">{tr("externalCard.total", { time: total })}</span></> : null}
            {c.step ? <> · <span data-testid="room-external-card-step">{c.step}</span>
              {onStep ? <> <span data-testid="room-external-card-step-time">{tr("externalCard.stepTime", { time: onStep })}</span></> : null}</> : null}
            {c.waiting ? <> · <span data-testid="room-external-card-waiting">{tr("externalCard.waiting")}</span>
              {c.waiting.queued > 0 ? <> <span data-testid="room-external-card-queued">{tr("externalCard.queued", { count: c.waiting.queued })}</span></> : null}</> : null}
            {c.owner ? <> · <span data-testid="room-external-card-owner">{tr("externalCard.owner")}</span></> : null}
            {c.offline ? <> · <span className="external-card-offline" data-testid="room-external-card-offline">{tr("externalCard.offline")}</span></> : null}
            {c.stalled ? <> · <span className="external-card-stalled" data-testid="room-external-card-stalled">{tr("externalCard.stalled", { n: stalledMinutes(c, now) })}</span></> : null}
          </li>
        );
      })}
    </ul>
  );
}
