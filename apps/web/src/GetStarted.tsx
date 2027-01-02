import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { t, useT, type TKey, type TVars } from "./i18n";
import { rich } from "./i18n/rich";
import type { Api } from "./api";
import type { VmSize } from "./contract";
// First-run path on the home screen (web-ui-parity U12), after `orcie setup`. Each step is checked off from live
// state (agents, rooms, two-factor), never from browser storage, so it is right on any device and after a reload.
// Wording adapted from the earlier Orcie onboarding (D38); plain JSX and CSS classes only.

export interface GetStartedState {
  /** Undefined when the server did not say (two-factor not offered on this setup). */
  readonly twoFactorEnrolled: boolean | undefined;
  /** Claude's sign-in (D59); undefined while unknown or when this Orcie doesn't offer Claude. Used only when `providerSignedIn` is unknown. */
  readonly claudeSignedIn?: boolean | undefined;
  /** Item 5: whether any AI provider is signed in; undefined while unknown or when this Orcie lists none (the fake provider). */
  readonly providerSignedIn?: boolean | undefined;
  /** Item 5: the first chat with an agent (not HR): its name, and how far it got. Undefined until there's an agent to talk to. */
  readonly firstChat?: { readonly agentName: string; readonly stage: FirstChatStage } | undefined;
  /** Agents other than HR. */
  readonly workers: number;
  readonly hasHr: boolean;
  /** Rooms with at least one agent in them. */
  readonly roomsWithAgents: number;
  /** Rooms with at least one message. */
  readonly roomsWithMessages: number;
}

/** none: nothing sent yet; sent: the owner wrote, no answer yet; answered: the agent wrote back after the owner. */
export type FirstChatStage = "none" | "sent" | "answered";

export interface GetStartedActions {
  readonly onSetUpTwoFactor?: (() => void) | undefined;
  readonly onSignInClaude?: (() => void) | undefined;
  /** Item 5: Settings → AI providers (any provider). */
  readonly onOpenProviders?: (() => void) | undefined;
  /** Item 5: open the DM with the first agent. */
  readonly onOpenFirstChat?: (() => void) | undefined;
  readonly onHire?: (() => void) | undefined;
  readonly onNewRoom?: (() => void) | undefined;
  readonly onOpenRoom?: (() => void) | undefined;
  readonly onOpenOrg?: (() => void) | undefined;
}

interface Step { id: string; title: string; detail: string; done: boolean; action?: { label: string; run: () => void } | undefined }

// Item 5 (owner, Phase 1): the guided first run is provider → first agent → first message → its answer, so those come first and
// the highlight walks them in that order; two-factor and rooms follow.
export function stepsFor(s: GetStartedState, a: GetStartedActions, tr: (key: TKey, vars?: TVars) => string = t): Step[] {
  const steps: Step[] = [];
  if (s.providerSignedIn !== undefined) {
    steps.push({ id: "provider", title: tr("gs.provider.title"), detail: tr("gs.provider.detail"),
      done: s.providerSignedIn, action: a.onOpenProviders ? { label: tr("gs.provider.choose"), run: a.onOpenProviders } : a.onSignInClaude ? { label: tr("gs.claude.title"), run: a.onSignInClaude } : undefined });
  } else if (s.claudeSignedIn !== undefined) {
    steps.push({ id: "claude", title: tr("gs.claude.title"), detail: tr("gs.claude.detail"),
      done: s.claudeSignedIn, action: a.onSignInClaude ? { label: tr("gs.claude.title"), run: a.onSignInClaude } : undefined });
  }
  steps.push({ id: "hire", title: tr("gs.hire.title"), detail: s.hasHr ? tr("gs.hire.detail.hr") : tr("gs.hire.detail.noHr"),
    done: s.workers > 0, action: a.onHire ? { label: tr("gs.hire.action"), run: a.onHire } : undefined });
  const chat = s.firstChat;
  const name = chat?.agentName ?? tr("gs.yourAgent");
  const openChat = chat && a.onOpenFirstChat ? a.onOpenFirstChat : undefined;
  steps.push({ id: "hello", title: tr("gs.hello.title", { name }), detail: tr("gs.hello.detail"),
    done: chat !== undefined && chat.stage !== "none",
    action: openChat ? { label: tr("gs.hello.action", { name }), run: openChat } : a.onHire ? { label: tr("gs.hire.action"), run: a.onHire } : undefined });
  steps.push({ id: "answer", title: tr("gs.answer.title", { name }),
    detail: chat?.stage === "sent" ? tr("gs.answer.detail.sent", { name }) : tr("gs.answer.detail"),
    done: chat?.stage === "answered",
    // Commander on 44743cb9: not the same "Message <agent>" as the step before.
    action: openChat ? { label: tr("gs.answer.action", { name }), run: openChat } : a.onHire ? { label: tr("gs.hire.action"), run: a.onHire } : undefined });
  if (s.twoFactorEnrolled !== undefined) {
    steps.push({ id: "twofa", title: tr("gs.twofa.title"), detail: tr("gs.twofa.detail"),
      done: s.twoFactorEnrolled, action: a.onSetUpTwoFactor ? { label: tr("gs.twofa.action"), run: a.onSetUpTwoFactor } : undefined });
  }
  steps.push({ id: "room", title: tr("gs.room.title"), detail: tr("gs.room.detail"),
    done: s.roomsWithAgents > 0, action: a.onNewRoom ? { label: tr("gs.room.action"), run: a.onNewRoom } : undefined });
  steps.push({ id: "message", title: tr("gs.message.title"), detail: tr("gs.message.detail"),
    // Every step has a button (commander on #75): with no room yet, the way there is to make one.
    done: s.roomsWithMessages > 0, action: s.roomsWithAgents > 0 && a.onOpenRoom ? { label: tr("gs.message.action"), run: a.onOpenRoom }
      : a.onNewRoom ? { label: tr("gs.room.action"), run: a.onNewRoom } : undefined });
  return steps;
}

