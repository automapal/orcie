// #229 (design doc d229-commercial-agents.md): connected service agents. The owner adds a hosted agent by its service name, an HTTPS
// address and a credential. The credential is write-only: it lives in this form's state until it is sent to /signin, is cleared right
// after, and no view ever shows it. A connected agent's view carries only its service tag and "connected" or "login expired".
// [automapal-orcie-fe-3]
import { useEffect, useId, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import { ApiError, SignedOutError, type Api } from "./api";
import { useT } from "./i18n";
import { TrustMark } from "./TrustMark";
import { tryAgainText } from "./notEncrypted";
import { trapTab, useReturnFocus } from "./modalFocus";
import { useFocusAfter, type FocusTo } from "./focusAfter";
import type { AgentView } from "./contract";

export type ConnectorStatus = "connected" | "login expired";
/** `POST /api/connectors`: `consent: true` records that the owner allowed the agent's DM to go to the service. */
export interface ConnectBody { readonly name: string; readonly service: string; readonly url: string; readonly consent: true }
/** On an agent record (kind "connected"): the neutral service tag and its sign-in status. Never the host or the credential. */
export interface ConnectorTag { readonly service: string; readonly status: ConnectorStatus }

/** The service a connected agent sends to, or undefined for any other agent. */
export function connectorOf(a: AgentView | { readonly connector?: unknown } | undefined): ConnectorTag | undefined {
  const c = (a as { connector?: unknown } | undefined)?.connector as { service?: unknown; status?: unknown } | undefined;
  if (!c || typeof c !== "object" || typeof c.service !== "string" || c.service.trim() === "") return undefined;
  return { service: c.service.trim().slice(0, 40), status: c.status === "connected" ? "connected" : "login expired" };
}
export interface ConnectorApi {
  agents(): Promise<readonly AgentView[]>;
  connectAgent(body: ConnectBody): Promise<AgentView>;
  signInConnector(agentId: string, token: string): Promise<AgentView>;
  probeConnector(agentId: string): Promise<{ readonly probe: "ok" | "login_expired" | "unreachable"; readonly agent: AgentView }>;
  removeConnector(agentId: string): Promise<AgentView>;
}
type ConnectedApi = Pick<Api, never> & ConnectorApi;

/** The owner must see where messages go: https only, a host, no credentials in the URL. */
export function parseEndpoint(raw: string): URL | undefined {
  try { const u = new URL(raw.trim()); return u.protocol === "https:" && u.hostname !== "" && u.username === "" && u.password === "" ? u : undefined; }
  catch { return undefined; }
}

export function ConnectorStatusChip({ status }: { status: ConnectorStatus }) {
  const tr = useT();
  return <span className={status === "connected" ? "provider-state on connector-status" : "provider-state warn connector-status"} data-testid="connector-status">{tr(status === "connected" ? "connected.status.ok" : "connected.status.expired")}</span>;
}

/** Marks a reply from a connected agent: the service's text is never trusted. */
export function UntrustedReplyMark() {
  const tr = useT();
  return <TrustMark testId="connected-untrusted" label={tr("connected.untrusted")} note={tr("connected.untrusted.title")} />;
}

/**
 * #229 slice 2 [automapal-orcie-fe-3]: asked before a connected agent's DM, and before each room, sends messages to the service.
 * A modal: focus starts on Cancel (nothing is sent unless the owner picks Allow), Tab stays inside, and Escape or Cancel close
 * it with nothing changed and put focus back where it was. Allow waits for the server; a failure shows here and keeps it open.
 */
export function ConnectorConsent({ agentName, service, where, onConfirm, onCancel }: { agentName: string; service: string; where: { kind: "dm" } | { kind: "room"; name: string }; onConfirm: () => void | Promise<void>; onCancel: () => void }) {
  const tr = useT();
  useReturnFocus();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);
  const cancel = useRef<HTMLButtonElement>(null);
  const id = useId();
  useEffect(() => { cancel.current?.focus(); }, []);
  // #329 [automapal-orcie-fe-2]: Allow and Cancel stay focusable while Allow waits (aria-disabled, not disabled), so focus stays on
  // Allow instead of falling to the page, and a second Enter sends nothing.
  async function allow() {
    if (busy) return;
    setBusy(true); setError(undefined);
    try { await onConfirm(); } catch (e) { setError(tryAgainText(e)); setBusy(false); }
  }
  // Escape is handled here, and stopped, so a popover behind the dialog (the room's Agents list) stays open.
  const escape = (e: KeyboardEvent<HTMLDivElement>): boolean => {
    if (e.key !== "Escape") return false;
    if (e.defaultPrevented) return true;
    e.preventDefault(); e.stopPropagation(); if (!busy) onCancel();
    return true;
  };
  return (
    <div className="modal-backdrop" data-testid="connector-consent-backdrop">
      <div className="modal connector-consent" role="alertdialog" aria-modal="true" onKeyDown={(e) => { if (!escape(e)) trapTab(e); }}
        aria-labelledby={`${id}-title`} aria-describedby={`${id}-text`} data-testid="connector-consent" data-where={where.kind}>
        <h2 id={`${id}-title`}>{tr("connected.consent.title")}</h2>
        <p id={`${id}-text`}>{where.kind === "dm" ? tr("connected.consent.dm", { agent: agentName, service }) : tr("connected.consent.room", { agent: agentName, service, room: where.name })}</p>
        <p>{tr("connected.consent.hint")}</p>
        {error ? <p className="error" role="alert" data-testid="connector-consent-error">{error}</p> : null}
        <div className="modal-actions">
          <button type="button" ref={cancel} data-testid="connector-consent-no" onClick={() => { if (!busy) onCancel(); }} aria-disabled={busy || undefined}>{tr("common.cancel")}</button>
          <button type="button" className="primary" data-testid="connector-consent-yes" onClick={() => void allow()} aria-disabled={busy || undefined}>{tr("connected.consent.yes")}</button>
        </div>
      </div>
    </div>
  );
}

