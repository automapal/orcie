// #229 (design doc d229-commercial-agents.md): connected service agents. The owner adds a hosted agent by HTTPS endpoint and a
// credential. The credential is write-only: it lives in this form's state until the submit, is cleared right after, and no view
// ever shows it. The card shows only "connected" or "login expired". The API calls below are stubs until the server contract lands.
import { useEffect, useState, type FormEvent } from "react";
import { ApiError, SignedOutError, type Api } from "./api";
import { useT } from "./i18n";
import { tryAgainText } from "./notEncrypted";

export type ConnectorStatus = "connected" | "login_expired";
export interface ConnectorView { readonly id: string; readonly name: string; readonly host: string; readonly status: ConnectorStatus }
export interface ConnectBody { readonly name: string; readonly endpoint: string; readonly credential: string }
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

/** Asked before each DM, and before each room, that sends messages to the service. */
export function ConnectorConsent({ agentName, host, where, onConfirm, onCancel }: { agentName: string; host: string; where: { kind: "dm" } | { kind: "room"; name: string }; onConfirm: () => void; onCancel: () => void }) {
  const tr = useT();
  return (
    <div className="confirm-card" role="alertdialog" aria-label={tr("connected.consent.title")} data-testid="connector-consent">
      <p>{where.kind === "dm" ? tr("connected.consent.dm", { agent: agentName, host }) : tr("connected.consent.room", { agent: agentName, host, room: where.name })}</p>
      <div className="row">
        <button type="button" data-testid="connector-consent-yes" onClick={onConfirm}>{tr("connected.consent.yes")}</button>
        <button type="button" data-testid="connector-consent-no" onClick={onCancel}>{tr("common.cancel")}</button>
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
  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!ready || busy) return;
    setBusy(true); setNote(undefined);
    try {
      const v = await api.connectAgent({ name: name.trim(), endpoint: endpoint.trim(), credential });
      setList((l) => [...(l ?? []), v]); setName(""); setEndpoint("");
      setNote({ ok: true, text: tr("connected.added", { name: v.name }) });
    } catch (err) {
      if (err instanceof SignedOutError) onSignedOut();
      else setNote({ ok: false, text: err instanceof ApiError && err.code === "first_owner_only" ? tr("settings.host.firstOwner") : tryAgainText(err) });
    } finally { setCredential(""); setBusy(false); }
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
        <form onSubmit={(e) => void submit(e)} data-testid="connect-form" autoComplete="off">
          <label>{tr("connected.name")}<input data-testid="connect-name" value={name} onChange={(e) => setName(e.target.value)} maxLength={60} disabled={busy} /></label>
          <label>{tr("connected.endpoint")}<input data-testid="connect-endpoint" type="url" value={endpoint} placeholder={tr("connected.endpoint.placeholder")} onChange={(e) => setEndpoint(e.target.value)} disabled={busy} aria-invalid={badUrl} /></label>
          {badUrl ? <p className="error" role="alert" data-testid="connect-endpoint-error">{tr("connected.endpoint.https")}</p> : null}
          <label>{tr("connected.credential")}<input data-testid="connect-credential" type="password" autoComplete="new-password" value={credential} onChange={(e) => setCredential(e.target.value)} disabled={busy} /></label>
          <p className="admin-sub">{tr("connected.credential.once")}</p>
          <button type="submit" data-testid="connect-submit" disabled={!ready || busy}>{tr("connected.submit")}</button>
        </form>
      )}
      {note ? <p className={note.ok ? "admin-ok" : "error"} role={note.ok ? "status" : "alert"} data-testid="connect-note">{note.text}</p> : null}
    </div>
  );
}
