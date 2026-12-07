// C1 (owner, 2026-12-06): Connect asks for the name first; once connected the section shows the name, the address with Copy,
// and whether the tunnel is up. A name is claimed at the cloud and approved there, like Connect; refusals come back in words.
// C0 (D40): connect this Orcie to the Automapal cloud, so the owner can sign in with Google from anywhere. The owner starts it
// here, approves it at the cloud after signing in with Google there, and this page follows along until it is done. Shown only
// when this build offers the cloud. The approve address is the server's, shown as a link only when it is plain https.
import { useCallback, useEffect, useState } from "react";
import { ApiError, SignedOutError, type Api, type CloudDisconnectReason, type CloudStatus } from "./api";
import { ConnectFlow } from "./ConnectReturn";
import { checkName, NAME_DOMAIN, NAME_MAX, NAME_MIN } from "./contract";

function refusal(e: unknown): string {
  if (e instanceof ApiError) {
    if (e.code === "2fa_required") return "Turn on two-step sign-in first: connecting to the cloud lets you sign in from anywhere, so it needs it.";
    if (e.code === "cloud_unreachable") return "The Automapal cloud can't be reached right now. Try again in a minute.";
    if (e.code === "already_registered") return "This Orcie is already connected.";
    if (e.code === "disconnect_pending") return "Orcie is still telling the cloud about the last disconnect. Try again in a minute.";
    if (e.code === "not_registered") return "This Orcie isn't connected to the cloud.";
    if (e.code === "public_fixed") return "This Orcie has a fixed public address set up on the computer, not a cloud name, so there is nothing to disconnect here.";
    if (e.code === "cloud_unavailable") return "This Orcie can't connect to the Automapal cloud yet.";
    if (e.code === "cloud_refused" || e.status === 409) return "The cloud refused the request. Try again; if it keeps happening, tell us.";
  }
  return "That didn't work. Try again.";
}

/** Words for the cloud's name refusals (the server's codes; contract names.ts and server NAME_TEXT). */
export function nameRefusal(code: string | undefined): string {
  switch (code) {
    case "name_taken": return "That name is taken. Pick another.";
    case "name_held": return "That name was given up recently and is held for its owner for 30 days. Pick another.";
    case "name_reserved": return "That name is reserved. Pick another.";
    case "name_invalid": return `Use ${NAME_MIN} to ${NAME_MAX} characters: a-z, 0-9 and - (not at the start or end).`;
    case "same_name": return "That is already this Orcie's name.";
    case "expired": case "request_expired": return "The approval expired before it was finished. Claim the name again.";
    case "rate_limited": return "Too many tries in a short time. Wait a minute, then try again.";
    case "cloud_unreachable": return "The Automapal cloud can't be reached right now. Try again in a minute.";
    case "public_fixed": return "This Orcie has a fixed public address, so it doesn't use a cloud name.";
    case "not_registered": return "Connect this Orcie to the Automapal cloud first.";
    case "2fa_required": return "Turn on two-step sign-in first.";
    default: return "The cloud refused that name. Try another.";
  }
}

/** The early check on the page; the cloud checks again for real. Undefined when the name looks fine. */
function nameProblem(name: string): string | undefined {
  if (name === "") return undefined;
  const c = checkName(name);
  return c === "ok" ? undefined : nameRefusal(c);
}

