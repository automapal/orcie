// C1 (owner, 2026-12-06): Connect asks for the name first; once connected the section shows the name, the address with Copy,
// and whether the tunnel is up. A name is claimed at the cloud and approved there, like Connect; refusals come back in words.
// C0 (D40): connect this Orcie to the Automapal cloud, so the owner can sign in with Google from anywhere. The owner starts it
// here, approves it at the cloud after signing in with Google there, and this page follows along until it is done. Shown only
// when this build offers the cloud. The approve address is the server's, shown as a link only when it is plain https.
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { tryAgainText, LAN_REFUSAL_TEXT } from "./notEncrypted";
import { copyText } from "./copyText";
import type { NameAvailability } from "./api";
import { ApiError, SignedOutError, type Api, type CloudDisconnectReason, type CloudStatus, type CloudCert, type LanLink } from "./api";
import { CodeInput, twoFactorErrorText } from "./TwoFactor";
import { maskAccount } from "./account";
import { checkName, NAME_DOMAIN, NAME_MAX, NAME_MIN } from "./contract";
import { connectErrorLine } from "./connectError";
import { suggestCloudName } from "./cloudName";
import { t, useT, type TKey } from "./i18n";
import { rich } from "./i18n/rich";
import { bothNodes } from "./commands";
import { formatDate } from "./i18n/dates";

// D97 (b), lead-approved wording, the same in Settings, `orcie connect` and the docs: until TLS passthrough lands, say plainly the cloud could read or change traffic to the public address. Removed with (a).
// D99 (lead, e9c0f4bf): step 1 links this Orcie to a Google account; the name comes after, from the linked Orcie.
// D140: CLOUD_TEXT reads the current language each time (getters). The three string constants below are the English words
// (fixed strings, for code that compares with English); the page shows CLOUD_TEXT.
export const CLOUD_TEXT = {
  get link() { return t("settings.cloud.link"); },
  get relayTrust() { return t("settings.cloud.relayTrust"); },
  /** D97(a) (cloud-connect.md §4): replaces relayTrust while this Orcie holds a valid certificate of its own. */
  get encryptedTrust() { return t("settings.cloud.encryptedTrust"); },
};
export const LINK_TEXT = t("settings.cloud.link", undefined, "en");
export const RELAY_TRUST_LINE = t("settings.cloud.relayTrust", undefined, "en");
export const ENCRYPTED_TRUST_LINE = t("settings.cloud.encryptedTrust", undefined, "en");
/** The command named in the certificate line, the same in every language. */
const STATUS_CMD = "orcie status";

// English keeps its "20 December 2026" (en-GB); other languages use their own.
const day = (iso: string) => formatDate(iso, { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }, { en: "en-GB" });
/** D97(a): whether the certificate makes the address encrypted to this Orcie now (active or renewing, and not past its end). */
export function certCovers(c: CloudCert | undefined, now = Date.now()): boolean {
  return !!c && (c.state === "active" || c.state === "renewing") && !!c.notAfter && Date.parse(c.notAfter) > now;
}
/** D97(a) slice 3: the certificate's state in plain words; undefined shows no line. Never server text. */
export function certText(c: CloudCert | undefined, now = Date.now()): string | undefined {
  if (!c) return undefined;
  if (certCovers(c, now)) return t(c.state === "renewing" ? "settings.cloud.cert.untilRenewing" : "settings.cloud.cert.until", { date: day(c.notAfter!) });
  if (c.state === "ordering" || c.state === "renewing") return t("settings.cloud.cert.ordering");
  if (c.error === "rate_limited" && c.retryAt) return t("settings.cloud.cert.busy", { date: day(c.retryAt) });
  const unreachable = c.error === "cloud_unreachable";
  return c.retryAt ? t(unreachable ? "settings.cloud.cert.failedUnreachableFrom" : "settings.cloud.cert.failedFrom", { date: day(c.retryAt) })
    : t(unreachable ? "settings.cloud.cert.failedUnreachable" : "settings.cloud.cert.failed");
}
/** The key's SHA-256 as `orcie status` prints it, shortened and grouped for reading aloud. */
const fingerprintShort = (f: string) => f.slice(0, 16).match(/.{4}/g)!.join(" ");

