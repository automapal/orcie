// #385 (owner #419 item 5): adding a provider in Settings builds that provider's image and bootstraps it on this Orcie.
// The server reports the steps, the current step, the percent and any failure; this shows them as a clear progress bar,
// with a retry on failure. The first render (before any build) offers the Add button and says what will happen.
import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError, SignedOutError, type Api, type ProviderInfo, type ProviderSetupProgress, type ProviderSetupStep } from "./api";
import { useT, type TKey } from "./i18n";

const POLL_MS = 2000; // #385: the stream event updates at once; polling is the fallback.

/** Stable step ids the server may send, mapped to words in the page's language. Unknown ids fall back to the server label. */
const STEP_KEYS: Readonly<Record<string, TKey>> = {
  pull: "settings.providers.setup.step.pull",
  pull_image: "settings.providers.setup.step.pull",
  image_pull: "settings.providers.setup.step.pull",
  download: "settings.providers.setup.step.pull",
  build: "settings.providers.setup.step.build",
  build_image: "settings.providers.setup.step.build",
  image: "settings.providers.setup.step.build",
  bootstrap: "settings.providers.setup.step.bootstrap",
  prepare: "settings.providers.setup.step.bootstrap",
  init: "settings.providers.setup.step.bootstrap",
  verify: "settings.providers.setup.step.verify",
  check: "settings.providers.setup.step.verify",
  done: "settings.providers.setup.step.done",
  finish: "settings.providers.setup.step.done",
};
const LONG_STEPS = new Set(["pull", "pull_image", "image_pull", "download", "build", "build_image", "image"]);
const ERROR_KEYS: Readonly<Record<string, TKey>> = {
  // The #385 server's stable error codes; anything else reads as the generic failure.
  no_docker: "settings.providers.setup.err.docker",
  disk_full: "settings.providers.setup.err.disk",
  network: "settings.providers.setup.err.network",
  pull_failed: "settings.providers.setup.err.pull",
  build_failed: "settings.providers.setup.err.build",
  bootstrap_failed: "settings.providers.setup.err.bootstrap",
  verify_failed: "settings.providers.setup.err.verify",
  timeout: "settings.providers.setup.err.timeout",
  unknown: "settings.providers.setup.failed",
  // Older spellings kept harmless.
  image_build_failed: "settings.providers.setup.err.build",
  image_pull_failed: "settings.providers.setup.err.pull",
  prepare_failed: "settings.providers.setup.err.bootstrap",
  docker_unavailable: "settings.providers.setup.err.docker",
};
const STATE_KEYS: Readonly<Record<ProviderSetupStep["state"], TKey>> = {
  pending: "settings.providers.setup.stepState.pending",
  active: "settings.providers.setup.stepState.active",
  done: "settings.providers.setup.stepState.done",
  error: "settings.providers.setup.stepState.error",
};

type Tr = (k: TKey, v?: Record<string, string | number>) => string;
const stepWords = (step: ProviderSetupStep, name: string, tr: Tr): string => {
  const key = STEP_KEYS[step.id];
  if (key) return tr(key, { name });
  if (step.label) return step.label;
  return step.id.replace(/[_-]+/g, " ");
};
export function providerSetupErrorText(code: string | undefined, name: string, tr: Tr): string {
  const key = code ? ERROR_KEYS[code] : undefined;
  return key ? tr(key, { name }) : tr("settings.providers.setup.failed", { name });
}

/**
 * One provider's setup block. Starts a build (or retries after an error) with POST /api/providers/:id/setup, polls
 * GET /api/providers/:id/setup while building, and refreshes the provider list when it finishes.
 */
