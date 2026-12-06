// The owner's passwords (spec 07.2, D37, contract vault.ts): the vault, and which agents may use each entry.
// QA's rules for secrets (D59) hold here as on the Claude card: the secret is typed into a SecretInput only, read from the
// field when sending and cleared at once (on save, Cancel and leaving the page), never kept in React state, storage, the
// address or the page's text. No route ever sends a secret back, so the page can't show one.
import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError, SignedOutError, isVaultService, isVaultUrl, type Api } from "./api";
import { VAULT_MIN_GRANTABLE, VAULT_SECRET_MAX, type VaultEntryView } from "./contract";
import { SecretInput, clearSecret } from "./SecretInput";

/** `sudo` (D71): the agent has sudo in its container, so it can't be given a password. */
export interface VaultAgent { readonly id: string; readonly name: string; readonly external: boolean; readonly sudo?: boolean }

const ACCOUNT_MAX = 512;

export function vaultErrorText(e: unknown, service?: string): string {
  if (e instanceof ApiError) {
    if (e.code === "duplicate_service") return `You already keep a password called “${service ?? "that"}”. Change that one instead, or pick another name.`;
    if (e.code === "secret_too_short") return `Agents can only be given passwords of ${VAULT_MIN_GRANTABLE} characters or more. Use a longer one, or stop sharing this one first.`;
    if (e.code === "not_found") return "That password isn't there any more. It may have been removed in another tab.";
    if (e.code === "vault_unavailable") return "The password vault can't be opened right now. The Orcie log on the computer running Orcie says why.";
    if (e.code === "grant_not_container") return "Agents that run on other computers can't be given passwords.";
    if (e.code === "site_required") return "Enter the sign-in site: the page where you type this password, starting with https://. A saved site can be changed but not removed.";
    if (e.code === "grant_sudo") return "Not available to agents with sudo: an agent with sudo can run anything as root in its container, so it could read the password. Turn its sudo off in Settings → Agents first.";
    if (e.code === "bad_request") return "Orcie didn't accept that. Check the name, the account and the site (it must start with https://), then try again.";
    if (e.status === 403) return "You are not allowed to do that.";
  }
  return "That didn't work. Try again.";
}

/** Google accounts sign in at accounts.google.com (not mail.google.com): suggest it for a Gmail account or a Google-named entry. */
export const GOOGLE_SIGNIN = "https://accounts.google.com";
export function suggestedSite(service: string, account: string): string | undefined {
  const a = account.trim().toLowerCase(), n = service.trim().toLowerCase();
  return /@(gmail|googlemail)\.com$/.test(a) || /\b(gmail|google)\b/.test(n.replace(/[._@+-]/g, " ")) ? GOOGLE_SIGNIN : undefined;
}

function hostOf(url: string): string {
  try { return new URL(url).host; } catch { return url; }
}

type Mode = { kind: "list" } | { kind: "add" } | { kind: "edit"; id: string; site?: boolean } | { kind: "share"; id: string } | { kind: "remove"; id: string };