/** An address with a line-break chance before each dot, so a phone wraps it at ".user…" rather than mid-word. Text only. */
export function breakAtDots(address: string): ReactNode[] {
  return address.split(".").flatMap((part, i) => (i === 0 ? [part] : [<wbr key={i} />, `.${part}`]));
}

function refusal(e: unknown): string {
  if (e instanceof ApiError) {
    if (e.code === "cloud_unreachable") return t("settings.cloud.err.unreachable");
    if (e.code === "already_registered") return t("settings.cloud.err.alreadyRegistered");
    if (e.code === "disconnect_pending") return t("settings.cloud.err.disconnectPending");
    if (e.code === "not_registered") return t("settings.cloud.err.notRegistered");
    if (e.code === "local_only") return t("settings.cloud.err.localOnly");
    if (e.code === "public_fixed") return t("settings.cloud.err.publicFixed");
    if (e.code === "cloud_unavailable") return t("settings.cloud.err.unavailable");
    if (e.code === "cloud_refused" || e.status === 409) return t("settings.cloud.err.refused");
  }
  return tryAgainText(e);
}

/** Words for the cloud's name refusals (the server's codes; contract names.ts and server NAME_TEXT). */
export function nameRefusal(code: string | undefined): string {
  switch (code) {
    case "name_taken": return t("settings.cloud.name.taken");
    case "name_held": return t("settings.cloud.name.held");
    case "name_reserved": return t("settings.cloud.name.reserved");
    case "name_invalid": return t("settings.cloud.name.invalid", { min: NAME_MIN, max: NAME_MAX });
    case "same_name": return t("settings.cloud.name.same");
    case "expired": case "request_expired": return t("settings.cloud.name.expired");
    case "rate_limited": return t("settings.cloud.name.rateLimited");
    case "cloud_unreachable": return t("settings.cloud.err.unreachable");
    case "public_fixed": return t("settings.cloud.name.publicFixed");
    case "not_registered": return t("settings.cloud.name.notRegistered");
    default: return t("settings.cloud.name.refused");
  }
}

