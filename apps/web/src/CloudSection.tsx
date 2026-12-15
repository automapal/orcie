// C1 (owner, 2026-12-06): Connect asks for the name first; once connected the section shows the name, the address with Copy,
// and whether the tunnel is up. A name is claimed at the cloud and approved there, like Connect; refusals come back in words.
// C0 (D40): connect this Orcie to the Automapal cloud, so the owner can sign in with Google from anywhere. The owner starts it
// here, approves it at the cloud after signing in with Google there, and this page follows along until it is done. Shown only
// when this build offers the cloud. The approve address is the server's, shown as a link only when it is plain https.
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import type { NameAvailability } from "./api";
import { ApiError, SignedOutError, type Api, type CloudDisconnectReason, type CloudStatus, type CloudCert } from "./api";
import { maskAccount } from "./account";
import { checkName, connectErrorText, NAME_DOMAIN, NAME_MAX, NAME_MIN } from "./contract";
import { suggestCloudName } from "./cloudName";

// D97 (b), lead-approved wording, the same in Settings, `orcie connect` and the docs: until TLS passthrough lands, say plainly the cloud could read or change traffic to the public address. Removed with (a).
// D99 (lead, e9c0f4bf): step 1 links this Orcie to a Google account; the name comes after, from the linked Orcie.
export const LINK_TEXT = "Sign in with Google to link this Orcie";

export const RELAY_TRUST_LINE = "Your public address goes through the Automapal cloud, which could read or change this traffic. 127.0.0.1 does not.";
/** D97(a) (cloud-connect.md §4): replaces the line above while this Orcie holds a valid certificate of its own. */
export const ENCRYPTED_TRUST_LINE = "Your public address is encrypted from your browser to this Orcie; the Automapal cloud passes it on but can't read it.";

const day = (iso: string) => new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
/** D97(a): whether the certificate makes the address encrypted to this Orcie now (active or renewing, and not past its end). */
export function certCovers(c: CloudCert | undefined, now = Date.now()): boolean {
  return !!c && (c.state === "active" || c.state === "renewing") && !!c.notAfter && Date.parse(c.notAfter) > now;
}
/** D97(a) slice 3: the certificate's state in plain words; undefined shows no line. Never server text. */
export function certText(c: CloudCert | undefined, now = Date.now()): string | undefined {
  if (!c) return undefined;
  if (certCovers(c, now)) return `Encrypted to this Orcie until ${day(c.notAfter!)}.${c.state === "renewing" ? " Renewing its certificate now." : ""}`;
  if (c.state === "ordering" || c.state === "renewing") return "Getting a certificate for this Orcie, so the address is encrypted to it…";
  if (c.error === "rate_limited" && c.retryAt) return `Certificates are busy this week; this Orcie gets one by ${day(c.retryAt)}.`;
  return `This Orcie couldn't get its certificate yet${c.error === "cloud_unreachable" ? " (the Automapal cloud didn't answer)" : ""}. It tries again by itself${c.retryAt ? ` from ${day(c.retryAt)}` : ""}.`;
}
/** The key's SHA-256 as `orcie status` prints it, shortened and grouped for reading aloud. */
const fingerprintShort = (f: string) => f.slice(0, 16).match(/.{4}/g)!.join(" ");

/** An address with a line-break chance before each dot, so a phone wraps it at ".user…" rather than mid-word. Text only. */
export function breakAtDots(address: string): ReactNode[] {
  return address.split(".").flatMap((part, i) => (i === 0 ? [part] : [<wbr key={i} />, `.${part}`]));
}

function refusal(e: unknown): string {
  if (e instanceof ApiError) {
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
    default: return "The cloud refused that name. Try another.";
  }
}

/** The early check on the page; the cloud checks again for real. Undefined when the name looks fine. */
function nameProblem(name: string): string | undefined {
  if (name === "") return undefined;
  const c = checkName(name);
  return c === "ok" ? undefined : nameRefusal(c);
}

