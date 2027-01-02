// The owner's passwords (spec 07.2, D37, contract vault.ts): the vault, and which agents may use each entry.
// QA's rules for secrets (D59) hold here as on the Claude card: the secret is typed into a SecretInput only, read from the
// field when sending and cleared at once (on save, Cancel and leaving the page), never kept in React state, storage, the
// address or the page's text. No route ever sends a secret back, so the page can't show one.
import { OrgTreeList, withPeople } from "./OrgTreeList";
import { useCallback, useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { ApiError, SignedOutError, isVaultService, isVaultUrl, originOf, type Api } from "./api";
import { codeHostRepoPath, codeHostSecretOk, CODE_HOST_DEFAULT_ACCOUNT, CODE_HOST_GITLAB_ACCOUNT, VAULT_MIN_GRANTABLE, VAULT_SECRET_MAX, isAgentPrefix, isCodeHost, type CodeHostAccess, type GitlabSudoCheck, type VaultEntryView } from "./contract";
import type { TokenScopeReason } from "./api";
import { Icon } from "./Icons";
import { useFocusAfter, type FocusTo } from "./focusAfter";
import { ago } from "./relativeTime";
import { SecretInput, clearSecret } from "./SecretInput";
import { forbiddenText, tryAgainText } from "./notEncrypted";
import { t, useT } from "./i18n";
import { rich } from "./i18n/rich";

/** `hr`: the HR agent, never given a code-host token (D66). `sudo` (D71): the agent has sudo in its container, so it can't be given a password; it can be given a code-host token (owner, #59), with a warning. */
/** `external`: runs on another computer (kind "external"); `connected`: a connector agent (kind "connected", #229). */
export interface VaultAgent { readonly id: string; readonly name: string; readonly external: boolean; readonly connected?: boolean; readonly hr?: boolean; readonly sudo?: boolean; readonly org?: { readonly manager?: unknown } | undefined }
/** The picker's view of an agent from the agents list (Q156 [automapal-orcie-fe]: kind "connected" is marked, never offered). */
export const vaultAgentOf = (a: { readonly id: string; readonly name: string; readonly kind?: string; readonly role?: string; readonly sudo?: boolean; readonly org?: { readonly manager?: unknown } | undefined }): VaultAgent =>
  ({ id: a.id, name: a.name, external: a.kind === "external", ...(a.kind === "connected" ? { connected: true } : {}), hr: a.role === "hr", ...(a.sudo ? { sudo: true } : {}), ...(a.org ? { org: { manager: a.org.manager } } : {}) });

const ACCOUNT_MAX = 512;
/** Examples typed into empty fields: the same in every language (D140 keeps them out of the catalogs). */
const EXAMPLE = { service: "github", account: "you@example.com", url: "https://github.com/login", host: "github.com", gitlabHost: "gitlab.com", gitlabServer: "gitlab.example.com:8443", grantPrefixes: "dev-, build-", excludePrefixes: "intern-", repoScope: "acme/tools" } as const;

export function vaultErrorText(e: unknown, service?: string): string {
  if (e instanceof ApiError) {
    if (e.code === "duplicate_service") return t("passwords.err.duplicate", { service: service ?? t("passwords.that") });
    if (e.code === "secret_too_short") return t("passwords.err.tooShort", { min: VAULT_MIN_GRANTABLE });
    if (e.code === "not_found") return t("passwords.err.notFound");
    if (e.code === "vault_unavailable") return t("passwords.err.unavailable");
    if (e.code === "grant_not_container") return t("passwords.external");
    if (e.code === "not_a_token") return githubNeedsToken();
    if (e.code === "token_scope") {
      const why = e.extra?.tokenScope;
      return why === undefined || why === "not_allowed" ? t("passwords.err.tokenScope") : `${t("passwords.err.tokenScopeGitlab")} ${sudoCheckText(why)}`;
    }
    if (e.code === "grant_not_eligible") return t("passwords.err.notEligible");
    if (e.code === "site_required") return t("passwords.err.siteRequired");
    if (e.code === "bad_request") return t("passwords.err.badRequest");
    if (e.status === 403) return forbiddenText(e);
  }
  return tryAgainText(e);
}

/** #1017, D73 amendment: what the server's last check of a GitLab token with its GitLab server found, for an agent with sudo. */
export function sudoCheckText(c: GitlabSudoCheck | Exclude<TokenScopeReason, "not_allowed">): string {
  switch (c) {
    case "ok": return t("passwords.sudoCheck.ok");
    case "pending": return t("passwords.sudoCheck.pending");
    case "personal": return t("passwords.sudoCheck.personal");
    case "scopes": return t("passwords.sudoCheck.scopes");
    case "inactive": return t("passwords.sudoCheck.inactive");
    case "rejected": return t("passwords.sudoCheck.rejected");
    case "unreachable": return t("passwords.sudoCheck.unreachable");
    case "unverified": return t("passwords.sudoCheck.unverified");
    case "certificate": return t("passwords.sudoCheck.certificate");
    case "no_https": return t("passwords.sudoCheck.no_https");
    case "proxy": return t("passwords.sudoCheck.proxy");
    case "redirect": return t("passwords.sudoCheck.redirect");
    case "not_gitlab": return t("passwords.sudoCheck.not_gitlab");
  }
}

/** D66: GitHub refuses the account password for git over https. */
export const githubNeedsToken = (): string => t("passwords.githubNeedsToken");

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

const startsWithAny = (name: string, prefixes: readonly string[]) => {
  const n = name.toLowerCase();
  return prefixes.some((p) => p.trim() !== "" && n.startsWith(p.trim().toLowerCase()));
};
/** Whether a code-host entry's grants reach this agent; the server's rule (codeHostGrant in packages/server/src/domain/code-host.ts):
 *  a short entry reaches no one, an exclusion prefix beats every grant, then a grant by id, then a grant prefix. */
export function codeHostReaches(e: VaultEntryView, agent: Pick<VaultAgent, "id" | "name">): boolean {
  if (e.kind !== "code_host" || e.short) return false;
  if (startsWithAny(agent.name, e.excludePrefixes)) return false;
  return e.grantedTo.includes(agent.id) || startsWithAny(agent.name, e.grantPrefixes);
}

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
  return by ? t("passwords.lastUsedBy", { when, name: by }) : t("passwords.lastUsed", { when });
}

/** D122 vault_request: what a Needs-you card hands to this page. The site is a bare https origin the agent asked for. */
export interface PasswordAsk { readonly requestId: number; readonly site: string; readonly agentId: string }

/** Whether this agent may be given a password at all (D37: not on another computer; sudo no longer matters, #455). */
// Q156 [automapal-orcie-fe]: after #2048 an external agent may hold a login (it reads it only in relaxed mode); a connected
// agent never gets an entry, and code-host tokens stay in agent containers (D37, D66; the server checks: grant_not_container).
const grantable = (a: VaultAgent | undefined) => a !== undefined && a.connected !== true;

