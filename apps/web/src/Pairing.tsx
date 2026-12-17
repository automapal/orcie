// C2 (D44): pair this Orcie with another one, directly over a private network or Tailscale, or through the Automapal cloud relay (D80). One owner makes a one-time code
// (text and QR), the other pastes or scans it, both compare the fingerprint the server computed, and the pairing becomes active
// only when both said it matches. The code is a secret: it lives only in this component's state, never in storage or the URL,
// and is forgotten when its panel closes. Every text shown for a refusal is written here; the server's words are never shown.
import { InviteSection } from "./PeerInvites";
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { ApiError, SignedOutError, type Api } from "./api";
import { decodePairingCode, NAME_DOMAIN, parseRelayAddress, PEER_LIMITS, type CodeStateView, type PeerView, type PendingCodeView } from "./contract";
import { QrCode } from "./QrCode";
import { ago } from "./relativeTime";
import { forbiddenText } from "./notEncrypted";

export const SPOILED_TEXT = "This code was used up by a failed pairing attempt from another device. Make a new code, and check who can reach this machine.";

/** Our own text for a pairing refusal. */
export function pairingErrorText(e: unknown): string {
  if (e instanceof ApiError) {
    switch (e.code) {
      case "bad_code": return "That isn't a pairing code this Orcie can use. Codes must point to a private-network or Tailscale address, or to an Orcie connected to the Automapal cloud.";
      case "code_expired": return "That code has expired. Ask for a new one.";
      case "code_spoiled": return "That code was used up by a failed pairing attempt. Ask for a new one, and check who can reach the other machine.";
      case "already_paired": return "You're already paired with that Orcie.";
      case "peer_refused": return "The other Orcie refused. The code may already have been used or cancelled.";
      case "peer_closed": return "The other Orcie stopped answering. Check that both computers' clocks are right, within 5 minutes of each other.";
      case "peer_unreachable": return "Couldn't reach the other Orcie. Check that it's running, and that both machines are on the same private network or Tailscale, or both connected to the Automapal cloud.";
      case "too_many": return "Too many attempts. Wait a minute and try again.";
      case "fingerprint_mismatch": return "The fingerprint no longer matches. Cut this pairing and start again.";
      case "no_listener": return "This Orcie can't take pairings yet. Connect it to the Automapal cloud in Settings, or set ORCIE_PEER_HOST and ORCIE_PEER_PORT and restart it.";
      case "not_found": return "That pairing or code no longer exists.";
      default: break;
    }
    if (e.status === 403) return forbiddenText(e);
    if (e.status === 501) return "This server can't pair with other Orcies yet.";
  }
  return "That didn't work. Try again.";
}

