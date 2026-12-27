// C2 (D44): pair this Orcie with another one, directly over a private network or Tailscale, or through the Automapal cloud relay (D80). One owner makes a one-time code
// (text and QR), the other pastes or scans it, both compare the fingerprint the server computed, and the pairing becomes active
// only when both said it matches. The code is a secret: it lives only in this component's state, never in storage or the URL,
// and is forgotten when its panel closes. Every text shown for a refusal is written here; the server's words are never shown.
import { InviteSection } from "./PeerInvites";
import { RoomApplyForm } from "./RoomApply";
import { copyText } from "./copyText";
import { useCallback, useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import { ApiError, SignedOutError, type Api } from "./api";
import { decodePairingCode, NAME_DOMAIN, parseRelayAddress, PEER_LIMITS, type CodeStateView, type PeerView, type PendingCodeView } from "./contract";
import { QrCode } from "./QrCode";
import { PeerSharesPanel } from "./PeerShares";
import { PeerAgentsPanel } from "./RemoteAgents";
import { useFocusAfter } from "./focusAfter";
import { onEscape, useBusy } from "./busy";
import { ago } from "./relativeTime";
import { forbiddenText, tryAgainText } from "./notEncrypted";
import { t, useT } from "./i18n";
import { rich } from "./i18n/rich";

// D140: PAIRING_TEXT reads the current language (a getter); SPOILED_TEXT is its English (a fixed string).
export const PAIRING_TEXT = { get spoiled() { return t("settings.pairing.spoiled"); } };
export const SPOILED_TEXT = t("settings.pairing.spoiled", undefined, "en");
/** Every pairing code starts with this, in every language. */
const CODE_PREFIX = "orcie-pair:1:";

/** Our own text for a pairing refusal. */
export function pairingErrorText(e: unknown): string {
  if (e instanceof ApiError) {
    switch (e.code) {
      case "bad_code": return t("settings.pairing.err.badCode");
      case "code_expired": return t("settings.pairing.err.expired");
      case "code_spoiled": return t("settings.pairing.err.spoiled");
      case "already_paired": return t("settings.pairing.err.alreadyPaired");
      case "peer_refused": return t("settings.pairing.err.peerRefused");
      case "peer_closed": return t("settings.pairing.err.peerClosed");
      case "peer_unreachable": return t("settings.pairing.err.peerUnreachable");
      case "too_many": return t("settings.pairing.err.tooMany");
      case "fingerprint_mismatch": return t("settings.pairing.err.mismatch");
      case "no_listener": return t("settings.pairing.err.noListener");
      case "not_found": return t("settings.pairing.err.notFound");
      default: break;
    }
    if (e.status === 403) return forbiddenText(e);
    if (e.status === 501) return t("settings.pairing.err.unsupported");
  }
  return tryAgainText(e);
}

/** Checks a pasted code locally before anything is sent. Undefined when it looks usable. */
export function pasteProblem(raw: string, now: number = Date.now()): string | undefined {
  if (raw.trim() === "") return t("settings.pairing.paste.empty");
  const body = decodePairingCode(raw);
  if (!body) return t("settings.pairing.paste.bad", { prefix: CODE_PREFIX });
  if (Date.parse(body.e) <= now) return t("settings.pairing.err.expired");
  return undefined;
}

function useNow(ms: number, on: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!on) return;
    const t = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(t);
  }, [ms, on]);
  return now;
}