interface Card { readonly id: string; readonly name: string; readonly tag: ConnectorTag }
/** [automapal-orcie-frontend] #222: a control in one card, for focus after an action that hid or disabled the one that had it. */
type FocusIn = (testid: string) => void;
const inCard = (id: string, testid: string): FocusTo => ({ testid, row: id, rowTestid: "connector-card", rowAttr: "id" });
const cardsOf = (agents: readonly AgentView[]): Card[] => agents.flatMap((a) => { const tag = connectorOf(a); return tag ? [{ id: a.id, name: a.name, tag }] : []; });

/** An expired card's sign-in: the token goes to /signin once and the field is cleared whatever the answer. */
function SignInAgain({ api, card, onSigned, onSignedOut, focusIn, describedBy }: { api: ConnectedApi; card: Card; onSigned: (a: AgentView) => void; onSignedOut: () => void; focusIn: FocusIn; describedBy: string }) {
  const tr = useT();
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);
  // A refusal re-renders only this form, so its own hook puts focus back (the section's runs on the section's renders).
  const form = useRef<HTMLFormElement>(null);
  const here = useFocusAfter(form);
  async function submit(e: FormEvent) {
    e.preventDefault();
    if (token === "" || busy) return;
    setBusy(true); setError(undefined);
    // #222: a sign-in that worked takes this form away, so focus goes to the card's Check connection; one that failed, back to the
    // emptied field (its button is disabled until something is typed again).
    try { const a = await api.signInConnector(card.id, token); focusIn(connectorOf(a)?.status === "login expired" ? "connector-signin-token" : "connector-check"); onSigned(a); }
    catch (err) { if (err instanceof SignedOutError) onSignedOut(); else { setError(tryAgainText(err)); here({ testid: "connector-signin-token" }); } }
    finally { setToken(""); setBusy(false); }
  }
  return (
    <form className="connect-form" ref={form} onSubmit={(e) => void submit(e)} data-testid="connector-signin" autoComplete="off">
      <label className="vault-field">{tr("connected.credential.for", { name: card.name })}<input data-testid="connector-signin-token" type="password" autoComplete="new-password" value={token} onChange={(e) => setToken(e.target.value)} readOnly={busy} aria-describedby={describedBy} /></label>
      {/* #329: read-only and aria-disabled while signing in, so focus stays put and a second Enter sends nothing. */}
      <button type="submit" data-testid="connector-signin-submit" disabled={token === "" && !busy} aria-disabled={busy || undefined}
        aria-label={tr("connected.signin.for", { name: card.name })}>{tr("connected.signin")}</button>
      {error ? <p className="error" role="alert" data-testid="connector-signin-error">{error}</p> : null}
    </form>
  );
}