/** Checks a pasted code locally before anything is sent. Undefined when it looks usable. */
export function pasteProblem(raw: string, now: number = Date.now()): string | undefined {
  if (raw.trim() === "") return "Paste the code from the other Orcie.";
  const body = decodePairingCode(raw);
  if (!body) return "That isn't a pairing code this Orcie can use. Copy the whole code, starting with orcie-pair:1:.";
  if (Date.parse(body.e) <= now) return "That code has expired. Ask for a new one.";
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
  async function cancel() {
    try { await api.cancelPairingCode(made.id); } catch (e) { if (!(e instanceof ApiError && e.status === 404)) { onFail(e); return; } }
    onClose();
  }
  async function copy() {
    try { await navigator.clipboard.writeText(made.code); setCopied("yes"); } catch { setCopied("no"); }
  }
  return (
    <div className="pair-panel" data-testid="pair-code-panel">
      {shown === "waiting" || shown === "accepted" ? (
        <>
          <p>On the other Orcie, open Settings, choose <b>Enter a code</b>, and scan this QR code or paste the code. It works once, for {Math.round(PEER_LIMITS.codeTtlMs / 60_000)} minutes.</p>
          <div className="pair-qr" data-testid="pair-qr"><QrCode text={made.code} label="Pairing code as a QR code" size={220} /></div>
          <div className="pair-code-row">
            <code className="pair-code" data-testid="pair-code">{made.code}</code>
            <button type="button" data-testid="pair-code-copy" onClick={() => void copy()}>{copied === "yes" ? "Copied" : "Copy"}</button>
          </div>
          {copied === "no" ? <p className="error" role="alert">The browser didn't allow copying. Select the code and copy it by hand.</p> : null}
          <p className="muted" data-testid="pair-countdown" aria-live="off">Expires in {countdown(made.expiresAt, now)}. Waiting for the other Orcie…</p>
          <div className="modal-actions"><button type="button" data-testid="pair-code-cancel" onClick={() => void cancel()}>Cancel the code</button></div>
        </>
      ) : (
        <>
          <p className={shown === "spoiled" ? "error" : "muted"} role="alert" data-testid="pair-code-state">
            {shown === "spoiled" ? SPOILED_TEXT : "Expired. Make a new code."}
          </p>
          <div className="modal-actions"><button type="button" data-testid="pair-code-close" onClick={onClose}>Close</button></div>
        </>
      )}
    </div>
  );
}

interface Detector { detect(source: HTMLVideoElement): Promise<Array<{ rawValue?: unknown }>> }
type DetectorCtor = new (o: { formats: string[] }) => Detector;

/** Paste a code, or scan it where the browser can read QR codes. The camera opens only on a click and stops at once after. */
export function PastePanel({ api, onAccepted, onClose, onFail }: { api: Api; onAccepted: (p: PeerView) => void; onClose: () => void; onFail: (e: unknown) => void }) {
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [scanning, setScanning] = useState(false);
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
    } catch { stop(); setError("The camera couldn't be opened. Paste the code instead."); }
  }
  async function submit(e: FormEvent) {
    e.preventDefault();
    const problem = pasteProblem(code);
    if (problem) { setError(problem); return; }
    setBusy(true); setError(undefined);
    try { const p = await api.acceptPairingCode(code); setCode(""); onAccepted(p); }
    catch (err) { if (err instanceof SignedOutError) onFail(err); else setError(pairingErrorText(err)); }
    finally { setBusy(false); }
  }
  return (
    <form className="pair-panel" data-testid="pair-paste-panel" onSubmit={(e) => void submit(e)}>
      <label>Code from the other Orcie
        <textarea data-testid="pair-paste" value={code} rows={3} maxLength={2000} spellCheck={false} autoComplete="off" onChange={(e) => { setCode(e.target.value); setError(undefined); }} />
      </label>
      {canScan ? (
        scanning
          ? <div className="pair-scan"><video ref={video} className="pair-video" muted playsInline /><button type="button" onClick={stop}>Stop the camera</button></div>
          : <button type="button" className="link" data-testid="pair-scan" onClick={() => void scan()}>Scan the QR code with the camera</button>
      ) : null}
      {error ? <p className="error" role="alert" data-testid="pair-error">{error}</p> : null}
      <div className="modal-actions">
        <button type="button" onClick={() => { stop(); onClose(); }} disabled={busy}>Cancel</button>
        <button type="submit" className="primary" data-testid="pair-accept" disabled={busy}>{busy ? "Connecting…" : "Connect"}</button>
      </div>
    </form>
  );
}

/** Both owners read the same fingerprint aloud or side by side; it must match before the pairing becomes active. */
export function FingerprintPanel({ api, peer, onDone, onFail }: { api: Api; peer: PeerView; onDone: (p: PeerView | undefined) => void; onFail: (e: unknown) => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);
  async function act(match: boolean) {
    setBusy(true); setError(undefined);
    try { onDone(match ? await api.confirmPeer(peer.id, peer.fingerprint) : await api.rejectPeer(peer.id)); }
    catch (e) { if (e instanceof SignedOutError) onFail(e); else setError(pairingErrorText(e)); }
    finally { setBusy(false); }
  }
  return (
    <div className="pair-panel" data-testid="pair-fingerprint-panel">
      <p>Check that the other Orcie, <b className="pair-name">{peer.name}</b>, shows exactly this fingerprint. Compare it in person or over a call you trust, not through a message.</p>
      <p className="pair-fingerprint" data-testid="pair-fingerprint">{peer.fingerprint}</p>
      {peer.confirmedByMe
        ? <p className="muted" data-testid="pair-waiting">You confirmed it. Waiting for the other owner to confirm on their side.</p>
        : (
          <div className="modal-actions">
            <button type="button" data-testid="pair-mismatch" disabled={busy} onClick={() => void act(false)}>They don't match</button>
            <button type="button" className="primary" data-testid="pair-match" disabled={busy} onClick={() => void act(true)}>They match</button>
          </div>
        )}
      {error ? <p className="error" role="alert" data-testid="pair-error">{error}</p> : null}
    </div>
  );
}