function countdown(expiresAt: string, now: number): string {
  const s = Math.max(0, Math.round((Date.parse(expiresAt) - now) / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

/** The code, once, with its QR, a countdown and Cancel. Polls the code's state until it ends. */
export function CodePanel({ api, made, onAccepted, onClose, onFail, pollMs = 2000 }: {
  api: Api; made: { id: string; code: string; expiresAt: string };
  onAccepted: (peerId: string) => void; onClose: () => void; onFail: (e: unknown) => void; pollMs?: number;
}) {
  const tr = useT();
  const [state, setState] = useState<CodeStateView["state"]>("waiting");
  const [copied, setCopied] = useState<"yes" | "no" | undefined>(undefined);
  const now = useNow(1000, state === "waiting");
  const live = useRef(true);
  useEffect(() => () => { live.current = false; }, []);
  useEffect(() => {
    if (state !== "waiting" || pollMs <= 0) return;
    const t = setInterval(() => {
      api.pairingCodeState(made.id).then((s) => {
        if (!live.current) return;
        if (s.state === "accepted" && s.peerId) { setState("accepted"); onAccepted(s.peerId); }
        else if (s.state === "cancelled") onClose();
        else if (s.state !== "waiting" && s.state !== "accepted") setState(s.state);
      }, (e) => { if (e instanceof SignedOutError) onFail(e); });
    }, pollMs);
    return () => clearInterval(t);
  }, [api, made.id, state, pollMs, onAccepted, onClose, onFail]);
  const timedOut = state === "waiting" && Date.parse(made.expiresAt) <= now;
  const shown: CodeStateView["state"] = timedOut ? "expired" : state;
  // #305 [automapal-orcie-fe-2]: Cancel keeps focus while the call is out and sends once.
  const cancelling = useBusy();
  async function cancel() {
    if (!cancelling.start()) return;
    try { await api.cancelPairingCode(made.id); } catch (e) { if (!(e instanceof ApiError && e.status === 404)) { cancelling.end(); onFail(e); return; } }
    cancelling.end();
    onClose();
  }
  async function copy() {
    try { await copyText(made.code); setCopied("yes"); } catch { setCopied("no"); }
  }
  const codeId = useId(); // #337 [automapal-orcie-fe-2]: the code as text describes the QR code
  return (
    // #399 [automapal-orcie-fe-4]: Escape closes the panel as its own button does (Cancel while the code waits, Close once it ended);
    // focus goes back to Make a code, like Cancel. Nothing while an accepted code moves on to the fingerprint.
    <div className="pair-panel" data-testid="pair-code-panel" onKeyDown={onEscape(() => { if (shown === "waiting") void cancel(); else if (shown !== "accepted") onClose(); })}>
      {shown === "waiting" || shown === "accepted" ? (
        <>
          <p>{rich(tr("settings.pairing.code.how", { count: Math.round(PEER_LIMITS.codeTtlMs / 60_000) }), { enter: <b>{tr("settings.pairing.enter")}</b> })}</p>
          <div className="pair-qr" data-testid="pair-qr"><QrCode text={made.code} label={tr("settings.pairing.code.qr")} size={220} describedBy={codeId} /></div>
          <div className="pair-code-row">
            <code className="pair-code" data-testid="pair-code" id={codeId}>{made.code}</code>
            <button type="button" data-testid="pair-code-copy" onClick={() => void copy()}>{tr(copied === "yes" ? "common.copied" : "common.copy")}</button>
          </div>
          {copied === "no" ? <p className="error" role="alert" data-testid="pair-copy-failed">{tr("settings.pairing.code.copyFailed")}</p> : null}
          <p className="muted" data-testid="pair-countdown" aria-live="off">{tr("settings.pairing.code.countdown", { time: countdown(made.expiresAt, now) })}</p>
          <div className="modal-actions"><button type="button" data-testid="pair-code-cancel" aria-disabled={cancelling.busy} onClick={() => void cancel()}>{tr("settings.pairing.code.cancel")}</button></div>
        </>
      ) : (
        <>
          <p className={shown === "spoiled" ? "error" : "muted"} role="alert" data-testid="pair-code-state">
            {shown === "spoiled" ? PAIRING_TEXT.spoiled : tr("settings.pairing.code.expired")}
          </p>
          <div className="modal-actions"><button type="button" data-testid="pair-code-close" onClick={onClose}>{tr("settings.pairing.close")}</button></div>
        </>
      )}
    </div>
  );
}

interface Detector { detect(source: HTMLVideoElement): Promise<Array<{ rawValue?: unknown }>> }
type DetectorCtor = new (o: { formats: string[] }) => Detector;

/** Paste a code, or scan it where the browser can read QR codes. The camera opens only on a click and stops at once after. */
export function PastePanel({ api, onAccepted, onClose, onFail }: { api: Api; onAccepted: (p: PeerView) => void; onClose: () => void; onFail: (e: unknown) => void }) {
  const tr = useT();
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | undefined>(undefined);
  const { busy, start, end, isBusy } = useBusy();
  const [scanning, setScanning] = useState(false);
  // #305 [automapal-orcie-fe-2]: a refused code puts focus back in the box next to the error.
  const field = useRef<HTMLTextAreaElement>(null);
  const video = useRef<HTMLVideoElement>(null);
  const stream = useRef<MediaStream | null>(null);
  const Ctor = (globalThis as { BarcodeDetector?: DetectorCtor }).BarcodeDetector;
  const canScan = typeof Ctor === "function" && typeof navigator !== "undefined" && typeof navigator.mediaDevices?.getUserMedia === "function";
  const stop = useCallback(() => { stream.current?.getTracks().forEach((t) => t.stop()); stream.current = null; setScanning(false); }, []);
  useEffect(() => stop, [stop]);
  async function scan() {
    if (!Ctor) return;
    setError(undefined);
    try {
      const s = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" }, audio: false });
      stream.current = s; setScanning(true);
      const v = video.current;
      if (!v) { stop(); return; }
      v.srcObject = s; await v.play();
      const det = new Ctor({ formats: ["qr_code"] });
      const tick = async () => {
        if (!stream.current) return;
        try {
          const found = (await det.detect(v)).find((r) => typeof r.rawValue === "string" && r.rawValue.startsWith("orcie-pair:"));
          if (found) { setCode(String(found.rawValue)); stop(); return; }
        } catch { /* try the next frame */ }
        setTimeout(() => void tick(), 300);
      };
      void tick();
    } catch { stop(); setError(t("settings.pairing.scan.failed")); }
  }
  async function submit(e: FormEvent) {
    e.preventDefault();
    if (isBusy()) return;
    const problem = pasteProblem(code);
    if (problem) { setError(problem); field.current?.focus(); return; }
    start(); setError(undefined);
    try { const p = await api.acceptPairingCode(code); end(); setCode(""); onAccepted(p); }
    catch (err) { end(); if (err instanceof SignedOutError) onFail(err); else { setError(pairingErrorText(err)); field.current?.focus(); } }
  }
  const cancel = () => { if (isBusy()) return; stop(); onClose(); };
  return (
    <form className="pair-panel" data-testid="pair-paste-panel" onSubmit={(e) => void submit(e)} onKeyDown={onEscape(cancel)}>
      <label>{tr("settings.pairing.paste.label")}
        <textarea ref={field} data-testid="pair-paste" aria-invalid={error !== undefined} aria-describedby={error ? "pair-paste-error" : undefined} value={code} rows={3} maxLength={2000} spellCheck={false} autoComplete="off" onChange={(e) => { setCode(e.target.value); setError(undefined); }} />
      </label>
      {canScan ? (
        scanning
          ? <div className="pair-scan"><video ref={video} className="pair-video" muted playsInline /><button type="button" data-testid="pair-scan-stop" onClick={stop}>{tr("settings.pairing.scan.stop")}</button></div>
          : <button type="button" className="link" data-testid="pair-scan" onClick={() => void scan()}>{tr("settings.pairing.scan")}</button>
      ) : null}
      {error ? <p className="error" role="alert" id="pair-paste-error" data-testid="pair-error">{error}</p> : null}
      <div className="modal-actions">
        <button type="button" data-testid="pair-paste-cancel" aria-disabled={busy} onClick={cancel}>{tr("common.cancel")}</button>
        <button type="submit" className="primary" data-testid="pair-accept" aria-disabled={busy}>{tr(busy ? "settings.pairing.connecting" : "settings.pairing.connect")}</button>
      </div>
    </form>
  );
}

/** Both owners read the same fingerprint aloud or side by side; it must match before the pairing becomes active. */
export function FingerprintPanel({ api, peer, onDone, onFail }: { api: Api; peer: PeerView; onDone: (p: PeerView | undefined) => void; onFail: (e: unknown) => void }) {
  const tr = useT();
  const { busy, start, end } = useBusy();
  const [error, setError] = useState<string | undefined>(undefined);
  async function act(match: boolean) {
    if (!start()) return;
    setError(undefined);
    try { const p = match ? await api.confirmPeer(peer.id, peer.fingerprint) : await api.rejectPeer(peer.id); end(); onDone(p); }
    catch (e) { end(); if (e instanceof SignedOutError) onFail(e); else setError(pairingErrorText(e)); }
  }
  return (
    <div className="pair-panel" data-testid="pair-fingerprint-panel">
      <p>{rich(tr("settings.pairing.fp.check"), { name: <b className="pair-name">{peer.name}</b> })}</p>
      <p className="pair-fingerprint" data-testid="pair-fingerprint" tabIndex={-1}>{peer.fingerprint}</p>
      {peer.confirmedByMe
        ? <p className="muted" data-testid="pair-waiting">{tr("settings.pairing.fp.waiting")}</p>
        : (
          <div className="modal-actions">
            <button type="button" data-testid="pair-mismatch" aria-disabled={busy} onClick={() => void act(false)}>{tr("settings.pairing.fp.mismatch")}</button>
            <button type="button" className="primary" data-testid="pair-match" aria-disabled={busy} onClick={() => void act(true)}>{tr("settings.pairing.fp.match")}</button>
          </div>
        )}
      {error ? <p className="error" role="alert" data-testid="pair-error">{error}</p> : null}
    </div>
  );
}

function statusLine(p: PeerView, now: number): string {
  if (p.state === "pending_confirm") return t(p.confirmedByMe ? "settings.pairing.status.waitingOther" : "settings.pairing.status.unchecked");
  if (p.connected) return t("settings.pairing.status.connected");
  if (p.state === "active" && p.via === "tunnel") return p.lastSeenAt ? t("settings.pairing.status.offlineSeen", { ago: ago(p.lastSeenAt, now) }) : t("settings.pairing.status.offline");
  return p.lastSeenAt ? t("settings.pairing.status.seen", { ago: ago(p.lastSeenAt, now) }) : t("settings.pairing.status.never");
}

/** How this side reaches the peer: through the Automapal cloud (with its cloud address when known) or directly. */
export function routeLine(p: PeerView, domain: string = NAME_DOMAIN): string {
  if (p.via !== "tunnel") return t("settings.pairing.route.direct");
  const name = parseRelayAddress(p.address);
  return name ? t("settings.pairing.route.cloudName", { address: `${name}.${domain}` }) : t("settings.pairing.route.cloud");
}

function PeerRow({ p, now, domain, onCheck, onCut, onShare, onTheirs, children }: { domain: string; p: PeerView; now: number; onCheck: () => void; /** Resolves true once the row is gone. */ onCut: () => Promise<boolean>; /** C3: only with features.sharedAgents and an active pairing. */ onShare?: (() => void) | undefined; onTheirs?: (() => void) | undefined; children?: ReactNode }) {
  const tr = useT();
  const [sure, setSure] = useState(false);
  const { busy, start, end, isBusy } = useBusy();
  // #287 [automapal-orcie-fe-3]: Cut and Keep each remove the button pressed; focus moves to the one that takes its place.
  const focusAfter = useFocusAfter();
  const inRow = (testid: string) => focusAfter({ testid, row: p.id, rowTestid: "pair-row", rowAttr: "id" });
  // #305 [automapal-orcie-fe-2]: the ask is an alertdialog that reads its question; Escape is Keep; a busy Cut keeps focus and cuts once.
  const keep = () => { if (isBusy()) return; inRow("pair-cut"); setSure(false); };
  const confirm = () => { if (!start()) return; void onCut().then((gone) => { if (!gone) inRow("pair-cut"); }).finally(() => { end(); setSure(false); }); };
  return (
    <li className="pair-row" data-testid="pair-row" data-id={p.id}>
      <div className="pair-row-main">
        <b className="pair-name" id={`pair-name-${p.id}`} data-testid="pair-row-name">{p.name}</b>
        <span className={`pair-status${p.state === "pending_confirm" ? " todo" : p.connected ? " on" : ""}`} data-testid="pair-row-status">{statusLine(p, now)}</span>
        <span className="muted pair-meta"><span data-testid="pair-row-route">{routeLine(p, domain)}</span> · <span className="pair-fp-small">{p.fingerprint}</span></span>
      </div>
      <div className="pair-row-actions">
        {p.state === "pending_confirm" && !p.confirmedByMe ? <button type="button" data-testid="pair-row-check" onClick={onCheck}>{tr("settings.pairing.row.check")}</button> : null}
        {onShare ? <button type="button" data-testid="pair-row-share" onClick={onShare}>{tr("settings.pairing.row.share")}</button> : null}
        {onTheirs ? <button type="button" data-testid="pair-row-theirs" onClick={onTheirs}>{tr("settings.pairing.row.theirs")}</button> : null}
        {sure
          ? <span className="pair-cut-ask" role="alertdialog" aria-labelledby={`pair-name-${p.id}`} aria-describedby={`pair-cut-text-${p.id}`} data-testid="pair-cut-ask" onKeyDown={onEscape(keep)}>
              <span id={`pair-cut-text-${p.id}`} data-testid="pair-cut-text">{tr("settings.pairing.row.cutAsk", { name: p.name })}</span>
              <button type="button" className="danger" data-testid="pair-cut-confirm" aria-disabled={busy} onClick={confirm}>{tr("settings.pairing.row.cutConfirm")}</button>
              <button type="button" data-testid="pair-cut-keep" aria-disabled={busy} onClick={keep}>{tr("settings.pairing.row.keep")}</button>
            </span>
          : <button type="button" data-testid="pair-cut" onClick={() => { inRow("pair-cut-confirm"); setSure(true); }}>{tr("settings.pairing.row.cut")}</button>}
      </div>
      {children}
    </li>
  );
}

type Panel = { kind: "none" } | { kind: "code"; made: { id: string; code: string; expiresAt: string } } | { kind: "paste" } | { kind: "check"; peerId: string };

/** Settings section: pairings with other Orcies. Hidden entirely while the server answers 501. */
export function PairingSection({ api, onSignedOut, pollMs = 2000, invites = false, invitesChanges = 0, sharedAgents = false, remoteDms = {} }: { api: Api; onSignedOut: () => void; pollMs?: number; invites?: boolean; invitesChanges?: number; /** C3: GET /api/session features.sharedAgents; off, no share button and no C3 route is called. */ sharedAgents?: boolean; /** C3: the stream's per-DM counters (remotedm.updated). */ remoteDms?: Readonly<Record<string, number>> }) {
  const tr = useT();
  const [available, setAvailable] = useState<boolean | undefined>(undefined);
  const [peers, setPeers] = useState<readonly PeerView[]>([]);
  const [nameDomain, setNameDomain] = useState<string>(NAME_DOMAIN);
  const [codes, setCodes] = useState<readonly PendingCodeView[]>([]);
  const [panel, setPanel] = useState<Panel>({ kind: "none" });
  const [label, setLabel] = useState("");
  const [error, setError] = useState<string | undefined>(undefined);
  const [note, setNote] = useState<string | undefined>(undefined);
  const { busy, start, end } = useBusy();
  const [sharing, setSharing] = useState<{ peerId: string; kind: "mine" | "theirs" } | undefined>(undefined); // C3: the peer panel open
  const now = useNow(30_000, peers.length > 0);
  const waiting = useRef<ReadonlySet<string>>(new Set());

  const fail = useCallback((e: unknown) => { if (e instanceof SignedOutError) onSignedOut(); else setError(pairingErrorText(e)); }, [onSignedOut]);
  const load = useCallback(async (): Promise<readonly PeerView[]> => {
    try {
      const v = await api.peers();
      // The side that confirmed first learns here that the other owner confirmed too.
      const done = v.peers.find((p) => p.state === "active" && waiting.current.has(p.id));
      waiting.current = new Set(v.peers.filter((p) => p.state === "pending_confirm" && p.confirmedByMe).map((p) => p.id));
      if (done) setNote(t("settings.pairing.paired", { name: done.name }));
      setPeers(v.peers); setCodes(v.codes); setNameDomain(v.nameDomain ?? NAME_DOMAIN); return v.peers;
    }
    catch (e) { fail(e); return []; }
  }, [api, fail]);
  useEffect(() => {
    let live = true;
    Promise.resolve().then(() => api.peersAvailable()).then((ok) => { if (!live) return; setAvailable(ok); if (ok) void load(); }, () => { if (live) setAvailable(false); });
    return () => { live = false; };
  }, [api, load]);
  // Keep the list fresh while it's open, so "Connected" and the other side's confirmation show without a reload.
  useEffect(() => {
    if (!available || pollMs <= 0) return;
    const t = setInterval(() => { void load(); }, Math.max(pollMs, 5000));
    return () => clearInterval(t);
  }, [available, load, pollMs]);

  // #287 [automapal-orcie-fe-3]: opening or closing a panel removed the button pressed and focus fell to the page. Opening moves
  // focus into the panel; closing moves it back to the button that opens that kind of panel.
  const focusAfter = useFocusAfter();
  const close = useCallback((back: "pair-create" | "pair-enter" = "pair-create") => { focusAfter({ testid: back }); setPanel({ kind: "none" }); void load(); }, [load, focusAfter]);
  const toggle = (peerId: string, kind: "mine" | "theirs") => setSharing((s) => (s?.peerId === peerId && s.kind === kind ? undefined : { peerId, kind }));
  // #190 [automapal-orcie-frontend]: Close removes the panel and its button, so focus fell to the page; it goes back to the row button that opened it.
  const closeSharing = (peerId: string, kind: "mine" | "theirs") => {
    focusAfter({ testid: kind === "mine" ? "pair-row-share" : "pair-row-theirs", row: peerId, rowTestid: "pair-row", rowAttr: "id" });
    setSharing(undefined);
  };
  const codeClosed = useCallback(() => close(), [close]);
  const reload = useCallback(() => { void load(); }, [load]);
  // #174 [automapal-orcie-frontend]: the check panel replaces the code (A) or the paste box (B), so focus fell to the page; it goes to
  // the fingerprint the owner compares (only when focus was lost: A's panel opens on its own when B accepts).
  const check = useCallback((peerId: string) => { focusAfter({ testid: "pair-fingerprint" }); setPanel({ kind: "check", peerId }); }, [focusAfter]);
  const accepted = useCallback((peerId: string) => { void load().then(() => check(peerId)); }, [load, check]);

  async function makeCode() {
    if (!start()) return;
    setError(undefined); setNote(undefined);
    try { const made = await api.createPairingCode(label); end(); setLabel(""); focusAfter({ testid: "pair-code-copy" }); setPanel({ kind: "code", made }); }
    catch (e) { end(); fail(e); }
  }
  async function cut(id: string): Promise<boolean> {
    setError(undefined);
    // The row goes: focus moves to the next row's Cut (the one before when it was last), or to Make a code when none is left.
    const at = peers.findIndex((p) => p.id === id);
    const near = peers[at + 1] ?? peers[at - 1];
    try {
      await api.cutPeer(id); setNote(t("settings.pairing.cut"));
      const left = await load();
      const next = left.find((p) => p.id === near?.id);
      focusAfter(next ? { testid: "pair-cut", row: next.id, rowTestid: "pair-row", rowAttr: "id" } : { testid: "pair-create" });
      return !left.some((p) => p.id === id);
    }
    catch (e) { fail(e); return false; }
  }

  if (available === undefined) return null;
  // D85: never hide an owner section without a word. A server without the pairing routes (404, 501) or one that refuses
  // them here says so in one line.
  if (!available) return (
    <section className="pair-section" data-testid="pair-section" aria-labelledby="pair-title">
      <h2 id="pair-title">{tr("settings.pairing.heading")}</h2>
      <p className="admin-sub" data-testid="pair-unavailable">{tr("settings.pairing.unavailable")}</p>
    </section>
  );
  const checking = panel.kind === "check" ? peers.find((p) => p.id === panel.peerId) : undefined;
  return (
    <section className="pair-section" data-testid="pair-section" aria-labelledby="pair-title">
      <h2 id="pair-title">{tr("settings.pairing.heading")}</h2>
      <p className="admin-sub">{tr("settings.pairing.lead")}</p>
      {note ? <p className="admin-ok" role="status" data-testid="pair-note">{note}</p> : null}
      {error ? <p className="error" role="alert" data-testid="pair-error">{error}</p> : null}
      {/* D98/D101: invite by cloud name first; the code and fingerprint pairing below stays as the option without the cloud. */}
      {panel.kind === "none" && invites ? <InviteSection api={api} publicAddress={api.publicAddress} changes={invitesChanges} onPaired={reload}
        liveRelayNames={peers.map((p) => parseRelayAddress(p.address)).filter((n): n is string => n !== undefined)} onSignedOut={onSignedOut} pollMs={pollMs > 0 ? Math.max(pollMs, 5000) : 0} /> : null}
      {panel.kind === "none" ? (
        <div className="pair-start">
          <label className="pair-label">{tr("settings.pairing.label")}
            <input data-testid="pair-label" value={label} maxLength={PEER_LIMITS.labelMax} onChange={(e) => setLabel(e.target.value)} autoComplete="off" />
          </label>
          <div className="pair-buttons">
            <button type="button" className="primary" data-testid="pair-create" aria-disabled={busy} onClick={() => void makeCode()}>{tr(busy ? "settings.pairing.making" : "settings.pairing.make")}</button>
            <button type="button" data-testid="pair-enter" onClick={() => { setError(undefined); setNote(undefined); focusAfter({ testid: "pair-paste" }); setPanel({ kind: "paste" }); }}>{tr("settings.pairing.enter")}</button>
          </div>
        </div>
      ) : null}
      {panel.kind === "code" ? <CodePanel api={api} made={panel.made} onAccepted={accepted} onClose={codeClosed} onFail={fail} pollMs={pollMs} /> : null}
      {panel.kind === "paste" ? <PastePanel api={api} onClose={() => close("pair-enter")} onFail={fail} onAccepted={(p) => { void load(); check(p.id); }} /> : null}
      {panel.kind === "check" && checking ? (
        <FingerprintPanel api={api} peer={checking} onFail={fail} onDone={(p) => {
          setNote(p && p.state === "cut" ? t("settings.pairing.cancelled") : p?.state === "active" ? t("settings.pairing.paired", { name: p.name }) : undefined);
          close();
        }} />
      ) : null}
      {codes.length > 0 && panel.kind === "none" ? <p className="muted" data-testid="pair-codes-waiting">{codes.length === 1 ? tr("settings.pairing.codesWaiting.one") : tr("settings.pairing.codesWaiting.other", { count: codes.length })}</p> : null}
      {peers.length === 0
        ? <p className="muted" data-testid="pair-empty">{tr("settings.pairing.empty")}</p>
        : (
          <ul className="pair-list" data-testid="pair-list">
            {peers.map((p) => {
              const canShare = sharedAgents && p.state === "active";
              return (
                <PeerRow key={p.id} p={p} now={now} domain={nameDomain} onCheck={() => check(p.id)} onCut={() => cut(p.id)}
                  onShare={canShare ? () => toggle(p.id, "mine") : undefined} onTheirs={canShare ? () => toggle(p.id, "theirs") : undefined}>
                  {canShare && sharing?.peerId === p.id && sharing.kind === "mine" ? <PeerSharesPanel api={api} peer={{ id: p.id, name: p.name }} onClose={() => closeSharing(p.id, "mine")} onSignedOut={onSignedOut} /> : null}
                  {canShare && sharing?.peerId === p.id && sharing.kind === "theirs" ? <PeerAgentsPanel api={api} peer={{ id: p.id, name: p.name }} changes={remoteDms} onClose={() => closeSharing(p.id, "theirs")} onSignedOut={onSignedOut} /> : null}
                </PeerRow>
              );
            })}
          </ul>
        )}
      {panel.kind === "none" && invites ? <RoomApplyForm api={api} onSignedOut={onSignedOut} /> : null}
    </section>
  );
}