/** How far the checklist is, for the phone's "Get started (1/5)" row in the sidebar (Home itself is the sidebar there). */
export function getStartedProgress(s: GetStartedState): { done: number; total: number } {
  const steps = stepsFor(s, {});
  return { done: steps.filter((x) => x.done).length, total: steps.length };
}

/** #193 gap 2 (Q190) [automapal-orcie-fe-3]: the Docker VM that setup started, with its CPUs, memory and disk, read from GET
 * /api/system/vm. The server gives the size only to a session past two-step sign-in and only while the VM is up ("ok"); otherwise
 * nothing shows. A failed read shows nothing too: the doctor line above and Settings → System say what is wrong. */
export function GsVmSize({ api, onOpenSettings }: { api: Pick<Api, "vmStatus">; onOpenSettings?: (() => void) | undefined }) {
  const tr = useT();
  const [vm, setVm] = useState<VmSize | undefined>(undefined);
  useEffect(() => {
    let alive = true;
    Promise.resolve().then(() => api.vmStatus()).then((s) => { if (alive) setVm(s.state === "ok" ? s.detail?.vm : undefined); }).catch(() => undefined);
    return () => { alive = false; };
  }, [api]);
  if (!vm) return null;
  const gb = (n: number) => tr("settings.vm.gb", { n: Math.round(n * 10) / 10 });
  return (
    <p className="gs-lead gs-vm" data-testid="gs-vm-size">
      {tr("gs.vm.size", { cpus: vm.cpus, mem: gb(vm.memGiB), disk: gb(vm.diskGiB) })}
      {onOpenSettings ? <>{" "}<button type="button" className="gs-link" data-testid="gs-vm-open" onClick={onOpenSettings}>{tr("gs.vm.change")}</button></> : null}
    </p>
  );
}