export function PasswordsPage({ api, agents, agentsUse, onSignedOut, onBack, onNeedTwoFactor }: {
  api: Api; agents: readonly VaultAgent[]; agentsUse: boolean; onSignedOut: () => void; onBack?: (() => void) | undefined; onNeedTwoFactor?: (() => void) | undefined;
}) {
  const [entries, setEntries] = useState<readonly VaultEntryView[] | undefined>(undefined);
  const [loadError, setLoadError] = useState<string | undefined>(undefined);
  const [mode, setMode] = useState<Mode>({ kind: "list" });
  const [note, setNote] = useState<{ ok: boolean; text: string } | undefined>(undefined);
  const [needs2fa, setNeeds2fa] = useState(false);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try { setEntries(await api.vaultList()); setLoadError(undefined); }
    catch (e) { if (e instanceof SignedOutError) onSignedOut(); else setLoadError(vaultErrorText(e)); }
  }, [api, onSignedOut]);
  useEffect(() => { void load(); }, [load]);

  const replace = (e: VaultEntryView) => setEntries((list) => [...(list ?? []).filter((x) => x.id !== e.id), e].sort((a, b) => a.service.toLowerCase().localeCompare(b.service.toLowerCase())));

  /** Runs one write; returns true when it went through. Refusals land in the page note, where the owner is looking. */
  async function write(run: () => Promise<string>, service?: string): Promise<boolean> {
    setBusy(true); setNote(undefined); setNeeds2fa(false);
    try { const ok = await run(); setNote({ ok: true, text: ok }); setMode({ kind: "list" }); return true; }
    catch (e) {
      if (e instanceof SignedOutError) { onSignedOut(); return false; }
      if (e instanceof ApiError && e.code === "2fa_required") { setNeeds2fa(true); return false; }
      setNote({ ok: false, text: vaultErrorText(e, service) });
      if (e instanceof ApiError && e.code === "not_found") { setMode({ kind: "list" }); void load(); }
      return false;
    } finally { setBusy(false); }
  }

  const nameOf = (id: string) => agents.find((a) => a.id === id)?.name;
  const open = (m: Mode) => { setNote(undefined); setNeeds2fa(false); setMode(m); };
  const list = entries ?? [];

  return (
    <section className="admin passwords-page" data-testid="passwords-page" aria-label="Passwords">
      <h1>{onBack ? <button type="button" className="back" data-testid="back" onClick={onBack} aria-label="Back">‹</button> : null}Passwords</h1>
      <p className="admin-sub page-lead">Logins your agents may use for you. You choose which agents can use each one. Nobody can read a password back here once it is saved, not even you.</p>
      {!agentsUse ? <p className="admin-note vault-off" role="status" data-testid="vault-off">Agents can't use passwords yet. They will once the vault is switched on. You can still add them and choose who gets each one.</p> : null}
      {needs2fa ? (
        <p className="error" role="alert" data-testid="vault-2fa">
          {onNeedTwoFactor
            ? <>Changing passwords needs two-step sign-in. <button type="button" className="link" data-testid="vault-2fa-setup" onClick={onNeedTwoFactor}>Turn it on</button>, then come back here.</>
            : <>Changing passwords needs two-step sign-in for this session. Sign out, then sign in again with your code.</>}
        </p>
      ) : null}
      {note ? <p className={note.ok ? "admin-ok" : "error"} role={note.ok ? "status" : "alert"} data-testid="vault-note">{note.text}</p> : null}
      {loadError ? <p className="error" role="alert" data-testid="vault-load-error">{loadError} <button type="button" className="link" onClick={() => void load()}>Try again</button></p> : null}

      {mode.kind === "add" ? (
        <VaultForm key="add" busy={busy} onCancel={() => open({ kind: "list" })}
          onSave={(v) => write(async () => { const e = await api.vaultCreate(v); replace(e); return `Saved the password for ${e.service}.`; }, v.service)} />
      ) : entries !== undefined ? (
        <div className="row"><button type="button" className="gs-action primary" data-testid="vault-add" onClick={() => open({ kind: "add" })}>Add a password</button></div>
      ) : null}

      {entries === undefined && !loadError ? <p>Loading…</p> : null}
      {entries !== undefined && list.length === 0 && mode.kind !== "add" ? <p className="admin-sub" data-testid="vault-empty">No passwords yet. Add one, then choose which agents may use it.</p> : null}
      {list.length > 0 ? (
        <ul className="vault-list" data-testid="vault-list">
          {list.map((e) => {
            const who = e.grantedTo.map((id) => nameOf(id) ?? "a former agent");
            return (
              <li key={e.id} className="vault-row" data-testid={`vault-entry-${e.service}`}>
                <div className="vault-head">
                  <div className="vault-main">
                    <span className="vault-service">{e.service}</span>
                    <span className="admin-sub vault-account">{e.account}</span>
                    {e.url ? <a className="admin-sub vault-site" href={e.url} target="_blank" rel="noopener noreferrer">{hostOf(e.url)}</a> : (
                      <span className="admin-sub vault-site vault-no-site" data-testid={`vault-no-site-${e.service}`}>No sign-in site, so agents can't use it.{" "}
                        {mode.kind === "edit" && mode.id === e.id ? null : <button type="button" className="link" data-testid={`vault-set-site-${e.service}`} onClick={() => open({ kind: "edit", id: e.id, site: true })}>Set the sign-in site</button>}</span>
                    )}
                  </div>
                  {mode.kind === "list" || (mode.kind !== "add" && mode.id !== e.id) ? (
                    <div className="admin-actions vault-actions">
                      <button type="button" data-testid={`vault-share-${e.service}`} onClick={() => open({ kind: "share", id: e.id })}>Agents</button>
                      <button type="button" data-testid={`vault-edit-${e.service}`} onClick={() => open({ kind: "edit", id: e.id })}>Change</button>
                      <button type="button" className="danger" data-testid={`vault-remove-${e.service}`} onClick={() => open({ kind: "remove", id: e.id })}>Remove</button>
                    </div>
                  ) : null}
                </div>
                <p className="admin-sub vault-who" data-testid={`vault-who-${e.service}`}>
                  {e.short ? `Shorter than ${VAULT_MIN_GRANTABLE} characters, so no agent can be given it. ` : null}
                  {who.length === 0 ? "No agent can use it." : `Used by ${who.join(", ")}.`}
                </p>
                {mode.kind === "edit" && mode.id === e.id ? (
                  <VaultForm key={`edit-${e.id}`} entry={e} busy={busy} focusSite={mode.site === true} onCancel={() => open({ kind: "list" })}
                    onSave={(v) => write(async () => {
                      const change: { account?: string; secret?: string; url?: string } = {};
                      if (v.account !== e.account) change.account = v.account;
                      if ((v.url ?? "") !== (e.url ?? "")) change.url = v.url ?? "";
                      if (v.secret !== "") change.secret = v.secret;
                      if (Object.keys(change).length === 0) return "Nothing to change.";
                      replace(await api.vaultUpdate(e.id, change));
                      return `Saved the changes to ${e.service}.`;
                    }, e.service)} />
                ) : null}
                {mode.kind === "share" && mode.id === e.id ? (
                  <ShareForm entry={e} agents={agents} busy={busy} onCancel={() => open({ kind: "list" })}
                    onSave={(ids) => write(async () => { const n = await api.vaultSetGrants(e.id, ids); replace(n); return n.grantedTo.length === 0 ? `No agent can use ${e.service} now.` : `Saved who can use ${e.service}.`; }, e.service)} />
                ) : null}
                {mode.kind === "remove" && mode.id === e.id ? (
                  <div className="provider-confirm" role="alertdialog" aria-label={`Remove ${e.service}?`} data-testid={`vault-remove-ask-${e.service}`}>
                    <p>Remove the password for {e.service}? {e.grantedTo.length > 0 ? "The agents using it lose it too. " : ""}This can't be undone.</p>
                    <div className="row">
                      <button type="button" className="danger" data-testid={`vault-remove-confirm-${e.service}`} disabled={busy} autoFocus
                        onClick={() => void write(async () => { await api.vaultRemove(e.id); setEntries((l) => (l ?? []).filter((x) => x.id !== e.id)); return `Removed the password for ${e.service}.`; }, e.service)}>Remove</button>
                      <button type="button" data-testid={`vault-remove-cancel-${e.service}`} disabled={busy} onClick={() => open({ kind: "list" })}>Cancel</button>
                    </div>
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
function VaultForm({ entry, busy, onSave, onCancel, focusSite = false }: {
  entry?: VaultEntryView; busy: boolean;
  /** Opened from "Set the sign-in site": the Site field takes the focus. */
  focusSite?: boolean;
  onSave: (v: { service: string; account: string; secret: string; url?: string | undefined }) => Promise<boolean>; onCancel: () => void;
}) {
  const [service, setService] = useState(entry?.service ?? "");
  const [account, setAccount] = useState(entry?.account ?? "");
  const [url, setUrl] = useState(entry?.url ?? "");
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
    await onSave({ service: adding ? s : entry.service, account: a, secret: typed, url: u === "" ? undefined : u });
  }

  return (
    <div className={adding ? "provider-signin vault-form vault-new" : "provider-signin vault-form"} data-testid={adding ? "vault-form-new" : `vault-form-${entry.service}`}>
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
      {problem ? <p className="error" role="alert" data-testid={`${id}-problem`}>{problem}</p> : null}
      <div className="row">
        <button type="button" className="primary" data-testid={`${id}-save`} disabled={busy || (adding && !filled)} onClick={() => void save()}>{busy ? "Saving…" : "Save"}</button>
        <button type="button" data-testid={`${id}-cancel`} disabled={busy} onClick={cancel}>Cancel</button>
      </div>
    </div>
  );
}

/** Which agents may use one entry: the full list is sent on Save. Agents on other computers are never offered (D37). */
function ShareForm({ entry, agents, busy, onSave, onCancel }: {
  entry: VaultEntryView; agents: readonly VaultAgent[]; busy: boolean; onSave: (ids: readonly string[]) => Promise<boolean>; onCancel: () => void;
}) {
  const offered = agents.filter((a) => !a.external);
  const [picked, setPicked] = useState<ReadonlySet<string>>(() => new Set(entry.grantedTo.filter((id) => offered.some((a) => a.id === id))));
  const toggle = (id: string) => setPicked((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const external = agents.length - offered.length;
  return (
    <div className="provider-signin vault-share" data-testid={`vault-share-form-${entry.service}`}>
      {entry.short ? <p className="admin-sub" data-testid={`vault-share-short-${entry.service}`}>This password is shorter than {VAULT_MIN_GRANTABLE} characters, so no agent can be given it. Change it to a longer one first.</p> : null}
      {offered.length === 0 ? <p className="admin-sub">No agents to choose from yet.</p> : (
        <fieldset className="vault-agents" disabled={busy || entry.short}>
          <legend className="sr-only">Agents that may use {entry.service}</legend>
          {offered.map((a) => {
            // D71: a sudo agent can't be given a password; one it already has stops working and can only be taken away.
            const blocked = a.sudo === true && !entry.grantedTo.includes(a.id);
            return (
              <label key={a.id} className="vault-agent">
                <input type="checkbox" data-testid={`vault-grant-${entry.service}-${a.name}`} checked={picked.has(a.id)} disabled={blocked} onChange={() => toggle(a.id)} /> {a.name}
                {a.sudo ? <span className="admin-sub" data-testid={`vault-grant-sudo-${entry.service}-${a.name}`}> (Not available to agents with sudo{blocked ? "" : ": this grant doesn't work while it has sudo"})</span> : null}
              </label>
            );
          })}
        </fieldset>
      )}
      {external > 0 ? <p className="admin-sub">Agents that run on other computers can't be given passwords.</p> : null}
      <div className="row">
        <button type="button" className="primary" data-testid={`vault-share-save-${entry.service}`} disabled={busy || entry.short} onClick={() => void onSave([...picked])}>{busy ? "Saving…" : "Save"}</button>
        <button type="button" data-testid={`vault-share-cancel-${entry.service}`} disabled={busy} onClick={onCancel}>Cancel</button>
      </div>
    </div>
  );
}
