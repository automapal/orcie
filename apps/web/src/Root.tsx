import { useCallback, useEffect, useState } from "react";
import { SignedOutError, type Api } from "./api";
import { App, type AppProps } from "./App";
import { EnrollScreen, VerifyScreen } from "./TwoFactor";
import { takeSigninOutcome, WaitingScreen } from "./SignedOut";

type Screen =
  | { kind: "loading" }
  | { kind: "app"; enrolled: boolean; recoveryCodesLeft?: number | undefined; canEnroll?: boolean }
  | { kind: "verify" }
  | { kind: "enroll"; required: boolean }
  | { kind: "waiting" };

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
  const [owner, setOwner] = useState(true);

  const check = useCallback(async () => {
    try {
      const s = await api.session();
      setOutcome(undefined);
      if (s.personState === "pending") { setScreen({ kind: "waiting" }); return; }
      setOwner(s.role === "owner");
      if (s.secondFactorRequired && !s.secondFactorPassed) {
        setScreen(s.secondFactorEnrolled ? { kind: "verify" } : { kind: "enroll", required: true });
        return;
      }
      setScreen({ kind: "app", enrolled: s.secondFactorEnrolled === true });
      // GET /api/2fa answering at all means this server has two-factor; only then is set-up offered.
      api.twoFactorStatus().then((t) => setScreen((cur) => (cur.kind === "app"
        ? { ...cur, canEnroll: true, ...(cur.enrolled ? { recoveryCodesLeft: t.recoveryCodesLeft } : {}) } : cur))).catch(() => undefined);
    } catch (e) {
      // Signed out (or the server is down): the app shows its own signed-out screen.
      setScreen({ kind: "app", enrolled: false });
      if (!(e instanceof SignedOutError)) return;
    }
  }, [api]);

  useEffect(() => { void check(); }, [check]);
  useEffect(() => api.onSecondFactorRequired(() => { void check(); }), [api, check]);

  const restart = () => { setGeneration((g) => g + 1); void check(); };
  const toApp = () => setScreen({ kind: "app", enrolled: false });

  switch (screen.kind) {
    case "loading": return <main className="loading"><p>Loading…</p></main>;
    case "waiting": return <WaitingScreen onRecheck={() => void check()} onSignOut={() => { api.logout().catch(() => undefined).finally(() => { setGeneration((g) => g + 1); setScreen({ kind: "app", enrolled: false }); }); }} />;
    case "verify": return <VerifyScreen api={api} onPassed={restart} onSignedOut={toApp} />;
    case "enroll": return <EnrollScreen api={api} required={screen.required} onDone={restart} onCancel={() => void check()} onSignedOut={toApp} />;
    case "app":
      return <App key={generation} {...props} isOwner={owner} signinOutcome={outcome} twoFactor={{ enrolled: screen.enrolled, recoveryCodesLeft: screen.recoveryCodesLeft }}
        onSetUpTwoFactor={screen.enrolled || !screen.canEnroll ? undefined : () => setScreen({ kind: "enroll", required: false })} onTwoFactorDone={restart} />;
  }
}
