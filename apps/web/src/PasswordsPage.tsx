// The owner's passwords (spec 07.2, D37, contract vault.ts): the vault, and which agents may use each entry.
// QA's rules for secrets (D59) hold here as on the Claude card: the secret is typed into a SecretInput only, read from the
// field when sending and cleared at once (on save, Cancel and leaving the page), never kept in React state, storage, the
// address or the page's text. No route ever sends a secret back, so the page can't show one.
import { OrgTreeList, withPeople } from "./OrgTreeList";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { ApiError, SignedOutError, isVaultService, isVaultUrl, originOf, type Api } from "./api";
import { codeHostSecretOk, CODE_HOST_DEFAULT_ACCOUNT, VAULT_MIN_GRANTABLE, VAULT_SECRET_MAX, isAgentPrefix, isCodeHost, type CodeHostAccess, type VaultEntryView } from "./contract";
import { Icon } from "./Icons";
import { ago } from "./relativeTime";
import { SecretInput, clearSecret } from "./SecretInput";
import { forbiddenText } from "./notEncrypted";

/** `hr`: the HR agent, never given a code-host token (D66). `sudo` (D71): the agent has sudo in its container, so it can't be given a password; it can be given a code-host token (owner, #59), with a warning. */
export interface VaultAgent { readonly id: string; readonly name: string; readonly external: boolean; readonly hr?: boolean; readonly sudo?: boolean; readonly org?: { readonly manager?: unknown } | undefined }

const ACCOUNT_MAX = 512;

export function vaultErrorText(e: unknown, service?: string): string {
  if (e instanceof ApiError) {
    if (e.code === "duplicate_service") return `You already keep a password called “${service ?? "that"}”. Change that one instead, or pick another name.`;
    if (e.code === "secret_too_short") return `Agents can only be given passwords of ${VAULT_MIN_GRANTABLE} characters or more. Use a longer one, or stop sharing this one first.`;
    if (e.code === "not_found") return "That password isn't there any more. It may have been removed in another tab.";
    if (e.code === "vault_unavailable") return "The password vault can't be opened right now. The Orcie log on the computer running Orcie says why.";
    if (e.code === "grant_not_container") return "Agents that run on other computers can't be given passwords.";
    if (e.code === "not_a_token") return GITHUB_NEEDS_TOKEN;
    if (e.code === "token_scope") return "An agent with sudo can only be given a GitHub fine-grained token (it starts with github_pat_), limited to one repository. As root it could read the token, and a classic token reaches every repository of the account. When you create it on GitHub, under Repository access choose \u201cOnly select repositories\u201d and pick just the one it needs: a github_pat_ token can still be set to all repositories.";
    if (e.code === "grant_not_eligible") return "The HR agent and agents that run on other computers can't be given a code-host token.";
    if (e.code === "site_required") return "Enter the sign-in site: the page where you type this password, starting with https://. A saved site can be changed but not removed.";
    if (e.code === "grant_sudo") return "Not available to agents with sudo: an agent with sudo can run anything as root in its container, so it could read the password. Turn its sudo off in Settings → Agents first.";
    if (e.code === "bad_request") return "Orcie didn't accept that. Check the name, the account and the site (it must start with https://), then try again.";
    if (e.status === 403) return forbiddenText(e);
  }
  return "That didn't work. Try again.";
}

/** D66: GitHub refuses the account password for git over https. */
export const GITHUB_NEEDS_TOKEN = "GitHub needs a fine-grained personal access token here (it starts with github_pat_), not the account password. Git can't sign in with a password.";

/** Google accounts sign in at accounts.google.com (not mail.google.com): suggest it for a Gmail account or a Google-named entry. */
export const GOOGLE_SIGNIN = "https://accounts.google.com";
export function suggestedSite(service: string, account: string): string | undefined {
  const a = account.trim().toLowerCase(), n = service.trim().toLowerCase();
  return /@(gmail|googlemail)\.com$/.test(a) || /\b(gmail|google)\b/.test(n.replace(/[._@+-]/g, " ")) ? GOOGLE_SIGNIN : undefined;
}

function hostOf(url: string): string {
  try { return new URL(url).host; } catch { return url; }
}

/** D122: the entry open in the panel, and what the panel shows: its details, the edit form, the code-host grants, or the delete step. */
type Mode = { kind: "list" } | { kind: "add" } | { kind: "addCode" } | { kind: "open"; id: string; view: "details" | "edit" | "share" | "remove"; site?: boolean };

/** D122: last use, when the server sends it (`lastUsedAt` ISO time, `lastUsedBy` agent id); older servers send neither. */
export interface VaultRow extends VaultEntryView { readonly lastUsedAt?: string; readonly lastUsedBy?: string }

/** The row's title: the sign-in site's host (what the owner recognises), else the entry's name. */
export const rowTitle = (e: VaultEntryView): string => (e.kind === "code_host" ? e.host ?? e.service : e.url ? hostOf(e.url) : e.service);

/**
 * Owner request: an agent's name in a grant list stays on one line. When it truly doesn't fit, it ends in an ellipsis and the
 * full name is its title (set only then, measured when the pointer or focus reaches it). Plain text only.
 */
function FitName({ name }: { name: string }) {
  const check = (el: HTMLElement) => { if (el.scrollWidth > el.clientWidth + 1) el.title = name; else el.removeAttribute("title"); };
  return <span className="vault-agent-name" data-testid="vault-agent-name" onMouseEnter={(e) => check(e.currentTarget)}
    ref={(el) => { if (el) check(el); }}>{name}</span>;
}