// #484 [automapal-orcie-fe-4]: `tips` says which sidebar items this person has, so a scoped owner isn't told about Needs you or Pause all.
export function GetStarted({ state, actions, onBack, health, vm, tips = { needs: true, pause: true } }: { state: GetStartedState; actions: GetStartedActions; onBack?: (() => void) | undefined; health?: ReactNode;
  /** Q190: set when this Orcie runs agents in a Docker VM (GET /api/session features.vm); the VM's size shows under the progress line. */
  vm?: { api: Pick<Api, "vmStatus">; onOpenSettings?: (() => void) | undefined } | undefined; tips?: { needs: boolean; pause: boolean } }) {
  const tr = useT();
  const steps = stepsFor(state, actions, tr);
  const done = steps.filter((s) => s.done).length;
  const next = steps.find((s) => !s.done);
  // #167: on a phone the checklist opens over the sidebar (onBack set), where the pressed "Get started" row goes out of
  // view and focus fell to <body>; the title takes it, as other pages' titles do (#463). [automapal-orcie-frontend]
  const titleRef = useRef<HTMLHeadingElement>(null);
  const phoneOpen = onBack !== undefined;
  useEffect(() => { if (phoneOpen) titleRef.current?.focus(); }, [phoneOpen]);
  // #435 [automapal-orcie-fe-4]: a step checked off from live state is said in a status line that is in the page from the
  // start; its button goes away, so focus that was on it moves to the next step's button (the title once all are done).
  const uid = useId();
  const listRef = useRef<HTMLOListElement>(null);
  const [said, setSaid] = useState("");
  const doneIds = steps.filter((s) => s.done).map((s) => s.id).join(" ");
  const prevDone = useRef(doneIds);
  const focusedStep = useRef<string | undefined>(undefined);
  useEffect(() => {
    const before = new Set(prevDone.current.split(" ").filter(Boolean));
    prevDone.current = doneIds;
    const fresh = steps.filter((s) => s.done && !before.has(s.id));
    if (fresh.length === 0) return;
    const titles = fresh.map((s) => s.title).join(", ");
    setSaid(next ? tr("gs.doneSaid", { title: titles, done, total: steps.length }) : tr("gs.allDoneSaid", { title: titles }));
    // Only a step that was just checked off loses its button; focus on another step's button stays tracked (#437).
    const lost = focusedStep.current;
    if (lost === undefined || !fresh.some((s) => s.id === lost)) return;
    focusedStep.current = undefined;
    if (document.activeElement === document.body || document.activeElement === null) {
      const to = listRef.current?.querySelector<HTMLElement>(".gs-action.primary") ?? titleRef.current;
      to?.focus();
    }
  });
  return (
    <section className="get-started" data-testid="get-started" aria-label={tr("gs.aria")}>
      {/* #473 [automapal-orcie-fe-4]: Back beside the title, not in it, so the heading's name is only the title (as #470). */}
      <div className="gs-head">{onBack ? <button type="button" className="back" data-testid="back" onClick={onBack} aria-label={tr("gs.back")}>‹</button> : null}<h1 ref={titleRef} tabIndex={-1} data-testid="gs-title">{next ? tr("gs.title.welcome") : tr("gs.title.done")}</h1></div>
      <p className="gs-lead" data-testid="gs-progress">
        {next ? tr("gs.progress", { done, total: steps.length }) : tr("gs.progress.done")}
      </p>
      {/* Item 4: the doctor's problems, if any, before the steps (they usually block them). */}
      {health}
      {vm ? <GsVmSize api={vm.api} onOpenSettings={vm.onOpenSettings} /> : null}
      <p className="sr-only" role="status" data-testid="gs-said">{said}</p>
      <ol className="gs-steps" ref={listRef}>
        {steps.map((s) => (
          <li key={s.id} className={`gs-step${s.done ? " done" : ""}${s === next ? " next" : ""}`} data-testid="gs-step" data-step={s.id} data-done={s.done ? "true" : "false"}
            aria-current={s === next ? "step" : undefined /* [automapal-orcie-fe-3] the highlighted next step is announced as the current one */}>
            <span className="gs-check" aria-hidden="true">{s.done ? "✓" : ""}</span>
            <span className="gs-body">
              <b id={`${uid}-${s.id}`}>{s.title}</b>
              <small>{s.detail}</small>
            </span>
            {!s.done && s.action ? (
              <button type="button" className={s === next ? "gs-action primary" : "gs-action"} data-testid={`gs-${s.id}`}
                // #435: several steps can share a label ("Ask HR to hire", "Create a room"); the step's title tells them apart.
                aria-describedby={`${uid}-${s.id}`} onFocus={() => { focusedStep.current = s.id; }} onBlur={(ev) => { if (ev.relatedTarget !== null && focusedStep.current === s.id) focusedStep.current = undefined; }} onClick={s.action.run}>{s.action.label}</button>
            ) : <span className="gs-state">{s.done ? tr("gs.stepDone") : ""}</span>}
          </li>
        ))}
      </ol>
      <ul className="gs-tips" aria-label={tr("gs.tips")}>
        <li>{rich(tr("gs.tip.search"), { ctrl: <kbd>{"Ctrl"}</kbd>, k: <kbd>{"K"}</kbd> })}</li>
        {actions.onOpenOrg ? <li>{rich(tr("gs.tip.org"), { link: <button type="button" className="gs-link" data-testid="gs-org" onClick={actions.onOpenOrg}>{tr("gs.tip.org.link")}</button> })}</li> : null}
        {tips.needs ? <li data-testid="gs-tip-needs">{rich(tr("gs.tip.needs"), { name: <b>{tr("gs.tip.needs.name")}</b> })}</li> : null}
        {tips.pause ? <li data-testid="gs-tip-pause">{rich(tr("gs.tip.pause"), { name: <b>{tr("gs.tip.pause.name")}</b> })}</li> : null}
        <li>{rich(tr("gs.tip.colours"), { name: <b>{tr("gs.tip.colours.name")}</b> })}</li>
      </ul>
    </section>
  );
}
