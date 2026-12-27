// Settings → AI providers (plan row P, P1, D49): OpenAI signs in only with the owner's ChatGPT account, by device code.
// The server starts the sign-in; the page shows the code (masked until the owner reveals it) and a link to OpenAI's own sign-in
// page, then polls until the sign-in finishes. The code lives in this component's memory only: never in browser storage, and
// dropped as soon as the flow ends, is cancelled, or the owner leaves the page. Tokens never reach the page.
// Claude (D59): the owner runs `claude setup-token` on any computer with Claude Code and pastes the token it prints into a
// masked field (SecretInput). The token goes to the server once, by fetch, and is cleared from the field and from memory on
// send, Cancel, Escape and leaving; it is never put in the address, browser storage or the page's text.
import { useCallback, useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import { copyText } from "./copyText";
import { ApiError, SignedOutError, isOpenAISignInUrl, type Api, type DeviceSignIn, type ProviderInfo, type ProviderSetupState, type ProviderSetupStatus } from "./api";
import { PROVIDERS, PROVIDER_ACCOUNT_LABEL_MAX, isClaudeToken, normalizeClaudeToken } from "./contract";
import { ProviderAccounts } from "./ProviderAccounts";
import { SecretInput, clearSecret } from "./SecretInput";
import { forbiddenText } from "./notEncrypted";
import { DeepSeekKey } from "./DeepSeekKey";
import { onEscape } from "./busy";
import { LocalModelCard } from "./LocalModelCard";
import { ProviderSetup } from "./ProviderSetup";
import { useFocusAfter } from "./focusAfter";
import { ProviderIcon } from "./Icons";
import { t, useT, type TKey } from "./i18n";
import { rich } from "./i18n/rich";
import { bothNodes, bothText } from "./commands";
import { formatDate } from "./i18n/dates";

const NAMES: Record<string, string> = { claude: "Claude", openai: "OpenAI" };
/** Providers that sign in with a ChatGPT account from this page (D49). */
const CHATGPT_PROVIDERS = new Set(["openai"]);
const POLL_MS = 3000;
/** #474: providers whose cards list several accounts. */
const ACCOUNT_PROVIDERS = new Set(["claude", "openai", "gemini", "deepseek"]);
// The server's label can be the bare id ("gemini"); the shared provider list (the one Hire uses) has the display name.
const nameOf = (p: ProviderInfo) => NAMES[p.id] ?? PROVIDERS[p.id]?.name ?? p.label;

/** #189: the contract's CLAUDE_TOKEN_HINT in the page's language (plain text, no Markdown backticks). */
const notAToken = () => t("settings.providers.err.notAToken");
/** "Or, on the computer running Orcie, run <code>cmd</code>." under each card's first button. */
/** What a Claude sign-in token starts with: a literal, the same in every language. */
const CLAUDE_TOKEN_PREFIX = "sk-ant-oat";
const cliHint = (tr: (k: TKey, v?: Record<string, string | number>) => string, cmd: string) => rich(tr("settings.providers.cliHint"), { cmd: bothNodes(tr, cmd) });

/** `id`: the provider's id, for the `orcie provider signin <id>` a provider that signs in elsewhere names. */
export function providerSignInErrorText(e: unknown, name: string, id?: string): string {
  if (e instanceof ApiError) {
    if (e.code === "token_invalid") return notAToken();
    if (e.code === "label_taken") return t("settings.providers.accounts.labelTaken");
    if (e.code === "bad_label") return t("settings.providers.accounts.badLabel", { max: PROVIDER_ACCOUNT_LABEL_MAX });
    if (e.code === "bad_request") return t("settings.providers.err.tooLong");
    if (e.code === "device_code_unavailable") return t("settings.providers.err.deviceCodeOff");
    if (e.code === "provider_unreachable") return t("settings.providers.err.unreachable", { name });
    if (e.code === "sign_in_not_here") return t("settings.providers.err.notHere", { name, cmd: bothText(`orcie provider signin${id ? ` ${id}` : ""}`) });
    if (e.code === "provider_unknown" || e.status === 404) return t("settings.providers.err.unknown", { name });
    if (e.status === 403) return forbiddenText(e);
  }
  return t("settings.providers.err.generic");
}

const timeOf = (ms: number) => formatDate(ms, { hour: "2-digit", minute: "2-digit" });

/** #304 [automapal-orcie-fe-2]: Escape on a confirm card closes it (the handler itself ignores it while busy). */
// [automapal-orcie-fe] Also on the sign-in cards, so Esc from any control in one (Copy, the link, Cancel) closes it, not only
// from its field; an Esc the field already handled (default prevented) isn't acted on twice. [automapal-orcie-be-2] The one in busy.ts.
export { onEscape };

/**
 * #304 [automapal-orcie-fe-2]: a busy flag that keeps the pressed button focusable (`aria-disabled`, not `disabled`, so focus
 * is not dropped to the page while the request runs) and turns a second press into nothing.
 */
export function useBusy(): { busy: boolean; start: () => boolean; end: () => void; isBusy: () => boolean } {
  const ref = useRef(false);
  const [busy, setBusy] = useState(false);
  const start = useCallback(() => { if (ref.current) return false; ref.current = true; setBusy(true); return true; }, []);
  const end = useCallback(() => { ref.current = false; setBusy(false); }, []);
  const isBusy = useCallback(() => ref.current, []);
  return { busy, start, end, isBusy };
}

export function ChatGPTSignIn({ api, provider, onSignedIn, onSignedOut, label }: { api: Api; provider: ProviderInfo; onSignedIn: () => void; onSignedOut: () => void; /** #474: makes a new account with this label. */ label?: string }) {
  const tr = useT();
  const [flow, setFlow] = useState<DeviceSignIn | undefined>(undefined);
  const [shown, setShown] = useState(false);
  const [copied, setCopied] = useState(false);
  const { busy, start: startBusy, end: endBusy } = useBusy();
  const focusAfter = useFocusAfter();
  const [error, setError] = useState<string | undefined>(undefined);
  const errorId = useId(); // #243 [automapal-orcie-frontend]: Sign in / Start over are described by the error line
  const [waitingElsewhere, setWaitingElsewhere] = useState(false);
  const live = useRef<string | undefined>(undefined); // the running flow's id, for the cancel on leaving
  const name = nameOf(provider);

  const end = useCallback((text?: string) => { live.current = undefined; setFlow(undefined); setShown(false); setError(text); }, []);
  const fail = useCallback((e: unknown) => { if (e instanceof SignedOutError) onSignedOut(); else setError(providerSignInErrorText(e, name, provider.id)); }, [onSignedOut, name, provider.id]);

  // Leaving the page cancels a sign-in that is still waiting, so a stale code can't be finished later.
  useEffect(() => () => { const id = live.current; live.current = undefined; if (id) void api.cancelProviderSignIn(provider.id, id).catch(() => undefined); }, [api, provider.id]);

  useEffect(() => {
    if (!flow) return;
    let stop = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const tick = async () => {
      if (stop) return;
      if (Date.now() > flow.expiresAt + POLL_MS) { end(t("settings.providers.chatgpt.expired")); return; }
      try {
        const status = await api.providerSignInStatus(provider.id, flow.id);
        if (stop) return;
        if (status === "done") { end(); onSignedIn(); return; }
        if (status === "expired") { end(t("settings.providers.chatgpt.expired")); return; }
        if (status === "denied") { end(t("settings.providers.chatgpt.denied", { name })); return; }
      } catch (e) {
        if (stop) return;
        if (e instanceof SignedOutError) { onSignedOut(); return; }
        if (e instanceof ApiError && e.status === 404) { end(t("settings.providers.chatgpt.ended")); return; }
        if (e instanceof ApiError && e.status >= 400 && e.status < 500) { end(providerSignInErrorText(e, name, provider.id)); return; }
        // A network blip or a 5xx: keep the code on screen and try again.
      }
      timer = setTimeout(() => void tick(), POLL_MS);
    };
    timer = setTimeout(() => void tick(), POLL_MS);
    return () => { stop = true; if (timer) clearTimeout(timer); };
  }, [api, provider.id, flow, name, end, onSignedIn, onSignedOut]);

  async function start(already = false) {
    if (!already && !startBusy()) return;
    setError(undefined); setWaitingElsewhere(false);
    try {
      const f = await api.startProviderSignIn(provider.id, label); live.current = f.id; setShown(false); setCopied(false); setFlow(f);
      // #304 [automapal-orcie-fe-2]: the button is gone; focus goes to the first step.
      if (isOpenAISignInUrl(f.verificationUrl)) focusAfter({ testid: `provider-signin-go-${provider.id}` });
    }
    catch (e) {
      if (e instanceof ApiError && e.code === "signin_in_progress") { setWaitingElsewhere(true); focusAfter({ testid: `provider-signin-restart-${provider.id}` }); }
      else fail(e);
    }
    finally { endBusy(); }
  }
  async function cancel() {
    const id = flow?.id;
    end();
    focusAfter({ testid: `provider-signin-${provider.id}` });
    if (id) { try { await api.cancelProviderSignIn(provider.id, id); } catch (e) { if (e instanceof SignedOutError) onSignedOut(); } }
  }
  // After a reload the page no longer has the flow id: cancel this session's own waiting sign-in, then start a new one.
  async function startOver() {
    if (!startBusy()) return;
    setError(undefined);
    try { await api.cancelProviderSignIn(provider.id); }
    catch (e) {
      endBusy();
      if (e instanceof ApiError && e.status === 404) { setError(t("settings.providers.chatgpt.elsewhere")); setWaitingElsewhere(false); focusAfter({ testid: `provider-signin-${provider.id}` }); return; }
      fail(e); return;
    }
    await start(true);
  }
  async function copy() {
    if (!flow) return;
    try { await copyText(flow.userCode); setCopied(true); } catch { setShown(true); } // can't copy: show it to type
  }

  // Copy the code and open OpenAI's code page in one tap: the window opens in the click itself (a popup blocker allows that),
  // and the copy runs alongside. The owner's report: "how am I supposed to use that 8 char string?"
  function go() {
    if (!flow) return;
    void copyText(flow.userCode).then(() => setCopied(true), () => setShown(true));
    window.open(flow.verificationUrl, "_blank", "noopener,noreferrer");
  }

  if (flow && isOpenAISignInUrl(flow.verificationUrl)) {
    return (
      <div className="provider-signin openai-signin" data-testid={`provider-signin-flow-${provider.id}`} onKeyDown={onEscape(() => void cancel())}>
        <p className="provider-step-lead">{tr("settings.providers.chatgpt.lead", { time: timeOf(flow.expiresAt) })}</p>
        <p className="provider-code-row">
          <code className="provider-code" data-testid={`provider-signin-code-${provider.id}`}>{shown ? flow.userCode
            : <><span aria-hidden="true">••••-•••••</span><span className="sr-only">{tr("settings.providers.chatgpt.codeHidden")}</span></>}</code>
          <button type="button" className="link" data-testid={`provider-signin-show-${provider.id}`} onClick={() => setShown((s) => !s)}>{tr(shown ? "settings.providers.chatgpt.hideCode" : "settings.providers.chatgpt.showCode")}</button>
        </p>
        <div className="row"><button type="button" className="primary" data-testid={`provider-signin-go-${provider.id}`} onClick={go}>{tr("settings.providers.chatgpt.go")}</button></div>
        <ol>
          <li>{tr("settings.providers.chatgpt.step1")}</li>
          <li>{tr("settings.providers.chatgpt.step2")}</li>
          <li>{rich(tr("settings.providers.chatgpt.step3"), { state: <strong>{tr("settings.providers.state.signedIn")}</strong> })}</li>
        </ol>
        <p className="admin-sub">{rich(tr("settings.providers.chatgpt.otherDevice"), { link: <a href={flow.verificationUrl} target="_blank" rel="noopener noreferrer" data-testid={`provider-signin-link-${provider.id}`}>{flow.verificationUrl.replace(/^https:\/\//, "")}</a> })}{" "}
          <button type="button" className="link" data-testid={`provider-signin-copy-${provider.id}`} onClick={() => void copy()}>{tr(copied ? "common.copied" : "settings.providers.chatgpt.copyCode")}</button>
          {/* #232 [automapal-orcie-fe]: a live region says the code was copied; a button label change is not announced. */}
          <span className="sr-only" role="status" data-testid={`provider-signin-copied-${provider.id}`}>{copied ? tr("common.copied") : ""}</span></p>
        <p className="admin-sub" role="status" data-testid={`provider-signin-waiting-${provider.id}`}>{tr("settings.providers.chatgpt.waiting")}</p>
        <button type="button" data-testid={`provider-signin-cancel-${provider.id}`} onClick={() => void cancel()}>{tr("settings.providers.cancel")}</button>
      </div>
    );
  }
  return (
    <div className="provider-signin">
      {waitingElsewhere ? (
        <p className="admin-sub" data-testid={`provider-signin-pending-${provider.id}`}>{tr("settings.providers.chatgpt.pending")}{" "}
          <button type="button" className="link" data-testid={`provider-signin-restart-${provider.id}`} aria-disabled={busy} aria-describedby={error ? errorId : undefined} onClick={() => void startOver()}>{tr("settings.providers.chatgpt.startOver")}</button></p>
      ) : (
        <button type="button" className="primary" data-testid={`provider-signin-${provider.id}`} aria-disabled={busy} aria-describedby={error ? errorId : undefined} onClick={() => void start()}>{tr(busy ? "settings.providers.starting" : "settings.providers.chatgpt.signIn")}</button>
      )}
      {error ? <p className="error" role="alert" id={errorId} data-testid={`provider-signin-error-${provider.id}`}>{error}</p> : null}
      <p className="admin-sub">{tr("settings.providers.chatgpt.privacy")}</p>
    </div>
  );
}

/** #178: what the Claude card asks the owner to run, each with its own Copy button. */
export const CLAUDE_SERVER_COMMAND = "sudo orcie provider signin claude";
export const CLAUDE_INSTALL_COMMAND = "npm install -g @anthropic-ai/claude-code";
export const CLAUDE_TOKEN_COMMAND = "claude setup-token";
function CopyCommand({ cmd, testId }: { cmd: string; testId: string }) {
  const tr = useT();
  const [copied, setCopied] = useState<"" | "yes" | "no">("");
  return (
    <span className="so-cmd"><code data-testid={`${testId}-cmd`}>{cmd}</code>
      <button type="button" className="so-copy" data-testid={`${testId}-copy`}
        onClick={() => { copyText(cmd).then(() => setCopied("yes"), () => setCopied("no")).finally(() => setTimeout(() => setCopied(""), 2000)); }}>
        {tr(copied === "yes" ? "common.copied" : "common.copy")}</button>
      <span className="sr-only" role="status" data-testid={`${testId}-copied`}>{copied === "yes" ? tr("common.copied") : ""}</span></span>
  );
}

/** Claude's pasted-token sign-in (D59 step 1). D94: no second-factor step after sign-in. */
export function ClaudeTokenSignIn({ api, onSignedIn, onSignedOut, startOpen = false, onOpened, label }: {
  label?: string; api: Api; onSignedIn: () => void; onSignedOut: () => void;
  /** Open the card at once (the banner's or the Home step's Sign in); `onOpened` lets the caller drop that wish. */
  startOpen?: boolean; onOpened?: (() => void) | undefined;
}) {
  const tr = useT();
  const [open, setOpen] = useState(startOpen);
  useEffect(() => { if (startOpen) { setOpen(true); onOpened?.(); } }, [startOpen, onOpened]);
  const field = useRef<HTMLInputElement>(null);
  const [filled, setFilled] = useState(false);
  const { busy, start: startBusy, end: endBusy, isBusy } = useBusy();
  const focusAfter = useFocusAfter();
  const [error, setError] = useState<string | undefined>(undefined);
  const errorId = useId(); // Next-1: the field is described by the error line
  const wipe = useCallback(() => { clearSecret(field); setFilled(false); }, []);
  // #304 [automapal-orcie-fe-2]: closing gives focus back to the button that opened the card.
  const close = useCallback(() => { if (isBusy()) return; wipe(); setOpen(false); setError(undefined); focusAfter({ testid: "claude-signin-open" }); }, [wipe, isBusy, focusAfter]);

  async function send() {
    if (isBusy()) return;
    const pasted = field.current?.value ?? "";
    wipe(); // cleared on send, whatever the answer
    setError(undefined);
    // The emptied field turns Sign in off: focus goes back to the field, next to the error.
    if (!isClaudeToken(normalizeClaudeToken(pasted))) { setError(notAToken()); focusAfter({ testid: "claude-token" }); return; }
    startBusy();
    try { await (label === undefined ? api.saveClaudeToken(pasted) : api.saveClaudeToken(pasted, label)); setOpen(false); onSignedIn(); }
    catch (e) {
      if (e instanceof SignedOutError) { onSignedOut(); return; }
      setError(providerSignInErrorText(e, "Claude", "claude"));
      focusAfter({ testid: "claude-token" });
    } finally { endBusy(); }
  }

  if (!open) {
    return (
      <div className="provider-signin claude-signin">
        <div className="row"><button type="button" className="primary" data-testid="claude-signin-open" onClick={() => { setOpen(true); setError(undefined); }}>{tr("settings.providers.claude.open")}</button></div>
        <p className="admin-sub" data-testid="provider-hint-claude">{cliHint(tr, "orcie provider signin claude")}</p>
      </div>
    );
  }
  return (
    <div className="provider-signin claude-signin" data-testid="claude-signin-card" onKeyDown={onEscape(close)}>
      {/* #213: a server install has no npm; lead with the CLI, which uses the Claude tool in Orcie's agent image. */}
      <p data-testid="claude-step-server">{rich(tr("settings.providers.claude.server"), { cmd: <CopyCommand cmd={CLAUDE_SERVER_COMMAND} testId="claude-server" /> })}</p>
      <p data-testid="claude-step-elsewhere">{tr("settings.providers.claude.elsewhere")}</p>
      <ol>
        <li data-testid="claude-step-install">{rich(tr("settings.providers.claude.install"), { cmd: <CopyCommand cmd={CLAUDE_INSTALL_COMMAND} testId="claude-install" /> })}</li>
        <li data-testid="claude-step-token">{rich(tr("settings.providers.claude.run"), { cmd: <CopyCommand cmd={CLAUDE_TOKEN_COMMAND} testId="claude-setup-token" /> })}</li>
        <li>{rich(tr("settings.providers.claude.paste"), { prefix: <code>{CLAUDE_TOKEN_PREFIX}</code> })}</li>
      </ol>
      <SecretInput testId="claude-token" label={tr("settings.providers.claude.label")} inputRef={field} onFilled={setFilled} onEscape={close} disabled={busy} invalid={error !== undefined} errorId={errorId} autoFocus />
      <div className="row">
        <button type="button" className="primary" data-testid="claude-token-save" disabled={!filled && !busy} aria-disabled={busy} onClick={() => void send()}>{tr(busy ? "settings.providers.signingIn" : "settings.providers.signIn")}</button>
        <button type="button" data-testid="claude-token-cancel" aria-disabled={busy} onClick={close}>{tr("settings.providers.cancel")}</button>
      </div>
      {error ? <p className="error" role="alert" id={errorId} data-testid="claude-signin-error">{error}</p> : null}
      <p className="admin-sub">{tr("settings.providers.claude.privacy")}</p>
    </div>
  );
}

const GEMINI_ERRORS: Readonly<Record<string, TKey>> = {
  no_flow: "settings.providers.gemini.err.noFlow",
  bad_code: "settings.providers.gemini.err.badCode",
  exchange_failed: "settings.providers.gemini.err.exchangeFailed",
  no_project: "settings.providers.gemini.err.noProject",
};

/**
 * D103 (backend-dev-2's shape): Gemini signs in with the owner's Google account by pasting a code. Start gets Google's sign-in
 * page; the owner signs in there, Google shows a code, and it is pasted here once. The tokens stay on the server.
 */
export function GeminiSignIn({ api, onSignedIn, onSignedOut, label }: { api: Api; onSignedIn: () => void; onSignedOut: () => void; label?: string }) {
  const tr = useT();
  const [url, setUrl] = useState<string | undefined>(undefined);
  const field = useRef<HTMLInputElement>(null);
  const [filled, setFilled] = useState(false);
  const { busy, start: startBusy, end: endBusy, isBusy } = useBusy();
  const focusAfter = useFocusAfter();
  const [error, setError] = useState<string | undefined>(undefined);
  const errorId = useId(); // Next-1: the field is described by the error line
  const wipe = useCallback(() => { clearSecret(field); setFilled(false); }, []);
  /** True when the error ends the flow (back to Start). */
  const failed = (e: unknown): boolean => {
    if (e instanceof SignedOutError) { onSignedOut(); return false; }
    const key = e instanceof ApiError && e.code ? GEMINI_ERRORS[e.code] : undefined;
    setError(key ? t(key) : providerSignInErrorText(e, "Gemini", "gemini"));
    if (e instanceof ApiError && (e.code === "no_flow" || e.code === "exchange_failed")) { setUrl(undefined); return true; }
    return false;
  };
  async function start() {
    if (!startBusy()) return;
    setError(undefined);
    // #304 [automapal-orcie-fe-2]: Start is replaced by the steps; focus goes to the first one (the link).
    try { setUrl(await api.geminiSignInStart(label)); focusAfter({ testid: "gemini-signin-open" }); } catch (e) { failed(e); } finally { endBusy(); }
  }
  async function finish() {
    if (isBusy()) return;
    const code = field.current?.value ?? "";
    wipe(); setError(undefined);
    if (code.trim() === "") return;
    startBusy();
    try { await (label === undefined ? api.geminiSignInFinish(code) : api.geminiSignInFinish(code, label)); setUrl(undefined); onSignedIn(); }
    catch (e) { focusAfter({ testid: failed(e) ? "gemini-signin-start" : "gemini-code" }); } finally { endBusy(); }
  }
  async function cancel() {
    if (isBusy()) return;
    wipe(); setUrl(undefined); setError(undefined);
    focusAfter({ testid: "gemini-signin-start" });
    try { await api.geminiSignInCancel(); } catch (e) { if (e instanceof SignedOutError) onSignedOut(); }
  }
  if (!url) {
    return (
      <div className="provider-signin gemini-signin">
        <div className="row"><button type="button" className="primary" data-testid="gemini-signin-start" aria-disabled={busy} aria-describedby={error ? errorId : undefined} onClick={() => void start()}>{tr(busy ? "settings.providers.starting" : "settings.providers.gemini.start")}</button></div>
        <p className="admin-sub" data-testid="provider-hint-gemini">{cliHint(tr, "orcie provider signin gemini")}</p>
        {error ? <p className="error" role="alert" id={errorId} data-testid="gemini-signin-error">{error}</p> : null}
      </div>
    );
  }
  return (
    <div className="provider-signin gemini-signin" data-testid="gemini-signin-card" onKeyDown={onEscape(() => void cancel())}>
      <ol>
        <li>{rich(tr("settings.providers.gemini.step1"), { link: <a href={url} target="_blank" rel="noopener noreferrer" data-testid="gemini-signin-open">{tr("settings.providers.gemini.openLink")}</a> })}</li>
        <li>{tr("settings.providers.gemini.step2")}</li>
      </ol>
      <SecretInput testId="gemini-code" label={tr("settings.providers.gemini.label")} inputRef={field} onFilled={setFilled} onEscape={() => void cancel()} disabled={busy} invalid={error !== undefined} errorId={errorId} />
      <div className="row">
        <button type="button" className="primary" data-testid="gemini-code-save" disabled={!filled && !busy} aria-disabled={busy} onClick={() => void finish()}>{tr(busy ? "settings.providers.signingIn" : "settings.providers.signIn")}</button>
        <button type="button" data-testid="gemini-signin-cancel" aria-disabled={busy} onClick={() => void cancel()}>{tr("settings.providers.cancel")}</button>
      </div>
      {error ? <p className="error" role="alert" id={errorId} data-testid="gemini-signin-error">{error}</p> : null}
      <p className="admin-sub">{tr("settings.providers.gemini.privacy")}</p>
    </div>
  );
}

export function ProvidersSection({ api, onSignedOut, onChanged, providerSetup, claudeOpen = false, onClaudeOpened }: { api: Api; onSignedOut: () => void; onChanged?: (() => void) | undefined; providerSetup?: Readonly<Record<string, ProviderSetupStatus>> | undefined; claudeOpen?: boolean; onClaudeOpened?: (() => void) | undefined }) {
  const tr = useT();
  const [providers, setProviders] = useState<readonly ProviderInfo[] | undefined>(undefined);
  const [setupStates, setSetupStates] = useState<Readonly<Record<string, ProviderSetupState>>>({});
  const reportSetup = useCallback((id: string, state: ProviderSetupState) => {
    setSetupStates((prev) => prev[id] === state ? prev : { ...prev, [id]: state });
  }, []);
  const [note, setNote] = useState<{ ok: boolean; text: string } | undefined>(undefined);
  const { busy, start: startBusy, end: endBusy, isBusy } = useBusy();
  const [rev, setRev] = useState(0);
  const fail = useCallback((e: unknown) => { if (e instanceof SignedOutError) onSignedOut(); else setNote({ ok: false, text: t("settings.providers.readFailed") }); }, [onSignedOut]);
  // Only the newest list counts: a slow answer to an earlier load (e.g. the one after signing in) must not land after the one
  // that follows a sign-out and show the provider as signed in again (QA: seen in CI under load).
  const loadSeq = useRef(0);
  const load = useCallback(async () => {
    const mine = ++loadSeq.current;
    try { const list = await api.providers(); if (mine === loadSeq.current) { setProviders(list); setRev(mine); } } catch (e) { if (mine === loadSeq.current) fail(e); }
  }, [api, fail]);
  useEffect(() => { void load(); }, [load]);

  // Signing out stops every agent on that provider until the owner signs in again, so it asks first (commander, QA on #115).
  const [confirming, setConfirming] = useState<string | undefined>(undefined);
  // #304 [automapal-orcie-fe-2]: the card stays open (its buttons off) until the answer, then closes with focus on the note.
  async function signOut(p: ProviderInfo) {
    if (!startBusy()) return;
    setNote(undefined);
    try { await api.signOutProvider(p.id); setNote({ ok: true, text: t("settings.providers.noteSignedOut", { name: nameOf(p) }) }); await load(); onChanged?.(); }
    catch (e) { if (e instanceof SignedOutError) onSignedOut(); else setNote({ ok: false, text: providerSignInErrorText(e, nameOf(p), p.id) }); }
    finally { endBusy(); setConfirming(undefined); focusAfter({ testid: "providers-note" }); }
  }
  const askSignOut = (p: ProviderInfo) => { if (isBusy()) return; setNote(undefined); setConfirming(p.id); focusAfter({ testid: `provider-signout-cancel-${p.id}` }); };
  const keepSignedIn = (p: ProviderInfo) => { if (isBusy()) return; setConfirming(undefined); focusAfter({ testid: `provider-signout-${p.id}` }); };
  const signedIn = useCallback((p: ProviderInfo) => { setNote({ ok: true, text: t("settings.providers.noteSignedIn", { name: nameOf(p) }) }); focusAfter({ testid: "providers-note" }); void load(); onChanged?.(); }, [load, onChanged]); // eslint-disable-line react-hooks/exhaustive-deps
  // #269 [automapal-orcie-fe-3]: a setup the owner started ends with its block gone (the sign-in takes its place), so focus fell
  // to the page; it goes to the "ready" note once the new list is shown. Declared before useFocusAfter (same commit).
  const afterSetup = useRef<string | undefined>(undefined);
  useEffect(() => {
    const id = afterSetup.current;
    const p = providers?.find((x) => x.id === id);
    if (id === undefined || (p && (p.notSetUp || p.setup !== undefined))) return;
    afterSetup.current = undefined;
    focusAfter({ testid: "providers-note" });
  }, [providers]); // eslint-disable-line react-hooks/exhaustive-deps
  const focusAfter = useFocusAfter();
  const setupDone = useCallback((p: ProviderInfo, pressed: boolean) => { if (pressed) afterSetup.current = p.id; setNote({ ok: true, text: t("settings.providers.setup.readyNote", { name: nameOf(p) }) }); void load(); onChanged?.(); }, [load, onChanged]);

  return (
    <div className="providers-section" data-testid="providers-section">
      <h2>{tr("settings.providers.title")}</h2>
      {note ? <p className={note.ok ? "admin-ok" : "error"} role={note.ok ? "status" : "alert"} tabIndex={-1} data-testid="providers-note">{note.text}</p> : null}
      {providers === undefined ? <p role="status" data-testid="providers-loading">{tr("settings.providers.loading")}</p> : (
        <ul className="provider-list">
          {providers.map((p) => {
            const active = setupStates[p.id];
            const setup = active === "building" || active === "failed" ? active : p.setup;
            return (
            <li key={p.id} className="provider-row" data-testid={`provider-${p.id}`}>
              <div className="provider-head">
                <ProviderIcon id={p.id} name={nameOf(p)} />
                <div className="provider-title">
                  <strong>{nameOf(p)}</strong>
                  <span className={p.signedIn ? "provider-state on" : setup === "failed" ? "provider-state warn" : "provider-state todo"} data-testid={`provider-state-${p.id}`}>
                    {setup === "building" ? tr("settings.providers.state.settingUp") : setup === "failed" ? tr("settings.providers.state.setupFailed") : p.notSetUp ? tr("settings.providers.state.notSetUp") : p.signedIn ? (p.kind === "chatgpt" ? tr("settings.providers.state.chatgpt") : p.kind === "google" ? tr("settings.providers.state.google") : tr("settings.providers.state.signedIn")) : tr("settings.providers.state.notSignedIn")}
                  </span>
                </div>
                {p.signedIn && (CHATGPT_PROVIDERS.has(p.id) || p.id === "claude" || p.id === "gemini" || p.id === "deepseek") && confirming !== p.id ? <button type="button" className="provider-signout" data-testid={`provider-signout-${p.id}`} aria-disabled={busy} onClick={() => askSignOut(p)}>{tr("settings.providers.signOut")}</button> : null}
              </div>
              {p.signedIn && confirming === p.id ? (
                <div className="provider-confirm" role="alertdialog" aria-labelledby={`provider-signout-ask-text-${p.id}`} aria-describedby={`provider-signout-text-${p.id}`} data-testid={`provider-signout-ask-${p.id}`} onKeyDown={onEscape(() => keepSignedIn(p))}>
                  {/* #243 [automapal-orcie-frontend]: named by the question, described by the warning only (it read the question twice). */}
                  <p><strong id={`provider-signout-ask-text-${p.id}`}>{tr("settings.providers.signOutAsk", { name: nameOf(p) })}</strong> <span id={`provider-signout-text-${p.id}`}>{tr("settings.providers.signOutWarn", { name: nameOf(p) })}</span></p>
                  <div className="row">
                    <button type="button" className="danger" data-testid={`provider-signout-confirm-${p.id}`} aria-disabled={busy} onClick={() => void signOut(p)}>{tr("settings.providers.signOut")}</button>
                    <button type="button" data-testid={`provider-signout-cancel-${p.id}`} aria-disabled={busy} onClick={() => keepSignedIn(p)}>{tr("settings.providers.cancel")}</button>
                  </div>
                </div>
              ) : null}
              {p.signedIn && !p.notSetUp && p.setup === undefined && ACCOUNT_PROVIDERS.has(p.id) ? <ProviderAccounts api={api} provider={p} name={nameOf(p)} rev={rev} onSignedOut={onSignedOut} onChanged={() => { void load(); onChanged?.(); }} note={setNote} /> : null}
              {p.id === "local" && !p.notSetUp && p.setup === undefined ? <LocalModelCard api={api} rev={rev} onSignedOut={onSignedOut} onChanged={() => { void load(); onChanged?.(); }} note={setNote} /> : null}
              {p.notSetUp || p.setup !== undefined ? <ProviderSetup api={api} provider={p} name={nameOf(p)} live={providerSetup?.[p.id]} onDone={(pressed) => setupDone(p, pressed)} onSignedOut={onSignedOut} onState={reportSetup} /> : null}
              {p.id === "claude" && !p.signedIn && !p.notSetUp && p.setup === undefined ? <ClaudeTokenSignIn api={api} onSignedIn={() => signedIn(p)} onSignedOut={onSignedOut} startOpen={claudeOpen} onOpened={onClaudeOpened} /> : null}
              {p.id === "gemini" && !p.signedIn && !p.notSetUp && p.setup === undefined ? <GeminiSignIn api={api} onSignedIn={() => signedIn(p)} onSignedOut={onSignedOut} /> : null}
              {p.id === "deepseek" && !p.signedIn && !p.notSetUp && p.setup === undefined ? <DeepSeekKey api={api} onSignedIn={() => signedIn(p)} onSignedOut={onSignedOut} /> : null}
              {CHATGPT_PROVIDERS.has(p.id) && !p.signedIn && !p.notSetUp && p.setup === undefined ? <ChatGPTSignIn api={api} provider={p} onSignedIn={() => signedIn(p)} onSignedOut={onSignedOut} /> : null}
            </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
