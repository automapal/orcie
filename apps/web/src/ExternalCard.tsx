// byo-agents §9.7 [automapal-orcie-fe-3]: the status card of an external agent's open claim, shown beside the typing line.
// "task 3f9c1a2b" (the claim id's first 8 characters), the total time and the time on the current step, and "waiting for the
// session" with the queue behind it; "waiting for the owner" (an open ask_owner) and "offline, reconnecting" (#1631 gap 5). Both start times are the server's (the claim and its step, kept across a restart); the
// card only counts from them, so a reloaded page shows the same times. It is not a live region: the times tick every second,
// and the typing line's polite status already says who is working.
// #1631 gap 6 [automapal-orcie-fe-3]: the card names its state (working, waiting, stalled, offline, blocked, done). While the
// agent is blocked (Pause all, paused, over a limit) or offline (its program not connected) the card stays and says why; the
// one sr-only status line announces only those two. When the agent answers, the card folds to "done": a disclosure button shows
// the steps it published, each with its status, time and publicNote (plain text, already redacted by the server).
import { useEffect, useId, useState } from "react";
import { t, useT } from "./i18n";
import type { ExternalCardView } from "./stream-state";
import { EXTERNAL_CONNECTED_MS } from "./status";

/** Why an agent's card is held: blocked by the owner or a limit, or offline. */
export type ExternalCardHold = { readonly kind: "blocked"; readonly why: "pause" | "paused" | "tokens" | "actions" } | { readonly kind: "offline" };
export type ExternalCardState = "working" | "waiting" | "stalled" | "offline" | "blocked" | "done";

/** The state the card names, most telling first: done > blocked > offline > stalled > waiting > working. */
export function cardState(c: ExternalCardView, hold: ExternalCardHold | undefined): ExternalCardState {
  if (c.done) return "done";
  if (hold) return hold.kind;
  if (c.offline) return "offline"; // #1631 gap 5 [automapal-orcie-fe-2]: the server saw its connector's heartbeat stop
  if (c.stalled) return "stalled";
  if (c.waiting || c.owner) return "waiting";
  return "working";
}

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

/** What the app knows of an agent for its card: external agents carry `lastSeenAt`; the owner sees `paused` and `overLimit`. */
export interface CardAgent { readonly id: string; readonly kind?: string; readonly lastSeenAt?: string; readonly paused?: true; readonly overLimit?: "tokens" | "actions" }

/** Why the owner or a limit blocks this agent now (Pause all, paused, over a limit), if anything does. */
export function cardBlock(agents: readonly CardAgent[], pauseAll: boolean, id: string): "pause" | "paused" | "tokens" | "actions" | undefined {
  const a = agents.find((x) => x.id === id);
  return pauseAll ? "pause" : a?.paused ? "paused" : a?.overLimit;
}

/**
 * #1631 gap 6: the cards a conversation shows and why any is held. A card shows while its agent's typing line is live, once it
 * is done, and while the agent is blocked (Pause all, paused, over a limit) or offline. Offline is a live card whose typing line
 * timed out, with nothing heard from the agent for EXTERNAL_CONNECTED_MS. A card whose line the server turned off (`off`) shows
 * only while the agent is blocked: the off came from the agent's own call (a release, NO_REPLY, a renewal refused because it is
 * blocked), so it was connected then. An off card that is not blocked, by an agent list read after the off, has lapsed, and the
 * app drops it (lapsedOffCards), so a Pause all or a disconnect later does not bring it back.
 */
export function visibleCards(all: Readonly<Record<string, ExternalCardView>>, agents: readonly CardAgent[], pauseAll: boolean, typing: readonly string[], now: number): { cards: Record<string, ExternalCardView>; holds: Record<string, ExternalCardHold> } {
  const cards: Record<string, ExternalCardView> = {}, holds: Record<string, ExternalCardHold> = {};
  for (const [id, c] of Object.entries(all)) {
    const live = typing.includes(id) && !c.off;
    if (c.done) { cards[id] = c; continue; }
    const a = agents.find((x) => x.id === id);
    const why = cardBlock(agents, pauseAll, id);
    let hold: ExternalCardHold | undefined = why ? { kind: "blocked", why } : undefined;
    if (!hold && !live && !c.off && a?.kind === "external") {
      const seen = Math.max(...[a.lastSeenAt, c.progressAt, c.stepAt, c.claimAt].map((v) => (v ? Date.parse(v) : NaN)).filter(Number.isFinite), -Infinity);
      if (!(now - seen <= EXTERNAL_CONNECTED_MS)) hold = { kind: "offline" };
    }
    if (hold) holds[id] = hold;
    if (live || hold) cards[id] = c;
  }
  return { cards, holds };
}

/**
 * #1631 gap 6: the off cards, in every conversation, whose agent is not blocked now: their claim has lapsed. Only a card turned
 * off at or before `readFrom` counts: the agent list and Pause all are known to be fresh only from a read started after the off
 * event (a pause or a limit reaches the list later than the off, #8502).
 */
export function lapsedOffCards(all: Readonly<Record<string, Readonly<Record<string, ExternalCardView>>>> | undefined, agents: readonly CardAgent[], pauseAll: boolean, readFrom: number): { conversationId: string; agentId: string }[] {
  const out: { conversationId: string; agentId: string }[] = [];
  for (const [conversationId, here] of Object.entries(all ?? {}))
    for (const [agentId, c] of Object.entries(here))
      if (c.off && !c.done && (c.offEvent ?? 0) <= readFrom && !cardBlock(agents, pauseAll, agentId)) out.push({ conversationId, agentId });
  return out;
}

