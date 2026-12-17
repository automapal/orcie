// X (spec 07.5): add an external agent and show its token once. An external agent is driven by a remote client (for example a
// Claude Code session on another machine) over the separate listener; it is not a hire, has no container and no vault (D43:
// everything it posts is untrusted). The token lives only in this component's state: never in storage, the URL or logs.
import { useEffect, useRef, useState, type FormEvent } from "react";
import { copyText } from "./copyText";
import { ApiError } from "./api";
import { Avatar } from "./Avatar";
import { AGENT_NAME_PATTERN, EXTERNAL_BASE } from "./contract";
import { forbiddenText } from "./notEncrypted";

export interface DenyChoice { readonly id: string; readonly name: string }

/** Text for a refusal, written here; the server's words are never shown. */
export function externalErrorText(e: unknown): string {
  if (e instanceof ApiError) {
    if (e.code === "name_taken") return "An agent with that name already exists.";
    if (e.status === 400) return "Use 1 to 40 letters, digits, spaces, _ or -. Some names, like HR, are reserved.";
    if (e.status === 404) return "That agent was not found. It may have been laid off.";
    if (e.status === 403) return forbiddenText(e);
    if (e.status === 501) return "This server can't add external agents yet.";
  }
  return "Something went wrong. Try again.";
}

const NAME = AGENT_NAME_PATTERN;

/** The token, once, with Copy and how to connect. Closing it forgets the token. */
export function TokenPanel({ name, token, endpoint, onClose }: { name: string; token: string; endpoint: string | null; onClose: () => void }) {
  const [copied, setCopied] = useState<"yes" | "no" | undefined>(undefined);
  const done = useRef<HTMLButtonElement>(null);
  useEffect(() => { done.current?.focus(); }, []);
  async function copy() {
    try { await copyText(token); setCopied("yes"); } catch { setCopied("no"); }
  }
  const base = endpoint ? (endpoint.endsWith(EXTERNAL_BASE) ? endpoint : `${endpoint.replace(/\/$/, "")}${EXTERNAL_BASE}`) : undefined;
  return (
    <div className="modal-backdrop" data-testid="external-token-panel">
      <div className="modal" role="dialog" aria-modal="true" aria-labelledby="ext-token-title">
        <h2 id="ext-token-title">Token for {name}</h2>
        <p className="ext-warn"><b>Copy it now. It won't be shown again.</b> Anyone with it can act as {name} in its rooms. If it leaks, issue a new one from Manage.</p>
        <div className="ext-token-row">
          <code className="ext-token" data-testid="external-token">{token}</code>
          <button type="button" data-testid="external-token-copy" onClick={() => void copy()}>{copied === "yes" ? "Copied" : "Copy"}</button>
        </div>
        {copied === "no" ? <p className="error" role="alert">The browser didn't allow copying. Select the token and copy it by hand.</p> : null}
        {base ? (
          <>
            <p>{isLoopback(base) ? "Where the agent runs" : "On the other machine"}, keep the token in an environment variable and send it as a header, never in the address:</p>
            <pre className="ext-hint" data-testid="external-hint">{`export ORCIE_TOKEN=…   # paste the token\ncurl -H "Authorization: Bearer $ORCIE_TOKEN" ${base}/me`}</pre>
            {isLoopback(base)
              ? <p className="muted" data-testid="external-loopback">Only this computer can connect. To connect from another machine, start Orcie with ORCIE_EXTERNAL_HOST set to this computer's private-network address, for example its Tailscale IP.</p>
              : <p className="muted">The address works on your private network (for example Tailscale), not the open internet.</p>}
          </>
        ) : (
          <p className="muted" data-testid="external-no-listener">The external listener isn't running, so {name} can't connect yet. Check ORCIE_EXTERNAL_HOST and ORCIE_EXTERNAL_PORT, then restart Orcie.</p>
        )}
        <div className="modal-actions">
          <button ref={done} type="button" className="primary" data-testid="external-token-done" onClick={onClose}>I've copied it</button>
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
      <form className="modal" role="dialog" aria-modal="true" aria-labelledby="ext-title" onSubmit={(e) => void submit(e)}>
        <h2 id="ext-title">Add an external agent</h2>
        <p>An agent that runs somewhere else, such as a Claude Code session on another computer, and joins your rooms with a token. It isn't hired through HR: it has no container here, can't use the password vault, and everything it posts is treated as untrusted.</p>
        <label>Name
          <input ref={input} data-testid="external-name" value={name} maxLength={40} onChange={(e) => setName(e.target.value)} autoComplete="off" spellCheck={false} />
        </label>
        {agents.length > 0 ? (
          <fieldset className="ext-deny" data-testid="external-deny">
            <legend>Agents it must never see</legend>
            <p className="muted">Conversations that include these agents are invisible to it.</p>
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
          <button type="button" onClick={onClose} disabled={busy}>Cancel</button>
          <button type="submit" className="primary" data-testid="external-submit" disabled={!ok || busy}>{busy ? "Adding…" : "Add and show token"}</button>
        </div>
      </form>
    </div>
  );
}

/** Manage: edit the agents an external agent can never see. Starts from the stored list; Save sends the whole list. */
export function DenyDialog({ name, agents, load, save, onClose }: {
  name: string; agents: readonly DenyChoice[];
  load: () => Promise<readonly string[]>; save: (ids: readonly string[]) => Promise<readonly string[]>; onClose: () => void;
}) {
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
      <form className="modal" role="dialog" aria-modal="true" aria-labelledby="deny-title" onSubmit={(e) => void submit(e)}>
        <h2 id="deny-title">Agents {name} can't see</h2>
        <p className="muted">Conversations that include these agents are invisible to {name}.</p>
        {deny === undefined && !error ? <p className="muted">Loading…</p> : null}
        {deny !== undefined ? (
          agents.length === 0 ? <p className="muted">There are no other agents yet.</p> : (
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
        {saved ? <p role="status" data-testid="deny-saved">Saved.</p> : null}
        <div className="modal-actions">
          <button type="button" data-testid="deny-close" onClick={onClose} disabled={busy}>Close</button>
          <button type="submit" className="primary" data-testid="deny-save" disabled={deny === undefined || busy}>{busy ? "Saving…" : "Save"}</button>
        </div>
      </form>
    </div>
  );
}

/** True when the listener only listens on this machine (127.x or ::1), so no other machine can reach it. */
export function isLoopback(url: string): boolean {
  try { const h = new URL(url).hostname.replace(/^\[|\]$/g, ""); return /^127\./.test(h) || h === "::1"; } catch { return false; }
}
