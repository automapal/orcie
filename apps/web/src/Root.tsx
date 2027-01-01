import { reloadInto } from "./sessions";
import { Component, lazy, Suspense, useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { ApiError, SignedOutError, type Api } from "./api";
import type { AppProps } from "./App";
import type { MemberSessionState, MemberStatus, SessionBody } from "./contract";
import { ResetPage, resetTokenOf } from "./Password";
import { EnrollScreen, VerifyScreen } from "./TwoFactor";
import { JoinPage, joinTokenOf, SignedOut, takePluginOutcomeId, takeSigninOutcome, WaitingScreen } from "./SignedOut";
import { adoptServerLocale, useT } from "./i18n";

// Bundle ruling (2026-12-06): the sign-in screens are the small first download; the app itself loads only once there is a
// session, so a signed-out phone on the public address does not fetch it at all.
const App = lazy(() => import("./App").then((m) => ({ default: m.App })));
function Loading() { const tr = useT(); return <main className="loading"><p>{tr("common.loading")}</p></main>; }
const loading = <Loading />;

/** A whole-page notice. The page keeps its <main> landmark; only the words are the alert (Reload sits outside it), and the
 * heading takes focus, since the notice replaces whatever had focus (board #232) [automapal-orcie-fe-4]. */
function PageNotice({ testId, title, children }: { testId: string; title: string; children: ReactNode }) {
  const tr = useT();
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => { heading.current?.focus(); }, []);
  return (
    <main className="signed-out" data-testid={testId}>
      <div role="alert">
        <h1 ref={heading} tabIndex={-1}>{title}</h1>
        {children}
      </div>
      <p><button type="button" className="so-reload" data-testid="reload-page" onClick={() => window.location.reload()}>{tr("signin.busy.reload")}</button></p>
    </main>
  );
}

/** The public address allows a limited number of requests a minute; past it everything answers 429 for the rest of the minute.
 * Said plainly, with a reload, instead of a blank page (PM's find on alpha.user…). */
export function TooBusy({ kind, retryMs = 60_000, onRetry }: { kind: "limit" | "load"; retryMs?: number; onRetry?: () => void }) {
  useEffect(() => {
    if (!onRetry || retryMs <= 0) return;
    const t = setTimeout(onRetry, retryMs);
    return () => clearTimeout(t);
  }, [onRetry, retryMs]);
  const tr = useT();
  return (
    <PageNotice testId={kind === "limit" ? "too-many-requests" : "load-failed"} title={tr(kind === "limit" ? "signin.busy.limit.title" : "signin.busy.load.title")}>
      <p>{tr(kind === "limit" ? "signin.busy.limit.lead" : "signin.busy.load.lead")}</p>
    </PageNotice>
  );
}

/** True for a failed load of the app's own code (a dropped connection or a 429 on a chunk), the only error that means "too busy". */
export function isChunkLoadError(e: unknown): boolean {
  const name = (e as { name?: unknown } | null)?.name;
  const msg = e instanceof Error ? e.message : typeof e === "string" ? e : "";
  return name === "ChunkLoadError" || /Failed to fetch dynamically imported module|error loading dynamically imported module|Importing a module script failed|Loading chunk .* failed|\b429\b/i.test(msg);
}

/** Any other crash: say so, with the message and a reload, rather than blaming load. */
export function Broke({ error }: { error: unknown }) {
  const tr = useT();
  const message = error instanceof Error ? error.message : String(error);
  return (
    <PageNotice testId="page-broke" title={tr("signin.broke.title")}>
      <p data-testid="page-broke-message">{message}</p>
    </PageNotice>
  );
}

/** A failed load of the app's own code shows TooBusy; any other render crash shows Broke (with the message), not a blank page. */
export class LoadGuard extends Component<{ children: ReactNode }, { error?: unknown; failed: boolean }> {
  override state: { error?: unknown; failed: boolean } = { failed: false };
  static getDerivedStateFromError(error: unknown): { error: unknown; failed: boolean } { return { error, failed: true }; }
  override componentDidCatch(error: unknown) { console.error("Orcie render crash:", error); }
  override render() {
    if (!this.state.failed) return this.props.children;
    return isChunkLoadError(this.state.error) ? <TooBusy kind="load" /> : <Broke error={this.state.error} />;
  }
}

type Screen =
  | { kind: "loading" }
  | { kind: "app"; enrolled: boolean; recoveryCodesLeft?: number | undefined; canEnroll?: boolean }
  | { kind: "verify" }
  | { kind: "enroll"; required: boolean }
  | { kind: "waiting"; state: Pick<MemberSessionState, "status" | "retryAfter"> }
  | { kind: "busy" }
  | { kind: "signedOut" };

/** A member's state (D78). The owner has none. Strict: a member body with no `status`, or an unknown one, waits as pending. It is
 * never read from `personState`, because an approved member who hasn't enrolled has personState approved and must not see the app. */
export function memberState(s: { role: string; status?: unknown; retryAfter?: unknown }): MemberSessionState | undefined {
  if (s.role === "owner") return undefined;
  const known: readonly MemberStatus[] = ["pending", "denied", "approved"];
  const status: MemberStatus = known.includes(s.status as MemberStatus) ? (s.status as MemberStatus) : "pending";
  return {
    status,
    ...(typeof s.retryAfter === "number" && s.retryAfter >= 0 ? { retryAfter: s.retryAfter } : {}),
  };
}

