// X (spec 07.5): add an external agent and show its token once. An external agent is driven by a remote client (for example a
// Claude Code session on another machine) over the separate listener; it is not a hire, has no container and no vault (D43:
// everything it posts is untrusted). The token lives only in this component's state: never in storage, the URL or logs.
import { useEffect, useRef, useState, type FormEvent } from "react";
import { copyText } from "./copyText";
import { ApiError } from "./api";
import { Avatar } from "./Avatar";
import { AGENT_NAME_PATTERN, EXTERNAL_BASE } from "./contract";
import { forbiddenText } from "./notEncrypted";
import { t, useT } from "./i18n";
import { trapTab, useReturnFocus, type ReturnFocusTo } from "./modalFocus";

export interface DenyChoice { readonly id: string; readonly name: string }

/** Text for a refusal, written here; the server's words are never shown. */
export function externalErrorText(e: unknown): string {
  if (e instanceof ApiError) {
    if (e.code === "name_taken") return t("ext.err.nameTaken");
    if (e.status === 400) return t("ext.err.badName");
    if (e.status === 404) return t("ext.err.notFound");
    if (e.status === 403) return forbiddenText(e);
    if (e.status === 501) return t("ext.err.unsupported");
  }
  return t("ext.err.generic");
}

const NAME = AGENT_NAME_PATTERN;

/** The token, once, with Copy and how to connect. Closing it forgets the token. */
export function TokenPanel({ name, token, endpoint, onClose, returnFocusTo }: { name: string; token: string; endpoint: string | null; onClose: () => void; returnFocusTo?: ReturnFocusTo | undefined }) {
  const tr = useT();
  useReturnFocus({ fallback: () => returnFocusTo?.current });
  const [copied, setCopied] = useState<"yes" | "no" | undefined>(undefined);
  const done = useRef<HTMLButtonElement>(null);
  useEffect(() => { done.current?.focus(); }, []);
  async function copy() {
    try { await copyText(token); setCopied("yes"); } catch { setCopied("no"); }
  }
  const base = endpoint ? (endpoint.endsWith(EXTERNAL_BASE) ? endpoint : `${endpoint.replace(/\/$/, "")}${EXTERNAL_BASE}`) : undefined;
  return (
    <div className="modal-backdrop" data-testid="external-token-panel">
      <div className="modal" role="dialog" aria-modal="true" onKeyDown={trapTab} aria-labelledby="ext-token-title">
        <h2 id="ext-token-title">{tr("ext.token.title", { name })}</h2>
        <p className="ext-warn"><b>{tr("ext.token.copyNow")}</b> {tr("ext.token.warn", { name })}</p>
        <div className="ext-token-row">
          <code className="ext-token" data-testid="external-token">{token}</code>
          <button type="button" data-testid="external-token-copy" onClick={() => void copy()}>{tr(copied === "yes" ? "common.copied" : "common.copy")}</button>
        </div>
        {copied === "no" ? <p className="error" role="alert">{tr("ext.token.copyFailed")}</p> : null}
        {base ? (
          <>
            <p>{tr(isLoopback(base) ? "ext.token.howLocal" : "ext.token.howRemote")}</p>
            <pre className="ext-hint" data-testid="external-hint">{`export ORCIE_TOKEN=…   # paste the token\ncurl -H "Authorization: Bearer $ORCIE_TOKEN" ${base}/me`}</pre>
            {isLoopback(base)
              ? <p className="muted" data-testid="external-loopback">{tr("ext.token.loopback", { env: "ORCIE_EXTERNAL_HOST" })}</p>
              : <p className="muted">{tr("ext.token.private")}</p>}
          </>
        ) : (
          <p className="muted" data-testid="external-no-listener">{tr("ext.token.noListener", { name, host: "ORCIE_EXTERNAL_HOST", port: "ORCIE_EXTERNAL_PORT" })}</p>
        )}
        <div className="modal-actions">
          <button ref={done} type="button" className="primary" data-testid="external-token-done" onClick={onClose}>{tr("ext.token.done")}</button>
        </div>
      </div>
    </div>
  );
}