export function PasswordsPage({ api, agents, agentsUse, onSignedOut, onBack, ask, onAskDone }: {
  api: Api; agents: readonly VaultAgent[]; agentsUse: boolean; onSignedOut: () => void; onBack?: (() => void) | undefined;
  /** D122: opened from an agent's password request: the login for exactly that site opens, or Add opens prefilled with it. */
  ask?: PasswordAsk | undefined; onAskDone?: (() => void) | undefined;
}) {
  const tr = useT();
  const [entries, setEntries] = useState<readonly VaultRow[] | undefined>(undefined);
  const [loadError, setLoadError] = useState<string | undefined>(undefined);
  const [mode, setMode] = useState<Mode>({ kind: "list" });
  const [note, setNote] = useState<{ ok: boolean; text: string } | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  // #282 [automapal-orcie-fe-2]: a second press while a write runs does nothing (buttons say aria-disabled, so they keep focus).
  const busyNow = useRef(false);
  const [query, setQuery] = useState("");
  const page = useRef<HTMLElement>(null);
  const uid = useId();
  const focusAfter = useFocusAfter(page);

  // [automapal-orcie-frontend] a11y: only the newest read lands (a reload after "not found" or Try again can overtake an older
  // one, which would bring back a deleted row or an old error).
  const loadSeq = useRef(0);
  const load = useCallback(async (retry = false) => {
    const seq = ++loadSeq.current;
    try {
      const list = await api.vaultList();
      if (seq !== loadSeq.current) return;
      setEntries(list); setLoadError(undefined);
      // Try again goes once the list is in: focus moves to Add (on the toolbar or the empty step), not to the page.
      if (retry) focusAfter({ testid: "vault-add" });
    } catch (e) {
      if (seq !== loadSeq.current) return;
      if (e instanceof SignedOutError) onSignedOut(); else setLoadError(vaultErrorText(e));
    }
  }, [api, onSignedOut, focusAfter]);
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
  const askName = askAgent?.name ?? tr("passwords.anAgent");
  const askLine = ask ? (
    <div className="admin-note vault-ask" role="status" data-testid="vault-ask">
      <p>{rich(tr("passwords.ask.line", { id: ask.requestId }), { name: <b>{askName}</b> })}</p>
      <code className="vault-ask-site" data-testid="vault-ask-site">{ask.site}</code>
      <p className="admin-sub">{tr("passwords.ask.check")}{askAgent && !grantable(askAgent) ? ` ${tr("passwords.ask.cant", { name: askName })}` : ""}</p>
    </div>
  ) : null;

  const replace = (e: VaultRow) => setEntries((list) => {
    const old = (list ?? []).find((x) => x.id === e.id);
    // A write answers with the entry but not its last use: keep the one the list had.
    const kept: VaultRow = old && e.lastUsedAt === undefined && old.lastUsedAt !== undefined ? { ...e, lastUsedAt: old.lastUsedAt, ...(old.lastUsedBy ? { lastUsedBy: old.lastUsedBy } : {}) } : e;
    return [...(list ?? []).filter((x) => x.id !== e.id), kept].sort((a, b) => a.service.toLowerCase().localeCompare(b.service.toLowerCase()));
  });

  /**
   * Runs one write; returns true when it went through. Refusals land in the page note, where the owner is looking.
   * #282 [automapal-orcie-fe-2]: focus then moves to `done` (or `failed`) when the control that had it went away or turned
   * disabled, so it never falls back to the page.
   */
  async function write(run: () => Promise<string>, service?: string, after: Mode = { kind: "list" }, done?: FocusTo, failed?: FocusTo): Promise<boolean> {
    if (busyNow.current) return false;
    busyNow.current = true;
    setBusy(true); setNote(undefined);
    try { const ok = await run(); setNote({ ok: true, text: ok }); setMode(after); if (done) focusAfter(done); return true; }
    catch (e) {
      if (e instanceof SignedOutError) { onSignedOut(); return false; }
      setNote({ ok: false, text: vaultErrorText(e, service) });
      if (e instanceof ApiError && e.code === "not_found") { setMode({ kind: "list" }); focusAfter({ testid: "vault-add" }); void load(); }
      else if (failed) focusAfter(failed);
      return false;
    } finally { busyNow.current = false; setBusy(false); }
  }
  /** Leaves an entry's form or step for its details, and puts focus on the control that opened it. */
  const back = (id: string, testid: string) => { open({ kind: "open", id, view: "details" }); focusAfter({ testid }); };

  const nameOf = (id: string) => agents.find((a) => a.id === id)?.name;
  const open = (m: Mode) => { setNote(undefined); setMode(m); };
  const toggleOpen = (id: string) => open(mode.kind === "open" && mode.id === id ? { kind: "list" } : { kind: "open", id, view: "details" });
  const list = entries ?? [];
  /** #1704: the agents with sudo the entry reaches (codeHostReaches) that its allow-anyway doesn't cover. */
  const uncovered = (e: VaultEntryView) => agents.filter((a) => a.sudo && codeHostReaches(e, a) && !e.unscopedAgents.includes(a.id));
  const whoOf = (e: VaultEntryView) => e.grantedTo.map((id) => nameOf(id) ?? tr("passwords.formerAgent"));
  const shown = list.filter((e) => matchesSearch(e, query, whoOf(e)));
  const adding = mode.kind === "add" || mode.kind === "addCode";
  // #263 [automapal-orcie-frontend]: a refused share is said in the share form, next to its Save, not at the page top (off screen
  // on a phone, far from the form the owner is in).
  const shareRefusal = note && !note.ok && mode.kind === "open" && mode.view === "share" ? note.text : undefined;

  return (
    <section ref={page} className="admin passwords-page" data-testid="passwords-page" aria-label={tr("side.passwords")}>
      {/* #470 [automapal-orcie-fe-4]: Back sits beside the heading, not in it, so the heading's name is only its title. */}
      <div className="page-head">
        {onBack ? <button type="button" className="back" data-testid="back" onClick={onBack} aria-label={tr("passwords.back")}>‹</button> : null}
        <h1>{tr("side.passwords")}</h1>
      </div>
      <p className="admin-sub page-lead">{tr("passwords.lead")}</p>
      {!agentsUse ? <p className="admin-note vault-off" role="status" data-testid="vault-off">{tr("passwords.off")}</p> : null}
      {note && shareRefusal === undefined ? <p className={note.ok ? "admin-ok" : "error"} role={note.ok ? "status" : "alert"} data-testid="vault-note">{note.text}</p> : null}
      {loadError ? <p className="error" role="alert" data-testid="vault-load-error">{loadError} <button type="button" className="link" data-testid="vault-load-retry" onClick={() => void load(true)}>{tr("passwords.tryAgain")}</button></p> : null}

      {mode.kind === "add" ? (
        <VaultForm key={ask && !askMatch ? `add-ask-${ask.requestId}` : "add"} busy={busy} onCancel={() => { if (ask && !askMatch) onAskDone?.(); open({ kind: "list" }); focusAfter({ testid: "vault-add" }); }}
          prefill={ask && !askMatch ? { service: new URL(ask.site).hostname, url: ask.site } : undefined}
          askLine={ask && !askMatch ? askLine : undefined}
          askGrant={ask && !askMatch && grantable(askAgent) ? { name: askName } : undefined}
          onSave={(v) => write(async () => {
            const e = await api.vaultCreate(v);
            // [automapal-orcie-frontend] a11y: a search that hides the new row would leave focus nowhere; clear it.
            setQuery("");
            // The asking agent gets it only when the owner left its box ticked, and only once the login is saved.
            if (v.grantAsker && ask && grantable(askAgent)) {
              replace(await api.vaultSetGrants(e.id, [ask.agentId]));
              onAskDone?.();
              return t("passwords.saved.granted", { service: e.service, name: askName });
            }
            replace(e);
            if (ask) onAskDone?.();
            return t("passwords.saved.choose", { service: e.service });
          }, v.service, { kind: "list" }, { testid: `vault-open-${v.service}` }, { testid: "vault-new-secret" })} />
      ) : mode.kind === "addCode" ? (
        <CodeHostForm key="add-code" busy={busy} onCancel={() => { open({ kind: "list" }); focusAfter({ testid: "vault-add-codehost" }); }}
          onSave={(v) => write(async () => { const e = await api.vaultCreateCodeHost(v); setQuery(""); replace(e); return t("passwords.saved.code", { service: e.service }); }, v.service, { kind: "list" }, { testid: `vault-open-${v.service}` }, { testid: "codehost-new-secret" })} />
      ) : entries !== undefined && list.length > 0 ? (
        <div className="vault-toolbar">
          <input className="vault-search" type="search" data-testid="vault-search" aria-label={tr("passwords.search.aria")} placeholder={tr("passwords.search.ph")} value={query}
            autoComplete="off" spellCheck={false} autoCapitalize="off" onChange={(e) => setQuery(e.target.value)} />
          <button type="button" className="gs-action primary" data-testid="vault-add" onClick={() => open({ kind: "add" })}>{tr("passwords.add")}</button>
          <button type="button" className="gs-action" data-testid="vault-add-codehost" onClick={() => open({ kind: "addCode" })}>{tr("passwords.addCode")}</button>
        </div>
      ) : null}

      {/* #283 [automapal-orcie-fe-2]: role=status so a screen reader hears the list is loading. */}
      {entries === undefined && !loadError ? <p role="status" data-testid="vault-loading">{tr("common.loading")}</p> : null}
      {entries !== undefined && list.length === 0 && !adding ? (
        <div className="admin-note vault-empty" data-testid="vault-empty">
          <h2>{tr("passwords.empty.title")}</h2>
          <p>{tr("passwords.empty.lead")}</p>
          <ul>
            <li>{tr("passwords.empty.p1")}</li>
            <li>{tr("passwords.empty.p2")}</li>
            <li>{tr("passwords.empty.p3")}</li>
          </ul>
          <div className="row">
            <button type="button" className="gs-action primary" data-testid="vault-add" onClick={() => open({ kind: "add" })}>{tr("passwords.add")}</button>
            <button type="button" className="gs-action" data-testid="vault-add-codehost" onClick={() => open({ kind: "addCode" })}>{tr("passwords.addCode")}</button>
          </div>
        </div>
      ) : null}
      {list.length > 0 && shown.length === 0 ? <p className="admin-sub" data-testid="vault-no-match">{tr("passwords.noMatch", { q: query.trim() })}</p> : null}
      {/* [automapal-orcie-frontend] a11y: always mounted, so a screen reader hears how many rows a search leaves (or that none match). */}
      {list.length > 0 ? (
        <span className="sr-only" role="status" data-testid="vault-search-status">
          {query.trim() === "" ? "" : shown.length === 0 ? tr("passwords.noMatch", { q: query.trim() }) : tr("passwords.search.count", { count: shown.length })}
        </span>
      ) : null}
      {shown.length > 0 ? (
        <ul className="vault-list" data-testid="vault-list">
          {shown.map((e, i) => {
            const who = whoOf(e);
            const code = e.kind === "code_host";
            const isOpen = mode.kind === "open" && mode.id === e.id;
            const used = lastUsedText(e, nameOf);
            const panelId = `vault-panel-${e.id}`;
            // #331 [automapal-orcie-fe-2]: Edit, Delete, Agents and Set the site repeat on every row; each names its row.
            const rowName = `${uid}-row-${i}`;
            return (
              <li key={e.id} className={isOpen ? "vault-row open" : "vault-row"} data-testid={`vault-entry-${e.service}`}>
                <button type="button" className="vault-summary" data-testid={`vault-open-${e.service}`} aria-expanded={isOpen} aria-controls={panelId} onClick={() => toggleOpen(e.id)}>
                  <span className="vault-main">
                    <span className="vault-service" id={rowName}>{rowTitle(e)}</span>
                    {rowTitle(e) !== e.service ? <span className="admin-sub vault-name">{e.service}</span> : null}
                    <span className="admin-sub vault-account">{e.account || (code ? CODE_HOST_DEFAULT_ACCOUNT : "")}</span>
                  </span>
                  <span className="vault-meta">
                    <span className="vault-who" data-testid={`vault-who-${e.service}`}>
                      {e.short ? `${tr("passwords.shortRow", { min: VAULT_MIN_GRANTABLE })} ` : null}
                      {code ? codeHostWho(e, who) : who.length === 0 ? tr("passwords.noAgent") : tr("passwords.usedBy", { names: who.join(tr("people.listSep")) })}
                    </span>
                    {code && e.allowUnscoped && uncovered(e).length > 0 ? <span className="vault-warn" data-testid={`vault-reconfirm-mark-${e.service}`}>{tr("passwords.unscoped.reconfirmMark")}</span> : null}
                    {used ? <span className="admin-sub vault-used" data-testid={`vault-used-${e.service}`}>{used}</span> : null}
                  </span>
                  <span className="vault-chevron" aria-hidden="true">{tr(isOpen ? "passwords.close" : "passwords.open")}<Icon name="caret" /></span>
                </button>
                {isOpen ? (
                  <div className="vault-panel" id={panelId} data-testid={`vault-panel-${e.service}`}>
                    {code ? <p className="admin-sub vault-site" data-testid={`vault-codehost-${e.service}`}>{tr("passwords.codehost.line", { host: e.host ?? "", access: tr(e.access === "write" ? "passwords.access.write" : "passwords.access.read") })}</p> : null}
                    {code && e.allowApi ? <p className="admin-sub" data-testid={`vault-allowapi-${e.service}`}>{tr("passwords.gitlab.apiAllowed")}</p> : null}
                    {code && e.sudoCheck ? <p className="admin-sub" data-testid={`vault-sudocheck-${e.service}`}>{tr("passwords.sudoCheck.label")} {sudoCheckText(e.sudoCheck)}</p> : null}
                    {/* #1704: which repositories this token is picked for, what GitLab's check saw, and the owner's allow-anyway. */}
                    {code ? <p className="admin-sub" data-testid={`vault-repo-${e.service}`}>{e.repoScope ? tr("passwords.repoScope.line", { path: e.repoScope }) : tr("passwords.repoScope.any")}</p> : null}
                    {code && e.checkedPath ? <p className="admin-sub" data-testid={`vault-checked-path-${e.service}`}>{tr("passwords.checkedPath.line", { path: e.checkedPath })}</p> : null}
                    {code && e.allowUnscoped ? <p className="admin-sub" data-testid={`vault-unscoped-${e.service}`}>{tr("passwords.unscoped.line")}</p> : null}
                    {/* #1704 [automapal-orcie-fe-2]: a granted agent with sudo that allow-anyway doesn't cover (it got sudo or the grant later, or the row predates the upgrade) is refused the token until the owner confirms again. */}
                    {code && e.allowUnscoped && uncovered(e).length > 0 ? <p className="vault-warn" data-testid={`vault-unscoped-reconfirm-${e.service}`}>{tr("passwords.unscoped.reconfirm", { names: uncovered(e).map((a) => a.name).join(tr("people.listSep")) })}</p> : null}
                    {!code && e.url && hostOf(e.url).toLowerCase() === "github.com" ? (
                      <p className="admin-sub" data-testid={`vault-git-hint-${e.service}`}>{tr("passwords.gitHint")}</p>
                    ) : null}
                    {code ? null : e.url ? <p className="admin-sub">{rich(tr("passwords.site"), { url: <a className="vault-site" href={e.url} target="_blank" rel="noopener noreferrer">{e.url}</a> })}</p> : (
                      <p className="admin-sub vault-site vault-no-site" data-testid={`vault-no-site-${e.service}`}>{tr("passwords.noSite")}{" "}
                        {mode.view === "edit" ? null : <button type="button" className="link" data-testid={`vault-set-site-${e.service}`} aria-describedby={rowName} onClick={() => open({ kind: "open", id: e.id, view: "edit", site: true })}>{tr("passwords.setSite")}</button>}</p>
                    )}
                    {mode.view === "details" && !code && ask && askMatch?.id === e.id ? (
                      <div className="vault-ask-panel">
                        {askLine}
                        {grantable(askAgent) && !e.grantedTo.includes(ask.agentId) && !e.short ? (
                          <div className="row">
                            {/* #282: the panel goes once the grant is in (or put off): focus moves to the agent's switch, now on, or to the row. */}
                            <button type="button" className="primary" data-testid="vault-ask-grant" aria-disabled={busy}
                              onClick={() => void write(async () => { replace(await api.vaultSetGrants(e.id, [...e.grantedTo, ask.agentId])); onAskDone?.(); return t("passwords.ask.granted", { name: askName, service: e.service }); }, e.service, { kind: "open", id: e.id, view: "details" }, { testid: `vault-grant-${e.service}-${askName}` })}>{tr("passwords.ask.grant", { name: askName })}</button>
                            <button type="button" data-testid="vault-ask-dismiss" aria-disabled={busy} onClick={() => { if (busyNow.current) return; onAskDone?.(); focusAfter({ testid: `vault-open-${e.service}` }); }}>{tr("passwords.ask.notNow")}</button>
                          </div>
                        ) : e.grantedTo.includes(ask.agentId) ? <p className="admin-sub" data-testid="vault-ask-already">{tr("passwords.ask.already", { name: askName })}</p> : null}
                      </div>
                    ) : null}
                    {mode.view === "details" && !code ? (
                      <GrantToggles entry={e} agents={agents} busy={busy}
                        onSet={(ids) => write(async () => { const n = await api.vaultSetGrants(e.id, ids); replace(n); return t(n.grantedTo.length === 0 ? "passwords.grants.none" : "passwords.grants.saved", { service: e.service }); }, e.service, { kind: "open", id: e.id, view: "details" })} />
                    ) : null}
                    {mode.view === "details" ? (
                      <div className="admin-actions vault-actions">
                        {code ? <button type="button" data-testid={`vault-share-${e.service}`} aria-describedby={rowName} onClick={() => open({ kind: "open", id: e.id, view: "share" })}>{tr("passwords.agents")}</button> : null}
                        <button type="button" data-testid={`vault-edit-${e.service}`} aria-describedby={rowName} onClick={() => open({ kind: "open", id: e.id, view: "edit" })}>{tr("passwords.edit")}</button>
                        <button type="button" className="danger" data-testid={`vault-remove-${e.service}`} aria-describedby={rowName} onClick={() => open({ kind: "open", id: e.id, view: "remove" })}>{tr("common.delete")}</button>
                      </div>
                    ) : null}
                    {mode.view === "edit" && code ? (
                      <CodeHostForm key={`edit-${e.id}`} entry={e} busy={busy} onCancel={() => back(e.id, `vault-edit-${e.service}`)}
                        onSave={(v) => write(async () => {
                          const change: { account?: string; secret?: string; access?: CodeHostAccess; allowApi?: boolean; repoScope?: string } = {};
                          if (v.account !== "" && v.account !== e.account) change.account = v.account;
                          if (v.allowApi !== undefined && v.allowApi !== (e.allowApi === true)) change.allowApi = v.allowApi;
                          if (v.access !== e.access) change.access = v.access;
                          if ((v.repoScope ?? "") !== (e.repoScope ?? "")) change.repoScope = v.repoScope ?? ""; // #1704: "" clears it
                          if (v.secret !== "") change.secret = v.secret;
                          if (Object.keys(change).length === 0) return t("passwords.nothing");
                          replace(await api.vaultUpdate(e.id, change));
                          return t("passwords.savedChanges", { service: e.service });
                        }, e.service, { kind: "open", id: e.id, view: "details" }, { testid: `vault-edit-${e.service}` })} />
                    ) : null}
                    {mode.view === "edit" && !code ? (
                      <VaultForm key={`edit-${e.id}`} entry={e} busy={busy} focusSite={mode.site === true} onCancel={() => back(e.id, `vault-edit-${e.service}`)}
                        onSave={(v) => write(async () => {
                          const change: { account?: string; secret?: string; url?: string } = {};
                          if (v.account !== e.account) change.account = v.account;
                          if ((v.url ?? "") !== (e.url ?? "")) change.url = v.url ?? "";
                          if (v.secret !== "") change.secret = v.secret;
                          if (Object.keys(change).length === 0) return t("passwords.nothing");
                          replace(await api.vaultUpdate(e.id, change));
                          return t("passwords.savedChanges", { service: e.service });
                        }, e.service, { kind: "open", id: e.id, view: "details" }, { testid: `vault-edit-${e.service}` })} />
                    ) : null}
                    {mode.view === "share" && code ? (
                      <CodeHostShareForm entry={e} agents={agents} busy={busy} refusal={shareRefusal} onCancel={() => back(e.id, `vault-share-${e.service}`)}
                        onSave={(ids, prefixes) => write(async () => { const n = await api.vaultSetGrants(e.id, ids, prefixes); replace(n); return t("passwords.share.saved", { service: e.service }); }, e.service, { kind: "open", id: e.id, view: "details" }, { testid: `vault-share-${e.service}` }, { testid: `vault-share-refusal-${e.service}` })} />
                    ) : null}
                    {mode.view === "remove" ? (
                      <div className="provider-confirm" role="alertdialog" aria-label={tr("passwords.remove.aria", { service: e.service })} aria-describedby={`${uid}-remove-q`} data-testid={`vault-remove-ask-${e.service}`}
                        onKeyDown={onEscape(busy, () => { if (!busyNow.current) back(e.id, `vault-remove-${e.service}`); })}>
                        <p id={`${uid}-remove-q`}>{tr(e.grantedTo.length > 0 ? "passwords.remove.askGranted" : "passwords.remove.ask", { service: e.service })}</p>
                        <div className="row">
                          <button type="button" className="danger" data-testid={`vault-remove-confirm-${e.service}`} aria-disabled={busy} autoFocus
                            onClick={() => void write(async () => { await api.vaultRemove(e.id); setEntries((l) => (l ?? []).filter((x) => x.id !== e.id)); return t("passwords.deleted", { service: e.service }); }, e.service, { kind: "list" }, { testid: "vault-add" })}>{tr("common.delete")}</button>
                          <button type="button" data-testid={`vault-remove-cancel-${e.service}`} aria-disabled={busy} onClick={() => { if (!busyNow.current) back(e.id, `vault-remove-${e.service}`); }}>{tr("common.cancel")}</button>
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

/**
 * #331 [automapal-orcie-fe-2]: Escape leaves a form or the delete step once (a field that already used it, like the secret
 * field, marks it handled) and does nothing while a save runs.
 */
function onEscape(busy: boolean, close: () => void) {
  return (e: KeyboardEvent<HTMLElement>) => {
    if (e.key !== "Escape" || e.defaultPrevented) return;
    e.preventDefault(); e.stopPropagation();
    if (!busy) close();
  };
}

/**
 * #331 [automapal-orcie-fe-2]: Save sends once: a second press before `busy` reaches the button (same tick) does nothing,
 * rather than check a password field the first press already cleared. Only a press that got as far as sending counts,
 * so a press the checks turned back leaves the next one free.
 */
function useSendOnce(busy: boolean) {
  const going = useRef(false);
  return {
    blocked: () => busy || going.current,
    send: async <T,>(run: () => Promise<T>): Promise<T> => {
      going.current = true;
      try { return await run(); } finally { going.current = false; }
    },
  };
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
  const tr = useT();
  const [grantAsker, setGrantAsker] = useState(true);
  const [service, setService] = useState(entry?.service ?? prefill?.service ?? "");
  const [account, setAccount] = useState(entry?.account ?? "");
  const [url, setUrl] = useState(entry?.url ?? prefill?.url ?? "");
  const [filled, setFilled] = useState(false);
  const [problem, setProblem] = useState<string | undefined>(undefined);
  const problemId = useId(); // Next-1: the secret field is described by the problem line
  const secret = useRef<HTMLInputElement>(null);
  const wipe = useCallback(() => { clearSecret(secret); setFilled(false); }, []);
  // Leaving (another entry, another page) empties the field: SecretInput clears its own element when it goes.
  // [automapal-orcie-fe-3] Escape in the secret field reaches here too: a save on its way is never wiped or closed.
  const cancel = () => { if (busy) return; wipe(); onCancel(); };
  const adding = entry === undefined;
  const suggestion = suggestedSite(adding ? service : entry.service, account);
  const id = adding ? "vault-new" : `vault-${entry.service}`;
  const once = useSendOnce(busy);

  async function save() {
    if (once.blocked()) return;
    const typed = secret.current?.value ?? "";
    wipe(); // cleared on save, whatever the answer
    setProblem(undefined);
    const s = service.trim(), a = account.trim(), u = url.trim();
    if (adding && !isVaultService(s)) { setProblem(t("passwords.err.name")); return; }
    if (a === "" || a.length > ACCOUNT_MAX || /[\r\n\0]/.test(a)) { setProblem(t("passwords.err.account")); return; }
    // Agents can use a password only on its sign-in site (vault_get refuses one with none), so a new one needs it, and a
    // saved site can be changed but not removed.
    if (u === "" && (adding || entry.url)) { setProblem(t("passwords.err.site")); return; }
    if (u !== "" && !isVaultUrl(u)) { setProblem(t("passwords.err.https")); return; }
    if (adding && typed === "") { setProblem(t("passwords.err.password")); return; }
    if (typed.length > VAULT_SECRET_MAX) { setProblem(t("passwords.err.long", { max: VAULT_SECRET_MAX })); return; }
    if (!adding && typed !== "" && typed.length < VAULT_MIN_GRANTABLE && entry.grantedTo.length > 0) {
      setProblem(t("passwords.err.inUse", { min: VAULT_MIN_GRANTABLE })); return;
    }
    await once.send(() => onSave({ service: adding ? s : entry.service, account: a, secret: typed, url: u === "" ? undefined : u, ...(askGrant ? { grantAsker } : {}) }));
  }

  return (
    <div className={adding ? "provider-signin vault-form vault-new" : "provider-signin vault-form"} data-testid={adding ? "vault-form-new" : `vault-form-${entry.service}`} onKeyDown={onEscape(busy, cancel)}>
      {askLine}
      {adding ? (
        <label className="vault-field">{tr("passwords.field.name")}
          <input data-testid="vault-service" value={service} maxLength={64} autoComplete="off" spellCheck={false} autoCapitalize="off" placeholder={EXAMPLE.service} autoFocus
            disabled={busy} onChange={(e) => setService(e.target.value)} />
        </label>
      ) : null}
      <label className="vault-field">{tr("passwords.field.account")}
        <input data-testid={`${id}-account`} value={account} maxLength={ACCOUNT_MAX} autoComplete="off" spellCheck={false} autoCapitalize="off" placeholder={EXAMPLE.account}
          data-1p-ignore="true" data-lpignore="true" data-form-type="other" disabled={busy} onChange={(e) => setAccount(e.target.value)} />
      </label>
      <label className="vault-field"><span>{tr("passwords.field.site")}{adding || entry.url ? <span className="req">{tr("passwords.required")}</span> : null}</span>
        <input data-testid={`${id}-url`} value={url} type="url" inputMode="url" autoComplete="off" spellCheck={false} autoCapitalize="off" placeholder={EXAMPLE.url}
          disabled={busy} autoFocus={focusSite} onChange={(e) => setUrl(e.target.value)} />
      </label>
      {suggestion && url.trim() !== suggestion ? (
        <p className="admin-sub" data-testid={`${id}-url-suggest`}>{tr("passwords.googleSite", { site: suggestion })} <button type="button" className="link" disabled={busy} data-testid={`${id}-url-use`} onClick={() => setUrl(suggestion)}>{tr("passwords.useIt")}</button></p>
      ) : null}
      <p className="admin-sub">{tr("passwords.siteHint")}</p>
      <div className="vault-field">{tr(adding ? "password.field.password" : "passwords.newPassword")}
        <SecretInput testId={`${id}-secret`} label={tr(adding ? "password.field.password" : "passwords.newPassword")} inputRef={secret} onFilled={setFilled} onEscape={cancel} disabled={busy} invalid={problem !== undefined} errorId={problemId} />
      </div>
      <p className="admin-sub" data-testid={`${id}-secret-hint`}>{adding ? tr("passwords.minHint", { min: VAULT_MIN_GRANTABLE }) : tr("passwords.keepHint")}</p>
      {askGrant ? (
        <label className="vault-agent" data-testid="vault-ask-grant-row">
          <input type="checkbox" data-testid="vault-ask-grant-new" checked={grantAsker} disabled={busy} onChange={(e) => setGrantAsker(e.target.checked)} /> {tr("passwords.letUse", { name: askGrant.name })}
        </label>
      ) : null}
      {problem ? <p className="error" role="alert" id={problemId} data-testid={`${id}-problem`}>{problem}</p> : null}
      <div className="row">
        <button type="button" className="primary" data-testid={`${id}-save`} disabled={adding && !filled} aria-disabled={busy} onClick={() => void save()}>{tr(busy ? "passwords.saving" : "passwords.save")}</button>
        <SavingStatus busy={busy} testId={`${id}-saving`} />
        <button type="button" data-testid={`${id}-cancel`} disabled={busy} onClick={cancel}>{tr("common.cancel")}</button>
      </div>
    </div>
  );
}

/**
 * #283 [automapal-orcie-fe-2]: a live region that is always mounted, so "Saving…" is announced when a save starts (a role=status
 * added together with its text is often missed). The Save button's own text changes too, but a button's name isn't announced.
 */
function SavingStatus({ busy, testId }: { busy: boolean; testId: string }) {
  const tr = useT();
  return <span className="sr-only" role="status" data-testid={testId}>{busy ? tr("passwords.saving") : ""}</span>;
}

/**
 * D122: which agents may use one login, as switches. Each switch saves at once (the full list goes to the server). Agents on
 * other computers are offered (Q156, after #2048), marked: they read a login only while relaxed mode is on. Connected agents
 * are never offered.
 */
function GrantToggles({ entry, agents, busy, onSet }: {
  entry: VaultEntryView; agents: readonly VaultAgent[]; busy: boolean; onSet: (ids: readonly string[]) => Promise<boolean>;
}) {
  const tr = useT();
  const offered = agents.filter((a) => a.connected !== true);
  const connected = agents.length - offered.length;
  const saved = entry.grantedTo.filter((id) => offered.some((a) => a.id === id));
  // The switch moves at once and shows the saved list again when the write answers (or is refused).
  const [pending, setPending] = useState<readonly string[] | undefined>(undefined);
  const current = pending ?? saved;
  // #331 [automapal-orcie-fe-2]: a second flip before the page re-renders busy sends nothing (and doesn't reset the first).
  const flipping = useRef(false);
  const flip = (id: string) => {
    if (busy || flipping.current) return;
    flipping.current = true;
    const next = current.includes(id) ? current.filter((x) => x !== id) : [...current, id];
    setPending(next);
    void onSet(next).finally(() => { flipping.current = false; setPending(undefined); });
  };
  return (
    <div className="vault-share" data-testid={`vault-grants-${entry.service}`}>
      {/* #282 [automapal-orcie-fe-2]: h2, the next level under the page's h1 (an h3 here skipped one: axe heading-order). */}
      <h2 className="vault-grants-title">{tr("passwords.grants.title")}</h2>
      {entry.short ? <p className="admin-sub" data-testid={`vault-share-short-${entry.service}`}>{tr("passwords.shortShare", { min: VAULT_MIN_GRANTABLE })}</p> : null}
      {offered.length === 0 ? <p className="admin-sub">{tr("passwords.noAgents")}</p> : (
        // #282 [automapal-orcie-fe-2]: disabled only for a short password; while a change saves the switches are aria-disabled,
        // so the one just flipped keeps keyboard focus (a disabled fieldset dropped it to the page).
        <fieldset className="vault-agents" disabled={entry.short}>
          <legend className="sr-only">{tr("passwords.grants.legend", { service: entry.service })}</legend>
          {/* Owner request: the org chart's order, reports indented under their manager, a fold per manager; a granted agent always shows. */}
          <OrgTreeList items={withPeople(offered)} scope={`vault:${entry.service}`} keepOpen={new Set(current)} renderItem={(it) => {
            if (it.kind !== "agent") return <span>{it.name}</span>;
            const a = it.agent;
            const on = current.includes(a.id);
            return (
              <label className="vault-agent">
                <input type="checkbox" role="switch" className="switch" data-testid={`vault-grant-${entry.service}-${a.name}`} checked={on} aria-disabled={busy} onChange={() => flip(a.id)} /> <FitName name={a.name} />{a.sudo ? <span className="admin-sub" data-testid={`vault-sudo-${entry.service}-${a.name}`}> {tr("passwords.sudoTag")}</span> : null}{a.external ? <span className="admin-sub" data-testid={`vault-external-${entry.service}-${a.name}`}> {tr("passwords.externalTag")}</span> : null}
              </label>
            );
          }} />
        </fieldset>
      )}
      {connected > 0 ? <p className="admin-sub" data-testid={`vault-connected-${entry.service}`}>{tr("passwords.connected")}</p> : null}
    </div>
  );
}

/** Who gets a code-host token, in words: the named agents, the name prefixes, and the exclusions (D66). */
export function codeHostWho(e: VaultEntryView, names: readonly string[]): string {
  const parts: string[] = [];
  const quoted = (ps: readonly string[]) => ps.map((p) => `“${p}”`).join(t("passwords.or"));
  if (names.length > 0) parts.push(names.join(t("people.listSep")));
  if (e.grantPrefixes.length > 0) parts.push(t("passwords.who.prefixes", { list: quoted(e.grantPrefixes) }));
  const base = parts.length === 0 ? t("passwords.who.none") : t("passwords.who.given", { list: parts.join(t("passwords.and")) });
  return e.excludePrefixes.length > 0 ? `${base} ${t("passwords.who.never", { list: quoted(e.excludePrefixes) })}` : base;
}

/** The prefixes typed as a comma-separated list; undefined if one isn't valid. */
export function parsePrefixes(text: string): string[] | undefined {
  const list = [...new Set(text.split(",").map((p) => p.trim()).filter((p) => p !== ""))];
  return list.length <= 100 && list.every(isAgentPrefix) ? list : undefined;
}

/** Add (no `entry`) or change a code-host token (D66). On change, an empty token field keeps the saved token. */
function CodeHostForm({ entry, busy, onSave, onCancel }: {
  entry?: VaultEntryView; busy: boolean;
  onSave: (v: { service: string; host: string; account: string; secret: string; access: CodeHostAccess; allowApi?: boolean; repoScope?: string }) => Promise<boolean>; onCancel: () => void;
}) {
  const tr = useT();
  const adding = entry === undefined;
  // #1017: GitHub, or a GitLab server (gitlab.com or the owner's own, host[:port]); a saved entry keeps its host.
  const [kind, setKind] = useState<"github" | "gitlab">(entry === undefined || entry.host === EXAMPLE.host ? "github" : "gitlab");
  const gitlab = kind === "gitlab";
  const [host, setHost] = useState(entry?.host ?? EXAMPLE.host);
  const [allowApi, setAllowApi] = useState(entry?.allowApi === true);
  const pickKind = (k: "github" | "gitlab") => { setKind(k); setHost(k === "gitlab" ? EXAMPLE.gitlabHost : EXAMPLE.host); if (k === "github") setAllowApi(false); };
  const [service, setService] = useState("");
  const [account, setAccount] = useState(entry?.account ?? "");
  const [access, setAccess] = useState<CodeHostAccess>(entry?.access ?? "read");
  const [repoScope, setRepoScope] = useState(entry?.repoScope ?? "");
  const [filled, setFilled] = useState(false);
  const [problem, setProblem] = useState<string | undefined>(undefined);
  const problemId = useId(); // Next-1: the secret field is described by the problem line
  const secret = useRef<HTMLInputElement>(null);
  const wipe = useCallback(() => { clearSecret(secret); setFilled(false); }, []);
  // [automapal-orcie-fe-3] Escape in the secret field reaches here too: a save on its way is never wiped or closed.
  const cancel = () => { if (busy) return; wipe(); onCancel(); };
  const id = adding ? "codehost-new" : `codehost-${entry.service}`;
  const once = useSendOnce(busy);

  async function save() {
    if (once.blocked()) return;
    const typed = secret.current?.value ?? "";
    wipe();
    setProblem(undefined);
    const h = host.trim().toLowerCase(), a = account.trim();
    const s = adding ? (service.trim() || h.replace(":", "-")) : entry.service; // #1017: a name has no ":", so host:port names it host-port
    if (adding && !isCodeHost(h)) { setProblem(t("passwords.err.host")); return; }
    if (adding && !isVaultService(s)) { setProblem(t("passwords.err.name")); return; }
    if (a.length > ACCOUNT_MAX || /[\r\n\0]/.test(a)) { setProblem(t("passwords.err.lineBreaks")); return; }
    // #1704: the repository path, as the owner typed it (the server normalises it); empty is every repository.
    const r = repoScope.trim();
    if (r !== "" && codeHostRepoPath(r) === undefined) { setProblem(t("passwords.err.repoScope")); return; }
    if (adding && typed === "") { setProblem(t("passwords.err.paste")); return; }
    if (typed.length > VAULT_SECRET_MAX) { setProblem(t("passwords.err.tokenLong", { max: VAULT_SECRET_MAX })); return; }
    if (typed !== "" && typed.length < VAULT_MIN_GRANTABLE) { setProblem(t("passwords.err.tokenShort", { min: VAULT_MIN_GRANTABLE })); return; }
    if (typed !== "" && !codeHostSecretOk(adding ? h : entry.host ?? h, typed)) { setProblem(githubNeedsToken()); return; }
    await once.send(() => onSave({ service: s, host: adding ? h : entry.host ?? h, account: a, secret: typed, access, ...(gitlab ? { allowApi } : {}),
      ...(adding ? (r !== "" ? { repoScope: r } : {}) : { repoScope: r }) }));
  }

  return (
    <div className={adding ? "provider-signin vault-form vault-new" : "provider-signin vault-form"} data-testid={adding ? "codehost-form-new" : `codehost-form-${entry.service}`} onKeyDown={onEscape(busy, cancel)}>
      {adding ? (
        <fieldset className="vault-field codehost-kind" disabled={busy}>
          <legend>{tr("passwords.codehost.kind")}</legend>
          <label className="vault-agent"><input type="radio" name="codehost-kind" data-testid="codehost-kind-github" checked={!gitlab} onChange={() => pickKind("github")} /> {tr("passwords.codehost.github")}</label>
          <label className="vault-agent"><input type="radio" name="codehost-kind" data-testid="codehost-kind-gitlab" checked={gitlab} onChange={() => pickKind("gitlab")} /> {tr("passwords.codehost.gitlab")}</label>
        </fieldset>
      ) : null}
      <p className="admin-sub codehost-guide" data-testid={`${id}-guide`}>{tr(gitlab ? "passwords.gitlab.guide" : "passwords.codehost.guide")}</p>
      {adding ? (
        <>
          <label className="vault-field">{tr(gitlab ? "passwords.gitlab.server" : "passwords.field.host")}
            <input data-testid="codehost-host" value={host} maxLength={253} autoComplete="off" spellCheck={false} autoCapitalize="off" placeholder={gitlab ? EXAMPLE.gitlabServer : EXAMPLE.host}
              disabled={busy} onChange={(e) => setHost(e.target.value)} />
          </label>
          <label className="vault-field"><span>{tr("passwords.field.name")} <span className="req">{tr("passwords.optional")}</span></span>
            <input data-testid="codehost-service" value={service} maxLength={64} autoComplete="off" spellCheck={false} autoCapitalize="off" placeholder={host.trim().replace(":", "-") || EXAMPLE.host}
              disabled={busy} onChange={(e) => setService(e.target.value)} />
          </label>
          {gitlab ? <p className="admin-sub" data-testid="codehost-host-hint">{tr("passwords.gitlab.serverHint")}</p> : null}
        </>
      ) : null}
      <label className="vault-field"><span>{tr("passwords.field.userName")} <span className="req">{tr("passwords.optional")}</span></span>
        <input data-testid={`${id}-account`} value={account} maxLength={ACCOUNT_MAX} autoComplete="off" spellCheck={false} autoCapitalize="off" placeholder={gitlab ? CODE_HOST_GITLAB_ACCOUNT : CODE_HOST_DEFAULT_ACCOUNT}
          data-1p-ignore="true" data-lpignore="true" data-form-type="other" disabled={busy} onChange={(e) => setAccount(e.target.value)} />
      </label>
      <label className="vault-field"><span>{tr("passwords.field.repoScope")} <span className="req">{tr("passwords.optional")}</span></span>
        <input data-testid={`${id}-repo-scope`} value={repoScope} maxLength={1024} autoComplete="off" spellCheck={false} autoCapitalize="off" placeholder={EXAMPLE.repoScope}
          aria-describedby={`${id}-repo-scope-hint`} disabled={busy} onChange={(e) => setRepoScope(e.target.value)} />
      </label>
      <p className="admin-sub" id={`${id}-repo-scope-hint`} data-testid={`${id}-repo-scope-hint`}>{tr("passwords.repoScope.hint")}</p>
      <fieldset className="vault-field codehost-access" disabled={busy}>
        <legend>{tr("passwords.access.legend")}</legend>
        <label className="vault-agent"><input type="radio" name={`${id}-access`} data-testid={`${id}-access-read`} checked={access === "read"} onChange={() => setAccess("read")} /> {tr("passwords.radio.read")}</label>
        <label className="vault-agent"><input type="radio" name={`${id}-access`} data-testid={`${id}-access-write`} checked={access === "write"} onChange={() => setAccess("write")} /> {tr("passwords.radio.write")}</label>
      </fieldset>
      {gitlab ? (
        <label className="vault-agent">
          <input type="checkbox" data-testid={`${id}-allow-api`} checked={allowApi} disabled={busy} onChange={(e) => setAllowApi(e.target.checked)} /> {tr("passwords.gitlab.allowApi")}
        </label>
      ) : null}
      <p className="admin-sub">{tr("passwords.labelHint")}</p>
      <div className="vault-field">{tr(adding ? "passwords.token" : "passwords.newToken")}
        <SecretInput testId={`${id}-secret`} label={tr(adding ? "passwords.token" : "passwords.newToken")} inputRef={secret} onFilled={setFilled} onEscape={cancel} disabled={busy} invalid={problem !== undefined} errorId={problemId} />
      </div>
      {adding ? null : <p className="admin-sub">{tr("passwords.keepToken")}</p>}
      {problem ? <p className="error" role="alert" id={problemId} data-testid={`${id}-problem`}>{problem}</p> : null}
      <div className="row">
        <button type="button" className="primary" data-testid={`${id}-save`} disabled={adding && !filled} aria-disabled={busy} onClick={() => void save()}>{tr(busy ? "passwords.saving" : "passwords.save")}</button>
        <SavingStatus busy={busy} testId={`${id}-saving`} />
        <button type="button" data-testid={`${id}-cancel`} disabled={busy} onClick={cancel}>{tr("common.cancel")}</button>
      </div>
    </div>
  );
}

/** Who gets a code-host token: agents by name, name prefixes, and exclusions (D66). HR, external and connected agents are never offered. */
function CodeHostShareForm({ entry, agents, busy, refusal, onSave, onCancel }: {
  entry: VaultEntryView; agents: readonly VaultAgent[]; busy: boolean;
  /** #263: the server's refusal of the last Save, shown and focused here, by the Save it is about. */
  refusal?: string | undefined;
  onSave: (ids: readonly string[], prefixes: { grantPrefixes: readonly string[]; excludePrefixes: readonly string[]; allowUnscoped: boolean }) => Promise<boolean>; onCancel: () => void;
}) {
  // Owner, #59: an agent with sudo may be given a code-host token; it's marked, since root in its container can read the token.
  const tr = useT();
  const uid = useId();
  const offered = agents.filter((a) => !a.external && a.connected !== true && a.hr !== true);
  // #263 [automapal-orcie-frontend]: a GitLab token's advice is GitLab's (project or group token, checked with the server), not
  // GitHub's; and while the server's check fails, an agent with sudo is marked as not getting it.
  const gitlab = entry.host !== undefined && entry.host !== EXAMPLE.host;
  const blocked = gitlab && entry.sudoCheck !== undefined && entry.sudoCheck !== "ok" && entry.sudoCheck !== "pending";
  const sudoTag = blocked ? "passwords.codehostSudoBlocked" : gitlab ? "passwords.codehostSudoGitlab" : "passwords.codehostSudo";
  const [picked, setPicked] = useState<ReadonlySet<string>>(() => new Set(entry.grantedTo.filter((id) => offered.some((a) => a.id === id))));
  const [grantText, setGrantText] = useState(entry.grantPrefixes.join(", "));
  const [excludeText, setExcludeText] = useState(entry.excludePrefixes.join(", "));
  // #1704: the owner's "allow anyway": full state, so it is always sent, and a new token clears it on the server.
  const [unscoped, setUnscoped] = useState(entry.allowUnscoped === true);
  const anySudo = offered.some((a) => a.sudo);
  const [problem, setProblem] = useState<string | undefined>(undefined);
  const toggle = (id: string) => setPicked((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const excludeNow = parsePrefixes(excludeText) ?? [];
  const excluded = (name: string) => excludeNow.some((p) => name.toLowerCase().startsWith(p.toLowerCase()));
  function save() {
    const g = parsePrefixes(grantText), x = parsePrefixes(excludeText);
    if (!g || !x) { setProblem(t("passwords.err.prefixes")); return; }
    setProblem(undefined);
    void onSave([...picked], { grantPrefixes: g, excludePrefixes: x, allowUnscoped: unscoped });
  }
  return (
    <div className="provider-signin vault-share" data-testid={`vault-share-form-${entry.service}`} onKeyDown={onEscape(busy, onCancel)}>
      {entry.short ? <p className="admin-sub">{tr("passwords.shortToken", { min: VAULT_MIN_GRANTABLE })}</p> : null}
      {offered.length === 0 ? <p className="admin-sub">{tr("passwords.noAgents")}</p> : (
        <fieldset className="vault-agents" disabled={busy || entry.short}>
          <legend className="sr-only">{tr("passwords.share.legend", { service: entry.service })}</legend>
          <OrgTreeList items={withPeople(offered)} scope={`vault:${entry.service}`} keepOpen={picked} renderItem={(it) => { if (it.kind !== "agent") return <span>{it.name}</span>; const a = it.agent; return (
            <label className="vault-agent">
              <input type="checkbox" data-testid={`vault-grant-${entry.service}-${a.name}`} checked={picked.has(a.id)} onChange={() => toggle(a.id)} /> <FitName name={a.name} />
              {excluded(a.name) ? <span className="admin-sub" data-testid={`vault-excluded-${entry.service}-${a.name}`}> {tr("passwords.excluded")}</span> : null}
              {a.sudo ? <span className="admin-sub" data-testid={`codehost-sudo-${entry.service}-${a.name}`}> {tr(sudoTag)}</span> : null}
            </label>
          ); }} />
        </fieldset>
      )}
      <label className="vault-field">{tr("passwords.alsoPrefix")}
        <input data-testid={`codehost-prefixes-${entry.service}`} value={grantText} autoComplete="off" spellCheck={false} autoCapitalize="off" placeholder={EXAMPLE.grantPrefixes}
          disabled={busy || entry.short} onChange={(e) => setGrantText(e.target.value)} />
      </label>
      <label className="vault-field">{tr("passwords.neverPrefix")}
        <input data-testid={`codehost-exclude-${entry.service}`} value={excludeText} autoComplete="off" spellCheck={false} autoCapitalize="off" placeholder={EXAMPLE.excludePrefixes}
          disabled={busy} onChange={(e) => setExcludeText(e.target.value)} />
      </label>
      <p className="admin-sub">{tr(gitlab ? "passwords.share.hintGitlab" : "passwords.share.hint")}</p>
      {anySudo || unscoped ? (
        <>
          <label className="vault-agent">
            <input type="checkbox" data-testid={`codehost-unscoped-${entry.service}`} checked={unscoped} disabled={busy} aria-describedby={`codehost-unscoped-warn-${entry.service}`}
              onChange={(e) => setUnscoped(e.target.checked)} /> {tr("passwords.unscoped.label")}
          </label>
          <p className="admin-sub" id={`codehost-unscoped-warn-${entry.service}`} data-testid={`codehost-unscoped-warn-${entry.service}`}>{tr("passwords.unscoped.warn")}</p>
        </>
      ) : null}
      {problem ? <p className="error" role="alert" data-testid={`codehost-share-problem-${entry.service}`}>{problem}</p> : null}
      {refusal && !problem ? <p className="error" role="alert" tabIndex={-1} id={`${uid}-refusal`} data-testid={`vault-share-refusal-${entry.service}`}>{refusal}</p> : null}
      <div className="row">
        <button type="button" className="primary" data-testid={`vault-share-save-${entry.service}`} aria-disabled={busy} aria-describedby={refusal && !problem ? `${uid}-refusal` : undefined} onClick={() => { if (!busy) save(); }}>{tr(busy ? "passwords.saving" : "passwords.save")}</button>
        <SavingStatus busy={busy} testId={`vault-share-saving-${entry.service}`} />
        <button type="button" data-testid={`vault-share-cancel-${entry.service}`} disabled={busy} onClick={onCancel}>{tr("common.cancel")}</button>
      </div>
    </div>
  );
}