function statusLine(p: PeerView, now: number): string {
  if (p.state === "pending_confirm") return p.confirmedByMe ? "Waiting for the other owner to confirm" : "Fingerprint not checked yet";
  if (p.connected) return "Connected";
  if (p.state === "active" && p.via === "tunnel") return p.lastSeenAt ? `This Orcie is offline · last seen ${ago(p.lastSeenAt, now)}` : "This Orcie is offline";
  return p.lastSeenAt ? `Last seen ${ago(p.lastSeenAt, now)}` : "Not connected yet";
}

/** How this side reaches the peer: through the Automapal cloud (with its cloud address when known) or directly. */
export function routeLine(p: PeerView, domain: string = NAME_DOMAIN): string {
  if (p.via !== "tunnel") return "Direct";
  const name = parseRelayAddress(p.address);
  return name ? `Through the Automapal cloud (${name}.${domain})` : "Through the Automapal cloud";
}

function PeerRow({ p, now, domain, onCheck, onCut }: { domain: string; p: PeerView; now: number; onCheck: () => void; onCut: () => Promise<void> }) {
  const [sure, setSure] = useState(false);
  const [busy, setBusy] = useState(false);
  return (
    <li className="pair-row" data-testid="pair-row" data-id={p.id}>
      <div className="pair-row-main">
        <b className="pair-name" data-testid="pair-row-name">{p.name}</b>
        <span className={`pair-status${p.state === "pending_confirm" ? " todo" : p.connected ? " on" : ""}`} data-testid="pair-row-status">{statusLine(p, now)}</span>
        <span className="muted pair-meta"><span data-testid="pair-row-route">{routeLine(p, domain)}</span> · <span className="pair-fp-small">{p.fingerprint}</span></span>
      </div>
      <div className="pair-row-actions">
        {p.state === "pending_confirm" && !p.confirmedByMe ? <button type="button" data-testid="pair-row-check" onClick={onCheck}>Check fingerprint</button> : null}
        {sure
          ? <>
              <button type="button" className="danger" data-testid="pair-cut-confirm" disabled={busy} onClick={() => { setBusy(true); void onCut().finally(() => { setBusy(false); setSure(false); }); }}>Cut the pairing</button>
              <button type="button" onClick={() => setSure(false)} disabled={busy}>Keep</button>
            </>
          : <button type="button" data-testid="pair-cut" onClick={() => setSure(true)}>Cut</button>}
      </div>
    </li>
  );
}

type Panel = { kind: "none" } | { kind: "code"; made: { id: string; code: string; expiresAt: string } } | { kind: "paste" } | { kind: "check"; peerId: string };

