// C0 (D40): connect this Orcie to the Automapal cloud, so the owner can sign in with Google from anywhere. The owner starts it
// here, approves it at the cloud after signing in with Google there, and this page follows along until it is done. Shown only
// when this build offers the cloud. The approve address is the server's, shown as a link only when it is plain https.
import { useCallback, useEffect, useState } from "react";
import { ApiError, SignedOutError, type Api, type CloudStatus } from "./api";

function refusal(e: unknown): string {
  if (e instanceof ApiError) {
    if (e.code === "2fa_required") return "Turn on two-step sign-in first: connecting to the cloud lets you sign in from anywhere, so it needs it.";
    if (e.code === "cloud_unreachable") return "The Automapal cloud can't be reached right now. Try again in a minute.";
    if (e.code === "already_registered") return "This Orcie is already connected.";
    if (e.code === "cloud_unavailable") return "This Orcie can't connect to the Automapal cloud yet.";
    if (e.code === "cloud_refused" || e.status === 409) return "The cloud refused the request. Try again; if it keeps happening, tell us.";
  }
  return "That didn't work. Try again.";
}

export function CloudSection({ api, onSignedOut, onNeedTwoFactor, pollMs = 3000 }: { api: Pick<Api, "cloudStatus" | "cloudRegister">; onSignedOut: () => void; onNeedTwoFactor?: (() => void) | undefined; pollMs?: number }) {
  const [s, setS] = useState<CloudStatus | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ text: string; twoFactor: boolean } | undefined>(undefined);
  // Set once the owner started connecting in this page: if the approve address goes away without a connection, say so.
  const [started, setStarted] = useState(false);
  const fail = useCallback((e: unknown) => {
    if (e instanceof SignedOutError) { onSignedOut(); return; }
    setError({ text: refusal(e), twoFactor: e instanceof ApiError && e.code === "2fa_required" });
  }, [onSignedOut]);
  const load = useCallback(async () => { try { setS(await api.cloudStatus()); } catch (e) { fail(e); } }, [api, fail]);
  useEffect(() => { void load(); }, [load]);
  const waiting = s !== undefined && !s.registered && s.approveUrl !== undefined;
  useEffect(() => {
    if (!waiting || pollMs <= 0) return;
    const t = setInterval(() => { void load(); }, pollMs);
    return () => clearInterval(t);
  }, [waiting, pollMs, load]);

  async function connect() {
    setBusy(true); setError(undefined);
    try { const approveUrl = await api.cloudRegister(); setStarted(true); setS((o) => ({ ...(o ?? { offered: true, registered: false, signInReady: false }), approveUrl })); }
    catch (e) { fail(e); }
    finally { setBusy(false); }
  }

  if (!s || !s.offered) return null;
  return (
    <div className="pair-section" data-testid="cloud-section">
      <h2>Automapal cloud</h2>
      {s.registered ? (
        <p data-testid="cloud-connected">Connected{s.instanceId ? <> as <code>{s.instanceId}</code></> : null}. {s.signInReady
          ? "You can sign in with Google from anywhere; it still asks for your two-step code."
          : "Signing in with Google through the cloud isn't ready yet on this Orcie."}</p>
      ) : waiting ? (
        <div data-testid="cloud-waiting">
          <p>Almost there: approve this Orcie at the Automapal cloud. Sign in with Google there, then approve. This page updates by itself.</p>
          <p><a className="google-signin" data-testid="cloud-approve" href={s.approveUrl} target="_blank" rel="noopener noreferrer">Approve at the Automapal cloud</a></p>
          <p className="admin-sub">The approval expires after 10 minutes. Then start again here.</p>
        </div>
      ) : (
        <>
          <p>Connect this Orcie to the Automapal cloud to sign in with Google from any device. Your conversations stay on this computer.</p>
          {started ? <p className="error" role="alert" data-testid="cloud-expired">Connecting didn't finish: the approval expired or was refused. Start again.</p> : null}
          <div className="row"><button type="button" className="primary" data-testid="cloud-connect" disabled={busy} onClick={() => void connect()}>{busy ? "Connecting…" : "Connect to the Automapal cloud"}</button></div>
        </>
      )}
      {error ? <p className="error" role="alert" data-testid="cloud-error">{error.text}{error.twoFactor && onNeedTwoFactor
        ? <> <button type="button" className="link" data-testid="cloud-2fa" onClick={onNeedTwoFactor}>Set up two-step sign-in</button></> : null}</p> : null}
    </div>
  );
}