/** #2779: a refusal from the home-network link routes, in our own words; never server text. */
export function lanLinkRefusal(e: unknown): string {
  const code = e instanceof ApiError ? e.code : undefined;
  switch (code) {
    case "first_owner_only": return t("settings.host.firstOwner");
    case "needs_two_step": return t("settings.cloud.lan.needsTwoStep");
    case "code_required": return t("settings.cloud.lan.codeRequired");
    case "bad_code": case "too_many_attempts": return twoFactorErrorText(e);
    case "not_ready": case "request_expired": return t("settings.cloud.expired");
    case "cloud_not_updated": return t("settings.cloud.lan.notUpdated");
    case "name_taken": case "name_held": case "name_reserved": case "name_invalid": case "rate_limited": return nameRefusal(code);
    default: return e instanceof ApiError && e.status === 429 ? twoFactorErrorText(e) : refusal(e);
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
    case "held": return t("settings.cloud.avail.held");
    case "invalid": return t("settings.cloud.avail.invalid");
    case "reserved": return t("settings.cloud.avail.reserved");
    default: return t("settings.cloud.avail.taken");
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
  const tr = useT();
  const problem = nameProblem(value) ?? availabilityText(availability);
  return (
    <div className="cloud-name">
      <label htmlFor={testId}>{tr("settings.cloud.name.label")}</label>
      <input id={testId} data-testid={testId} value={value} disabled={disabled} maxLength={NAME_MAX} autoComplete="off" autoCapitalize="none" spellCheck={false}
        inputMode="url" aria-describedby={`${testId}-hint`} aria-invalid={problem ? true : undefined}
        onChange={(e) => onChange(e.target.value.trim().toLowerCase())} />
      <p className={problem ? "error" : "admin-sub"} id={`${testId}-hint`} data-testid={`${testId}-hint`}>{problem
        ?? (value ? <>{availability?.available ? `${tr("settings.cloud.name.free")} ` : null}{rich(tr("settings.cloud.name.address"), { address: <code>{`https://${value}.${domain}`}</code> })}</>
          : tr("settings.cloud.name.hint", { min: NAME_MIN, max: NAME_MAX, example: `https://<${tr("settings.cloud.name.word")}>.${domain}` }))}</p>
    </div>
  );
}

/** "This Orcie's key begins with UTJt sqwK", in groups of four so it is easy to compare with the cloud's approve page. */
function KeyLine({ prefix, testId }: { prefix: string | undefined; testId: string }) {
  const tr = useT();
  if (!prefix) return null;
  const groups = prefix.match(/.{1,4}/g)?.join(" ") ?? prefix;
  return <p className="admin-sub" data-testid={testId}>{rich(tr("settings.cloud.key"), { key: <code className="cloud-key">{groups}</code> })}</p>;
}

/** Why the cloud hasn't confirmed a disconnect yet, in words; the owner's own action only when there is one (the clock). */
export function disconnectWhy(r: CloudDisconnectReason | undefined): string {
  switch (r) {
    case "cloud_unreachable": return t("settings.cloud.why.unreachable");
    case "request_expired": return t("settings.cloud.why.clock");
    case "cloud_not_updated": return t("settings.cloud.why.notUpdated");
    case "cloud_refused": return t("settings.cloud.why.refused");
    default: return "";
  }
}
const PENDING_KEY: TKey = "settings.cloud.pending";

function tunnelText(s: CloudStatus): string {
  if (s.tunnel === "on") return t("settings.cloud.tunnel.on");
  if (s.tunnel === "error") return s.tunnelError ? t("settings.cloud.tunnel.errorDetail", { error: s.tunnelError }) : t("settings.cloud.tunnel.error");
  if (s.tunnel === "connecting") return t("settings.cloud.tunnel.connecting");
  return t("settings.cloud.tunnel.notYet");
}

/**
 * #670: what the address does for visitors. "Reachable" only when the server's switch is on and the tunnel is up; the tunnel line
 * alone said "Reachable" while the relay served the "turned off" page.
 */
function accessText(s: CloudStatus, tr: ReturnType<typeof useT>): string {
  if (s.cloudAccess === false) return tr("settings.cloud.access.hidden");
  return tr(s.tunnel === "on" ? "settings.cloud.access.exposed" : "settings.cloud.access.exposedNotYet");
}

export function CloudSection({ api, onSignedOut, pollMs = 3000, account, lan = false }: { api: Pick<Api, "cloudStatus" | "cloudRegister" | "cloudClaimName"> & Partial<Pick<Api, "cloudSetAccess" | "cloudDisconnect" | "nameAvailability" | "lanLinkStart" | "lanLinkStatus" | "lanLinkConfirm" | "lanLinkCancel">>; onSignedOut: () => void; pollMs?: number;
  /** D99: the Google account this Orcie is linked to (from the session), shown masked. */
  account?: string | undefined;
  /**
   * #2779: the page came in on the home-network listener. Linking goes by the server's device-code flow (/api/cloud/lan-link):
   * the name here, the short code typed at the cloud, then a confirm here (with a fresh two-step code over plain http).
   * Without those routes the button is off with the D136 reason, as before.
   */
  lan?: boolean }) {
  const tr = useT();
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
  // #2779: the home-network link. The flow is this session's at the server, so a reload picks it up where it was.
  const lanFlow = lan && !!api.lanLinkStart && !!api.lanLinkStatus;
  const [lk, setLk] = useState<LanLink | undefined>(undefined);
  const [lanCode, setLanCode] = useState("");
  const lanLoad = useCallback(async () => {
    if (!lanFlow || !api.lanLinkStatus) return;
    try {
      const r = await api.lanLinkStatus();
      if (r.state === "done") { setLk(undefined); await load(); } else setLk(r);
    } catch (e) { fail(e); }
  }, [lanFlow, api, load, fail]);
  useEffect(() => { void lanLoad(); }, [lanLoad]);
  const [lanTick, setLanTick] = useState(0);
  useEffect(() => {
    if (lk?.state !== "waiting" || pollMs <= 0) return;
    const t = setTimeout(() => { void lanLoad().then(() => setLanTick((n) => n + 1)); }, pollMs);
    return () => clearTimeout(t);
  }, [lk?.state, pollMs, lanLoad, lanTick]);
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
  async function lanStart() {
    if (!api.lanLinkStart) return;
    setBusy(true); setError(undefined);
    try { const r = await api.lanLinkStart(name); setLanCode(""); setLk({ state: "waiting", userCode: r.userCode, linkUrl: r.linkUrl }); if (r.keyPrefix) setS((o) => (o ? { ...o, keyPrefix: r.keyPrefix } : o)); }
    catch (e) { if (e instanceof SignedOutError) onSignedOut(); else setError({ text: lanLinkRefusal(e) }); }
    finally { setBusy(false); }
  }
  async function lanConfirm() {
    if (!api.lanLinkConfirm) return;
    setBusy(true); setError(undefined);
    try { await api.lanLinkConfirm(lanCode || undefined); setLanCode(""); setLk(undefined); await load(); }
    catch (e) {
      if (e instanceof SignedOutError) { onSignedOut(); return; }
      setLanCode("");
      setError({ text: lanLinkRefusal(e) });
      // A refused code leaves the approval waiting; anything else may have ended it, so ask again.
      if (!(e instanceof ApiError && (e.code === "bad_code" || e.code === "too_many_attempts" || e.code === "code_required"))) await lanLoad();
    }
    finally { setBusy(false); }
  }
  async function lanCancel() {
    if (!api.lanLinkCancel) return;
    setBusy(true); setError(undefined);
    try { await api.lanLinkCancel(); setLk({ state: "none" }); setLanCode(""); }
    catch (e) { if (e instanceof SignedOutError) onSignedOut(); else setError({ text: lanLinkRefusal(e) }); }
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
  async function setAccess(on: boolean) {
    if (!api.cloudSetAccess) return;
    setBusy(true); setError(undefined);
    try { await api.cloudSetAccess(on); await load(); }
    catch (e) { fail(e); }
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
    try { await copyText(text); setCopied(true); setTimeout(() => setCopied(false), 2000); } catch { setCopied(false); }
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
  // An older server sends no switch: its address is always open.
  const exposed = s.cloudAccess !== false;
  return (
    <div className="pair-section" id="cloud-section" data-testid="cloud-section">
      <h2>{tr("settings.cloud.heading")}</h2>
      {s.registered ? (
        <>
          {account ? <p data-testid="cloud-linked">{tr("settings.cloud.linked", { account: maskAccount(account) })}</p> : null}
          <p data-testid="cloud-connected">{tr(s.signInReady ? "settings.cloud.connected.ready" : "settings.cloud.connected.notReady")}</p>
          <p className="admin-sub" data-testid="cloud-trust">{certCovers(s.cert) ? CLOUD_TEXT.encryptedTrust : CLOUD_TEXT.relayTrust}</p>
          {/* D99 Settings display (lead): the address shows whenever the server sends one. During a rename the old name still
              works, so it stays, with the rename waiting under it. */}
          {s.name ? (
            <div data-testid="cloud-address-block">
              <p className="cloud-address">{rich(tr("settings.cloud.address"), { address: s.address
                ? <a data-testid="cloud-address" href={s.address} target="_blank" rel="noopener noreferrer">{breakAtDots(s.address)}</a>
                : <code data-testid="cloud-address">{breakAtDots(`https://${s.name}.${s.nameDomain ?? NAME_DOMAIN}`)}</code> })}
                {" "}<button type="button" data-testid="cloud-address-copy" onClick={() => void copy(s.address ?? `https://${s.name}.${s.nameDomain ?? NAME_DOMAIN}`)}>{tr(copied ? "common.copied" : "common.copy")}</button></p>
              <p className={s.tunnel === "error" ? "error" : "admin-sub"} role="status" data-testid="cloud-tunnel">{tunnelText(s)}</p>
              {api.cloudSetAccess ? (
                <div data-testid="cloud-access-row" data-state={exposed ? "exposed" : "hidden"}>
                  {/* #670: one button, not a checkbox; the line under it says what visitors get, from the server's own switch. */}
                  <p className="admin-sub" role="status" data-testid="cloud-access-hint">{accessText(s, tr)}</p>
                  <div className="row"><button type="button" className={exposed ? undefined : "primary"} data-testid="cloud-access" disabled={busy} onClick={() => void setAccess(!exposed)}>{tr(exposed ? "settings.cloud.access.hide" : "settings.cloud.access.expose")}</button></div>
                </div>
              ) : null}
              {/* D97(a) slice 3: one line for this Orcie's own certificate; none without one or without an active name. */}
              {s.nameState !== "pending" && certText(s.cert) ? (
                <p className="admin-sub cloud-cert" data-testid="cloud-cert" data-state={s.cert!.state}>{certText(s.cert)}
                  {certCovers(s.cert) && s.cert!.fingerprint ? <>{" "}{rich(tr("settings.cloud.certKey"), { key: <code className="cloud-key" data-testid="cloud-cert-key">{fingerprintShort(s.cert!.fingerprint)}</code>, cmd: bothNodes(tr, STATUS_CMD) })}</> : null}</p>
              ) : null}
              {s.nameState === "pending" ? (
                <div data-testid="cloud-rename-waiting">
                  {/* Lead: a server that doesn't send the new name gets the plain line. */}
                  <p>{s.pendingName ? rich(tr("settings.cloud.rename.waitingName"), { name: <code>{s.pendingName}</code> }) : tr("settings.cloud.rename.waiting")}</p>
                  {s.nameApproveUrl ? <p><a className="google-signin" data-testid="cloud-name-approve" href={s.nameApproveUrl} target="_blank" rel="noopener noreferrer">{tr("settings.cloud.approveName")}</a></p> : null}
                  <KeyLine prefix={s.keyPrefix} testId="cloud-name-key" />
                </div>
              ) : null}
              {s.nameState === "refused" && s.nameError ? <p className="error" role="alert" data-testid="cloud-name-refused">{nameRefusal(s.nameError)}</p> : null}
            </div>
          ) : s.nameState === "pending" ? (
            <div data-testid="cloud-name-waiting">
              <p>{rich(tr("settings.cloud.almostName"), { name: <code>{s.pendingName ?? name}</code> })}</p>
              {s.nameApproveUrl ? <p><a className="google-signin" data-testid="cloud-name-approve" href={s.nameApproveUrl} target="_blank" rel="noopener noreferrer">{tr("settings.cloud.approveName")}</a></p> : null}
              <KeyLine prefix={s.keyPrefix} testId="cloud-name-key" />
            </div>
          ) : (
            <div data-testid="cloud-name-pick">
              <p>{tr("settings.cloud.pick")}</p>
              {s.nameState === "refused" && s.nameError ? <p className="error" role="alert" data-testid="cloud-name-refused">{nameRefusal(s.nameError)}</p> : null}
              <NameField value={name} onChange={(v) => { setName(v); setSuggested(false); }} disabled={busy} testId="cloud-name" availability={availability} domain={s.nameDomain ?? NAME_DOMAIN} />
              <div className="cloud-suggest" data-testid="cloud-name-suggested">
                <p className="admin-sub">{tr(suggested ? "settings.cloud.suggested" : "settings.cloud.suggestAsk")}</p>
                <button type="button" data-testid="cloud-name-suggest" disabled={busy} onClick={() => { suggestTries.current = 0; newSuggestion(); }}>{tr(suggested ? "settings.cloud.another" : "settings.cloud.suggest")}</button>
              </div>
              <div className="row"><button type="button" className="primary" data-testid="cloud-name-claim" disabled={busy || !nameOk} onClick={() => void claim()}>{tr(busy ? "settings.cloud.claiming" : "settings.cloud.claim")}</button></div>
            </div>
          )}
          {api.cloudDisconnect ? (confirming ? (
            <div className="cloud-disconnect-confirm" role="group" aria-label={tr("settings.cloud.disconnect.aria")} data-testid="cloud-disconnect-confirm">
              <p><b>{tr("settings.cloud.disconnect.title")}</b></p>
              <p>{tr("settings.cloud.disconnect.stops")}</p>
              <p className="admin-sub">{tr("settings.cloud.disconnect.signedOut")}</p>
              <div className="row">
                <button type="button" className="danger" data-testid="cloud-disconnect-yes" disabled={busy} onClick={() => void disconnect()}>{tr(busy ? "settings.cloud.disconnecting" : "settings.cloud.disconnect")}</button>
                <button type="button" data-testid="cloud-disconnect-cancel" disabled={busy} onClick={() => setConfirming(false)}>{tr("common.cancel")}</button>
              </div>
            </div>
          ) : (
            <div className="row cloud-disconnect-row"><button type="button" className="cloud-disconnect" data-testid="cloud-disconnect" disabled={busy} onClick={() => { setError(undefined); setConfirming(true); }}>{tr("settings.cloud.disconnect.open")}</button></div>
          )) : null}
        </>
      ) : lanFlow && lk?.state === "waiting" ? (
        <div data-testid="cloud-lan-waiting">
          <p>{tr("settings.cloud.lan.waiting")}</p>
          <p className="cloud-user-code" data-testid="cloud-user-code">{lk.userCode}</p>
          <p className="cloud-approve-url"><a data-testid="cloud-link-url" href={lk.linkUrl} target="_blank" rel="noopener noreferrer">{lk.linkUrl}</a></p>
          <KeyLine prefix={s.keyPrefix} testId="cloud-key" />
          <p className="admin-sub">{tr("settings.cloud.approveExpires")}</p>
          <div className="row"><button type="button" data-testid="cloud-lan-cancel" disabled={busy} onClick={() => void lanCancel()}>{tr("common.cancel")}</button></div>
        </div>
      ) : lanFlow && lk?.state === "confirm" ? (
        <div data-testid="cloud-lan-confirm">
          <p>{rich(tr("settings.cloud.lan.confirm"), { email: <b data-testid="cloud-lan-email">{lk.email}</b>, name: <code data-testid="cloud-lan-name-approved">{lk.name}</code> })}</p>
          {lk.codeNeeded && !lk.twoStep ? <p className="error" role="alert" data-testid="cloud-lan-needs-two-step">{tr("settings.cloud.lan.needsTwoStep")}</p> : null}
          {lk.codeNeeded && lk.twoStep ? (
            <div className="cloud-lan-code">
              <p className="admin-sub">{tr("settings.cloud.lan.codeLead")}</p>
              <CodeInput value={lanCode} onChange={setLanCode} testId="cloud-lan-code" />
            </div>
          ) : null}
          <div className="row">
            {lk.codeNeeded && !lk.twoStep ? null : <button type="button" className="primary" data-testid="cloud-lan-confirm-yes" disabled={busy || (lk.codeNeeded && lanCode.length !== 6)} onClick={() => void lanConfirm()}>{tr("settings.cloud.lan.confirmYes")}</button>}
            <button type="button" data-testid="cloud-lan-cancel" disabled={busy} onClick={() => void lanCancel()}>{tr("common.cancel")}</button>
          </div>
        </div>
      ) : waiting ? (
        <div data-testid="cloud-waiting">
          <p>{tr("settings.cloud.waiting")}</p>
          <p><a className="google-signin" data-testid="cloud-approve" href={s.approveUrl} target="_blank" rel="noopener noreferrer">{tr("settings.cloud.approve")}</a></p>
          <KeyLine prefix={s.keyPrefix} testId="cloud-key" />
          <p className="admin-sub">{tr("settings.cloud.approveExpires")}</p>
        </div>
      ) : (
        <>
          {s.disconnectPending ? (
            <p className="notice" role="status" data-testid="cloud-disconnect-pending">{tr(PENDING_KEY)}{disconnectWhy(s.disconnectReason) ? ` ${disconnectWhy(s.disconnectReason)}` : ""}</p>
          ) : left ? (
            <p className="notice" role="status" data-testid="cloud-disconnected">{tr("settings.cloud.disconnected")}</p>
          ) : null}
          <p>{tr("settings.cloud.connectLead")}</p>
          <p className="admin-sub" data-testid="cloud-trust">{CLOUD_TEXT.relayTrust}</p>
          {/* D99: no name field until the Orcie is linked. */}
          {/* D110: the server's code says why; only our own words for it are shown. */}
          {s.connectError ? <p className="error" role="alert" data-testid="cloud-connect-error">{connectErrorLine(s.connectError)}</p>
            : started ? <p className="error" role="alert" data-testid="cloud-expired">{tr("settings.cloud.expired")}</p> : null}
          {lanFlow && lk?.state === "failed" ? <p className="error" role="alert" data-testid="cloud-connect-error">{connectErrorLine(lk.code)}</p> : null}
          {lanFlow ? (
            <>
              {/* #2779: the name goes with the start, so the cloud approves this Orcie under it in one step. */}
              <p className="admin-sub" data-testid="cloud-connect-lan">{tr("settings.cloud.lanCode")}</p>
              <NameField value={name} onChange={(v) => { setName(v); setSuggested(false); }} disabled={busy} testId="cloud-lan-name" availability={availability} domain={s.nameDomain ?? NAME_DOMAIN} />
              <div className="cloud-suggest" data-testid="cloud-name-suggested">
                <p className="admin-sub">{tr(suggested ? "settings.cloud.suggested" : "settings.cloud.suggestAsk")}</p>
                <button type="button" data-testid="cloud-name-suggest" disabled={busy} onClick={() => { suggestTries.current = 0; newSuggestion(); }}>{tr(suggested ? "settings.cloud.another" : "settings.cloud.suggest")}</button>
              </div>
              <div className="row"><button type="button" className="primary" data-testid="cloud-connect" disabled={busy || !nameOk} onClick={() => void lanStart()}>{busy ? tr("settings.cloud.connecting") : CLOUD_TEXT.link}</button></div>
            </>
          ) : (
            <>
              {lan ? <p className="admin-sub" data-testid="cloud-connect-lan">{LAN_REFUSAL_TEXT.lan_owner_power}</p> : null}
              <div className="row"><button type="button" className="primary" data-testid="cloud-connect" disabled={busy || lan} onClick={() => void connect()}>{busy ? tr("settings.cloud.connecting") : CLOUD_TEXT.link}</button></div>
            </>
          )}
        </>
      )}
      {error ? <p className="error" role="alert" data-testid="cloud-error">{error.text}</p> : null}
    </div>
  );
}
