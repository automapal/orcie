// #385 (owner #419 item 5): adding a provider in Settings builds that provider's image on this Orcie. The server's
// POST/GET /api/providers/:id/setup and the owner-only `provider-setup` event carry the contract's ProviderSetupStatus:
// { state: idle|building|ready|failed, steps (pull, build, bootstrap, verify), step (0-based index), percent, error?, errorCode? }.
// This shows the steps, the current one and the percent, a translated known failure code (else the server's plain words) with
// Retry, and the ready state.
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { ApiError, SignedOutError, type Api, type ProviderInfo, type ProviderSetupState, type ProviderSetupStatus } from "./api";
import { PROVIDER_SETUP_STEPS } from "./contract";
import { useT, type TKey } from "./i18n";
import { useFocusAfter } from "./focusAfter";

const POLL_MS = 2000; // #385: the stream event updates at once; polling is the fallback.

type StepState = "pending" | "active" | "done" | "error";
/** The contract's steps (PROVIDER_SETUP_STEPS), mapped to words in the page's language. */
const STEP_KEYS: Readonly<Record<string, TKey>> = {
  pull: "settings.providers.setup.step.pull",
  build: "settings.providers.setup.step.build",
  bootstrap: "settings.providers.setup.step.bootstrap",
  verify: "settings.providers.setup.step.verify",
};
const LONG_STEPS = new Set(["pull", "build"]);
const STATE_KEYS: Readonly<Record<StepState, TKey>> = {
  pending: "settings.providers.setup.stepState.pending",
  active: "settings.providers.setup.stepState.active",
  done: "settings.providers.setup.stepState.done",
  error: "settings.providers.setup.stepState.error",
};
// #385: known server error codes; an unknown or missing code keeps the server's plain-worded `error`.
const ERROR_KEYS = new Map<string, TKey>([
  ["build_failed", "settings.providers.setup.err.build"],
  ["verify_failed", "settings.providers.setup.err.verify"],
  ["interrupted", "settings.providers.setup.err.interrupted"],
]);

type Tr = (k: TKey, v?: Record<string, string | number>) => string;
const stepWords = (id: string, name: string, tr: Tr): string => {
  const key = STEP_KEYS[id];
  return key ? tr(key, { name }) : id.replace(/[_-]+/g, " ");
};
/** A step's state is derived from the server's state and 0-based step index; the server sends no per-step states. */
const stepStateOf = (progress: ProviderSetupStatus, index: number): StepState => {
  if (progress.state === "ready") return "done";
  if (index < progress.step) return "done";
  if (index > progress.step) return "pending";
  return progress.state === "failed" ? "error" : "active";
};
const initialProgress = (setup: ProviderInfo["setup"]): ProviderSetupStatus | undefined =>
  setup === "building" ? { state: "building", steps: [...PROVIDER_SETUP_STEPS], step: 0, percent: 0 }
    : setup === "failed" ? { state: "failed", steps: [...PROVIDER_SETUP_STEPS], step: 0, percent: 0 } : undefined;

/**
 * One provider's setup block. Starts a build (or retries after a failure) with POST /api/providers/:id/setup, polls
 * GET /api/providers/:id/setup while building, and refreshes the provider list when it is ready.
 */