/**
 * #229 [automapal-orcie-frontend]: a card's Check connection and Disconnect. Check probes the service and says the answer in plain
 * words (never the service's text); Disconnect asks inline first (Cancel gets focus), then the card goes. The agent record stays.
 */
function CardActions({ api, card, onChecked, onRemoved, onSignedOut, describedBy }: { api: ConnectedApi; card: Card; onChecked: (a: AgentView) => void; onRemoved: (id: string) => void; onSignedOut: () => void; describedBy: string }) {
  const tr = useT();
  const [busy, setBusy] = useState<"check" | "remove" | undefined>(undefined);
  const [confirming, setConfirming] = useState(false);
  const [note, setNote] = useState<{ ok: boolean; text: string } | undefined>(undefined);
  const cancel = useRef<HTMLButtonElement>(null);
  const opener = useRef<HTMLButtonElement>(null);
  // The opener is not rendered while the confirm is open, so focus goes back to it after the re-render.
  const backToOpener = useRef(false);
  // #222 [automapal-orcie-frontend]: Check and a refused Disconnect re-render only this card, so focus is put back from here.
  const box = useRef<HTMLDivElement>(null);
  const here = useFocusAfter(box);
  const confirmId = useId();
  // #329 [automapal-orcie-fe-2]: the buttons stay focusable while busy (aria-disabled, guarded here), so focus never falls to the page.
  const off = busy !== undefined;
  useEffect(() => {
    if (confirming) cancel.current?.focus();
    else if (backToOpener.current) { backToOpener.current = false; opener.current?.focus(); }
  }, [confirming]);
  const fail = (err: unknown) => { if (err instanceof SignedOutError) onSignedOut(); else setNote({ ok: false, text: tryAgainText(err) }); };
  async function check() {
    if (off) return;
    setBusy("check"); setNote(undefined);
    try {
      const r = await api.probeConnector(card.id);
      onChecked(r.agent);
      const key = r.probe === "ok" ? "connected.check.ok" : r.probe === "login_expired" ? "connected.check.expired" : "connected.check.unreachable";
      setNote({ ok: r.probe === "ok", text: tr(key, { name: card.name }) });
    } catch (err) { fail(err); } finally { setBusy(undefined); here({ testid: "connector-check" }); } // #222: it was disabled while checking
  }
  async function remove() {
    if (off) return;
    setBusy("remove"); setNote(undefined);
    // #222: the card goes (the section moves focus to the list); a refusal keeps the confirm, with focus back on Disconnect.
    try { await api.removeConnector(card.id); onRemoved(card.id); }
    catch (err) { fail(err); setBusy(undefined); here({ testid: "connector-remove-yes" }); }
  }
  const stopConfirm = () => { if (off) return; backToOpener.current = true; setConfirming(false); };
  return (
    <div className="connector-actions" ref={box}>
      {confirming ? (
        <div className="connector-confirm" role="group" aria-labelledby={confirmId} data-testid="connector-remove-confirm"
          onKeyDown={(e) => { if (e.key === "Escape" && !off && !e.defaultPrevented) { e.preventDefault(); e.stopPropagation(); stopConfirm(); } }}>
          <p id={confirmId}>{tr("connected.remove.confirm", { name: card.name, service: card.tag.service })}</p>
          <div className="modal-actions">
            <button type="button" ref={cancel} data-testid="connector-remove-no" onClick={stopConfirm} aria-disabled={off || undefined}>{tr("common.cancel")}</button>
            <button type="button" className="danger" data-testid="connector-remove-yes" onClick={() => void remove()} aria-disabled={off || undefined}
              aria-label={tr("connected.remove.for", { name: card.name })}>{tr("connected.remove.yes")}</button>
          </div>
        </div>
      ) : (
        <div className="connector-buttons">
          <button type="button" data-testid="connector-check" onClick={() => void check()} aria-disabled={off || undefined} aria-describedby={describedBy}
            aria-label={busy === "check" ? undefined : tr("connected.check.for", { name: card.name })}>{busy === "check" ? tr("common.loading") : tr("connected.check")}</button>
          <button type="button" ref={opener} data-testid="connector-remove" onClick={() => { if (off) return; setNote(undefined); setConfirming(true); }} aria-disabled={off || undefined} aria-describedby={describedBy}
            aria-label={tr("connected.remove.for", { name: card.name })}>{tr("connected.remove")}</button>
        </div>
      )}
      {note ? <p className={note.ok ? "admin-ok" : "error"} role={note.ok ? "status" : "alert"} data-testid="connector-card-note">{note.text}</p> : null}
    </div>
  );
}

