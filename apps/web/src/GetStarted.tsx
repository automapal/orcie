import type { ReactNode } from "react";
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
export function stepsFor(s: GetStartedState, a: GetStartedActions): Step[] {
  const steps: Step[] = [];
  if (s.providerSignedIn !== undefined) {
    steps.push({ id: "provider", title: "Connect an AI provider", detail: "Your agents think with your own Claude, ChatGPT or Gemini plan. Until one is signed in, they can't reply.",
      done: s.providerSignedIn, action: a.onOpenProviders ? { label: "Choose a provider", run: a.onOpenProviders } : a.onSignInClaude ? { label: "Sign in to Claude", run: a.onSignInClaude } : undefined });
  } else if (s.claudeSignedIn !== undefined) {
    steps.push({ id: "claude", title: "Sign in to Claude", detail: "Your agents answer with your Claude plan. Until Claude is signed in, they can't reply.",
      done: s.claudeSignedIn, action: a.onSignInClaude ? { label: "Sign in to Claude", run: a.onSignInClaude } : undefined });
  }
  steps.push({ id: "hire", title: "Hire your first agent", detail: s.hasHr ? "Tell HR what you need, for example \"a writer who drafts our blog posts\". HR picks a name and sets it up." : "Add an agent from the sidebar.",
    done: s.workers > 0, action: a.onHire ? { label: "Ask HR to hire", run: a.onHire } : undefined });
  const chat = s.firstChat;
  const name = chat?.agentName ?? "your agent";
  const openChat = chat && a.onOpenFirstChat ? a.onOpenFirstChat : undefined;
  steps.push({ id: "hello", title: `Send ${name} a first message`, detail: "Try \"What can you do for me?\" Your agent remembers what you tell it.",
    done: chat !== undefined && chat.stage !== "none",
    action: openChat ? { label: `Message ${name}`, run: openChat } : a.onHire ? { label: "Ask HR to hire", run: a.onHire } : undefined });
  steps.push({ id: "answer", title: `Get ${name}'s answer`,
    detail: chat?.stage === "sent" ? `${name} is working on it. The answer shows up in your chat, and here it's checked off.` : "Answers usually take a few seconds; longer when the agent uses its tools.",
    done: chat?.stage === "answered",
    // Commander on 44743cb9: not the same "Message <agent>" as the step before.
    action: openChat ? { label: `Open ${name}`, run: openChat } : a.onHire ? { label: "Ask HR to hire", run: a.onHire } : undefined });
  if (s.twoFactorEnrolled !== undefined) {
    steps.push({ id: "twofa", title: "Protect your account with two-factor", detail: "An authenticator app code on top of your sign-in link.",
      done: s.twoFactorEnrolled, action: a.onSetUpTwoFactor ? { label: "Set up two-factor", run: a.onSetUpTwoFactor } : undefined });
  }
  steps.push({ id: "room", title: "Create a room and add agents", detail: "A room is a group chat with several agents. Everyone in it hears every message.",
    done: s.roomsWithAgents > 0, action: a.onNewRoom ? { label: "Create a room", run: a.onNewRoom } : undefined });
  steps.push({ id: "message", title: "Send your first message in a room", detail: "Try \"what can each of you do?\" for all of them, or \"@name, ...\" to ask one.",
    // Every step has a button (commander on #75): with no room yet, the way there is to make one.
    done: s.roomsWithMessages > 0, action: s.roomsWithAgents > 0 && a.onOpenRoom ? { label: "Open the room", run: a.onOpenRoom }
      : a.onNewRoom ? { label: "Create a room", run: a.onNewRoom } : undefined });
  return steps;
}

/** How far the checklist is, for the phone's "Get started (1/5)" row in the sidebar (Home itself is the sidebar there). */
export function getStartedProgress(s: GetStartedState): { done: number; total: number } {
  const steps = stepsFor(s, {});
  return { done: steps.filter((x) => x.done).length, total: steps.length };
}

export function GetStarted({ state, actions, onBack, health }: { state: GetStartedState; actions: GetStartedActions; onBack?: (() => void) | undefined; health?: ReactNode }) {
  const steps = stepsFor(state, actions);
  const done = steps.filter((s) => s.done).length;
  const next = steps.find((s) => !s.done);
  return (
    <section className="get-started" data-testid="get-started" aria-label="Get started">
      <h1>{onBack ? <button type="button" className="back" data-testid="back" onClick={onBack} aria-label="Back to conversations">‹</button> : null}{next ? "Welcome to Orcie" : "You're all set"}</h1>
      <p className="gs-lead" data-testid="gs-progress">
        {next ? `${done} of ${steps.length} steps done. Your agents run on this computer and keep their own memory.` : "Everything's in place. Here are a few more things to try."}
      </p>
      {/* Item 4: the doctor's problems, if any, before the steps (they usually block them). */}
      {health}
      <ol className="gs-steps">
        {steps.map((s) => (
          <li key={s.id} className={`gs-step${s.done ? " done" : ""}${s === next ? " next" : ""}`} data-testid="gs-step" data-step={s.id} data-done={s.done ? "true" : "false"}>
            <span className="gs-check" aria-hidden="true">{s.done ? "✓" : ""}</span>
            <span className="gs-body">
              <b>{s.title}</b>
              <small>{s.detail}</small>
            </span>
            {!s.done && s.action ? (
              <button type="button" className={s === next ? "gs-action primary" : "gs-action"} data-testid={`gs-${s.id}`} onClick={s.action.run}>{s.action.label}</button>
            ) : <span className="gs-state">{s.done ? "Done" : ""}</span>}
          </li>
        ))}
      </ol>
      <ul className="gs-tips" aria-label="Tips">
        <li>Press <kbd>Ctrl</kbd> + <kbd>K</kbd> to search conversations.</li>
        {actions.onOpenOrg ? <li>See who reports to whom in the <button type="button" className="gs-link" data-testid="gs-org" onClick={actions.onOpenOrg}>org chart</button>.</li> : null}
        <li><b>Needs you</b> in the sidebar collects the questions and approvals your agents are waiting on. A red count means someone is waiting.</li>
        <li><b>Pause all</b> at the bottom of the sidebar stops every agent at once. Nothing is lost, and Resume starts them again.</li>
        <li>Change the sidebar colours under <b>Account</b> at the bottom of the sidebar.</li>
      </ul>
    </section>
  );
}
