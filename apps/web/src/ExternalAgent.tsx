// X (spec 07.5): add an external agent and show its token once. An external agent is driven by a remote client (for example a
// Claude Code session on another machine) over the separate listener; it is not a hire, has no container and no vault (D43:
// everything it posts is untrusted). The token lives only in this component's state: never in storage, the URL or logs.
import { useEffect, useRef, useState, type FormEvent } from "react";
import { copyText } from "./copyText";
import { ApiError } from "./api";
import { Avatar } from "./Avatar";
import { AGENT_NAME_PATTERN, EXTERNAL_BASE, EXTERNAL_LIMITS } from "./contract";
import { forbiddenText } from "./notEncrypted";
import { t, useT } from "./i18n";
import { FULL, formatDate } from "./i18n/dates";
import { trapTab, useReturnFocus, type ReturnFocusTo } from "./modalFocus";
import { focusedTestid, useFocusAfter } from "./focusAfter";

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
          {/* #450 [automapal-orcie-fe-4]: Copy says whose token it copies, and a failed copy is its description. */}
          <button type="button" data-testid="external-token-copy" aria-label={copied === "yes" ? undefined : tr("ext.token.copyFor", { name })} aria-describedby={copied === "no" ? "ext-token-copy-failed" : undefined} onClick={() => void copy()}>{tr(copied === "yes" ? "common.copied" : "common.copy")}</button>
        </div>
        {copied === "no" ? <p className="error" role="alert" id="ext-token-copy-failed" data-testid="external-token-copy-error">{tr("ext.token.copyFailed")}</p> : null}
        {/* #222 [automapal-orcie-frontend]: the button's new label alone is not announced. On purpose there is no Escape here: the token shows once. */}
        <p className="sr-only" role="status" data-testid="external-token-copy-status">{copied === "yes" ? tr("common.copied") : ""}</p>
        {base ? (
          <>
            <p>{tr(isLoopback(base) ? "ext.token.howLocal" : "ext.token.howRemote")}</p>
            <pre className="ext-hint" data-testid="external-hint">{`export ORCIE_TOKEN=…   # ${tr("ext.token.pasteHere")}\ncurl -H "Authorization: Bearer $ORCIE_TOKEN" ${base}/me`}</pre>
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
  // #450 [automapal-orcie-fe-4]: a second Add (or Enter) before the first is back sends nothing, even before the re-render.
  const busyRef = useRef(false);
  const [error, setError] = useState<string | undefined>(undefined);
  const [made, setMade] = useState<{ token: string; endpoint: string | null; agentName: string; dmId?: string } | undefined>(undefined);
  // #295 [automapal-orcie-fe-3]: Add is disabled while it runs, so after a refusal focus goes back to it.
  const focusAfter = useFocusAfter();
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
    if (!ok || busyRef.current) return;
    busyRef.current = true;
    const from = focusedTestid() ?? "external-submit";
    setBusy(true); setError(undefined);
    try { setMade(await onCreate(name.trim(), [...deny])); }
    catch (err) { setError(externalErrorText(err)); focusAfter({ testid: from }); }
    finally { busyRef.current = false; setBusy(false); }
  }
  if (made) return <TokenPanel name={made.agentName} token={made.token} endpoint={made.endpoint} onClose={() => { const d = made.dmId; setMade(undefined); onClose(); onCreated?.(d); }} />;
  const toggle = (id: string) => setDeny((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  return (
    <div className="modal-backdrop" data-testid="external-dialog">
      {/* A form may not take role="dialog": the dialog is the box, and the form inside it lays out as if it weren't there. */}
      <div className="modal" role="dialog" aria-modal="true" onKeyDown={trapTab} aria-labelledby="ext-title">
      <form className="modal-form" onSubmit={(e) => void submit(e)}>
        <h2 id="ext-title">{tr("ext.add.title")}</h2>
        <p>{tr("ext.add.lead")}</p>
        <label>{tr("ext.add.name")}
          <input ref={input} data-testid="external-name" aria-describedby={error ? "ext-add-error" : undefined} value={name} maxLength={40} onChange={(e) => setName(e.target.value)} autoComplete="off" spellCheck={false} />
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
        {error ? <p className="error" role="alert" id="ext-add-error" data-testid="external-error">{error}</p> : null}
        {/* #450 [automapal-orcie-fe-4]: while it runs, Add and Cancel stay focusable (aria-disabled) and a status line says so. */}
        <p className="sr-only" role="status" data-testid="external-add-status">{busy ? tr("ext.add.addingName", { name: name.trim() }) : ""}</p>
        <div className="modal-actions">
          <button type="button" data-testid="external-cancel" onClick={() => { if (!busyRef.current) onClose(); }} aria-disabled={busy || undefined}>{tr("common.cancel")}</button>
          <button type="submit" className="primary" data-testid="external-submit" disabled={!ok} aria-disabled={busy || undefined} aria-describedby={error ? "ext-add-error" : undefined}>{tr(busy ? "ext.add.adding" : "ext.add.submit")}</button>
        </div>
      </form>
      </div>
    </div>
  );
}

/** BYO slice 3: the command an interactive session runs to read Orcie when it chooses (nothing is pushed to it). */
export const MCP_COMMAND = "orcie-external mcp";

export interface LinkStatus { readonly pending: boolean; readonly expiresAt?: string; readonly linked: boolean; readonly linkedAt?: string; readonly lastSeenAt?: string }

/** BYO: the pairing code for an existing agent. One command to run where the agent lives; the code is single use and ends in 10 minutes. */
export function LinkPanel({ name, endpoint, issue, status, onClose, returnFocusTo }: {
  name: string; endpoint: string | null;
  issue: () => Promise<{ code: string; expiresAt: string }>; status: () => Promise<LinkStatus>;
  onClose: () => void; returnFocusTo?: ReturnFocusTo | undefined;
}) {
  const tr = useT();
  useReturnFocus({ fallback: () => returnFocusTo?.current });
  const [cli, setCli] = useState<"claude" | "codex">("claude");
  const [made, setMade] = useState<{ code: string; expiresAt: number } | undefined>(undefined);
  const [now, setNow] = useState(() => Date.now());
  const [st, setSt] = useState<LinkStatus | undefined>(undefined);
  const [error, setError] = useState<string | undefined>(undefined);
  const [copied, setCopied] = useState<"yes" | "no" | undefined>(undefined);
  const done = useRef<HTMLButtonElement>(null);
  const base = endpoint ? (endpoint.endsWith(EXTERNAL_BASE) ? endpoint : `${endpoint.replace(/\/$/, "")}${EXTERNAL_BASE}`) : undefined;
  // #222 [automapal-orcie-frontend]: New code hides itself, so focus goes to the new command's Copy (or to Done if it failed).
  const focusAfter = useFocusAfter();
  const make = async (again = false) => {
    setError(undefined); setCopied(undefined); setSt(undefined);
    try { const r = await issue(); setMade({ code: r.code, expiresAt: Date.parse(r.expiresAt) }); setNow(Date.now()); if (again) focusAfter({ testid: base ? "link-copy" : "link-done" }); }
    catch (e) { setMade(undefined); setError(externalErrorText(e)); if (again) focusAfter({ testid: "link-done" }); }
  };
  useEffect(() => { void make(); /* once, when the panel opens */ // eslint-disable-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => { done.current?.focus(); }, []);
  useEffect(() => { const i = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(i); }, []);
  // Only a link made with THIS code counts: an older token's last-seen time must not show "linked".
  const linked = st?.linked === true && st.pending !== true && made !== undefined && st.linkedAt !== undefined && Date.parse(st.linkedAt) >= made.expiresAt - EXTERNAL_LIMITS.linkCodeTtlMs - 1000;
  useEffect(() => {
    if (!made) return;
    let live = true;
    const poll = () => { status().then((s) => { if (live) setSt(s); }, () => undefined); };
    const i = setInterval(poll, 3000);
    return () => { live = false; clearInterval(i); };
  }, [made, status]);
  const left = made ? Math.max(0, Math.ceil((made.expiresAt - now) / 1000)) : 0;
  const expired = made !== undefined && left === 0 && !linked;
  const clock = `${Math.floor(left / 60)}:${String(left % 60).padStart(2, "0")}`;
  const command = made && base ? `orcie-external link --cli ${cli} --code ${made.code} --url ${base}` : undefined;
  async function copy() {
    if (!command) return;
    try { await copyText(command); setCopied("yes"); } catch { setCopied("no"); }
  }
  const [mcpCopied, setMcpCopied] = useState<"yes" | "no" | undefined>(undefined);
  async function copyMcp() {
    try { await copyText(MCP_COMMAND); setMcpCopied("yes"); } catch { setMcpCopied("no"); }
  }
  // #222: Escape closes it like Done (the code stays valid until it ends; nothing shown here is lost). One quiet live line says
  // waiting, linked or expired; the ticking clock is outside it, or it would be read out every second.
  const said = linked ? tr("ext.link.linked", { name }) : expired ? tr("ext.link.expired") : made && command ? tr("ext.link.waitingSr") : "";
  const copiedSaid = copied === "yes" || mcpCopied === "yes" ? tr("common.copied") : "";
  return (
    <div className="modal-backdrop" data-testid="external-link-panel">
      <div className="modal" role="dialog" aria-modal="true" aria-labelledby="ext-link-title" onKeyDown={(e) => { if (e.key === "Escape" && !e.defaultPrevented) { e.preventDefault(); e.stopPropagation(); onClose(); return; } trapTab(e); }}>
        <h2 id="ext-link-title">{tr("ext.link.title", { name })}</h2>
        {error ? <p className="error" role="alert" data-testid="link-error">{error}</p> : null}
        {!base && !error ? <p className="muted" data-testid="external-no-listener">{tr("ext.token.noListener", { name, host: "ORCIE_EXTERNAL_HOST", port: "ORCIE_EXTERNAL_PORT" })}</p> : null}
        {linked ? (
          <p data-testid="link-status">{tr("ext.link.linked", { name })} <span data-testid="link-last-seen">{tr("ext.link.lastSeen", { when: formatDate(st!.lastSeenAt ?? st!.linkedAt!, FULL) })}</span></p>
        ) : made && !expired && command ? (
          <>
            <p>{tr("ext.link.how")}</p>
            <label>{tr("ext.link.cli")}
              <select data-testid="link-cli" value={cli} onChange={(e) => setCli(e.target.value === "codex" ? "codex" : "claude")}>
                <option value="claude">{tr("ext.link.cliClaude")}</option>
                <option value="codex">{tr("ext.link.cliCodex")}</option>
              </select>
            </label>
            <div className="ext-token-row">
              <code className="ext-token" data-testid="link-command">{command}</code>
              {/* #450 [automapal-orcie-fe-4]: the two Copy buttons say which command they copy; a failed copy is its description. */}
              <button type="button" data-testid="link-copy" aria-label={copied === "yes" ? undefined : tr("ext.link.copyCommand", { name })} aria-describedby={copied === "no" ? "ext-link-copy-failed" : undefined} onClick={() => void copy()}>{tr(copied === "yes" ? "common.copied" : "common.copy")}</button>
            </div>
            {copied === "no" ? <p className="error" role="alert" id="ext-link-copy-failed" data-testid="link-copy-error">{tr("ext.token.copyFailed")}</p> : null}
            <p className="muted">{tr("ext.link.once")}</p>
            <p data-testid="link-status">{tr("ext.link.waiting")} <span data-testid="link-countdown">{clock}</span></p>
          </>
        ) : expired ? (
          <p data-testid="link-status">{tr("ext.link.expired")}</p>
        ) : null}
        {base && !error ? (
          <section className="ext-mcp" data-testid="link-mcp" aria-labelledby="ext-mcp-title">
            <h3 id="ext-mcp-title">{tr("ext.link.mcpTitle")}</h3>
            <p className="muted">{tr("ext.link.mcpHow", { name })}</p>
            <div className="ext-token-row">
              <code className="ext-token" data-testid="link-mcp-command">{MCP_COMMAND}</code>
              <button type="button" data-testid="link-mcp-copy" aria-label={mcpCopied === "yes" ? undefined : tr("ext.link.copyMcp")} aria-describedby={mcpCopied === "no" ? "ext-mcp-copy-failed" : undefined} onClick={() => void copyMcp()}>{tr(mcpCopied === "yes" ? "common.copied" : "common.copy")}</button>
            </div>
            {mcpCopied === "no" ? <p className="error" role="alert" id="ext-mcp-copy-failed" data-testid="link-mcp-copy-error">{tr("ext.token.copyFailed")}</p> : null}
          </section>
        ) : null}
        <p className="sr-only" role="status" data-testid="link-announce">{said}</p>
        <p className="sr-only" role="status" data-testid="link-copy-status">{copiedSaid}</p>
        <div className="modal-actions">
          {expired || linked ? <button type="button" data-testid="link-new" onClick={() => void make(true)}>{tr("ext.link.new")}</button> : null}
          <button ref={done} type="button" className="primary" data-testid="link-done" onClick={onClose}>{tr("ext.link.done")}</button>
        </div>
      </div>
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
  // #450 [automapal-orcie-fe-4]: a second Save before the first is back sends nothing.
  const busyRef = useRef(false);
  const [error, setError] = useState<string | undefined>(undefined);
  const [saved, setSaved] = useState(false);
  // #295 [automapal-orcie-fe-3]: Save is disabled while it runs, so focus goes back to it after.
  const focusAfter = useFocusAfter();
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
    if (!deny || busyRef.current) return;
    busyRef.current = true;
    const from = focusedTestid() ?? "deny-save";
    setBusy(true); setError(undefined); setSaved(false);
    try { setDeny(new Set(await save([...deny]))); setSaved(true); }
    catch (err) { setError(externalErrorText(err)); }
    finally { busyRef.current = false; setBusy(false); focusAfter({ testid: from }); }
  }
  const toggle = (id: string) => { setSaved(false); setDeny((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; }); };
  return (
    <div className="modal-backdrop" data-testid="deny-dialog">
      {/* A form may not take role="dialog": the dialog is the box, and the form inside it lays out as if it weren't there. */}
      <div className="modal" role="dialog" aria-modal="true" onKeyDown={trapTab} aria-labelledby="deny-title">
      <form className="modal-form" onSubmit={(e) => void submit(e)}>
        <h2 id="deny-title">{tr("ext.deny.title", { name })}</h2>
        <p className="muted">{tr("ext.deny.hint", { name })}</p>
        {deny === undefined && !error ? <p className="muted" role="status" data-testid="deny-loading">{tr("common.loading")}</p> : null}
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
        {error ? <p className="error" role="alert" id="deny-error" data-testid="deny-error">{error}</p> : null}
        {saved ? <p role="status" data-testid="deny-saved">{tr("ext.deny.saved")}</p> : null}
        {/* #450 [automapal-orcie-fe-4]: while it saves, Save and Close stay focusable (aria-disabled) and a status line says so. */}
        <p className="sr-only" role="status" data-testid="deny-status">{busy ? tr("ext.deny.savingFor", { name }) : ""}</p>
        <div className="modal-actions">
          <button type="button" data-testid="deny-close" onClick={() => { if (!busyRef.current) onClose(); }} aria-disabled={busy || undefined}>{tr("ext.deny.close")}</button>
          <button type="submit" className="primary" data-testid="deny-save" disabled={deny === undefined} aria-disabled={busy || undefined} aria-describedby={error ? "deny-error" : undefined}>{tr(busy ? "ext.deny.saving" : "ext.deny.save")}</button>
        </div>
      </form>
      </div>
    </div>
  );
}

/** True when the listener only listens on this machine (127.x or ::1), so no other machine can reach it. */
export function isLoopback(url: string): boolean {
  try { const h = new URL(url).hostname.replace(/^\[|\]$/g, ""); return /^127\./.test(h) || h === "::1"; } catch { return false; }
}