export function ProviderSetup({ api, provider, name: displayName, live, onDone, onSignedOut, onState }: {
  api: Api; provider: ProviderInfo; name?: string; live?: ProviderSetupStatus | undefined; /** `pressed`: the owner pressed Add or Retry here (not a build found already done on arrival). */
  onDone: (pressed: boolean) => void; onSignedOut: () => void;
  /** Reports the setup state so the provider's row label ("Setting up…" / "Setup failed") stays in step with the block. */
  onState?: ((providerId: string, state: ProviderSetupState) => void) | undefined;
}) {
  const tr = useT();
  const name = displayName ?? (provider.label.length > 0 && provider.label !== provider.id ? provider.label : provider.id);
  const [progress, setProgress] = useState<ProviderSetupStatus | undefined>(() => initialProgress(provider.setup));
  const [starting, setStarting] = useState(false);
  const [requestError, setRequestError] = useState<string | undefined>(undefined);
  const done = useRef(onDone); done.current = onDone;
  /** #269: whether the owner pressed Add or Retry here; only then does focus follow the block (and the list once it is ready). */
  const pressed = useRef(false);
  // [automapal-orcie-fe] Add / Retry are aria-disabled (not disabled) while the request runs, so the pressed button keeps
  // focus instead of it falling to the page; this ref turns away a second press meanwhile.
  const startingNow = useRef(false);
  const signedOut = useRef(onSignedOut); signedOut.current = onSignedOut;
  // Next-1 [automapal-orcie-frontend]: Retry is described by the failure words, so a screen reader hears why when focus
  // lands on it; only those words are the alert (not Retry, whose "Retrying…" would read the whole alert out again).
  const whyId = useId();
  // #246 [automapal-orcie-frontend]: Add is described by the hint above it (what it builds and how long that takes), the bar
  // by the current-step line, and Retry is named for its provider ("Retry setting up OpenAI"), not one of several bare "Retry"s.
  const hintId = useId();
  const currentId = useId();
  // #459 [automapal-orcie-fe-4]: the steps list is named by the block's heading, and the bar is described by the long-step hint too.
  const headId = useId();
  const longId = useId();
  const uiState: ProviderSetupState = progress?.state ?? (requestError !== undefined ? "failed" : "idle");

  // The server's provider list only says "missing"; the row label follows what this block is actually doing.
  useEffect(() => { onState?.(provider.id, uiState); }, [onState, provider.id, uiState]);

  // The server's `provider-setup` event updates at once; the GET on arrival and polling while building stay the fallback.
  useEffect(() => {
    if (!live || live.state === "idle") return;
    setProgress(live);
    if (live.state === "ready") done.current(pressed.current);
  }, [live]);

  // On arriving again (e.g. a reload during a build) show the server's status, or the last failure.
  useEffect(() => {
    let stop = false;
    void (async () => {
      try {
        const p = await api.providerSetupStatus(provider.id);
        if (stop) return;
        if (p.state !== "idle") {
          setProgress(p);
          if (p.state === "ready") done.current(pressed.current);
        }
      } catch (e) {
        if (e instanceof SignedOutError) { signedOut.current(); return; }
        // provider_unknown (404) or a server without the route yet: the Add button is the right state.
      }
    })();
    return () => { stop = true; };
  }, [api, provider.id]);

  // Poll while the build is running. The server is idempotent, and a network blip keeps the bar and tries again.
  useEffect(() => {
    if (progress?.state !== "building") return;
    let stop = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const tick = async () => {
      if (stop) return;
      try {
        const next = await api.providerSetupStatus(provider.id);
        if (stop) return;
        setRequestError(undefined);
        setProgress(next);
        if (next.state === "ready") { done.current(pressed.current); return; }
        if (next.state !== "building") return;
      } catch (e) {
        if (stop) return;
        if (e instanceof SignedOutError) { signedOut.current(); return; }
        if (e instanceof ApiError && e.status === 404) {
          setRequestError(tr("settings.providers.setup.failed", { name }));
          setProgress((old) => old ? { ...old, state: "failed" } : { state: "failed", steps: [...PROVIDER_SETUP_STEPS], step: 0, percent: 0 });
          return;
        }
        setRequestError(tr("settings.providers.setup.network"));
      }
      if (!stop) timer = setTimeout(() => void tick(), POLL_MS);
    };
    timer = setTimeout(() => void tick(), POLL_MS);
    return () => { stop = true; if (timer) clearTimeout(timer); };
  }, [api, provider.id, progress?.state, name, tr]);

  // #269 [automapal-orcie-fe-3]: Add and Retry give way to the progress view (no control in it), the ready line, or a new
  // Retry, so focus fell to the page. Once the owner has pressed one, focus follows the block: the heading while it builds,
  // the ready line, or Retry. Arriving on the page never moves focus. This effect is declared before useFocusAfter so its
  // request is acted on in the same commit.
  const failedNow = progress?.state === "failed" || requestError !== undefined;
  useEffect(() => {
    if (!pressed.current || starting) return;
    const id = provider.id;
    if (progress?.state === "ready") focusAfter({ testid: `provider-setup-done-${id}` });
    else if (failedNow) {
      // #190 QA-2 [automapal-orcie-fe]: a build that fails after Add or Retry left focus on the heading put there while it
      // built, and focusAfter leaves focus that is still on an element alone, so Retry never got it. Let go of our heading.
      const head = document.querySelector<HTMLElement>(`[data-testid="provider-setup-head-${id}"]`);
      if (head && document.activeElement === head) head.blur();
      focusAfter({ testid: `provider-setup-retry-${id}` });
    }
    else if (progress?.state === "building") focusAfter({ testid: `provider-setup-head-${id}` });
  }, [progress?.state, failedNow, starting, provider.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const focusAfter = useFocusAfter();

  const start = useCallback(async () => {
    if (startingNow.current) return;
    startingNow.current = true;
    pressed.current = true;
    setStarting(true); setRequestError(undefined);
    try {
      const p = await api.startProviderSetup(provider.id);
      setProgress(p.state === "idle" ? { ...p, state: "building" } : p);
      if (p.state === "ready") done.current(pressed.current);
    } catch (e) {
      if (e instanceof SignedOutError) { signedOut.current(); return; }
      if (e instanceof ApiError && e.code === "provider_unknown") setRequestError(tr("settings.providers.setup.failed", { name }));
      else setRequestError(tr("settings.providers.setup.network"));
    } finally { startingNow.current = false; setStarting(false); }
  }, [api, provider.id, name, tr]);

  // Before anything is started: what will happen and the Add button; if starting it failed, Retry instead.
  if (!progress || progress.state === "idle") {
    return (
      <div className="provider-setup" data-testid={`provider-setup-${provider.id}`}>
        <p className="hint" id={hintId}>{tr("settings.providers.setup.hint", { name })}</p>
        {requestError ? (
          <div className="provider-setup-failed" data-testid={`provider-setup-error-${provider.id}`}>
            <div className="provider-setup-why" role="alert" id={whyId}><p className="error">{requestError}</p></div>
            <button type="button" className="primary" data-testid={`provider-setup-retry-${provider.id}`} aria-describedby={whyId} aria-label={starting ? undefined : tr("settings.providers.setup.retryAria", { name })} aria-disabled={starting || undefined} onClick={() => void start()}>
              {tr(starting ? "settings.providers.setup.retrying" : "settings.providers.setup.retry")}
            </button>
          </div>
        ) : (
          <div className="row">
            <button type="button" className="primary" data-testid={`provider-add-${provider.id}`} aria-describedby={hintId} aria-disabled={starting || undefined} onClick={() => void start()}>
              {tr(starting ? "settings.providers.setup.starting" : "settings.providers.setup.add", { name })}
            </button>
          </div>
        )}
      </div>
    );
  }

  if (progress.state === "ready") {
    return (
      <div className="provider-setup" data-testid={`provider-setup-${provider.id}`}>
        <p className="admin-ok" role="status" tabIndex={-1} data-testid={`provider-setup-done-${provider.id}`}>{tr("settings.providers.setup.ready", { name })}</p>
        <progress data-testid={`provider-setup-bar-${provider.id}`} max={100} value={100} aria-label={tr("settings.providers.setup.progress", { name })} />
      </div>
    );
  }

  const steps: readonly string[] = progress.steps.length > 0 ? progress.steps : PROVIDER_SETUP_STEPS;
  const currentIndex = Math.max(0, Math.min(steps.length - 1, progress.step));
  const pct = Math.max(0, Math.min(100, Math.round(progress.percent)));
  const longStep = progress.state === "building" && LONG_STEPS.has(steps[currentIndex] ?? "");
  const failed = progress.state === "failed" || requestError !== undefined;
  // A known errorCode is translated; an unknown or missing code gets the translated generic line, with the server's
  // plain-worded error shown under it as the detail.
  const codeKey = progress.errorCode ? ERROR_KEYS.get(progress.errorCode) : undefined;
  const errorLine = requestError ?? (codeKey ? tr(codeKey, { name }) : tr("settings.providers.setup.unfinished"));
  const errorDetail = requestError === undefined && !codeKey && progress.error ? progress.error : undefined;

  // [automapal-orcie-fe] No aria-busy on the block: screen readers hold back a live region inside a busy one, so the
  // current-step status wasn't read out while it built.
  return (
    <div className="provider-setup" data-testid={`provider-setup-${provider.id}`}>
      <p className="provider-setup-head" tabIndex={-1} data-testid={`provider-setup-head-${provider.id}`}><strong id={headId}>{tr("settings.providers.setup.heading", { name })}</strong></p>
      <progress data-testid={`provider-setup-bar-${provider.id}`} max={100} value={pct} aria-label={tr("settings.providers.setup.progress", { name })} aria-describedby={longStep && !failed ? `${currentId} ${longId}` : currentId} />
      <p className="provider-setup-current" id={currentId} data-testid={`provider-setup-current-${provider.id}`} role={progress.state === "building" ? "status" : undefined}>
        {tr("settings.providers.setup.current", { n: currentIndex + 1, total: steps.length, step: stepWords(steps[currentIndex] ?? "", name, tr), pct })}
      </p>
      <ol className="provider-setup-steps" aria-labelledby={headId} data-testid={`provider-setup-steps-${provider.id}`}>
        {steps.map((id, i) => {
          const st = stepStateOf(progress, i);
          return (
            <li key={id} data-testid={`provider-setup-step-${provider.id}`} data-step={id} data-state={st} aria-current={i === currentIndex ? "step" : undefined}
              aria-label={tr("settings.providers.setup.stepAria", { step: stepWords(id, name, tr), state: tr(STATE_KEYS[st]) })}>
              <span className={`provider-setup-mark is-${st}`} aria-hidden="true">{st === "done" ? "✓" : st === "error" ? "!" : st === "active" ? "→" : "·"}</span>{" "}
              <span>{stepWords(id, name, tr)}</span>
            </li>
          );
        })}
      </ol>
      {longStep && !failed ? <p className="admin-sub provider-setup-hint" id={longId} data-testid={`provider-setup-hint-${provider.id}`}>{tr("settings.providers.setup.longStep")}</p> : null}
      {failed ? (
        <div className="provider-setup-failed" data-testid={`provider-setup-error-${provider.id}`}>
          <div className="provider-setup-why" role="alert" id={whyId}>
            <p className="error">{errorLine}</p>
            {errorDetail ? <p className="admin-sub provider-setup-detail">{errorDetail}</p> : null}
          </div>
          <button type="button" className="primary" data-testid={`provider-setup-retry-${provider.id}`} aria-describedby={whyId} aria-label={starting ? undefined : tr("settings.providers.setup.retryAria", { name })} aria-disabled={starting || undefined} onClick={() => void start()}>
            {tr(starting ? "settings.providers.setup.retrying" : "settings.providers.setup.retry")}
          </button>
        </div>
      ) : null}
    </div>
  );
}