/** D122 search: name, site, account and the names of the agents that can use it; case doesn't matter. */
export function matchesSearch(e: VaultEntryView, q: string, names: readonly string[]): boolean {
  const t = q.trim().toLowerCase();
  if (t === "") return true;
  return [e.service, e.account, e.url ?? "", e.host ?? "", ...names].some((v) => v.toLowerCase().includes(t));
}

export function lastUsedText(e: VaultRow, nameOf: (id: string) => string | undefined, now = Date.now()): string | undefined {
  if (e.lastUsedAt === undefined) return undefined;
  const when = ago(e.lastUsedAt, now);
  if (when === "") return undefined;
  const by = e.lastUsedBy ? nameOf(e.lastUsedBy) : undefined;
  return `Last used ${when}${by ? ` by ${by}` : ""}`;
}

/** D122 vault_request: what a Needs-you card hands to this page. The site is a bare https origin the agent asked for. */
export interface PasswordAsk { readonly requestId: number; readonly site: string; readonly agentId: string }

/** Whether this agent may be given a password at all (D37: not on another computer; D71: not with sudo). */
const grantable = (a: VaultAgent | undefined) => a !== undefined && !a.external && a.sudo !== true;

export function PasswordsPage({ api, agents, agentsUse, onSignedOut, onBack, ask, onAskDone }: {
  api: Api; agents: readonly VaultAgent[]; agentsUse: boolean; onSignedOut: () => void; onBack?: (() => void) | undefined;
  /** D122: opened from an agent's password request: the login for exactly that site opens, or Add opens prefilled with it. */
  ask?: PasswordAsk | undefined; onAskDone?: (() => void) | undefined;
}) {
  const [entries, setEntries] = useState<readonly VaultRow[] | undefined>(undefined);
  const [loadError, setLoadError] = useState<string | undefined>(undefined);
  const [mode, setMode] = useState<Mode>({ kind: "list" });
  const [note, setNote] = useState<{ ok: boolean; text: string } | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [query, setQuery] = useState("");

  const load = useCallback(async () => {
    try { setEntries(await api.vaultList()); setLoadError(undefined); }
    catch (e) { if (e instanceof SignedOutError) onSignedOut(); else setLoadError(vaultErrorText(e)); }
  }, [api, onSignedOut]);
  useEffect(() => { void load(); }, [load]);
  // D122: an agent's request, applied once the list is in. Only a login whose site has exactly the asked origin matches; a
  // lookalike never does. Nothing is granted here: the owner confirms on the panel or in the Add form.
  const asked = useRef<number | undefined>(undefined);
  const askAgent = ask ? agents.find((a) => a.id === ask.agentId) : undefined;
  const askMatch = ask && entries ? entries.find((e) => e.kind === "login" && originOf(e.url) === ask.site) : undefined;
  useEffect(() => {
    if (!ask || entries === undefined || asked.current === ask.requestId) return;
    asked.current = ask.requestId;
    setNote(undefined);
    setMode(askMatch ? { kind: "open", id: askMatch.id, view: "details" } : { kind: "add" });
  }, [ask, entries, askMatch]);
  const askName = askAgent?.name ?? "an agent";
  const askLine = ask ? (
    <div className="admin-note vault-ask" role="status" data-testid="vault-ask">
      <p><b>{askName}</b> asked for a login on this site (request #{ask.requestId}):</p>
      <code className="vault-ask-site" data-testid="vault-ask-site">{ask.site}</code>
      <p className="admin-sub">The agent chose this address. Check it is the real sign-in site before you type a password.{askAgent && !grantable(askAgent) ? ` ${askName} can't be given passwords${askAgent.sudo ? " while it has sudo" : ""}.` : ""}</p>
    </div>
  ) : null;

  const replace = (e: VaultRow) => setEntries((list) => {
    const old = (list ?? []).find((x) => x.id === e.id);
    // A write answers with the entry but not its last use: keep the one the list had.
    const kept: VaultRow = old && e.lastUsedAt === undefined && old.lastUsedAt !== undefined ? { ...e, lastUsedAt: old.lastUsedAt, ...(old.lastUsedBy ? { lastUsedBy: old.lastUsedBy } : {}) } : e;
    return [...(list ?? []).filter((x) => x.id !== e.id), kept].sort((a, b) => a.service.toLowerCase().localeCompare(b.service.toLowerCase()));
  });

  /** Runs one write; returns true when it went through. Refusals land in the page note, where the owner is looking. */
  async function write(run: () => Promise<string>, service?: string, after: Mode = { kind: "list" }): Promise<boolean> {
    setBusy(true); setNote(undefined);
    try { const ok = await run(); setNote({ ok: true, text: ok }); setMode(after); return true; }
    catch (e) {
      if (e instanceof SignedOutError) { onSignedOut(); return false; }
      setNote({ ok: false, text: vaultErrorText(e, service) });
      if (e instanceof ApiError && e.code === "not_found") { setMode({ kind: "list" }); void load(); }
      return false;
    } finally { setBusy(false); }
  }

  const nameOf = (id: string) => agents.find((a) => a.id === id)?.name;
  const open = (m: Mode) => { setNote(undefined); setMode(m); };
  const toggleOpen = (id: string) => open(mode.kind === "open" && mode.id === id ? { kind: "list" } : { kind: "open", id, view: "details" });
  const list = entries ?? [];
  const whoOf = (e: VaultEntryView) => e.grantedTo.map((id) => nameOf(id) ?? "a former agent");
  const shown = list.filter((e) => matchesSearch(e, query, whoOf(e)));
  const adding = mode.kind === "add" || mode.kind === "addCode";

  return (
    <section className="admin passwords-page" data-testid="passwords-page" aria-label="Passwords">
      <h1>{onBack ? <button type="button" className="back" data-testid="back" onClick={onBack} aria-label="Back">‹</button> : null}Passwords</h1>
      <p className="admin-sub page-lead">Logins your agents may use for you. You choose which agents can use each one. Nobody can read a password back here once it is saved, not even you.</p>
      {!agentsUse ? <p className="admin-note vault-off" role="status" data-testid="vault-off">Agents can't use passwords yet. They will once the vault is switched on. You can still add them and choose who gets each one.</p> : null}
      {note ? <p className={note.ok ? "admin-ok" : "error"} role={note.ok ? "status" : "alert"} data-testid="vault-note">{note.text}</p> : null}
      {loadError ? <p className="error" role="alert" data-testid="vault-load-error">{loadError} <button type="button" className="link" onClick={() => void load()}>Try again</button></p> : null}

      {mode.kind === "add" ? (
        <VaultForm key={ask && !askMatch ? `add-ask-${ask.requestId}` : "add"} busy={busy} onCancel={() => { if (ask && !askMatch) onAskDone?.(); open({ kind: "list" }); }}
          prefill={ask && !askMatch ? { service: new URL(ask.site).hostname, url: ask.site } : undefined}
          askLine={ask && !askMatch ? askLine : undefined}
          askGrant={ask && !askMatch && grantable(askAgent) ? { name: askName } : undefined}
          onSave={(v) => write(async () => {
            const e = await api.vaultCreate(v);
            // The asking agent gets it only when the owner left its box ticked, and only once the login is saved.
            if (v.grantAsker && ask && grantable(askAgent)) {
              replace(await api.vaultSetGrants(e.id, [ask.agentId]));
              onAskDone?.();
              return `Saved the password for ${e.service}, and ${askName} can use it.`;
            }
            replace(e);
            if (ask) onAskDone?.();
            return `Saved the password for ${e.service}. Choose which agents can use it below.`;
          }, v.service)} />
      ) : mode.kind === "addCode" ? (
        <CodeHostForm key="add-code" busy={busy} onCancel={() => open({ kind: "list" })}
          onSave={(v) => write(async () => { const e = await api.vaultCreateCodeHost(v); replace(e); return `Saved the code-host token ${e.service}. Choose which agents get it with Agents.`; }, v.service)} />
      ) : entries !== undefined && list.length > 0 ? (
        <div className="vault-toolbar">
          <input className="vault-search" type="search" data-testid="vault-search" aria-label="Search passwords" placeholder="Search by site, account or agent" value={query}
            autoComplete="off" spellCheck={false} autoCapitalize="off" onChange={(e) => setQuery(e.target.value)} />
          <button type="button" className="gs-action primary" data-testid="vault-add" onClick={() => open({ kind: "add" })}>Add password</button>
          <button type="button" className="gs-action" data-testid="vault-add-codehost" onClick={() => open({ kind: "addCode" })}>Add a code-host token</button>
        </div>
      ) : null}

      {entries === undefined && !loadError ? <p>Loading…</p> : null}
      {entries !== undefined && list.length === 0 && !adding ? (
        <div className="admin-note vault-empty" data-testid="vault-empty">
          <h2>No passwords yet</h2>
          <p>Save a login here when an agent needs to sign in somewhere for you: a supplier's portal, a test account, a dashboard.</p>
          <ul>
            <li>You choose which agents can use each one. Others never see it.</li>
            <li>An agent uses it only on the site you saved with it.</li>
            <li>Nobody can read a password back once it's saved, not even you. You can replace it.</li>
          </ul>
          <div className="row">
            <button type="button" className="gs-action primary" data-testid="vault-add" onClick={() => open({ kind: "add" })}>Add password</button>
            <button type="button" className="gs-action" data-testid="vault-add-codehost" onClick={() => open({ kind: "addCode" })}>Add a code-host token</button>
          </div>
        </div>
      ) : null}
      {list.length > 0 && shown.length === 0 ? <p className="admin-sub" data-testid="vault-no-match">No password matches “{query.trim()}”.</p> : null}
      {shown.length > 0 ? (
        <ul className="vault-list" data-testid="vault-list">
          {shown.map((e) => {
            const who = whoOf(e);
            const code = e.kind === "code_host";
            const isOpen = mode.kind === "open" && mode.id === e.id;
            const used = lastUsedText(e, nameOf);
            const panelId = `vault-panel-${e.id}`;
            return (
              <li key={e.id} className={isOpen ? "vault-row open" : "vault-row"} data-testid={`vault-entry-${e.service}`}>
                <button type="button" className="vault-summary" data-testid={`vault-open-${e.service}`} aria-expanded={isOpen} aria-controls={panelId} onClick={() => toggleOpen(e.id)}>
                  <span className="vault-main">
                    <span className="vault-service">{rowTitle(e)}</span>
                    {rowTitle(e) !== e.service ? <span className="admin-sub vault-name">{e.service}</span> : null}
                    <span className="admin-sub vault-account">{e.account || (code ? CODE_HOST_DEFAULT_ACCOUNT : "")}</span>
                  </span>
                  <span className="vault-meta">
                    <span className="vault-who" data-testid={`vault-who-${e.service}`}>
                      {e.short ? `Shorter than ${VAULT_MIN_GRANTABLE} characters, so no agent can be given it. ` : null}
                      {code ? codeHostWho(e, who) : who.length === 0 ? "No agent can use it." : `Used by ${who.join(", ")}.`}
                    </span>
                    {used ? <span className="admin-sub vault-used" data-testid={`vault-used-${e.service}`}>{used}</span> : null}
                  </span>
                  <span className="vault-chevron" aria-hidden="true">{isOpen ? "Close" : "Open"}<Icon name="caret" /></span>
                </button>
                {isOpen ? (
                  <div className="vault-panel" id={panelId} data-testid={`vault-panel-${e.service}`}>
                    {code ? <p className="admin-sub vault-site" data-testid={`vault-codehost-${e.service}`}>Code-host token for git on {e.host}, {e.access === "write" ? "read and write" : "read only"}</p> : null}
                    {!code && e.url && hostOf(e.url).toLowerCase() === "github.com" ? (
                      <p className="admin-sub" data-testid={`vault-git-hint-${e.service}`}>This password is for signing in on the web page. Git can't use it: for git, add a code-host token (a fine-grained token, not this password).</p>
                    ) : null}
                    {code ? null : e.url ? <p className="admin-sub">Sign-in site: <a className="vault-site" href={e.url} target="_blank" rel="noopener noreferrer">{e.url}</a></p> : (
                      <p className="admin-sub vault-site vault-no-site" data-testid={`vault-no-site-${e.service}`}>No sign-in site, so agents can't use it.{" "}
                        {mode.view === "edit" ? null : <button type="button" className="link" data-testid={`vault-set-site-${e.service}`} onClick={() => open({ kind: "open", id: e.id, view: "edit", site: true })}>Set the sign-in site</button>}</p>
                    )}
                    {mode.view === "details" && !code && ask && askMatch?.id === e.id ? (
                      <div className="vault-ask-panel">
                        {askLine}
                        {grantable(askAgent) && !e.grantedTo.includes(ask.agentId) && !e.short ? (
                          <div className="row">
                            <button type="button" className="primary" data-testid="vault-ask-grant" disabled={busy}
                              onClick={() => void write(async () => { replace(await api.vaultSetGrants(e.id, [...e.grantedTo, ask.agentId])); onAskDone?.(); return `${askName} can use ${e.service} now.`; }, e.service, { kind: "open", id: e.id, view: "details" })}>Give {askName} this login</button>
                            <button type="button" data-testid="vault-ask-dismiss" disabled={busy} onClick={() => onAskDone?.()}>Not now</button>
                          </div>
                        ) : e.grantedTo.includes(ask.agentId) ? <p className="admin-sub" data-testid="vault-ask-already">{askName} can already use it.</p> : null}
                      </div>
                    ) : null}
                    {mode.view === "details" && !code ? (
                      <GrantToggles entry={e} agents={agents} busy={busy}
                        onSet={(ids) => write(async () => { const n = await api.vaultSetGrants(e.id, ids); replace(n); return n.grantedTo.length === 0 ? `No agent can use ${e.service} now.` : `Saved who can use ${e.service}.`; }, e.service, { kind: "open", id: e.id, view: "details" })} />
                    ) : null}
                    {mode.view === "details" ? (
                      <div className="admin-actions vault-actions">
                        {code ? <button type="button" data-testid={`vault-share-${e.service}`} onClick={() => open({ kind: "open", id: e.id, view: "share" })}>Agents</button> : null}
                        <button type="button" data-testid={`vault-edit-${e.service}`} onClick={() => open({ kind: "open", id: e.id, view: "edit" })}>Edit</button>
                        <button type="button" className="danger" data-testid={`vault-remove-${e.service}`} onClick={() => open({ kind: "open", id: e.id, view: "remove" })}>Delete</button>
                      </div>
                    ) : null}
                    {mode.view === "edit" && code ? (
                      <CodeHostForm key={`edit-${e.id}`} entry={e} busy={busy} onCancel={() => open({ kind: "open", id: e.id, view: "details" })}
                        onSave={(v) => write(async () => {
                          const change: { account?: string; secret?: string; access?: CodeHostAccess } = {};
                          if (v.account !== "" && v.account !== e.account) change.account = v.account;
                          if (v.access !== e.access) change.access = v.access;
                          if (v.secret !== "") change.secret = v.secret;
                          if (Object.keys(change).length === 0) return "Nothing to change.";
                          replace(await api.vaultUpdate(e.id, change));
                          return `Saved the changes to ${e.service}.`;
                        }, e.service, { kind: "open", id: e.id, view: "details" })} />
                    ) : null}
                    {mode.view === "edit" && !code ? (
                      <VaultForm key={`edit-${e.id}`} entry={e} busy={busy} focusSite={mode.site === true} onCancel={() => open({ kind: "open", id: e.id, view: "details" })}
                        onSave={(v) => write(async () => {
                          const change: { account?: string; secret?: string; url?: string } = {};
                          if (v.account !== e.account) change.account = v.account;
                          if ((v.url ?? "") !== (e.url ?? "")) change.url = v.url ?? "";
                          if (v.secret !== "") change.secret = v.secret;
                          if (Object.keys(change).length === 0) return "Nothing to change.";
                          replace(await api.vaultUpdate(e.id, change));
                          return `Saved the changes to ${e.service}.`;
                        }, e.service, { kind: "open", id: e.id, view: "details" })} />
                    ) : null}
                    {mode.view === "share" && code ? (
                      <CodeHostShareForm entry={e} agents={agents} busy={busy} onCancel={() => open({ kind: "open", id: e.id, view: "details" })}
                        onSave={(ids, prefixes) => write(async () => { const n = await api.vaultSetGrants(e.id, ids, prefixes); replace(n); return `Saved who gets ${e.service}.`; }, e.service, { kind: "open", id: e.id, view: "details" })} />
                    ) : null}
                    {mode.view === "remove" ? (
                      <div className="provider-confirm" role="alertdialog" aria-label={`Delete ${e.service}?`} data-testid={`vault-remove-ask-${e.service}`}>
                        <p>Delete the password for {e.service}? {e.grantedTo.length > 0 ? "The agents using it lose it too. " : ""}This can't be undone.</p>
                        <div className="row">
                          <button type="button" className="danger" data-testid={`vault-remove-confirm-${e.service}`} disabled={busy} autoFocus
                            onClick={() => void write(async () => { await api.vaultRemove(e.id); setEntries((l) => (l ?? []).filter((x) => x.id !== e.id)); return `Deleted the password for ${e.service}.`; }, e.service)}>Delete</button>
                          <button type="button" data-testid={`vault-remove-cancel-${e.service}`} disabled={busy} onClick={() => open({ kind: "open", id: e.id, view: "details" })}>Cancel</button>
                        </div>
                      </div>
                    ) : null}
                  </div>
                ) : null}
              </li>
            );
          })}
        </ul>
      ) : null}
    </section>
  );
}

/** Add (no `entry`) or change one entry. On change, an empty password field keeps the saved password. */
function VaultForm({ entry, busy, onSave, onCancel, focusSite = false, prefill, askLine, askGrant }: {
  entry?: VaultEntryView; busy: boolean;
  /** Opened from "Set the sign-in site": the Site field takes the focus. */
  focusSite?: boolean;
  /** D122: from an agent's request, the name and site to start with, the request line, and the asking agent's box (ticked). */
  prefill?: { service: string; url: string } | undefined; askLine?: ReactNode; askGrant?: { name: string } | undefined;
  onSave: (v: { service: string; account: string; secret: string; url?: string | undefined; grantAsker?: boolean }) => Promise<boolean>; onCancel: () => void;
}) {
  const [grantAsker, setGrantAsker] = useState(true);
  const [service, setService] = useState(entry?.service ?? prefill?.service ?? "");
  const [account, setAccount] = useState(entry?.account ?? "");
  const [url, setUrl] = useState(entry?.url ?? prefill?.url ?? "");
  const [filled, setFilled] = useState(false);
  const [problem, setProblem] = useState<string | undefined>(undefined);
  const secret = useRef<HTMLInputElement>(null);
  const wipe = useCallback(() => { clearSecret(secret); setFilled(false); }, []);
  // Leaving (another entry, another page) empties the field: SecretInput clears its own element when it goes.
  const cancel = () => { wipe(); onCancel(); };
  const adding = entry === undefined;
  const suggestion = suggestedSite(adding ? service : entry.service, account);
  const id = adding ? "vault-new" : `vault-${entry.service}`;

  async function save() {
    const typed = secret.current?.value ?? "";
    wipe(); // cleared on save, whatever the answer
    setProblem(undefined);
    const s = service.trim(), a = account.trim(), u = url.trim();
    if (adding && !isVaultService(s)) { setProblem("Give it a name of letters and digits (spaces and . _ @ + - are fine too), up to 64 characters."); return; }
    if (a === "" || a.length > ACCOUNT_MAX || /[\r\n\0]/.test(a)) { setProblem("Enter the account: the user name or email you sign in with."); return; }
    // Agents can use a password only on its sign-in site (vault_get refuses one with none), so a new one needs it, and a
    // saved site can be changed but not removed.
    if (u === "" && (adding || entry.url)) { setProblem("Enter the sign-in site: the page where you type this password, starting with https://."); return; }
    if (u !== "" && !isVaultUrl(u)) { setProblem("The site must start with https://, for example https://github.com/login."); return; }
    if (adding && typed === "") { setProblem("Enter the password."); return; }
    if (typed.length > VAULT_SECRET_MAX) { setProblem(`That password is longer than ${VAULT_SECRET_MAX} characters.`); return; }
    if (!adding && typed !== "" && typed.length < VAULT_MIN_GRANTABLE && entry.grantedTo.length > 0) {
      setProblem(`Agents use this one, and they can only be given passwords of ${VAULT_MIN_GRANTABLE} characters or more. Use a longer one, or stop sharing it first.`); return;
    }
    await onSave({ service: adding ? s : entry.service, account: a, secret: typed, url: u === "" ? undefined : u, ...(askGrant ? { grantAsker } : {}) });
  }

  return (
    <div className={adding ? "provider-signin vault-form vault-new" : "provider-signin vault-form"} data-testid={adding ? "vault-form-new" : `vault-form-${entry.service}`}>
      {askLine}
      {adding ? (
        <label className="vault-field">Name
          <input data-testid="vault-service" value={service} maxLength={64} autoComplete="off" spellCheck={false} autoCapitalize="off" placeholder="github" autoFocus
            disabled={busy} onChange={(e) => setService(e.target.value)} />
        </label>
      ) : null}
      <label className="vault-field">Account
        <input data-testid={`${id}-account`} value={account} maxLength={ACCOUNT_MAX} autoComplete="off" spellCheck={false} autoCapitalize="off" placeholder="you@example.com"
          data-1p-ignore="true" data-lpignore="true" data-form-type="other" disabled={busy} onChange={(e) => setAccount(e.target.value)} />
      </label>
      <label className="vault-field"><span>Sign-in site{adding || entry.url ? <span className="req"> (required)</span> : null}</span>
        <input data-testid={`${id}-url`} value={url} type="url" inputMode="url" autoComplete="off" spellCheck={false} autoCapitalize="off" placeholder="https://github.com/login"
          disabled={busy} autoFocus={focusSite} onChange={(e) => setUrl(e.target.value)} />
      </label>
      {suggestion && url.trim() !== suggestion ? (
        <p className="admin-sub" data-testid={`${id}-url-suggest`}>Google accounts sign in at {suggestion}. <button type="button" className="link" disabled={busy} data-testid={`${id}-url-use`} onClick={() => setUrl(suggestion)}>Use it</button></p>
      ) : null}
      <p className="admin-sub">The page where you type this password. After an agent takes it, it can reach only this site for the rest of that turn.</p>
      <div className="vault-field">{adding ? "Password" : "New password"}
        <SecretInput testId={`${id}-secret`} label={adding ? "Password" : "New password"} inputRef={secret} onFilled={setFilled} onEscape={cancel} disabled={busy} invalid={problem !== undefined} />
      </div>
      <p className="admin-sub" data-testid={`${id}-secret-hint`}>{adding ? `Agents can only be given passwords of ${VAULT_MIN_GRANTABLE} characters or more.` : "Leave it empty to keep the saved password."}</p>
      {askGrant ? (
        <label className="vault-agent" data-testid="vault-ask-grant-row">
          <input type="checkbox" data-testid="vault-ask-grant-new" checked={grantAsker} disabled={busy} onChange={(e) => setGrantAsker(e.target.checked)} /> Let {askGrant.name} use it
        </label>
      ) : null}
      {problem ? <p className="error" role="alert" data-testid={`${id}-problem`}>{problem}</p> : null}
      <div className="row">
        <button type="button" className="primary" data-testid={`${id}-save`} disabled={busy || (adding && !filled)} onClick={() => void save()}>{busy ? "Saving…" : "Save"}</button>
        <button type="button" data-testid={`${id}-cancel`} disabled={busy} onClick={cancel}>Cancel</button>
      </div>
    </div>
  );
}

/**
 * D122: which agents may use one login, as switches. Each switch saves at once (the full list goes to the server). Agents on
 * other computers are never offered (D37); an agent with sudo can't be given a password (D71), only have one taken away.
 */
function GrantToggles({ entry, agents, busy, onSet }: {
  entry: VaultEntryView; agents: readonly VaultAgent[]; busy: boolean; onSet: (ids: readonly string[]) => Promise<boolean>;
}) {
  const offered = agents.filter((a) => !a.external);
  const external = agents.length - offered.length;
  const saved = entry.grantedTo.filter((id) => offered.some((a) => a.id === id));
  // The switch moves at once and shows the saved list again when the write answers (or is refused).
  const [pending, setPending] = useState<readonly string[] | undefined>(undefined);
  const current = pending ?? saved;
  const flip = (id: string) => {
    const next = current.includes(id) ? current.filter((x) => x !== id) : [...current, id];
    setPending(next);
    void onSet(next).finally(() => setPending(undefined));
  };
  return (
    <div className="vault-share" data-testid={`vault-grants-${entry.service}`}>
      <h3 className="vault-grants-title">Agents that can use it</h3>
      {entry.short ? <p className="admin-sub" data-testid={`vault-share-short-${entry.service}`}>This password is shorter than {VAULT_MIN_GRANTABLE} characters, so no agent can be given it. Change it to a longer one first.</p> : null}
      {offered.length === 0 ? <p className="admin-sub">No agents to choose from yet.</p> : (
        <fieldset className="vault-agents" disabled={busy || entry.short}>
          <legend className="sr-only">Agents that may use {entry.service}</legend>
          {/* Owner request: the org chart's order, reports indented under their manager, a fold per manager; a granted agent always shows. */}
          <OrgTreeList items={withPeople(offered)} scope={`vault:${entry.service}`} keepOpen={new Set(current)} renderItem={(it) => {
            if (it.kind !== "agent") return <span>{it.name}</span>;
            const a = it.agent;
            const on = current.includes(a.id);
            const blocked = a.sudo === true && !on;
            return (
              <label className="vault-agent">
                <input type="checkbox" role="switch" className="switch" data-testid={`vault-grant-${entry.service}-${a.name}`} checked={on} disabled={blocked} onChange={() => flip(a.id)} /> <FitName name={a.name} />
                {a.sudo ? <span className="admin-sub" data-testid={`vault-grant-sudo-${entry.service}-${a.name}`}> (Not available to agents with sudo{blocked ? "" : ": this grant doesn't work while it has sudo"})</span> : null}
              </label>
            );
          }} />
        </fieldset>
      )}
      {external > 0 ? <p className="admin-sub">Agents that run on other computers can't be given passwords.</p> : null}
    </div>
  );
}

/** Who gets a code-host token, in words: the named agents, the name prefixes, and the exclusions (D66). */
export function codeHostWho(e: VaultEntryView, names: readonly string[]): string {
  const parts: string[] = [];
  if (names.length > 0) parts.push(names.join(", "));
  if (e.grantPrefixes.length > 0) parts.push(`agents whose names start with ${e.grantPrefixes.map((p) => `“${p}”`).join(" or ")}`);
  const base = parts.length === 0 ? "No agent gets it." : `Given to ${parts.join(" and ")}.`;
  return e.excludePrefixes.length > 0 ? `${base} Never to agents whose names start with ${e.excludePrefixes.map((p) => `“${p}”`).join(" or ")}.` : base;
}

/** The prefixes typed as a comma-separated list; undefined if one isn't valid. */
export function parsePrefixes(text: string): string[] | undefined {
  const list = [...new Set(text.split(",").map((p) => p.trim()).filter((p) => p !== ""))];
  return list.length <= 100 && list.every(isAgentPrefix) ? list : undefined;
}

/** Add (no `entry`) or change a code-host token (D66). On change, an empty token field keeps the saved token. */
function CodeHostForm({ entry, busy, onSave, onCancel }: {
  entry?: VaultEntryView; busy: boolean;
  onSave: (v: { service: string; host: string; account: string; secret: string; access: CodeHostAccess }) => Promise<boolean>; onCancel: () => void;
}) {
  const adding = entry === undefined;
  const [host, setHost] = useState(entry?.host ?? "github.com");
  const [service, setService] = useState("");
  const [account, setAccount] = useState(entry?.account ?? "");
  const [access, setAccess] = useState<CodeHostAccess>(entry?.access ?? "read");
  const [filled, setFilled] = useState(false);
  const [problem, setProblem] = useState<string | undefined>(undefined);
  const secret = useRef<HTMLInputElement>(null);
  const wipe = useCallback(() => { clearSecret(secret); setFilled(false); }, []);
  const cancel = () => { wipe(); onCancel(); };
  const id = adding ? "codehost-new" : `codehost-${entry.service}`;

  async function save() {
    const typed = secret.current?.value ?? "";
    wipe();
    setProblem(undefined);
    const h = host.trim().toLowerCase(), a = account.trim();
    const s = adding ? (service.trim() || h) : entry.service;
    if (adding && !isCodeHost(h)) { setProblem("Enter the code host's name, for example github.com."); return; }
    if (adding && !isVaultService(s)) { setProblem("Give it a name of letters and digits (spaces and . _ @ + - are fine too), up to 64 characters."); return; }
    if (a.length > ACCOUNT_MAX || /[\r\n\0]/.test(a)) { setProblem("The user name can't have line breaks."); return; }
    if (adding && typed === "") { setProblem("Paste the token."); return; }
    if (typed.length > VAULT_SECRET_MAX) { setProblem(`That token is longer than ${VAULT_SECRET_MAX} characters.`); return; }
    if (typed !== "" && typed.length < VAULT_MIN_GRANTABLE) { setProblem(`Tokens shorter than ${VAULT_MIN_GRANTABLE} characters can't be given to agents.`); return; }
    if (typed !== "" && !codeHostSecretOk(adding ? h : entry.host ?? h, typed)) { setProblem(GITHUB_NEEDS_TOKEN); return; }
    await onSave({ service: s, host: adding ? h : entry.host ?? h, account: a, secret: typed, access });
  }

  return (
    <div className={adding ? "provider-signin vault-form vault-new" : "provider-signin vault-form"} data-testid={adding ? "codehost-form-new" : `codehost-form-${entry.service}`}>
      <p className="admin-sub codehost-guide" data-testid={`${id}-guide`}>
        Paste a token here, not your account password: GitHub needs a fine-grained personal access token for git (it starts with
        github_pat_). Create it on GitHub under Settings, Developer settings, Fine-grained tokens, limited to only the repositories
        these agents need, with Contents read-only for “read”, or read and write for “write”. Orcie can't narrow what a token may do;
        its permissions on GitHub are what count. Agents you choose get it for git over https from inside their own container; it never
        shows in their chat, tools or files. The HR agent and agents on other computers never get it. An agent with sudo does get it, but as root it could read the token: use a token limited to one repository. An agent with sudo is given only a fine-grained (github_pat_) token; when you create it on GitHub, choose "Only select repositories", because such a token can still be set to all repositories.
      </p>
      {adding ? (
        <>
          <label className="vault-field">Host
            <input data-testid="codehost-host" value={host} maxLength={253} autoComplete="off" spellCheck={false} autoCapitalize="off" placeholder="github.com"
              disabled={busy} onChange={(e) => setHost(e.target.value)} />
          </label>
          <label className="vault-field"><span>Name <span className="req">(optional)</span></span>
            <input data-testid="codehost-service" value={service} maxLength={64} autoComplete="off" spellCheck={false} autoCapitalize="off" placeholder={host.trim() || "github.com"}
              disabled={busy} onChange={(e) => setService(e.target.value)} />
          </label>
        </>
      ) : null}
      <label className="vault-field"><span>User name <span className="req">(optional)</span></span>
        <input data-testid={`${id}-account`} value={account} maxLength={ACCOUNT_MAX} autoComplete="off" spellCheck={false} autoCapitalize="off" placeholder={CODE_HOST_DEFAULT_ACCOUNT}
          data-1p-ignore="true" data-lpignore="true" data-form-type="other" disabled={busy} onChange={(e) => setAccount(e.target.value)} />
      </label>
      <fieldset className="vault-field codehost-access" disabled={busy}>
        <legend>What the token may do</legend>
        <label className="vault-agent"><input type="radio" name={`${id}-access`} data-testid={`${id}-access-read`} checked={access === "read"} onChange={() => setAccess("read")} /> Read only</label>
        <label className="vault-agent"><input type="radio" name={`${id}-access`} data-testid={`${id}-access-write`} checked={access === "write"} onChange={() => setAccess("write")} /> Read and write</label>
      </fieldset>
      <p className="admin-sub">This label is for you; the token's own permissions on the code host are what count.</p>
      <div className="vault-field">{adding ? "Token" : "New token"}
        <SecretInput testId={`${id}-secret`} label={adding ? "Token" : "New token"} inputRef={secret} onFilled={setFilled} onEscape={cancel} disabled={busy} invalid={problem !== undefined} />
      </div>
      {adding ? null : <p className="admin-sub">Leave it empty to keep the saved token.</p>}
      {problem ? <p className="error" role="alert" data-testid={`${id}-problem`}>{problem}</p> : null}
      <div className="row">
        <button type="button" className="primary" data-testid={`${id}-save`} disabled={busy || (adding && !filled)} onClick={() => void save()}>{busy ? "Saving…" : "Save"}</button>
        <button type="button" data-testid={`${id}-cancel`} disabled={busy} onClick={cancel}>Cancel</button>
      </div>
    </div>
  );
}

/** Who gets a code-host token: agents by name, name prefixes, and exclusions (D66). HR and external agents are never offered. */
function CodeHostShareForm({ entry, agents, busy, onSave, onCancel }: {
  entry: VaultEntryView; agents: readonly VaultAgent[]; busy: boolean;
  onSave: (ids: readonly string[], prefixes: { grantPrefixes: readonly string[]; excludePrefixes: readonly string[] }) => Promise<boolean>; onCancel: () => void;
}) {
  // Owner, #59: an agent with sudo may be given a code-host token; it's marked, since root in its container can read the token.
  const offered = agents.filter((a) => !a.external && a.hr !== true);
  const [picked, setPicked] = useState<ReadonlySet<string>>(() => new Set(entry.grantedTo.filter((id) => offered.some((a) => a.id === id))));
  const [grantText, setGrantText] = useState(entry.grantPrefixes.join(", "));
  const [excludeText, setExcludeText] = useState(entry.excludePrefixes.join(", "));
  const [problem, setProblem] = useState<string | undefined>(undefined);
  const toggle = (id: string) => setPicked((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const excludeNow = parsePrefixes(excludeText) ?? [];
  const excluded = (name: string) => excludeNow.some((p) => name.toLowerCase().startsWith(p.toLowerCase()));
  function save() {
    const g = parsePrefixes(grantText), x = parsePrefixes(excludeText);
    if (!g || !x) { setProblem("Each name start can be up to 64 characters; separate them with commas."); return; }
    setProblem(undefined);
    void onSave([...picked], { grantPrefixes: g, excludePrefixes: x });
  }
  return (
    <div className="provider-signin vault-share" data-testid={`vault-share-form-${entry.service}`}>
      {entry.short ? <p className="admin-sub">This token is shorter than {VAULT_MIN_GRANTABLE} characters, so no agent can be given it.</p> : null}
      {offered.length === 0 ? <p className="admin-sub">No agents to choose from yet.</p> : (
        <fieldset className="vault-agents" disabled={busy || entry.short}>
          <legend className="sr-only">Agents that get {entry.service}</legend>
          <OrgTreeList items={withPeople(offered)} scope={`vault:${entry.service}`} keepOpen={picked} renderItem={(it) => { if (it.kind !== "agent") return <span>{it.name}</span>; const a = it.agent; return (
            <label className="vault-agent">
              <input type="checkbox" data-testid={`vault-grant-${entry.service}-${a.name}`} checked={picked.has(a.id)} onChange={() => toggle(a.id)} /> <FitName name={a.name} />
              {excluded(a.name) ? <span className="admin-sub" data-testid={`vault-excluded-${entry.service}-${a.name}`}> (excluded)</span> : null}
              {a.sudo ? <span className="admin-sub" data-testid={`codehost-sudo-${entry.service}-${a.name}`}> (has sudo: it could read this token; use a token limited to one repository, created with "Only select repositories")</span> : null}
            </label>
          ); }} />
        </fieldset>
      )}
      <label className="vault-field">Also every agent whose name starts with
        <input data-testid={`codehost-prefixes-${entry.service}`} value={grantText} autoComplete="off" spellCheck={false} autoCapitalize="off" placeholder="dev-, build-"
          disabled={busy || entry.short} onChange={(e) => setGrantText(e.target.value)} />
      </label>
      <label className="vault-field">Never an agent whose name starts with
        <input data-testid={`codehost-exclude-${entry.service}`} value={excludeText} autoComplete="off" spellCheck={false} autoCapitalize="off" placeholder="intern-"
          disabled={busy} onChange={(e) => setExcludeText(e.target.value)} />
      </label>
      <p className="admin-sub">Separate several with commas; case doesn't matter. An exclusion wins over everything above. The HR agent and agents on other computers never get it. An agent with sudo gets only a fine-grained token and could read it: use a token limited to one repository.</p>
      {problem ? <p className="error" role="alert" data-testid={`codehost-share-problem-${entry.service}`}>{problem}</p> : null}
      <div className="row">
        <button type="button" className="primary" data-testid={`vault-share-save-${entry.service}`} disabled={busy} onClick={save}>{busy ? "Saving…" : "Save"}</button>
        <button type="button" data-testid={`vault-share-cancel-${entry.service}`} disabled={busy} onClick={onCancel}>Cancel</button>
      </div>
    </div>
  );
}