/** Settings section: pairings with other Orcies. Hidden entirely while the server answers 501. */
export function PairingSection({ api, onSignedOut, pollMs = 2000, invites = false, invitesChanges = 0 }: { api: Api; onSignedOut: () => void; pollMs?: number; invites?: boolean; invitesChanges?: number }) {
  const [available, setAvailable] = useState<boolean | undefined>(undefined);
  const [peers, setPeers] = useState<readonly PeerView[]>([]);
  const [nameDomain, setNameDomain] = useState<string>(NAME_DOMAIN);
  const [codes, setCodes] = useState<readonly PendingCodeView[]>([]);
  const [panel, setPanel] = useState<Panel>({ kind: "none" });
  const [label, setLabel] = useState("");
  const [error, setError] = useState<string | undefined>(undefined);
  const [note, setNote] = useState<string | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const now = useNow(30_000, peers.length > 0);
  const waiting = useRef<ReadonlySet<string>>(new Set());

  const fail = useCallback((e: unknown) => { if (e instanceof SignedOutError) onSignedOut(); else setError(pairingErrorText(e)); }, [onSignedOut]);
  const load = useCallback(async (): Promise<readonly PeerView[]> => {
    try {
      const v = await api.peers();
      // The side that confirmed first learns here that the other owner confirmed too.
      const done = v.peers.find((p) => p.state === "active" && waiting.current.has(p.id));
      waiting.current = new Set(v.peers.filter((p) => p.state === "pending_confirm" && p.confirmedByMe).map((p) => p.id));
      if (done) setNote(`Paired with ${done.name}.`);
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

  const close = useCallback(() => { setPanel({ kind: "none" }); void load(); }, [load]);
  const reload = useCallback(() => { void load(); }, [load]);
  const accepted = useCallback((peerId: string) => { void load().then(() => setPanel({ kind: "check", peerId })); }, [load]);

  async function makeCode() {
    setBusy(true); setError(undefined); setNote(undefined);
    try { const made = await api.createPairingCode(label); setLabel(""); setPanel({ kind: "code", made }); }
    catch (e) { fail(e); }
    finally { setBusy(false); }
  }
  async function cut(id: string) {
    setError(undefined);
    try { await api.cutPeer(id); setNote("The pairing was cut. The other Orcie can no longer connect."); await load(); }
    catch (e) { fail(e); }
  }

  if (available === undefined) return null;
  // D85: never hide an owner section without a word. A server without the pairing routes (404, 501) or one that refuses
  // them here says so in one line.
  if (!available) return (
    <section className="pair-section" data-testid="pair-section" aria-labelledby="pair-title">
      <h2 id="pair-title">Other Orcies</h2>
      <p className="admin-sub" data-testid="pair-unavailable">Pairing with other Orcies isn't available here. This Orcie's server may need an update.</p>
    </section>
  );
  const checking = panel.kind === "check" ? peers.find((p) => p.id === panel.peerId) : undefined;
  return (
    <section className="pair-section" data-testid="pair-section" aria-labelledby="pair-title">
      <h2 id="pair-title">Other Orcies</h2>
      <p className="admin-sub">Pair this Orcie with another one on your private network, on Tailscale, or through the Automapal cloud once this Orcie has a name, so the two can work together. Each pairing is checked with a fingerprint and can be cut at any time.</p>
      {note ? <p className="admin-ok" role="status" data-testid="pair-note">{note}</p> : null}
      {error ? <p className="error" role="alert" data-testid="pair-error">{error}</p> : null}
      {/* D98/D101: invite by cloud name first; the code and fingerprint pairing below stays as the option without the cloud. */}
      {panel.kind === "none" && invites ? <InviteSection api={api} publicAddress={api.publicAddress} changes={invitesChanges} onPaired={reload}
        liveRelayNames={peers.map((p) => parseRelayAddress(p.address)).filter((n): n is string => n !== undefined)} onSignedOut={onSignedOut} pollMs={pollMs > 0 ? Math.max(pollMs, 5000) : 0} /> : null}
      {panel.kind === "none" ? (
        <div className="pair-start">
          <label className="pair-label">Label for the code (optional)
            <input data-testid="pair-label" value={label} maxLength={PEER_LIMITS.labelMax} onChange={(e) => setLabel(e.target.value)} autoComplete="off" />
          </label>
          <div className="pair-buttons">
            <button type="button" className="primary" data-testid="pair-create" disabled={busy} onClick={() => void makeCode()}>{busy ? "Making…" : "Make a pairing code"}</button>
            <button type="button" data-testid="pair-enter" onClick={() => { setError(undefined); setNote(undefined); setPanel({ kind: "paste" }); }}>Enter a code</button>
          </div>
        </div>
      ) : null}
      {panel.kind === "code" ? <CodePanel api={api} made={panel.made} onAccepted={accepted} onClose={close} onFail={fail} pollMs={pollMs} /> : null}
      {panel.kind === "paste" ? <PastePanel api={api} onClose={close} onFail={fail} onAccepted={(p) => { void load(); setPanel({ kind: "check", peerId: p.id }); }} /> : null}
      {panel.kind === "check" && checking ? (
        <FingerprintPanel api={api} peer={checking} onFail={fail} onDone={(p) => {
          setNote(p && p.state === "cut" ? "The pairing was cancelled because the fingerprints didn't match." : p?.state === "active" ? `Paired with ${p.name}.` : undefined);
          close();
        }} />
      ) : null}
      {codes.length > 0 && panel.kind === "none" ? <p className="muted" data-testid="pair-codes-waiting">{codes.length === 1 ? "One code is" : `${codes.length} codes are`} still waiting to be used. They expire on their own.</p> : null}
      {peers.length === 0
        ? <p className="muted" data-testid="pair-empty">No other Orcies yet.</p>
        : (
          <ul className="pair-list" data-testid="pair-list">
            {peers.map((p) => <PeerRow key={p.id} p={p} now={now} domain={nameDomain} onCheck={() => setPanel({ kind: "check", peerId: p.id })} onCut={() => cut(p.id)} />)}
          </ul>
        )}
    </section>
  );
}