/** D94 inline name check: the words for each reason the server gives (lead-approved). */
export function availabilityText(a: NameAvailability | undefined): string | undefined {
  if (!a || a.available) return undefined;
  switch (a.reason) {
    case "held": return "That name was released recently and is held for its owner.";
    case "invalid": return "Use lowercase letters, digits and hyphens.";
    case "reserved": return "That name is reserved.";
    default: return "That name is taken.";
  }
}

/** Asks whether the name is free 300 ms after typing stops; only the answer for the current name is kept. */
function useAvailability(name: string, check: ((n: string) => Promise<NameAvailability | undefined>) | undefined): NameAvailability | undefined {
  const [answer, setAnswer] = useState<{ name: string; a: NameAvailability | undefined } | undefined>(undefined);
  useEffect(() => {
    if (!check || name === "" || checkName(name) !== "ok") return;
    let live = true;
    const t = setTimeout(() => { check(name).then((a) => { if (live) setAnswer({ name, a }); }).catch(() => undefined); }, 300);
    return () => { live = false; clearTimeout(t); };
  }, [name, check]);
  return answer && answer.name === name ? answer.a : undefined;
}

function NameField({ value, onChange, disabled, testId, availability, domain }: { domain: string; value: string; onChange: (v: string) => void; disabled: boolean; testId: string; availability: NameAvailability | undefined }) {
  const problem = nameProblem(value) ?? availabilityText(availability);
  return (
    <div className="cloud-name">
      <label htmlFor={testId}>Your Orcie's name</label>
      <input id={testId} data-testid={testId} value={value} disabled={disabled} maxLength={NAME_MAX} autoComplete="off" autoCapitalize="none" spellCheck={false}
        inputMode="url" aria-describedby={`${testId}-hint`} aria-invalid={problem ? true : undefined}
        onChange={(e) => onChange(e.target.value.trim().toLowerCase())} />
      <p className={problem ? "error" : "admin-sub"} id={`${testId}-hint`} data-testid={`${testId}-hint`}>{problem
        ?? (value ? <>{availability?.available ? "That name is free. " : null}Your address will be <code>https://{value}.{domain}</code></> : `${NAME_MIN} to ${NAME_MAX} characters: a-z, 0-9 and -. It becomes your address, https://<name>.${domain}.`)}</p>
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

export function CloudSection({ api, onSignedOut, pollMs = 3000, account }: { api: Pick<Api, "cloudStatus" | "cloudRegister" | "cloudClaimName"> & Partial<Pick<Api, "cloudDisconnect" | "nameAvailability">>; onSignedOut: () => void; pollMs?: number;
  /** D99: the Google account this Orcie is linked to (from the session), shown masked. */
  account?: string | undefined }) {
  const [s, setS] = useState<CloudStatus | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ text: string } | undefined>(undefined);
  // Set once the owner started connecting in this page: if the approve address goes away without a connection, say so.
  const [started, setStarted] = useState(false);
  // A random word-word-NN to start from (the name is public in the address); typing replaces it.
  const [name, setName] = useState(() => suggestCloudName());
  const [suggested, setSuggested] = useState(true);
  const suggestTries = useRef(0);
  const newSuggestion = useCallback(() => { setName(suggestCloudName()); setSuggested(true); }, []);
  // Bound once, so the debounced check isn't restarted on every render.
  const nameCheck = useCallback((n: string) => (api.nameAvailability ? api.nameAvailability(n) : Promise.resolve(undefined)), [api]);
  const [copied, setCopied] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [left, setLeft] = useState<"deleted" | "pending" | undefined>(undefined);
  const fail = useCallback((e: unknown, forName = false) => {
    if (e instanceof SignedOutError) { onSignedOut(); return; }
    const code = e instanceof ApiError ? e.code : undefined;
    setError({ text: forName ? nameRefusal(code) : refusal(e) });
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

  async function connect() {
    setBusy(true); setError(undefined);
    // D99: link first. The name is claimed afterwards, from the linked Orcie, with no Google step.
    try { const approveUrl = await api.cloudRegister(); setStarted(true); setS((o) => ({ ...(o ?? { offered: true, registered: false, signInReady: false }), approveUrl })); }
    catch (e) { fail(e); }
    finally { setBusy(false); }
  }
  async function claim() {
    setBusy(true); setError(undefined);
    try {
      const r = await api.cloudClaimName(name);
      // D99: the address shows only once GET /api/cloud says active, so an active answer reloads rather than trusting this reply.
      if (r.state === "active") { setName(""); await load(); }
      else if (r.state === "refused") setError({ text: nameRefusal(r.code) });
      else setS((o) => (o ? { ...o, nameState: "pending", pendingName: name, ...(r.approveUrl ? { nameApproveUrl: r.approveUrl } : {}) } : o));
    }
    catch (e) {
      // D99 (QA on 6e9f7bb2): 2fa_required means "verify your two-step code"; the app's two-step screen takes over and the name
      // stays typed, so no refusal line is left on screen after the owner verifies.
      if (e instanceof ApiError && e.code === "2fa_required") return;
      fail(e, true);
    }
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

  const availability = useAvailability(name, nameCheck);
  // A suggestion the cloud says is taken is swapped for another by itself, a few times at most; a typed name never is.
  useEffect(() => {
    if (!suggested || availability?.available !== false || suggestTries.current >= 5) return;
    suggestTries.current += 1;
    newSuggestion();
  }, [suggested, availability, newSuggestion]);
  if (!s || !s.offered) return null;
  // D94: a name the cloud says isn't free can't be sent; a free one, or no answer yet, can (the server still decides).
  const nameOk = name !== "" && checkName(name) === "ok" && availability?.available !== false;
  return (
    <div className="pair-section" id="cloud-section" data-testid="cloud-section">
      <h2>Automapal cloud</h2>
      {s.registered ? (
        <>
          {account ? <p data-testid="cloud-linked">Linked to {maskAccount(account)}</p> : null}
          <p data-testid="cloud-connected">Connected. {s.signInReady
            ? "You can sign in with Google from anywhere; it still asks for your two-step code."
            : "Signing in with Google through the cloud isn't ready yet on this Orcie."}</p>
          <p className="admin-sub" data-testid="cloud-trust">{certCovers(s.cert) ? ENCRYPTED_TRUST_LINE : RELAY_TRUST_LINE}</p>
          {/* D99 Settings display (lead): the address shows whenever the server sends one. During a rename the old name still
              works, so it stays, with the rename waiting under it. */}
          {s.name ? (
            <div data-testid="cloud-address-block">
              <p className="cloud-address">Your address: {s.address
                ? <a data-testid="cloud-address" href={s.address} target="_blank" rel="noopener noreferrer">{breakAtDots(s.address)}</a>
                : <code data-testid="cloud-address">{breakAtDots(`https://${s.name}.${s.nameDomain ?? NAME_DOMAIN}`)}</code>}
                {" "}<button type="button" data-testid="cloud-address-copy" onClick={() => void copy(s.address ?? `https://${s.name}.${s.nameDomain ?? NAME_DOMAIN}`)}>{copied ? "Copied" : "Copy"}</button></p>
              <p className={s.tunnel === "error" ? "error" : "admin-sub"} role="status" data-testid="cloud-tunnel">{tunnelText(s)}</p>
              {/* D97(a) slice 3: one line for this Orcie's own certificate; none without one or without an active name. */}
              {s.nameState !== "pending" && certText(s.cert) ? (
                <p className="admin-sub cloud-cert" data-testid="cloud-cert" data-state={s.cert!.state}>{certText(s.cert)}
                  {certCovers(s.cert) && s.cert!.fingerprint ? <> Its key begins <code className="cloud-key" data-testid="cloud-cert-key">{fingerprintShort(s.cert!.fingerprint)}</code>, as <code>orcie status</code> shows.</> : null}</p>
              ) : null}
              {s.nameState === "pending" ? (
                <div data-testid="cloud-rename-waiting">
                  {/* Lead: a server that doesn't send the new name gets the plain line. */}
                  <p>{s.pendingName ? <>Waiting for approval: <code>{s.pendingName}</code></> : "Rename waiting for approval."}</p>
                  {s.nameApproveUrl ? <p><a className="google-signin" data-testid="cloud-name-approve" href={s.nameApproveUrl} target="_blank" rel="noopener noreferrer">Approve the name</a></p> : null}
                  <KeyLine prefix={s.keyPrefix} testId="cloud-name-key" />
                </div>
              ) : null}
              {s.nameState === "refused" && s.nameError ? <p className="error" role="alert" data-testid="cloud-name-refused">{nameRefusal(s.nameError)}</p> : null}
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
              <NameField value={name} onChange={(v) => { setName(v); setSuggested(false); }} disabled={busy} testId="cloud-name" availability={availability} domain={s.nameDomain ?? NAME_DOMAIN} />
              <div className="cloud-suggest" data-testid="cloud-name-suggested">
                <p className="admin-sub">{suggested ? "A random name, so your address says nothing about you. Keep it or change it." : "Want a random name that says nothing about you?"}</p>
                <button type="button" data-testid="cloud-name-suggest" disabled={busy} onClick={() => { suggestTries.current = 0; newSuggestion(); }}>{suggested ? "Get another" : "Suggest one"}</button>
              </div>
              <div className="row"><button type="button" className="primary" data-testid="cloud-name-claim" disabled={busy || !nameOk} onClick={() => void claim()}>{busy ? "Claiming…" : "Claim name"}</button></div>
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
            <div className="row cloud-disconnect-row"><button type="button" className="cloud-disconnect" data-testid="cloud-disconnect" disabled={busy} onClick={() => { setError(undefined); setConfirming(true); }}>Disconnect…</button></div>
          )) : null}
        </>
      ) : waiting ? (
        <div data-testid="cloud-waiting">
          <p>Almost there: approve this Orcie at the Automapal cloud. Sign in with Google there, then approve. This page updates by itself.</p>
          <p><a className="google-signin" data-testid="cloud-approve" href={s.approveUrl} target="_blank" rel="noopener noreferrer">Approve at the Automapal cloud</a></p>
          <KeyLine prefix={s.keyPrefix} testId="cloud-key" />
          <p className="admin-sub">The approval expires after 10 minutes. Then start again here.</p>
        </div>
      ) : (
        <>
          {s.disconnectPending ? (
            <p className="notice" role="status" data-testid="cloud-disconnect-pending">{PENDING_TEXT}{disconnectWhy(s.disconnectReason) ? ` ${disconnectWhy(s.disconnectReason)}` : ""}</p>
          ) : left ? (
            <p className="notice" role="status" data-testid="cloud-disconnected">Disconnected. Your address no longer works, and the name stays reserved for you for 30 days.</p>
          ) : null}
          <p>Connect this Orcie to the Automapal cloud to sign in with Google and open it from any device. Your conversations stay on this computer.</p>
          <p className="admin-sub" data-testid="cloud-trust">{RELAY_TRUST_LINE}</p>
          {/* D99: no name field until the Orcie is linked. */}
          {/* D110: the server's code says why; only our own words for it are shown. */}
          {s.connectError ? <p className="error" role="alert" data-testid="cloud-connect-error">{connectErrorText(s.connectError)}</p>
            : started ? <p className="error" role="alert" data-testid="cloud-expired">Connecting didn't finish: the approval expired or was refused. Start again.</p> : null}
          <div className="row"><button type="button" className="primary" data-testid="cloud-connect" disabled={busy} onClick={() => void connect()}>{busy ? "Connecting…" : LINK_TEXT}</button></div>
        </>
      )}
      {error ? <p className="error" role="alert" data-testid="cloud-error">{error.text}</p> : null}
    </div>
  );
}