/** Add an external agent: a name and the agents it must never see; then the token panel. */
export function AddExternalDialog({ agents, onCreate, onClose, onCreated }: {
  agents: readonly DenyChoice[];
  onCreate: (name: string, deny: readonly string[]) => Promise<{ token: string; endpoint: string | null; agentName: string; dmId?: string }>;
  onClose: () => void;
  onCreated?: (dmId: string | undefined) => void;
}) {
  const tr = useT();
  useReturnFocus();
  const [name, setName] = useState("");
  const [deny, setDeny] = useState<ReadonlySet<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);
  const [made, setMade] = useState<{ token: string; endpoint: string | null; agentName: string; dmId?: string } | undefined>(undefined);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => { input.current?.focus(); }, []);
  useEffect(() => {
    if (made) return;
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape" && !busy) onClose(); };
    document.addEventListener("keydown", esc);
    return () => document.removeEventListener("keydown", esc);
  }, [busy, onClose, made]);
  const ok = NAME.test(name) && name.trim() !== "";
  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!ok || busy) return;
    setBusy(true); setError(undefined);
    try { setMade(await onCreate(name.trim(), [...deny])); }
    catch (err) { setError(externalErrorText(err)); }
    finally { setBusy(false); }
  }
  if (made) return <TokenPanel name={made.agentName} token={made.token} endpoint={made.endpoint} onClose={() => { const d = made.dmId; setMade(undefined); onClose(); onCreated?.(d); }} />;
  const toggle = (id: string) => setDeny((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  return (
    <div className="modal-backdrop" data-testid="external-dialog">
      <form className="modal" role="dialog" aria-modal="true" onKeyDown={trapTab} aria-labelledby="ext-title" onSubmit={(e) => void submit(e)}>
        <h2 id="ext-title">{tr("ext.add.title")}</h2>
        <p>{tr("ext.add.lead")}</p>
        <label>{tr("ext.add.name")}
          <input ref={input} data-testid="external-name" value={name} maxLength={40} onChange={(e) => setName(e.target.value)} autoComplete="off" spellCheck={false} />
        </label>
        {agents.length > 0 ? (
          <fieldset className="ext-deny" data-testid="external-deny">
            <legend>{tr("ext.add.deny")}</legend>
            <p className="muted">{tr("ext.add.denyHint")}</p>
            <ul>
              {agents.map((a) => (
                <li key={a.id}>
                  <label className="check">
                    <input type="checkbox" data-testid="external-deny-option" data-id={a.id} checked={deny.has(a.id)} onChange={() => toggle(a.id)} />
                    <Avatar name={a.name} size="sm" /> {a.name}
                  </label>
                </li>
              ))}
            </ul>
          </fieldset>
        ) : null}
        {error ? <p className="error" role="alert" data-testid="external-error">{error}</p> : null}
        <div className="modal-actions">
          <button type="button" onClick={onClose} disabled={busy}>{tr("common.cancel")}</button>
          <button type="submit" className="primary" data-testid="external-submit" disabled={!ok || busy}>{tr(busy ? "ext.add.adding" : "ext.add.submit")}</button>
        </div>
      </form>
    </div>
  );
}

/** Manage: edit the agents an external agent can never see. Starts from the stored list; Save sends the whole list. */
export function DenyDialog({ name, agents, load, save, onClose, returnFocusTo }: {
  name: string; agents: readonly DenyChoice[];
  load: () => Promise<readonly string[]>; save: (ids: readonly string[]) => Promise<readonly string[]>; onClose: () => void;
  /** Put focus here when it closes and the control that opened it is gone (the agent menu's item). */
  returnFocusTo?: ReturnFocusTo | undefined;
}) {
  const tr = useT();
  useReturnFocus({ fallback: () => returnFocusTo?.current });
  const [deny, setDeny] = useState<ReadonlySet<string> | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);
  const [saved, setSaved] = useState(false);
  useEffect(() => {
    let live = true;
    load().then((ids) => { if (live) setDeny(new Set(ids)); }, (e) => { if (live) setError(externalErrorText(e)); });
    return () => { live = false; };
  }, [load]);
  useEffect(() => {
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape" && !busy) onClose(); };
    document.addEventListener("keydown", esc);
    return () => document.removeEventListener("keydown", esc);
  }, [busy, onClose]);
  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!deny || busy) return;
    setBusy(true); setError(undefined); setSaved(false);
    try { setDeny(new Set(await save([...deny]))); setSaved(true); }
    catch (err) { setError(externalErrorText(err)); }
    finally { setBusy(false); }
  }
  const toggle = (id: string) => { setSaved(false); setDeny((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; }); };
  return (
    <div className="modal-backdrop" data-testid="deny-dialog">
      <form className="modal" role="dialog" aria-modal="true" onKeyDown={trapTab} aria-labelledby="deny-title" onSubmit={(e) => void submit(e)}>
        <h2 id="deny-title">{tr("ext.deny.title", { name })}</h2>
        <p className="muted">{tr("ext.deny.hint", { name })}</p>
        {deny === undefined && !error ? <p className="muted">{tr("common.loading")}</p> : null}
        {deny !== undefined ? (
          agents.length === 0 ? <p className="muted">{tr("ext.deny.none")}</p> : (
            <ul className="ext-deny-list">
              {agents.map((a) => (
                <li key={a.id}>
                  <label className="check">
                    <input type="checkbox" data-testid="external-deny-option" data-id={a.id} checked={deny.has(a.id)} onChange={() => toggle(a.id)} />
                    <Avatar name={a.name} size="sm" /> {a.name}
                  </label>
                </li>
              ))}
            </ul>
          )
        ) : null}
        {error ? <p className="error" role="alert" data-testid="deny-error">{error}</p> : null}
        {saved ? <p role="status" data-testid="deny-saved">{tr("ext.deny.saved")}</p> : null}
        <div className="modal-actions">
          <button type="button" data-testid="deny-close" onClick={onClose} disabled={busy}>{tr("ext.deny.close")}</button>
          <button type="submit" className="primary" data-testid="deny-save" disabled={deny === undefined || busy}>{tr(busy ? "ext.deny.saving" : "ext.deny.save")}</button>
        </div>
      </form>
    </div>
  );
}

/** True when the listener only listens on this machine (127.x or ::1), so no other machine can reach it. */
export function isLoopback(url: string): boolean {
  try { const h = new URL(url).hostname.replace(/^\[|\]$/g, ""); return /^127\./.test(h) || h === "::1"; } catch { return false; }
}
