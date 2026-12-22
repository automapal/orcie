// #229 (design doc d229-commercial-agents.md): connected service agents. The owner adds a hosted agent by HTTPS endpoint and a
// credential. The credential is write-only: it lives in this form's state until the submit, is cleared right after, and no view
// ever shows it. The card shows only "connected" or "login expired". The API calls below are stubs until the server contract lands.
import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import { ApiError, SignedOutError, type Api } from "./api";
import { useT } from "./i18n";
import { tryAgainText } from "./notEncrypted";
import { trapTab, useReturnFocus } from "./modalFocus";
import type { AgentView } from "./contract";

export type ConnectorStatus = "connected" | "login_expired";
export interface ConnectorView { readonly id: string; readonly name: string; readonly host: string; readonly status: ConnectorStatus }
/** #229 slice 2 (stub until the server lands): `consent.dm` records that the owner allowed the DM to go to the service. */
export interface ConnectBody { readonly name: string; readonly endpoint: string; readonly credential: string; readonly consent: { readonly dm: true } }
/** On an agent record: a connected agent's neutral service tag and the host its messages go to (stub field `connector`). */
export interface ConnectorTag { readonly service: string; readonly host: string }

/** The service a connected agent sends to, or undefined for any other agent. */
export function connectorOf(a: AgentView | undefined): ConnectorTag | undefined {
  const c = (a as { connector?: unknown } | undefined)?.connector as { service?: unknown; host?: unknown } | undefined;
  if (!c || typeof c !== "object" || typeof c.host !== "string" || !/^[a-z0-9.-]{1,253}$/i.test(c.host)) return undefined;
  return { service: typeof c.service === "string" ? c.service.slice(0, 80) : "", host: c.host.toLowerCase() };
}
export interface ConnectorApi {
  connectors(): Promise<readonly ConnectorView[] | undefined>;
  connectAgent(body: ConnectBody): Promise<ConnectorView>;
}
type ConnectedApi = Pick<Api, never> & ConnectorApi;

/** The owner must see where messages go: https only, a host, no credentials in the URL. */
export function parseEndpoint(raw: string): URL | undefined {
  try { const u = new URL(raw.trim()); return u.protocol === "https:" && u.hostname !== "" && u.username === "" && u.password === "" ? u : undefined; }
  catch { return undefined; }
}

export function ConnectorStatusChip({ status }: { status: ConnectorStatus }) {
  const tr = useT();
  return <span className={status === "connected" ? "provider-state ok" : "provider-state warn"} data-testid="connector-status">{tr(status === "connected" ? "connected.status.ok" : "connected.status.expired")}</span>;
}

/** Marks a reply from a connected agent: the service's text is never trusted. */
export function UntrustedReplyMark() {
  const tr = useT();
  return <span className="post-tainted" data-testid="connected-untrusted" title={tr("connected.untrusted.title")}>{tr("connected.untrusted")}</span>;
}

/**
 * #229 slice 2 [automapal-orcie-fe-3]: asked before a connected agent's DM, and before each room, sends messages to the service.
 * A modal: focus starts on Cancel (nothing is sent unless the owner picks Allow), Tab stays inside, and Escape or Cancel close
 * it with nothing changed and put focus back where it was. Allow waits for the server; a failure shows here and keeps it open.
 */
export function ConnectorConsent({ agentName, host, where, onConfirm, onCancel }: { agentName: string; host: string; where: { kind: "dm" } | { kind: "room"; name: string }; onConfirm: () => void | Promise<void>; onCancel: () => void }) {
  const tr = useT();
  useReturnFocus();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);
  const cancel = useRef<HTMLButtonElement>(null);
  useEffect(() => { cancel.current?.focus(); }, []);
  async function allow() {
    setBusy(true); setError(undefined);
    try { await onConfirm(); } catch (e) { setError(tryAgainText(e)); setBusy(false); }
  }
  // Escape is handled here, and stopped, so a popover behind the dialog (the room's Agents list) stays open.
  const escape = (e: KeyboardEvent<HTMLDivElement>): boolean => {
    if (e.key !== "Escape") return false;
    e.preventDefault(); e.stopPropagation(); if (!busy) onCancel();
    return true;
  };
  return (
    <div className="modal-backdrop" data-testid="connector-consent-backdrop">
      <div className="modal" role="alertdialog" aria-modal="true" onKeyDown={(e) => { if (!escape(e)) trapTab(e); }}
        aria-labelledby="connector-consent-title" aria-describedby="connector-consent-text" data-testid="connector-consent" data-where={where.kind}>
        <h2 id="connector-consent-title">{tr("connected.consent.title")}</h2>
        <p id="connector-consent-text">{where.kind === "dm" ? tr("connected.consent.dm", { agent: agentName, host }) : tr("connected.consent.room", { agent: agentName, host, room: where.name })}</p>
        <p>{tr("connected.consent.hint")}</p>
        {error ? <p className="error" role="alert" data-testid="connector-consent-error">{error}</p> : null}
        <div className="modal-actions">
          <button type="button" ref={cancel} data-testid="connector-consent-no" onClick={onCancel} disabled={busy}>{tr("common.cancel")}</button>
          <button type="button" className="primary" data-testid="connector-consent-yes" onClick={() => void allow()} disabled={busy}>{tr("connected.consent.yes")}</button>
        </div>
      </div>
    </div>
  );
}