export function ConnectedAgentsSection({ api, onSignedOut, readOnly = false }: { api: ConnectedApi; onSignedOut: () => void; readOnly?: boolean }) {
  const tr = useT();
  const [list, setList] = useState<readonly Card[] | undefined | null>(null); // null: loading; undefined: could not load
  const [name, setName] = useState("");
  const [service, setService] = useState("");
  const [endpoint, setEndpoint] = useState("");
  const [credential, setCredential] = useState("");
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ ok: boolean; text: string } | undefined>(undefined);
  const [asking, setAsking] = useState(false);
  // [automapal-orcie-frontend] #222: where focus goes after Connect, a card's sign-in, Check connection and Disconnect.
  const root = useRef<HTMLDivElement>(null);
  const focusAfter = useFocusAfter(root);
  const ids = useId();
  useEffect(() => {
    let live = true;
    Promise.resolve().then(() => api.agents()).then((v) => { if (live) setList(cardsOf(v)); },
      (e) => { if (!live) return; if (e instanceof SignedOutError) onSignedOut(); else setList(undefined); });
    return () => { live = false; };
  }, [api, onSignedOut]);
  if (list === undefined) return null;
  const url = parseEndpoint(endpoint);
  const badUrl = endpoint.trim() !== "" && url === undefined;
  const ready = name.trim() !== "" && service.trim() !== "" && url !== undefined && credential !== "";
  const drop = (id: string) => {
    const gone = (list ?? []).find((x) => x.id === id);
    setList((l) => (l ?? []).filter((x) => x.id !== id));
    if (gone) setNote({ ok: true, text: tr("connected.removed", { name: gone.name, service: gone.tag.service }) });
    focusAfter({ testid: "connector-list" });
  };
  const focusIn = (id: string): FocusIn => (testid) => focusAfter(inCard(id, testid));
  const put = (a: AgentView) => setList((l) => { const c = cardsOf([a]); const rest = (l ?? []).filter((x) => x.id !== a.id); return [...rest, ...c]; });
  // Connect asks first (the DM goes to the service); Cancel there leaves the form as it was, credential included.
  function submit(e: FormEvent) {
    e.preventDefault();
    if (!ready || busy) return;
    setNote(undefined); setAsking(true);
  }
  async function connect() {
    setBusy(true);
    let added: AgentView | undefined;
    try {
      added = await api.connectAgent({ name: name.trim(), service: service.trim(), url: endpoint.trim(), consent: true });
      put(added);
      put(await api.signInConnector(added.id, credential));
      setNote({ ok: true, text: tr("connected.added", { name: added.name }) });
      // #222: the dialog's Allow goes away and Connect is disabled on the emptied form: start the next one at its name.
      focusAfter({ testid: "connect-name" });
    } catch (err) {
      // #222: added but not signed in: the new card's sign-in; refused: the name if it is taken, else the emptied credential.
      const taken = err instanceof ApiError && err.code === "name_taken";
      focusAfter(added ? inCard(added.id, "connector-signin-token") : { testid: taken ? "connect-name" : "connect-credential" });
      if (err instanceof SignedOutError) onSignedOut();
      else if (added) setNote({ ok: false, text: tr("connected.signinFailed", { name: added.name }) });
      else setNote({ ok: false, text: err instanceof ApiError && err.code === "name_taken" ? tr("connected.nameTaken") : err instanceof ApiError && err.code === "first_owner_only" ? tr("settings.host.firstOwner") : tryAgainText(err) });
    } finally {
      // The dialog names the agent until it closes, so the form is cleared together with closing it.
      if (added) { setName(""); setService(""); setEndpoint(""); }
      setCredential(""); setBusy(false); setAsking(false);
    }
  }
  return (
    <div className="connected-agents" data-testid="connected-agents-section" ref={root}>
      <p className="sudo-text"><strong>{tr("connected.title")}</strong></p>
      <p className="admin-sub">{tr("connected.sub")}</p>
      {list === null ? <p role="status" data-testid="connector-loading">{tr("common.loading")}</p> : (
        <ul className="connector-list" data-testid="connector-list" aria-label={tr("connected.title")} tabIndex={-1}>
          {/* #276 [automapal-orcie-frontend]: each card is named by its head, so its name, service and state are read together. Its
              buttons name the agent (each still starts with its visible words), as several cards share the same buttons. */}
          {list.map((c, i) => (
            <li key={c.id} className="connector-card" data-testid="connector-card" data-id={c.id} aria-labelledby={`${ids}-card-${i}`}>
              <div className="connector-head" id={`${ids}-card-${i}`}><strong className="connector-name">{c.name}</strong> <span className="admin-sub connector-service">{c.tag.service}</span> <ConnectorStatusChip status={c.tag.status} /></div>
              {c.tag.status === "login expired" ? <>
                <p className="admin-sub connector-hint" data-testid="connector-expired-hint">{tr("connected.expiredHint")}</p>
                {readOnly ? null : <SignInAgain api={api} card={c} onSigned={put} onSignedOut={onSignedOut} focusIn={focusIn(c.id)} describedBy={`${ids}-card-${i}`} />}
              </> : null}
              {readOnly ? null : <CardActions api={api} card={c} onChecked={put} onRemoved={drop} onSignedOut={onSignedOut} describedBy={`${ids}-card-${i}`} />}
            </li>
          ))}
        </ul>
      )}
      {readOnly ? <p className="admin-sub" data-testid="connected-first-owner">{tr("settings.host.firstOwner")}</p> : (
        <form className="connect-form" onSubmit={submit} data-testid="connect-form" autoComplete="off">
          <label className="vault-field">{tr("connected.name")}<input data-testid="connect-name" value={name} onChange={(e) => setName(e.target.value)} maxLength={40} disabled={busy} /></label>
          <label className="vault-field">{tr("connected.service")}<input data-testid="connect-service" value={service} placeholder={tr("connected.service.placeholder")} onChange={(e) => setService(e.target.value)} maxLength={40} disabled={busy} /></label>
          <label className="vault-field">{tr("connected.endpoint")}<input data-testid="connect-endpoint" type="url" value={endpoint} placeholder={tr("connected.endpoint.placeholder")} onChange={(e) => setEndpoint(e.target.value)} disabled={busy} aria-invalid={badUrl} aria-describedby={badUrl ? `${ids}-endpoint` : undefined} /></label>
          {badUrl ? <p className="error" role="alert" id={`${ids}-endpoint`} data-testid="connect-endpoint-error">{tr("connected.endpoint.https")}</p> : null}
          <label className="vault-field">{tr("connected.credential")}<input data-testid="connect-credential" type="password" autoComplete="new-password" value={credential} onChange={(e) => setCredential(e.target.value)} maxLength={4096} disabled={busy} aria-describedby={`${ids}-once`} /></label>
          <p className="admin-sub" id={`${ids}-once`}>{tr("connected.credential.once")}</p>
          <button type="submit" data-testid="connect-submit" disabled={!ready || busy}>{tr("connected.submit")}</button>
        </form>
      )}
      {asking ? <ConnectorConsent agentName={name.trim()} service={service.trim()} where={{ kind: "dm" }} onConfirm={connect} onCancel={() => setAsking(false)} /> : null}
      {note ? <p className={note.ok ? "admin-ok" : "error"} role={note.ok ? "status" : "alert"} data-testid="connect-note">{note.text}</p> : null}
    </div>
  );
}