function NameField({ value, onChange, disabled, testId }: { value: string; onChange: (v: string) => void; disabled: boolean; testId: string }) {
  const problem = nameProblem(value);
  return (
    <div className="cloud-name">
      <label htmlFor={testId}>Your Orcie's name</label>
      <input id={testId} data-testid={testId} value={value} disabled={disabled} maxLength={NAME_MAX} autoComplete="off" autoCapitalize="none" spellCheck={false}
        inputMode="url" aria-describedby={`${testId}-hint`} aria-invalid={problem ? true : undefined}
        onChange={(e) => onChange(e.target.value.trim().toLowerCase())} />
      <p className={problem ? "error" : "admin-sub"} id={`${testId}-hint`} data-testid={`${testId}-hint`}>{problem
        ?? (value ? <>Your address will be <code>https://{value}.{NAME_DOMAIN}</code></> : `${NAME_MIN} to ${NAME_MAX} characters: a-z, 0-9 and -. It becomes your address, https://<name>.${NAME_DOMAIN}.`)}</p>
    </div>
  );
}

/** "This Orcie's key begins with UTJt sqwK", in groups of four so it is easy to compare with the cloud's approve page. */
function KeyLine({ prefix, testId }: { prefix: string | undefined; testId: string }) {
  if (!prefix) return null;
  const groups = prefix.match(/.{1,4}/g)?.join(" ") ?? prefix;
  return <p className="admin-sub" data-testid={testId}>This Orcie's key begins with <code className="cloud-key">{groups}</code>. Approve only if the cloud's page shows the same.</p>;
}

/** Why the cloud hasn't confirmed a disconnect yet, in words; the owner's own action only when there is one (the clock). */
export function disconnectWhy(r: CloudDisconnectReason | undefined): string {
  switch (r) {
    case "cloud_unreachable": return "The cloud can't be reached right now.";
    case "request_expired": return "This computer's clock is more than 5 minutes off. Set it to the right time and Orcie will finish.";
    case "cloud_not_updated": return "The cloud doesn't take disconnects yet; it will once it's updated.";
    case "cloud_refused": return "The cloud refused it.";
    default: return "";
  }
}
const PENDING_TEXT = "Disconnected on this computer: your address no longer reaches it. Orcie is still telling the cloud and keeps trying; Connect waits until that's done.";

function tunnelText(s: CloudStatus): string {
  if (s.tunnel === "on") return "Reachable at this address from anywhere.";
  if (s.tunnel === "error") return `Not reachable right now${s.tunnelError ? `: ${s.tunnelError}` : ""}. Orcie keeps trying.`;
  if (s.tunnel === "connecting") return "Opening the connection…";
  return "Not reachable yet.";
}

export function CloudSection({ api, onSignedOut, onNeedTwoFactor, pollMs = 3000, connectPollMs = 5000, linkOffer = false, navigate = (url) => { window.open(url, "_blank", "noopener,noreferrer"); }, onLinked }: { api: Pick<Api, "cloudStatus" | "cloudRegister" | "cloudClaimName"> & Partial<Pick<Api, "cloudDisconnect" | "cloudConnect" | "publicAddress" | "cloudConnectPending" | "cloudConnectConfirm" | "cloudConnectCancel">>; onSignedOut: () => void; onNeedTwoFactor?: (() => void) | undefined; pollMs?: number; /** D84: how often the one Google sign-in is looked at while waiting. */ connectPollMs?: number; /** D84: connected, but no owner Google account is linked yet: offer the link once. */ linkOffer?: boolean; /** Leaves for the cloud's Google page (tests replace it). */ navigate?: (url: string) => void; /** The owner's Google account was just linked: reload what depends on it. */ onLinked?: () => void }) {
  const [s, setS] = useState<CloudStatus | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ text: string; twoFactor: boolean } | undefined>(undefined);
  // Set once the owner started connecting in this page: if the approve address goes away without a connection, say so.
  const [started, setStarted] = useState(false);
  const [name, setName] = useState("");
  const [copied, setCopied] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [flow, setFlow] = useState(0); // D84: counts Connect starts, so the flow below polls for this one
  const [left, setLeft] = useState<"deleted" | "pending" | undefined>(undefined);
  const fail = useCallback((e: unknown, forName = false) => {
    if (e instanceof SignedOutError) { onSignedOut(); return; }
    const code = e instanceof ApiError ? e.code : undefined;
    setError({ text: forName && code !== "2fa_required" ? nameRefusal(code) : refusal(e), twoFactor: code === "2fa_required" });
  }, [onSignedOut]);
  const load = useCallback(async () => { try { setS(await api.cloudStatus()); } catch (e) { fail(e); } }, [api, fail]);
  useEffect(() => { void load(); }, [load]);
  const waiting = s !== undefined && !s.registered && s.approveUrl !== undefined;
  // Follow along while something is on its way: the Connect approve, a name's approve, the tunnel opening.
  const opening = s?.registered === true && s.nameState === "active" && s.tunnel !== "on";
  // A disconnect the cloud hasn't confirmed is followed slowly (every 30 s), so the note goes once it's done.
  const follow = waiting || s?.nameState === "pending" || opening || s?.disconnectPending === true;
  // A tunnel that never comes up (no relay on this build, or one that keeps failing) is asked about every 30 s after the first
  // minute, not every 3 s for ever (QA on eb5be87).
  const [slowAfter, setSlowAfter] = useState(0);
  useEffect(() => { if (!opening) setSlowAfter(0); else setSlowAfter((t) => t || Date.now() + 60_000); }, [opening]);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!follow || pollMs <= 0) return;
    const slow = (opening && !waiting && s?.nameState !== "pending" && slowAfter > 0 && Date.now() >= slowAfter) || (s?.disconnectPending === true && !waiting);
    const t = setTimeout(() => { void load().then(() => setTick((n) => n + 1)); }, slow ? Math.max(pollMs, 30_000) : pollMs);
    return () => clearTimeout(t);
  }, [follow, opening, waiting, s?.nameState, s?.disconnectPending, slowAfter, pollMs, load, tick]);

  // D84: Connect, the link and its confirm are for the computer itself. On the public address nothing here starts them.
  const onPublic = api.publicAddress === true;
  async function connect() {
    setBusy(true); setError(undefined);
    if (api.cloudConnect) {
      // One Google sign-in at the cloud, then back to Settings (ConnectReturn). A server without the route falls back to the older Connect.
      try { navigate(await api.cloudConnect(name)); setFlow((n) => n + 1); setBusy(false); return; }
      catch (e) { if (!(e instanceof ApiError && (e.status === 404 || e.status === 501))) { fail(e, true); setBusy(false); return; } }
    }
    try { const approveUrl = await api.cloudRegister(name || undefined); setStarted(true); setS((o) => ({ ...(o ?? { offered: true, registered: false, signInReady: false }), approveUrl })); }
    catch (e) { fail(e); }
    finally { setBusy(false); }
  }
  async function claim() {
    setBusy(true); setError(undefined);
    try { const nameApproveUrl = await api.cloudClaimName(name); setS((o) => (o ? { ...o, nameState: "pending", pendingName: name, ...(nameApproveUrl ? { nameApproveUrl } : {}) } : o)); }
    catch (e) { fail(e, true); }
    finally { setBusy(false); }
  }
  async function disconnect() {
    if (!api.cloudDisconnect) return;
    setBusy(true); setError(undefined);
    try { const r = await api.cloudDisconnect(); setConfirming(false); setStarted(false); setLeft(r.cloud); await load(); }
    catch (e) { setConfirming(false); fail(e); }
    finally { setBusy(false); }
  }
  async function copy(text: string) {
    try { await navigator.clipboard.writeText(text); setCopied(true); setTimeout(() => setCopied(false), 2000); } catch { setCopied(false); }
  }

  if (!s || !s.offered) return null;
  const nameOk = name !== "" && checkName(name) === "ok";
  return (
    <div className="pair-section" id="cloud-section" data-testid="cloud-section">
      <h2>Automapal cloud</h2>
      {!onPublic && api.cloudConnectPending && api.cloudConnectConfirm && api.cloudConnectCancel ? <ConnectFlow api={api as never} start={flow} pollMs={connectPollMs} onDone={() => { onLinked?.(); void load(); }} onSignedOut={onSignedOut} /> : null}
      {s.registered ? (
        <>
          <p data-testid="cloud-connected">Connected{s.instanceId ? <> as <code>{s.instanceId}</code></> : null}. {s.signInReady
            ? "You can sign in with Google from anywhere; it still asks for your two-step code."
            : "Signing in with Google through the cloud isn't ready yet on this Orcie."}</p>
          {linkOffer && !onPublic ? <p data-testid="cloud-link-offer">No Google account is linked as this Orcie's owner yet, so your address won't recognise you. <a className="google-signin" data-testid="cloud-link-offer-link" href="/api/auth/google/link">Link my Google account</a></p> : null}
          {s.nameState === "active" && s.name ? (
            <div data-testid="cloud-address-block">
              <p className="cloud-address">Your address: {s.address
                ? <a data-testid="cloud-address" href={s.address} target="_blank" rel="noopener noreferrer">{s.address}</a>
                : <code data-testid="cloud-address">{`https://${s.name}.${NAME_DOMAIN}`}</code>}
                {" "}<button type="button" data-testid="cloud-address-copy" onClick={() => void copy(s.address ?? `https://${s.name}.${NAME_DOMAIN}`)}>{copied ? "Copied" : "Copy"}</button></p>
              <p className={s.tunnel === "error" ? "error" : "admin-sub"} role="status" data-testid="cloud-tunnel">{tunnelText(s)}</p>
            </div>
          ) : s.nameState === "pending" ? (
            <div data-testid="cloud-name-waiting">
              <p>Almost there: approve the name <code>{s.pendingName ?? name}</code> at the Automapal cloud. This page updates by itself.</p>
              {s.nameApproveUrl ? <p><a className="google-signin" data-testid="cloud-name-approve" href={s.nameApproveUrl} target="_blank" rel="noopener noreferrer">Approve the name</a></p> : null}
              <KeyLine prefix={s.keyPrefix} testId="cloud-name-key" />
            </div>
          ) : (
            <div data-testid="cloud-name-pick">
              <p>Pick a name for this Orcie. It becomes the address you open from your phone or any computer.</p>
              {s.nameState === "refused" && s.nameError ? <p className="error" role="alert" data-testid="cloud-name-refused">{nameRefusal(s.nameError)}</p> : null}
              <NameField value={name} onChange={setName} disabled={busy} testId="cloud-name" />
              <div className="row"><button type="button" className="primary" data-testid="cloud-name-claim" disabled={busy || !nameOk} onClick={() => void claim()}>{busy ? "Claiming…" : "Claim this name"}</button></div>
            </div>
          )}
          {api.cloudDisconnect ? (confirming ? (
            <div className="cloud-disconnect-confirm" role="group" aria-label="Disconnect from the Automapal cloud" data-testid="cloud-disconnect-confirm">
              <p><b>Disconnect this Orcie from the Automapal cloud?</b></p>
              <p>Your address stops working now. The name stays reserved for you for 30 days.</p>
              <p className="admin-sub">Everyone signed in through the address is signed out, and Google sign-in from other devices stops. Signing in on this computer keeps working. You can connect again later.</p>
              <div className="row">
                <button type="button" className="danger" data-testid="cloud-disconnect-yes" disabled={busy} onClick={() => void disconnect()}>{busy ? "Disconnecting…" : "Disconnect"}</button>
                <button type="button" data-testid="cloud-disconnect-cancel" disabled={busy} onClick={() => setConfirming(false)}>Cancel</button>
              </div>
            </div>
          ) : (
            <div className="row"><button type="button" className="cloud-disconnect" data-testid="cloud-disconnect" disabled={busy} onClick={() => { setError(undefined); setConfirming(true); }}>Disconnect…</button></div>
          )) : null}
        </>
      ) : waiting ? (
        <div data-testid="cloud-waiting">
          <p>Almost there: approve this Orcie at the Automapal cloud. Sign in with Google there, then approve. This page updates by itself.</p>
          <p><a className="google-signin" data-testid="cloud-approve" href={s.approveUrl} target="_blank" rel="noopener noreferrer">Approve at the Automapal cloud</a></p>
          <KeyLine prefix={s.keyPrefix} testId="cloud-key" />
          <p className="admin-sub">The approval expires after 10 minutes. Then start again here.{name ? <> The name <code>{name}</code> is claimed right after.</> : null}</p>
        </div>
      ) : (
        <>
          {s.disconnectPending ? (
            <p className="notice" role="status" data-testid="cloud-disconnect-pending">{PENDING_TEXT}{disconnectWhy(s.disconnectReason) ? ` ${disconnectWhy(s.disconnectReason)}` : ""}</p>
          ) : left ? (
            <p className="notice" role="status" data-testid="cloud-disconnected">Disconnected. Your address no longer works, and the name stays reserved for you for 30 days.</p>
          ) : null}
          <p>Connect this Orcie to the Automapal cloud to sign in with Google and open it from any device. Your conversations stay on this computer.</p>
          {onPublic ? <p className="admin-sub" data-testid="cloud-connect-local-only">Connecting is done on the computer this Orcie runs on, not from here.</p> : <NameField value={name} onChange={setName} disabled={busy} testId="cloud-connect-name" />}
          {started ? <p className="error" role="alert" data-testid="cloud-expired">Connecting didn't finish: the approval expired or was refused. Start again.</p> : null}
          {onPublic ? null : <div className="row"><button type="button" className="primary" data-testid="cloud-connect" disabled={busy || !nameOk} onClick={() => void connect()}>{busy ? "Connecting…" : "Continue with Google"}</button></div>}
        </>
      )}
      {error ? <p className="error" role="alert" data-testid="cloud-error">{error.text}{error.twoFactor && onNeedTwoFactor
        ? <> <button type="button" className="link" data-testid="cloud-2fa" onClick={onNeedTwoFactor}>Set up two-step sign-in</button></> : null}</p> : null}
    </div>
  );
}