export function ConnectedAgentsSection({ api, onSignedOut, readOnly = false }: { api: ConnectedApi; onSignedOut: () => void; readOnly?: boolean }) {
  const tr = useT();
  const [list, setList] = useState<readonly ConnectorView[] | undefined | null>(null); // null: loading; undefined: not served
  const [name, setName] = useState("");
  const [endpoint, setEndpoint] = useState("");
  const [credential, setCredential] = useState("");
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ ok: boolean; text: string } | undefined>(undefined);
  const [asking, setAsking] = useState(false);
  useEffect(() => {
    let live = true;
    Promise.resolve().then(() => api.connectors()).then((v) => { if (live) setList(v); },
      (e) => { if (!live) return; if (e instanceof SignedOutError) onSignedOut(); else setList(undefined); });
    return () => { live = false; };
  }, [api, onSignedOut]);
  if (list === undefined) return null;
  const url = parseEndpoint(endpoint);
  const badUrl = endpoint.trim() !== "" && url === undefined;
  const ready = name.trim() !== "" && url !== undefined && credential !== "";
  // Connect asks first (the DM goes to the service); Cancel there leaves the form as it was, credential included.
  function submit(e: FormEvent) {
    e.preventDefault();
    if (!ready || busy) return;
    setNote(undefined); setAsking(true);
  }
  async function connect() {
    setBusy(true);
    try {
      const v = await api.connectAgent({ name: name.trim(), endpoint: endpoint.trim(), credential, consent: { dm: true } });
      setList((l) => [...(l ?? []), v]); setName(""); setEndpoint("");
      setNote({ ok: true, text: tr("connected.added", { name: v.name }) });
    } catch (err) {
      if (err instanceof SignedOutError) onSignedOut();
      else setNote({ ok: false, text: err instanceof ApiError && err.code === "first_owner_only" ? tr("settings.host.firstOwner") : tryAgainText(err) });
    } finally { setCredential(""); setBusy(false); setAsking(false); }
  }
  return (
    <div data-testid="connected-agents-section">
      <p className="sudo-text"><strong>{tr("connected.title")}</strong></p>
      <p className="admin-sub">{tr("connected.sub")}</p>
      {list === null ? <p>{tr("common.loading")}</p> : (
        <ul className="plain-list" data-testid="connector-list">
          {list.map((c) => (
            <li key={c.id} data-testid="connector-card"><strong>{c.name}</strong> <span className="admin-sub">{c.host}</span> <ConnectorStatusChip status={c.status} />
              {c.status === "login_expired" ? <p className="admin-sub" data-testid="connector-expired-hint">{tr("connected.expiredHint")}</p> : null}
            </li>
          ))}
        </ul>
      )}
      {readOnly ? <p className="admin-sub" data-testid="connected-first-owner">{tr("settings.host.firstOwner")}</p> : (
        <form onSubmit={submit} data-testid="connect-form" autoComplete="off">
          <label>{tr("connected.name")}<input data-testid="connect-name" value={name} onChange={(e) => setName(e.target.value)} maxLength={60} disabled={busy} /></label>
          <label>{tr("connected.endpoint")}<input data-testid="connect-endpoint" type="url" value={endpoint} placeholder={tr("connected.endpoint.placeholder")} onChange={(e) => setEndpoint(e.target.value)} disabled={busy} aria-invalid={badUrl} /></label>
          {badUrl ? <p className="error" role="alert" data-testid="connect-endpoint-error">{tr("connected.endpoint.https")}</p> : null}
          <label>{tr("connected.credential")}<input data-testid="connect-credential" type="password" autoComplete="new-password" value={credential} onChange={(e) => setCredential(e.target.value)} disabled={busy} /></label>
          <p className="admin-sub">{tr("connected.credential.once")}</p>
          <button type="submit" data-testid="connect-submit" disabled={!ready || busy}>{tr("connected.submit")}</button>
        </form>
      )}
      {asking && url ? <ConnectorConsent agentName={name.trim()} host={url.hostname} where={{ kind: "dm" }} onConfirm={connect} onCancel={() => setAsking(false)} /> : null}
      {note ? <p className={note.ok ? "admin-ok" : "error"} role={note.ok ? "status" : "alert"} data-testid="connect-note">{note.text}</p> : null}
    </div>
  );
}