/**
 * Decides between the 2FA screens and the app from GET /api/session (spec 04 section 2). A 403 `2fa_required` anywhere makes
 * it read the session again; the screen is never chosen from the 403 alone.
 */
export function Root(props: AppProps) {
  const { api } = props;
  const [screen, setScreen] = useState<Screen>({ kind: "loading" });
  const [generation, setGeneration] = useState(0);
  // A failed Google sign-in's outcome is shown on the signed-out screen it lands on, and dropped once a session is in: a later
  // revoke or expiry then says "Your sign-in has ended", not "Signing in with Google didn't work" (commander's find).
  const [outcome, setOutcome] = useState(() => takeSigninOutcome());
  const [pluginOutcome] = useState(() => takePluginOutcomeId()); // d1632 §4 [automapal-orcie-be-3]
  const [owner, setOwner] = useState(true);
  // A member session may say whether the owner let them post; absent means the server decides when they try.
  const [memberCanSend, setMemberCanSend] = useState<boolean | undefined>(undefined);

  const canSendOf = (s: SessionBody) => (s.role !== "owner" && typeof (s as unknown as { canSend?: unknown }).canSend === "boolean" ? (s as unknown as { canSend: boolean }).canSend : undefined);
  const followSession = useCallback((s: SessionBody) => { if (s.role !== "owner") setMemberCanSend(canSendOf(s)); }, []);

  const check = useCallback(async () => {
    try {
      const s = await api.session();
      // D140: the person's saved language, unless this browser has a choice of its own.
      adoptServerLocale((s as { locale?: unknown }).locale);
      setOutcome(undefined);
      const member = memberState(s);
      if (member && (member.status === "pending" || member.status === "denied")) { setScreen({ kind: "waiting", state: member }); return; }
      setOwner(s.role === "owner");
      setMemberCanSend(canSendOf(s));
      if (s.secondFactorRequired && !s.secondFactorPassed) {
        setScreen(s.secondFactorEnrolled ? { kind: "verify" } : { kind: "enroll", required: true });
        return;
      }
      // D113: already signed in on a /join address: the link isn't needed (the server answers already_member to a use); go home.
      if (joinTokenOf() || resetTokenOf()) window.history.replaceState({}, "", "/");
      setScreen({ kind: "app", enrolled: s.secondFactorEnrolled === true });
      // GET /api/2fa answering at all means this server has two-factor; only then is set-up offered.
      // #492 [automapal-orcie-fe-4]: a member has the route only when the session says so (features.twoFactor: a password member
      // under passwordSecondFactor, so the set-up offer stays) or with a second factor already on; others would get 404.
      if (s.role === "owner" || s.secondFactorRequired || s.secondFactorEnrolled || (s as { features?: { twoFactor?: unknown } }).features?.twoFactor === true) api.twoFactorStatus().then((t) => setScreen((cur) => (cur.kind === "app"
        ? { ...cur, canEnroll: true, ...(cur.enrolled ? { recoveryCodesLeft: t.recoveryCodesLeft } : {}) } : cur))).catch(() => undefined);
    } catch (e) {
      // Signed out: the sign-in screen, without loading the app. Over the public address's request limit: say so and look again
      // in a minute (the app's code would hit the same limit). The server down (or another error): the app, which retries.
      setScreen(e instanceof SignedOutError ? { kind: "signedOut" } : e instanceof ApiError && e.status === 429 ? { kind: "busy" } : { kind: "app", enrolled: false });
    }
  }, [api]);

  useEffect(() => { void check(); }, [check]);
  useEffect(() => api.onSecondFactorRequired(() => { void check(); }), [api, check]);

  const restart = () => { setGeneration((g) => g + 1); void check(); };
  const toSignedOut = () => setScreen({ kind: "signedOut" });

  switch (screen.kind) {
    case "loading": return loading;
    case "signedOut": {
      const join = joinTokenOf();
      if (join) return <JoinPage api={api} token={join} outcome={outcome} onSignedIn={() => void check()} />;
      const reset = resetTokenOf();
      return reset ? <ResetPage api={api} token={reset} /> : <SignedOut api={api} outcome={outcome} pluginOutcome={pluginOutcome} onSignedIn={() => void check()} />;
    }
    case "busy": return <TooBusy kind="limit" onRetry={() => void check()} />;
    case "waiting": return <WaitingScreen state={screen.state} onRecheck={() => void check()} onSignOut={() => { void api.logout().catch(() => null).then((next) => { if (next) { reloadInto(); return; } setGeneration((g) => g + 1); setScreen({ kind: "signedOut" }); }); }} />;
    case "verify": return <VerifyScreen api={api} onPassed={restart} onSignedOut={toSignedOut} />;
    case "enroll": return <EnrollScreen api={api} required={screen.required} onDone={restart} onCancel={() => void check()} onSignedOut={toSignedOut} />;
    case "app":
      return <LoadGuard><Suspense fallback={loading}><App key={generation} {...props} onSession={followSession} isOwner={owner} {...(memberCanSend !== undefined ? { canSend: memberCanSend } : {})} signinOutcome={outcome} twoFactor={{ enrolled: screen.enrolled, recoveryCodesLeft: screen.recoveryCodesLeft }}
        onSetUpTwoFactor={screen.enrolled || !screen.canEnroll ? undefined : () => setScreen({ kind: "enroll", required: false })} onTwoFactorDone={restart} /></Suspense></LoadGuard>;
  }
}