/** The newest event that turned a card off and is not done (0 if none): the app reads the agents again once it is past. */
export function newestOffEvent(all: Readonly<Record<string, Readonly<Record<string, ExternalCardView>>>> | undefined): number {
  let n = 0;
  for (const here of Object.values(all ?? {})) for (const c of Object.values(here)) if (c.off && !c.done) n = Math.max(n, c.offEvent ?? 0);
  return n;
}

export function ExternalCards({ cards, names, holds = {} }: { cards: Readonly<Record<string, ExternalCardView>>; names: Readonly<Record<string, string>>; holds?: Readonly<Record<string, ExternalCardHold>> }) {
  const tr = useT();
  const ids = Object.keys(cards).sort((a, b) => (names[a] ?? a).localeCompare(names[b] ?? b));
  const [now, setNow] = useState(() => Date.now());
  const ticking = ids.some((id) => !cards[id]!.done);
  useEffect(() => {
    if (!ticking) return;
    setNow(Date.now());
    const tick = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(tick);
  }, [ticking]);
  if (ids.length === 0) return null;
  const held = ids.filter((id) => !cards[id]!.done && holds[id]);
  return (
    <>
      <ul className="external-cards" data-testid="room-external-cards">
        {ids.map((id) => <Card key={id} id={id} c={cards[id]!} name={names[id] ?? id} hold={holds[id]} now={now} />)}
      </ul>
      <p className="sr-only" role="status" data-testid="room-external-card-announce">
        {held.map((id) => tr("externalCard.announce", { name: names[id] ?? id, state: tr(`externalCard.state.${holds[id]!.kind}`) })).join(". ")}
      </p>
    </>
  );
}

function Card({ id, c, name, hold, now }: { id: string; c: ExternalCardView; name: string; hold: ExternalCardHold | undefined; now: number }) {
  const tr = useT();
  const [open, setOpen] = useState(false);
  const stepsId = `${useId()}-steps`;
  const state = cardState(c, hold);
  const label = <span className={`external-card-state external-card-state-${state}`} data-testid="room-external-card-state">{tr(`externalCard.state.${state}`)}</span>;
  if (c.done) {
    const took = cardTime(c.claimAt, Date.parse(c.done.at));
    const n = c.done.steps.length;
    return (
      <li className="external-card" data-testid="room-external-card" data-agent={id} data-claim={c.claimId} data-state={state}>
        <span className="external-card-name">{name}</span> {label}
        {took ? <> <span data-testid="room-external-card-total">{tr("externalCard.doneIn", { time: took })}</span></> : null}
        {n > 0 ? <>{" "}
          <button type="button" className="external-card-fold" data-testid="room-external-card-fold" aria-expanded={open} aria-controls={stepsId} onClick={() => setOpen((v) => !v)}>
            {tr(open ? "externalCard.fold.hide" : "externalCard.fold.show", { count: String(n) })}
          </button>
          <ol id={stepsId} className="external-card-steps" data-testid="room-external-card-steps" hidden={!open}>
            {c.done.steps.map((s, i) => (
              <li key={i} data-status={s.status}>
                {s.step} · {tr(`msg.step.${s.status}`)}{s.ms !== undefined ? ` · ${Math.round(s.ms / 100) / 10} s` : ""}
                {s.publicNote ? <> — <span data-testid="room-external-card-note">{s.publicNote}</span></> : null}
              </li>
            ))}
          </ol></> : null}
      </li>
    );
  }
  const total = cardTime(c.claimAt, now), onStep = cardTime(c.stepAt, now);
  return (
    <li className="external-card" data-testid="room-external-card" data-agent={id} data-claim={c.claimId} data-state={state}>
      <span className="external-card-name">{name}</span> {label}{" "}
      <span data-testid="room-external-card-task">{tr("externalCard.task", { id: c.claimId.slice(0, 8) })}</span>
      {total ? <> · <span data-testid="room-external-card-total">{tr("externalCard.total", { time: total })}</span></> : null}
      {c.step ? <> · <span data-testid="room-external-card-step">{c.step}</span>
        {onStep ? <> <span data-testid="room-external-card-step-time">{tr("externalCard.stepTime", { time: onStep })}</span></> : null}</> : null}
      {c.waiting ? <> · <span data-testid="room-external-card-waiting">{tr("externalCard.waiting")}</span>
        {c.waiting.queued > 0 ? <> <span data-testid="room-external-card-queued">{tr("externalCard.queued", { count: c.waiting.queued })}</span></> : null}</> : null}
      {c.owner ? <> · <span data-testid="room-external-card-owner">{tr("externalCard.owner")}</span></> : null}
      {c.stalled ? <> · <span className="external-card-stalled" data-testid="room-external-card-stalled">{tr("externalCard.stalled", { n: stalledMinutes(c, now) })}</span></> : null}
      {hold?.kind === "blocked" ? <> · <span className="external-card-hold" data-testid="room-external-card-blocked">{tr(`externalCard.blocked.${hold.why}`)}</span></> : null}
      {hold?.kind === "offline" ? <> · <span className="external-card-hold" data-testid="room-external-card-offline">{tr("externalCard.offline")}</span></> : null}
      {!hold && c.offline ? <> · <span className="external-card-hold" data-testid="room-external-card-offline">{tr("externalCard.reconnecting")}</span></> : null}
    </li>
  );
}