export function ProviderSetup({ api, provider, name: displayName, live, onDone, onSignedOut }: {
  api: Api; provider: ProviderInfo; name?: string; live?: ProviderSetupProgress | undefined; onDone: () => void; onSignedOut: () => void;
}) {
  const tr = useT();
  const name = displayName ?? (provider.label.length > 0 && provider.label !== provider.id ? provider.label : provider.id);
  const [progress, setProgress] = useState<ProviderSetupProgress | undefined>(() =>
    provider.setup === "building" ? { state: "building", steps: [], percent: 0 }
      : provider.setup === "failed" ? { state: "error", steps: [], percent: 0 } : undefined);
  const [starting, setStarting] = useState(false);
  const [requestError, setRequestError] = useState<string | undefined>(undefined);
  const done = useRef(onDone); done.current = onDone;
  const signedOut = useRef(onSignedOut); signedOut.current = onSignedOut;

  // The server's `provider-setup` event updates at once; a GET on arrival and polling while building stay the fallback.
  useEffect(() => {
    if (!live || live.state === "idle") return;
    setProgress(live);
    if (live.state === "done") done.current();
  }, [live]);

  // On arriving again (e.g. a reload during a build) show the server's live progress, or the last failure.
  useEffect(() => {
    if (typeof api.providerSetupStatus !== "function") return;
    let stop = false;
    void (async () => {
      try {
        const p = await api.providerSetupStatus(provider.id);
        if (stop) return;
        if (p.state === "building" || p.state === "error" || p.state === "done") {
          setProgress(p);
          if (p.state === "done") done.current();
        }
      } catch (e) {
        if (e instanceof SignedOutError) { signedOut.current(); return; }
        // No saved job (404) or a server that doesn't answer this route yet: the Add button is the right state.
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
        if (next.state === "done") { done.current(); return; }
        if (next.state === "error") return;
      } catch (e) {
        if (stop) return;
        if (e instanceof SignedOutError) { signedOut.current(); return; }
        if (e instanceof ApiError && e.status === 404) {
          setProgress((old) => old ? { ...old, state: "error" } : { state: "error", steps: [], percent: 0 });
          return;
        }
        setRequestError(tr("settings.providers.setup.network"));
      }
      if (!stop) timer = setTimeout(() => void tick(), POLL_MS);
    };
    timer = setTimeout(() => void tick(), POLL_MS);
    return () => { stop = true; if (timer) clearTimeout(timer); };
  }, [api, provider.id, progress?.state, tr]);

  const start = useCallback(async () => {
    setStarting(true); setRequestError(undefined);
    try {
      const p = await api.startProviderSetup(provider.id);
      const next = p.state === "idle" ? { ...p, state: "building" as const } : p;
      setProgress(next);
      if (next.state === "done") done.current();
    } catch (e) {
      if (e instanceof SignedOutError) { signedOut.current(); return; }
      if (e instanceof ApiError && e.status === 403) setRequestError(tr("settings.providers.setup.network"));
      else if (e instanceof ApiError && e.code && ERROR_KEYS[e.code]) setRequestError(tr(ERROR_KEYS[e.code]!, { name }));
      else if (e instanceof ApiError && e.code) setRequestError(providerSetupErrorText(e.code, name, tr));
      else setRequestError(tr("settings.providers.setup.network"));
    } finally { setStarting(false); }
  }, [api, provider.id, name, tr]);

  // Before anything is started: what will happen and the Add button; if starting it failed, Retry instead.
  if (!progress || progress.state === "idle") {
    return (
      <div className="provider-setup" data-testid={`provider-setup-${provider.id}`}>
        <p className="hint">{tr("settings.providers.setup.hint", { name })}</p>
        {requestError ? (
          <div className="provider-setup-failed" role="alert" data-testid={`provider-setup-error-${provider.id}`}>
            <p className="error">{requestError}</p>
            <button type="button" className="primary" data-testid={`provider-setup-retry-${provider.id}`} disabled={starting} onClick={() => void start()}>
              {tr(starting ? "settings.providers.setup.retrying" : "settings.providers.setup.retry")}
            </button>
          </div>
        ) : (
          <div className="row">
            <button type="button" className="primary" data-testid={`provider-add-${provider.id}`} disabled={starting} onClick={() => void start()}>
              {tr(starting ? "settings.providers.setup.starting" : "settings.providers.setup.add", { name })}
            </button>
          </div>
        )}
      </div>
    );
  }

  if (progress.state === "done") {
    return (
      <div className="provider-setup" data-testid={`provider-setup-${provider.id}`}>
        <p className="admin-ok" role="status" data-testid={`provider-setup-done-${provider.id}`}>{tr("settings.providers.setup.ready", { name })}</p>
        <progress data-testid={`provider-setup-bar-${provider.id}`} max={100} value={100} aria-label={tr("settings.providers.setup.progress", { name })} />
      </div>
    );
  }

  const steps = progress.steps;
  const current = steps.find((s) => s.id === progress.currentStep) ?? steps.find((s) => s.state === "active") ?? steps.find((s) => s.state === "error");
  const currentIndex = current ? steps.findIndex((s) => s.id === current.id) : -1;
  const pct = Math.max(0, Math.min(100, Math.round(progress.percent)));
  const longStep = LONG_STEPS.has(progress.currentStep ?? current?.id ?? "");
  const eta = progress.etaSeconds !== undefined && progress.etaSeconds > 0
    ? progress.etaSeconds < 60 ? tr("settings.providers.setup.etaUnderMinute") : tr("settings.providers.setup.eta", { minutes: Math.max(1, Math.round(progress.etaSeconds / 60)) })
    : longStep ? tr("settings.providers.setup.longStep") : undefined;
  const failed = progress.state === "error" || requestError !== undefined;
  const errorText = requestError ?? providerSetupErrorText(progress.errorCode, name, tr);

  return (
    <div className="provider-setup" data-testid={`provider-setup-${provider.id}`} aria-busy={progress.state === "building"}>
      <p className="provider-setup-head"><strong>{tr("settings.providers.setup.heading", { name })}</strong></p>
      <progress data-testid={`provider-setup-bar-${provider.id}`} max={100} value={pct} aria-label={tr("settings.providers.setup.progress", { name })} />
      <p className="provider-setup-current" data-testid={`provider-setup-current-${provider.id}`} role={progress.state === "building" ? "status" : undefined}>
        {current && currentIndex >= 0
          ? tr("settings.providers.setup.current", { n: currentIndex + 1, total: steps.length, step: stepWords(current, name, tr), pct })
          : tr("settings.providers.setup.building", { name })}
      </p>
      {steps.length > 0 ? (
        <ol className="provider-setup-steps" data-testid={`provider-setup-steps-${provider.id}`}>
          {steps.map((s) => (
            <li key={s.id} data-testid={`provider-setup-step-${provider.id}`} data-step={s.id} data-state={s.state} aria-current={s.id === current?.id ? "step" : undefined}
              aria-label={tr("settings.providers.setup.stepAria", { step: stepWords(s, name, tr), state: tr(STATE_KEYS[s.state]) })}>
              <span className={`provider-setup-mark is-${s.state}`} aria-hidden="true">{s.state === "done" ? "✓" : s.state === "error" ? "!" : s.state === "active" ? "→" : "·"}</span>{" "}
              <span>{stepWords(s, name, tr)}</span>
            </li>
          ))}
        </ol>
      ) : null}
      {eta && progress.state === "building" && !failed ? <p className="admin-sub provider-setup-eta" data-testid={`provider-setup-eta-${provider.id}`}>{eta}</p> : null}
      {failed ? (
        <div className="provider-setup-failed" role="alert" data-testid={`provider-setup-error-${provider.id}`}>
          <p className="error">{errorText}</p>
          <button type="button" className="primary" data-testid={`provider-setup-retry-${provider.id}`} disabled={starting} onClick={() => void start()}>
            {tr(starting ? "settings.providers.setup.retrying" : "settings.providers.setup.retry")}
          </button>
        </div>
      ) : null}
    </div>
  );
}
