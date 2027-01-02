// The owner's audit log (web-ui-parity U11), from GET /api/audit: newest first, a filter by area, and Load older.
// Adapted under D38 from the earlier Orcie audit view: plain JSX and CSS classes only. `detail` is shown as text, never markup.
import { useCallback, useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import { useFocusOnOpen } from "./focusOnOpen";
import { ApiError, SignedOutError, type Api } from "./api";
import type { AuditEntry } from "./contract";
import { ago } from "./relativeTime";
import { rowTitle } from "./PasswordsPage";
import { bytesText } from "./exportImport";
import type { ReactNode } from "react";
import { t, useT, type TKey } from "./i18n";
import { formatDate, FULL } from "./i18n/dates";

const PAGE = 100;
const TABS = ["changes", "calls"] as const;

/** Areas the owner can filter by; each is a kind prefix the server matches. */
export const AUDIT_AREAS: readonly { id: string; label: TKey }[] = [
  { id: "", label: "audit.area.all" },
  { id: "agent.", label: "audit.area.agent" },
  { id: "hr.", label: "audit.area.hr" },
  { id: "room.", label: "audit.area.room" },
  { id: "tool.", label: "audit.area.tool" },
  { id: "person.", label: "audit.area.person" },
  { id: "session.", label: "audit.area.session" },
  { id: "2fa.", label: "audit.area.twofa" },
  { id: "google.", label: "audit.area.google" },
  { id: "browser.", label: "audit.area.browser" },
  { id: "model.", label: "audit.area.model" },
  // PR 136 / #480 [automapal-orcie-fe-2]: every area with five or more recorded kinds has its own entry in the Show list.
  { id: "vault.", label: "audit.area.vault" },
  { id: "codehost.", label: "audit.area.codehost" },
  { id: "task.", label: "audit.area.task" },
  { id: "request.", label: "audit.area.request" },
  { id: "file.", label: "audit.area.file" },
  { id: "external.", label: "audit.area.external" },
  { id: "cloud.", label: "audit.area.cloud" },
];
/**
 * 1317 decision 6 [automapal-orcie-frontend]: a scoped owner reads only rows about agents in their scope. People, invites,
 * secrets, the vault and install-wide events stay hidden, so their filters are not offered and such a row is never shown.
 */
export const SCOPED_HIDDEN_AREAS: ReadonlySet<string> = new Set(["person.", "session.", "2fa.", "google.", "vault.", "codehost.", "cloud."]); // cloud rows are install-wide, so a scoped owner would only ever see none
// The same prefixes the server leaves out for a scoped owner (#1351's SCOPED_AUDIT_HIDDEN, with #1359's codehost.), plus Google sign-in and install-wide kinds.
const SCOPED_HIDDEN_KINDS = /^(?:(?:person|session|2fa|google|signin|vault|invite|access|password|owner|settings|pause|member_dm|grant|member|codehost)\.|secret|external\.(?:token_|link_code))/;
/** A row a scoped owner may read: about an agent (install-wide rows name none), and not about people, sign-in, secrets or the vault. */
export function scopedRow(e: { kind: string; agentId?: string | null }): boolean { return !!e.agentId && !SCOPED_HIDDEN_KINDS.test(e.kind); }

/** #1007: model calls are many and are not changes; "Everything" leaves them out, and they have their own area. */
export const AUDIT_ALL_EXCLUDES = "model.";

const WORDS: Readonly<Record<string, TKey>> = {
  "agent.laid_off": "audit.kind.agent.laid_off",
  "agent.profile_changed": "audit.kind.agent.profile_changed",
  "agent.restarted": "audit.kind.agent.restarted",
  "agent.stopped": "audit.kind.agent.stopped",
  "hr.hired": "audit.kind.hr.hired",
  "hr.refused": "audit.kind.hr.refused",
  "hr.room_created": "audit.kind.hr.room_created",
  "hire.refused": "audit.kind.hire.refused",
  "room.member_added": "audit.kind.room.member_added",
  "room.member_removed": "audit.kind.room.member_removed",
  "room.updated": "audit.kind.room.updated",
  "tool.refused": "audit.kind.tool.refused",
  "person.signed_in": "audit.kind.person.signed_in",
  "person.signed_up": "audit.kind.person.signed_up",
  "person.state": "audit.kind.person.state",
  "session.revoked": "audit.kind.session.revoked",
  "person.signed_out": "audit.kind.person.signed_out",
  "person.removed": "audit.kind.person.removed",
  "2fa.enroll_started": "audit.kind.2fa.enroll_started",
  "2fa.enrolled": "audit.kind.2fa.enrolled",
  "2fa.failed": "audit.kind.2fa.failed",
  "2fa.locked": "audit.kind.2fa.locked",
  "2fa.refused_locked": "audit.kind.2fa.refused_locked",
  "2fa.passed": "audit.kind.2fa.passed",
  "2fa.reset": "audit.kind.2fa.reset",
  "2fa.key_unavailable": "audit.kind.2fa.key_unavailable",
  "google.linked": "audit.kind.google.linked",
  "google.unlinked": "audit.kind.google.unlinked",
  "google.link_started": "audit.kind.google.link_started",
  "google.link_refused": "audit.kind.google.link_refused",
  "google.owner_bound": "audit.kind.google.owner_bound",
  "google.signin_failed": "audit.kind.google.signin_failed",
  "google.signin_refused": "audit.kind.google.signin_refused",
  "settings.google_client": "audit.kind.settings.google_client",
  "pause.on": "audit.kind.pause.on",
  "pause.off": "audit.kind.pause.off",
  "agent.autonomy": "audit.kind.agent.autonomy",
  "agent.resources": "audit.kind.agent.resources",
  "agent.pause": "audit.kind.agent.pause",
  "agent.resume": "audit.kind.agent.resume",
  "agent.limits": "audit.kind.agent.limits",
  "agent.sudo": "audit.kind.agent.sudo",
  "agent.self_edit": "audit.kind.agent.self_edit",
  "agent.self_edit_held": "audit.kind.agent.self_edit_held",
  "agent.proposal_approve": "audit.kind.agent.proposal_approve",
  "agent.proposal_reject": "audit.kind.agent.proposal_reject",
  "agent.profile_revert": "audit.kind.agent.profile_revert",
  "agent.runbook_write": "audit.kind.agent.runbook_write",
  "agent.runbook_delete": "audit.kind.agent.runbook_delete",
  "vault.refused": "audit.kind.vault.refused",
  "browser.download_saved": "audit.kind.browser.download_saved",
  "browser.download_refused": "audit.kind.browser.download_refused",
  "browser.download_cap": "audit.kind.browser.download_cap",
  "browser.download_asked": "audit.kind.browser.download_asked",
  "browser.download_allowed": "audit.kind.browser.download_allowed",
  "browser.download_allowance_used": "audit.kind.browser.download_allowance_used",
  // #1538 [automapal-orcie-frontend]: the plugin store's Automatic updates switch (plugin-store.md §5.2). Its detail is "on by …" /
  // "off by …" with no plugin id, so it shows here and never in one plugin's Activity.
  "plugin.store.auto_update": "audit.kind.plugin.store.auto_update",
  // PR 136 / #480 [automapal-orcie-fe-2]: words for the kinds that showed as raw codes ("task.created", "vault.get", ...).
  "agent.contains_token": "audit.kind.agent.contains_token",
  "agent.empty_turn": "audit.kind.agent.empty_turn",
  "agent.model_reset": "audit.kind.agent.model_reset",
  "agent.wake": "audit.kind.agent.wake",
  "approval.refused": "audit.kind.approval.refused",
  "approval.used": "audit.kind.approval.used",
  "browser.decline": "audit.kind.browser.decline",
  "browser.downloads_cleared": "audit.kind.browser.downloads_cleared",
  "browser.help": "audit.kind.browser.help",
  "browser.live_refused": "audit.kind.browser.live_refused",
  "browser.no_capacity": "audit.kind.browser.no_capacity",
  "browser.off": "audit.kind.browser.off",
  "browser.release": "audit.kind.browser.release",
  "browser.type": "audit.kind.browser.type",
  "cloud.cert_active": "audit.kind.cloud.cert_active",
  "cloud.connect_failed": "audit.kind.cloud.connect_failed",
  "cloud.connect_started": "audit.kind.cloud.connect_started",
  "cloud.device_cancelled": "audit.kind.cloud.device_cancelled",
  "cloud.device_started": "audit.kind.cloud.device_started",
  "cloud.disconnect": "audit.kind.cloud.disconnect",
  "cloud.disconnect_confirmed": "audit.kind.cloud.disconnect_confirmed",
  "cloud.keys_refused": "audit.kind.cloud.keys_refused",
  "cloud.lan_link_cancelled": "audit.kind.cloud.lan_link_cancelled",
  "cloud.lan_link_started": "audit.kind.cloud.lan_link_started",
  "cloud.name_active": "audit.kind.cloud.name_active",
  "cloud.name_changed": "audit.kind.cloud.name_changed",
  "cloud.name_claimed": "audit.kind.cloud.name_claimed",
  "cloud.name_lost": "audit.kind.cloud.name_lost",
  "cloud.name_refused": "audit.kind.cloud.name_refused",
  "cloud.name_repair": "audit.kind.cloud.name_repair",
  "cloud.register_failed": "audit.kind.cloud.register_failed",
  "cloud.register_started": "audit.kind.cloud.register_started",
  "cloud.registered": "audit.kind.cloud.registered",
  "cloud.traffic_warning": "audit.kind.cloud.traffic_warning",
  "cloud.tunnel_up": "audit.kind.cloud.tunnel_up",
  "codehost.check": "audit.kind.codehost.check",
  "codehost.use": "audit.kind.codehost.use",
  "disk.attach": "audit.kind.disk.attach",
  "disk.migrate": "audit.kind.disk.migrate",
  "disk.resize": "audit.kind.disk.resize",
  "external.created": "audit.kind.external.created",
  "external.deny": "audit.kind.external.deny",
  "external.link_code": "audit.kind.external.link_code",
  "external.linked": "audit.kind.external.linked",
  "external.refused": "audit.kind.external.refused",
  "external.reply": "audit.kind.external.reply",
  "external.send": "audit.kind.external.send",
  "external.token_issued": "audit.kind.external.token_issued",
  "external.token_revoked": "audit.kind.external.token_revoked",
  "file.fetched": "audit.kind.file.fetched",
  "file.refused": "audit.kind.file.refused",
  "file.shared": "audit.kind.file.shared",
  "hr.plan": "audit.kind.hr.plan",
  "member.posted": "audit.kind.member.posted",
  "member.rate_limited": "audit.kind.member.rate_limited",
  "member.send_refused": "audit.kind.member.send_refused",
  "model.call": "audit.kind.model.call",
  "person.access": "audit.kind.person.access",
  "provider.signed_in": "audit.kind.provider.signed_in",
  "provider.signed_out": "audit.kind.provider.signed_out",
  "provider.signin_failed": "audit.kind.provider.signin_failed",
  "provider.signin_started": "audit.kind.provider.signin_started",
  "reminder.cancelled": "audit.kind.reminder.cancelled",
  "request.answer_refused": "audit.kind.request.answer_refused",
  "request.answered": "audit.kind.request.answered",
  "request.asked": "audit.kind.request.asked",
  "request.dismissed": "audit.kind.request.dismissed",
  "request.expired": "audit.kind.request.expired",
  "request.refused": "audit.kind.request.refused",
  "request.snoozed": "audit.kind.request.snoozed",
  "request.tainted": "audit.kind.request.tainted",
  "signin.public": "audit.kind.signin.public",
  "signin.public_link": "audit.kind.signin.public_link",
  "task.created": "audit.kind.task.created",
  "task.refused": "audit.kind.task.refused",
  "task.started": "audit.kind.task.started",
  "task.cancel": "audit.kind.task.cancel",
  "task.approve": "audit.kind.task.approve",
  "task.retry": "audit.kind.task.retry",
  "turn.abandoned": "audit.kind.turn.abandoned",
  "turn.retry": "audit.kind.turn.retry",
  "vault.created": "audit.kind.vault.created",
  "vault.egress_refused": "audit.kind.vault.egress_refused",
  "vault.fill": "audit.kind.vault.fill",
  "vault.get": "audit.kind.vault.get",
  "vault.grants": "audit.kind.vault.grants",
  "vault.grants_removed": "audit.kind.vault.grants_removed",
  "vault.list": "audit.kind.vault.list",
  "vault.off": "audit.kind.vault.off",
  "vault.redacted": "audit.kind.vault.redacted",
  "vault.redacted_ungranted": "audit.kind.vault.redacted_ungranted",
  "vault.removed": "audit.kind.vault.removed",
  "vault.turn_stopped": "audit.kind.vault.turn_stopped",
  "vault.updated": "audit.kind.vault.updated",
};

/**
 * #633: a download refused for being over the per-file cap says, in the owner's language, where to raise the cap
 * (the server's detail is English). Undefined for any other entry.
 */
export function capHint(kind: string, detail: string): string | undefined {
  if (kind !== "browser.download_refused" || !/per-file cap/.test(detail)) return undefined;
  if (/owner was asked/.test(detail)) return undefined; // the owner has an ask for this one file on Needs you; raising the cap is not the step
  return t("audit.browser.capHint"); // no number: the bound is the browser disk, which this page does not know
}

/** Plain words for a kind; an unknown kind is shown as it is, so nothing is hidden. */
export function auditWords(kind: string): string {
  const key = Object.prototype.hasOwnProperty.call(WORDS, kind) ? WORDS[kind] : undefined;
  return key ? t(key) : kind;
}

/** Problems stand out: refusals, failures and locks. */
export function isWarning(kind: string): boolean {
  return /(refused|failed|locked|unavailable|abandoned|exhausted|rate_limited|contains_token|traffic_warning)/.test(kind);
}

export function AuditPage({ api, agentName, conversationTitle, onOpenConversation, onSignedOut, onBack, toolCalls, scoped = false }: {
  api: Api;
  agentName: (id: string) => string | undefined;
  conversationTitle: (id: string) => string | undefined;
  onOpenConversation: (id: string) => void;
  onSignedOut: () => void;
  onBack?: (() => void) | undefined;
  /** The tool-call feed (U11), shown on its own tab. */
  toolCalls?: ReactNode;
  /** 1317 decision 6: an owner with a scope sees only their agents' rows, and no people, vault or install-wide filters. */
  scoped?: boolean;
}) {
  const titleRef = useFocusOnOpen(); // #463: the title takes focus when the page opens
  const tr = useT();
  const [tab, setTab] = useState<"changes" | "calls">("changes");
  const [area, setArea] = useState("");
  const [entries, setEntries] = useState<AuditEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [more, setMore] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);
  /** The server refused the log (403/404): a read-only notice, not an error to retry. */
  const [closed, setClosed] = useState(false);
  const areas = scoped ? AUDIT_AREAS.filter((a) => !SCOPED_HIDDEN_AREAS.has(a.id)) : AUDIT_AREAS;
  const [extra, setExtra] = useState<ExtraNames>({ vault: new Map(), requests: new Map(), people: new Map(), retired: new Map() });

  // Names for ids the audit details mention: vault entries, requests, people and laid-off agents. Best effort: a route that
  // isn't available (or a failed read) leaves the map empty, so an id shows as "(deleted)" with its id in the tooltip.
  useEffect(() => {
    let live = true;
    const load = <T,>(call: (() => Promise<T>) | undefined, apply: (value: T) => void) => {
      if (typeof call !== "function") return;
      Promise.resolve().then(call).then((value) => { if (live) apply(value); }).catch(() => undefined);
    };
    // A scoped owner may not read the vault or People, and their rows are hidden anyway: no names to fetch.
    load(!scoped && typeof api.vaultList === "function" ? () => api.vaultList() : undefined,
      (list) => setExtra((old) => ({ ...old, vault: new Map(list.filter((e) => typeof e.id === "string").map((e) => [e.id, rowTitle(e)])) })));
    load(typeof api.requests === "function" ? () => api.requests({ state: "all" }) : undefined,
      (r) => setExtra((old) => ({ ...old, requests: new Map(r.requests.filter((q) => typeof q.id === "number" && typeof q.title === "string").map((q) => [q.id, q.title])) })));
    load(!scoped && typeof api.people === "function" ? () => api.people() : undefined,
      (list) => setExtra((old) => ({ ...old, people: new Map(list.flatMap((p) => p && typeof p.id === "string" ? (() => { const n = (p.displayName || p.email || "").trim(); return n ? [[p.id, n] as const] : []; })() : [])) })));
    load(typeof api.retiredAgents === "function" ? () => api.retiredAgents() : undefined,
      (list) => setExtra((old) => ({ ...old, retired: new Map(list.filter((a) => typeof a.id === "string" && typeof a.name === "string").map((a) => [a.id, a.name])) })));
    return () => { live = false; };
  }, [api, scoped]);
  const names: DetailNames = {
    agent: (id) => agentName(id) ?? extra.retired.get(id),
    room: (id) => conversationTitle(id),
    person: (id) => extra.people.get(id),
    vault: (id) => extra.vault.get(id),
    request: (id) => extra.requests.get(id),
  };

  // #196: only the newest read may fill the list, so a filter picked while another area (or an older page) is still loading
  // never shows that other area's rows under the filter that is on.
  const seq = useRef(0);
  // QA-1: Load older reads before the last row the server sent, not the last one shown, so a page whose rows are all
  // hidden from a scoped owner still moves the list back.
  const cursor = useRef<number | undefined>(undefined);
  const load = useCallback(async (kind: string, before: number | undefined): Promise<readonly AuditEntry[] | undefined> => {
    const mine = ++seq.current;
    setLoading(true); setError(undefined);
    try {
      const page = await api.audit({ limit: PAGE, ...(before !== undefined ? { before } : {}), ...(kind ? { kind } : { exclude: AUDIT_ALL_EXCLUDES }) });
      if (mine !== seq.current) return undefined;
      setClosed(false);
      if (page.length > 0) cursor.current = page[page.length - 1]!.id;
      else if (before === undefined) cursor.current = undefined;
      const rows = scoped ? page.filter(scopedRow) : page;
      setEntries((old) => (before === undefined ? rows : [...old, ...rows.filter((e) => !old.some((o) => o.id === e.id))]));
      setMore(page.length === PAGE);
      return page;
    } catch (e) {
      if (e instanceof SignedOutError) { onSignedOut(); return undefined; }
      if (mine !== seq.current) return undefined;
      if (e instanceof ApiError && (e.status === 403 || e.status === 404)) { setClosed(true); setEntries([]); setMore(false); return undefined; }
      setError(t("audit.loadError"));
      return undefined;
    } finally { if (mine === seq.current) setLoading(false); }
  }, [api, onSignedOut, scoped]);

  useEffect(() => { void load(area, undefined); }, [area, load]);

  // Tabs follow the ARIA tabs pattern: one tab in the Tab order, arrows / Home / End move between them and select.
  const ids = useId();
  const onTabKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const at = TABS.indexOf(tab);
    const next = e.key === "ArrowRight" ? TABS[(at + 1) % TABS.length] : e.key === "ArrowLeft" ? TABS[(at + TABS.length - 1) % TABS.length]
      : e.key === "Home" ? TABS[0] : e.key === "End" ? TABS[TABS.length - 1] : undefined;
    if (!next) return;
    e.preventDefault();
    setTab(next);
    document.getElementById(`${ids}-tab-${next}`)?.focus();
  };

  // Load older keeps focus: the button stays focusable while it loads (aria-disabled, not disabled, which drops focus to
  // the page), and when the last page has come in and the button goes away, focus moves to the first row that arrived.
  const moreRef = useRef<HTMLButtonElement>(null);
  const firstNewRef = useRef<HTMLLIElement>(null);
  const [firstNew, setFirstNew] = useState<number | undefined>(undefined);
  // #331 [automapal-orcie-fe-2]: a second press before `loading` re-renders asks for nothing (it would also drop the
  // first read as stale). A last page with no new rows still takes the button away, so focus goes to the last row then.
  const olderNow = useRef(false);
  const loadOlder = () => {
    if (loading || olderNow.current) return;
    olderNow.current = true;
    const seen = new Set(entries.map((e) => e.id));
    const last = entries[entries.length - 1]?.id;
    setFirstNew(undefined);
    void load(area, cursor.current ?? last).then((page) => {
      olderNow.current = false;
      if (page) setFirstNew(page.find((e) => !seen.has(e.id))?.id ?? last);
    });
  };
  useEffect(() => {
    if (firstNew !== undefined && !moreRef.current) firstNewRef.current?.focus();
  }, [firstNew, more]);

  return (
    <section className="admin audit-page" data-testid="audit-page" aria-label={tr("audit.title")}>
      <h1 className="org-title" ref={titleRef} tabIndex={-1} data-testid="audit-title">
        {onBack ? <button type="button" className="back" data-testid="back" onClick={onBack} aria-label={tr("audit.back")}>‹</button> : null}
        {tr("audit.title")}
      </h1>
      {toolCalls ? (
        <div className="audit-tabs" role="tablist" aria-label={tr("audit.views")} onKeyDown={onTabKey}>
          {TABS.map((id) => (
            <button key={id} type="button" role="tab" className="chip" id={`${ids}-tab-${id}`} data-testid={`audit-tab-${id}`} aria-selected={tab === id} aria-controls={`${ids}-panel`} tabIndex={tab === id ? 0 : -1} onClick={() => setTab(id)}>{tr(id === "changes" ? "audit.tab.changes" : "audit.tab.calls")}</button>
          ))}
        </div>
      ) : null}
      {/* #252 [automapal-orcie-frontend]: busy while a page loads; a failed Load older describes that button; each row's room
          link reads the same in many rows, so it is described by what happened. */}
      <div {...(toolCalls ? { role: "tabpanel", id: `${ids}-panel`, "aria-labelledby": `${ids}-tab-${tab}` } : {})} className="audit-panel" data-testid="audit-panel" aria-busy={loading || undefined}>
      {tab === "calls" && toolCalls ? toolCalls : <>
      <p className="admin-sub page-lead">{tr(scoped ? "audit.leadScoped" : "audit.lead")}</p>
      {closed ? <p className="admin-note" role="status" data-testid="audit-closed">{tr("audit.closed")}</p> : <>
      {/* PR 136 / #480 [automapal-orcie-fe-2]: one Show drop-down, not a chip per area: 18 chips took five rows on a phone
          before the first entry (UI review 2). */}
      <label className="audit-show">
        <span>{tr("audit.show")}</span>
        <select data-testid="audit-filter" value={area} onChange={(ev) => { setFirstNew(undefined); setArea(ev.target.value); }}>
          {areas.map((a) => <option key={a.id || "all"} value={a.id}>{tr(a.label)}</option>)}
        </select>
      </label>
      {/* #196: what the list now shows, said once after a filter or Load older (the error has its own alert). */}
      <p className="sr-only" role="status" data-testid="audit-status">{loading || error ? "" : entries.length === 0 ? tr(more ? "audit.emptyMore" : "audit.empty") : tr("audit.shown", { count: entries.length })}</p>
      {error ? <p className="error" role="alert" id={`${ids}-error`} data-testid="audit-error">{error}</p> : null}
      {!loading && !error && entries.length === 0 ? <p className="admin-note" data-testid="audit-empty">{tr(more ? "audit.emptyMore" : "audit.empty")}</p> : null}
      <ol className="audit-list">
        {entries.map((e) => {
          const agent = e.agentId ? names.agent(e.agentId) ?? tr("audit.deleted") : undefined;
          const conv = e.conversationId ? names.room(e.conversationId) : undefined;
          const parts = e.detail ? detailParts(e.kind, e.detail, names) : []; // a task id alone says nothing: no empty detail line
          return (
            <li key={e.id} ref={e.id === firstNew ? firstNewRef : undefined} tabIndex={e.id === firstNew ? -1 : undefined} className={isWarning(e.kind) ? "audit-row warn" : "audit-row"} data-testid="audit-row" data-kind={e.kind}>
              <time dateTime={e.at} title={formatDate(e.at, FULL)}>{ago(e.at)}</time>
              <span className="audit-what">
                <b id={`${ids}-kind-${e.id}`}>{auditWords(e.kind)}</b>
                {agent ? <span className="audit-agent" title={e.agentId}> · {agent}</span> : null}
                {e.conversationId && conv ? <> · <button type="button" className="gs-link" data-testid="audit-conversation" aria-describedby={`${ids}-kind-${e.id}`} onClick={() => onOpenConversation(e.conversationId!)}>{conv}</button></> : null}
                {parts.length > 0 ? <small data-testid="audit-detail">{renderDetailParts(parts)}</small> : null}
                {e.detail && capHint(e.kind, e.detail) ? <small className="audit-hint" data-testid="audit-cap-hint">{capHint(e.kind, e.detail)}</small> : null}
              </span>
            </li>
          );
        })}
      </ol>
      {more ? (
        <button type="button" className="audit-more" data-testid="audit-more" ref={moreRef} aria-disabled={loading || undefined} aria-describedby={error ? `${ids}-error` : undefined} onClick={loadOlder}>
          {loading ? tr("common.loading") : tr("audit.loadOlder")}
        </button>
      ) : null}
      {loading && entries.length === 0 ? <p className="admin-note">{tr("common.loading")}</p> : null}
      </>}
      </>}
      </div>
    </section>
  );
}

// Profile changes arrive as "fields: role, org.team, …" (server field names); the page says them the way the forms do.
// [automapal-orcie-fe-3] #402: every token the server's writers can put there has words (PATCH /api/agents/:id, HR's org
// change with its " (by HR)" tail, the D62 default); an unknown one reads "another setting", never a raw or dotted key.
const FIELD_WORDS: Readonly<Record<string, TKey>> = {
  "role": "audit.field.role",
  "description": "audit.field.description",
  "instructions": "audit.field.instructions",
  "skills": "audit.field.skills",
  "startingMemory": "audit.field.startingMemory",
  "org.team": "audit.field.org.team",
  "org.manager": "audit.field.org.manager",
  "org.managerPerson": "audit.field.org.managerPerson",
  "org.responsibilities": "audit.field.org.responsibilities",
  "web=true": "audit.field.web=true",
  "web=false": "audit.field.web=false",
  "browser=true": "audit.field.browser=true",
  "browser=false": "audit.field.browser=false",
  "sharedRooms=true": "audit.field.sharedRooms=true",
  "sharedRooms=false": "audit.field.sharedRooms=false",
};
const BY_HR = " (by HR)";
const D62_DEFAULT = " (D62 default)";
function fieldWord(f: string): string {
  // "left r_1 r_2": the shared rooms the agent left when it was kept out of them.
  if (f.startsWith("left ")) return t("audit.field.leftRooms", { count: f.slice(5).split(" ").filter(Boolean).length });
  const key = Object.prototype.hasOwnProperty.call(FIELD_WORDS, f) ? FIELD_WORDS[f] : undefined;
  return key ? t(key) : t("audit.field.other");
}
// PR 136 / #480 [automapal-orcie-fe-2]: task rows carry the task id first ("t-… source user", "t-… attempt 2"); the id
// means nothing on this page, so the row says who added the task, whether it waits for approval, or which attempt it is.
const TASK_ID = /^t-[A-Za-z0-9_-]+\s*/;
function taskWords(kind: string, detail: string): string {
  const rest = detail.replace(TASK_ID, "");
  if (kind === "task.created") {
    const by = /\bsource user\b/.test(rest) ? t("audit.task.byYou") : /\bsource agent\b/.test(rest) ? t("audit.task.byAgent") : "";
    return [by, /\bheld\b/.test(rest) ? t("audit.task.held") : ""].filter(Boolean).join(t("audit.listSep"));
  }
  const attempt = /^attempt (\d+)$/.exec(rest);
  return attempt ? t("audit.task.attempt", { n: attempt[1]! }) : rest;
}
export function detailWords(kind: string, detail: string): string {
  if (kind.startsWith("task.") && TASK_ID.test(detail)) return taskWords(kind, detail);
  if (kind !== "agent.profile_changed") return detail;
  let list: string;
  let tail = "";
  if (detail.startsWith("fields: ")) list = detail.slice("fields: ".length);
  else if (detail.endsWith(D62_DEFAULT)) { list = detail.slice(0, -D62_DEFAULT.length); tail = t("audit.byDefault"); }
  else return detail;
  if (list.endsWith(BY_HR)) { list = list.slice(0, -BY_HR.length); tail = t("audit.byHr"); }
  const names = list.split(",").map((f) => f.trim()).filter((f) => f && f !== "none");
  if (names.length === 0) return t("audit.nothingChanged") + tail;
  return t("audit.changed", { fields: [...new Set(names.map(fieldWord))].join(t("audit.listSep")) }) + tail;
}


type ExtraNames = {
  readonly vault: ReadonlyMap<string, string>;
  readonly requests: ReadonlyMap<number, string>;
  readonly people: ReadonlyMap<string, string>;
  readonly retired: ReadonlyMap<string, string>;
};

/** How an audit detail's ids are named in the page: undefined means the thing is gone (or not readable), shown as "(deleted)". */
export interface DetailNames {
  readonly agent: (id: string) => string | undefined;
  readonly room: (id: string) => string | undefined;
  readonly person: (id: string) => string | undefined;
  readonly vault: (id: string) => string | undefined;
  readonly request: (id: number) => string | undefined;
}

/** One run of detail text; an id kept for a title tooltip is the raw id, never shown as the cell's words. */
export interface DetailPart { readonly text: string; readonly title?: string }
const NO_NAMES: DetailNames = { agent: () => undefined, room: () => undefined, person: () => undefined, vault: () => undefined, request: () => undefined };
const ID = /^[A-Za-z0-9_-]{1,64}$/;
/** Old hr.* audit rows store an agent or room id, a lower-case slug; a new row stores the name, which may be capitalised. */
const looksLikeId = (s: string): boolean => /^[a-z0-9][a-z0-9_-]*$/.test(s);
const VAULT_ID = /\bv_[A-Za-z0-9_-]{8,32}\b/g;
const REQUEST_REF = /(?:\brequest\s+)?#(\d+)\b/g;
const REQUEST_REF_ONLY = /\brequest\s+#(\d+)\b/g;

/** The request's question in short: one line, at most 40 characters (with an ellipsis when cut). */
export function shortRequestQuestion(title: string): string {
  const clean = title.replace(/\s+/g, " ").trim();
  const chars = [...clean];
  return chars.length <= 40 ? clean : `${chars.slice(0, 39).join("")}…`;
}

const deleted = (): string => t("audit.deleted");

function named(id: string, name: string | undefined): DetailPart {
  return name ? { text: name, title: id } : { text: deleted(), title: id };
}
const plain = (text: string): DetailPart[] => (text ? [{ text }] : []);

/** Named pieces for detail patterns where the id sits in a known slot, so a missing one still reads "(deleted)". */
function structuredParts(kind: string, detail: string, names: DetailNames): DetailPart[] | undefined {
  const agent = (id: string) => named(id, names.agent(id));
  const room = (id: string) => named(id, names.room(id));
  const person = (id: string) => named(id, names.person(id));
  const vault = (id: string) => named(id, names.vault(id));
  let m: RegExpExecArray | null;
  switch (kind) {
    case "room.member_added":
    case "room.member_removed":
    case "room.trusted":
    case "room.untrusted":
      if (detail === "") return [];
      if (ID.test(detail)) return [room(detail)];
      return undefined;
    case "room.updated":
    case "room.trust_cleared":
    case "conversation.relaxed_refused":
      if ((m = /^([A-Za-z0-9_-]+): ([\s\S]*)$/.exec(detail))) return [room(m[1]!), { text: ": " }, ...plain(m[2]!)];
      return undefined;
    case "room.owner_facing":
      if ((m = /^([A-Za-z0-9_-]+): ([\s\S]*)$/.exec(detail))) {
        const rest = m[2]!;
        return [room(m[1]!), { text: ": " }, ...(rest === "earliest agent" ? plain(rest) : [agent(rest)])];
      }
      return undefined;
    case "room.agent_added_by_manager":
      if ((m = /^([A-Za-z0-9_-]+) ([A-Za-z0-9_-]+) \(manager ([A-Za-z0-9_-]+)\)$/.exec(detail)))
        return [room(m[1]!), { text: " " }, agent(m[2]!), { text: " (manager " }, person(m[3]!), { text: ")" }];
      return undefined;
    case "hr.hired":
      if ((m = /^hired ([A-Za-z0-9_-]+)$/.exec(detail))) {
        const id = m[1]!;
        if (names.agent(id) !== undefined || looksLikeId(id)) return [{ text: "hired " }, agent(id)];
        return plain(detail); // a new row already has the agent's name
      }
      return undefined;
    case "hr.org_set":
      if ((m = /^([A-Za-z0-9_-]+): ([\s\S]*)$/.exec(detail))) {
        const id = m[1]!;
        if (names.agent(id) !== undefined || looksLikeId(id)) return [agent(id), { text: ": " }, ...plain(m[2]!)];
        return plain(detail); // a new row already has the agent's name
      }
      return undefined;
    case "hr.room_created":
      if ((m = /^created ([A-Za-z0-9_-]+)$/.exec(detail))) {
        const id = m[1]!;
        if (names.room(id) !== undefined || looksLikeId(id)) return [{ text: "created " }, room(id)];
        return plain(detail); // a new row already has the room's title
      }
      return undefined;
    case "agent.manager_person":
      if ((m = /^([A-Za-z0-9_-]+) -> (none|[A-Za-z0-9_-]+)$/.exec(detail)))
        return [agent(m[1]!), { text: " -> " }, ...(m[2] === "none" ? plain("none") : [person(m[2]!)])];
      return undefined;
    case "agent.profile_by_manager":
      if ((m = /^([A-Za-z0-9_-]+): ([\s\S]*) \(manager ([A-Za-z0-9_-]+)\)$/.exec(detail)))
        return [agent(m[1]!), { text: ": " }, ...plain(m[2]!), { text: " (manager " }, person(m[3]!), { text: ")" }];
      return undefined;
    case "agent.hired_by_manager":
      if ((m = /^([A-Za-z0-9_-]+) -> ([A-Za-z0-9_-]+)( \(manager ([A-Za-z0-9_-]+)\))?([\s\S]*)$/.exec(detail))) {
        const target = m[2]!;
        const targetName = names.agent(target) ?? names.person(target);
        return [agent(m[1]!), { text: " -> " }, named(target, targetName),
          ...(m[3] ? [{ text: " (manager " }, person(m[4]!), { text: ")" }] : []), ...plain(m[5]!)];
      }
      return undefined;
    case "grant.manager_cleared":
      if ((m = /^([A-Za-z0-9_-]+): ([A-Za-z0-9_-]+) is no longer an approved member$/.exec(detail)))
        return [agent(m[1]!), { text: ": " }, person(m[2]!), { text: " is no longer an approved member" }];
      return undefined;
    case "member_dm.granted":
    case "member_dm.revoked":
      if ((m = /^([A-Za-z0-9_-]+): ([A-Za-z0-9_-]+)$/.exec(detail))) return [person(m[1]!), { text: ": " }, agent(m[2]!)];
      return undefined;
    case "vault.grants":
      if ((m = /^(\S+) -> (\S+)( prefixes \d+ excluded \d+)?$/.exec(detail))) {
        const granted = m[2] === "none" ? plain("none") : m[2]!.split(",").flatMap((id, i): DetailPart[] => [...(i ? [{ text: "," }] : []), agent(id)]);
        return [vault(m[1]!), { text: " -> " }, ...granted, ...plain(m[3] ?? "")];
      }
      return undefined;
    case "conversation.relaxed_changed":
      if ((m = /^by ([A-Za-z0-9_-]+): ([A-Za-z0-9_-]+): ([\s\S]*)$/.exec(detail)))
        return [{ text: "by " }, person(m[1]!), { text: ": " }, room(m[2]!), { text: ": " }, ...plain(m[3]!)];
      return undefined;
    case "owner.took_over_request":
      if ((m = /^([A-Za-z0-9_-]+), by ([\s\S]*)$/.exec(detail))) return [person(m[1]!), { text: ", by " }, ...plain(m[2]!)];
      return undefined;
    case "person.signed_in":
      if ((m = /^(\S+) ([\s\S]*)$/.exec(detail))) return [person(m[1]!), { text: " " }, ...plain(m[2]!)];
      return undefined;
    case "person.signed_out": // #1660 §5 [automapal-orcie-fe-2]: "<personId> by <actorId>"
      if ((m = /^([A-Za-z0-9_-]+) by ([A-Za-z0-9_-]+)$/.exec(detail))) return [person(m[1]!), { text: " by " }, person(m[2]!)];
      return undefined;
    case "person.removed": // Q187 [automapal-orcie-fe-2]: "<personId> (<role>) by <actorId>"
      if ((m = /^([A-Za-z0-9_-]+) \((member|viewer|owner)\) by ([A-Za-z0-9_-]+)$/.exec(detail))) return [person(m[1]!), { text: ` (${m[2]}) by ` }, person(m[3]!)];
      return undefined;
    case "google.signin_refused":
      if ((m = /^(\S+) is disabled$/.exec(detail))) return [person(m[1]!), { text: " is disabled" }];
      return undefined;
    case "person.state":
    case "person.access":
    case "access.approved":
    case "member_dm.cap_set":
      if ((m = /^([A-Za-z0-9_-]+): ([\s\S]*)$/.exec(detail))) return [person(m[1]!), { text: ": " }, ...plain(m[2]!)];
      return undefined;
    case "member.posted":
      if ((m = /^([A-Za-z0-9_-]+) in ([A-Za-z0-9_-]+)$/.exec(detail))) return [person(m[1]!), { text: " in " }, room(m[2]!)];
      return undefined;
    case "member_dm.limit_reached":
      if ((m = /^([A-Za-z0-9_-]+): ([A-Za-z0-9_-]+)$/.exec(detail))) return [person(m[1]!), { text: ": " }, agent(m[2]!)];
      return undefined;
    case "room.shared":
    case "room.peer_removed":
    case "room.agent_removed":
    case "room.shared_with_us":
    case "room.left":
    case "room.post_sent":
    case "room.post_refused":
    case "room.reply_sent":
    case "room.reply_unsent":
    case "room.agent_added":
    case "mirror.late_accept_after_delete":
    case "mirror.post_deleted": {
      const mirror = detail.startsWith("mirror ");
      let parts: DetailPart[] | undefined;
      if ((m = /^room ([A-Za-z0-9_-]+)([\s\S]*)$/.exec(detail))) parts = [{ text: "room " }, room(m[1]!), ...plain(m[2]!)];
      else if ((m = /^mirror ([A-Za-z0-9_-]+)([\s\S]*)$/.exec(detail))) parts = [{ text: "mirror " }, room(m[1]!), ...plain(m[2]!)];
      else if (kind === "room.shared_with_us" && (m = /^([\s\S]*; mirror )([A-Za-z0-9_-]+)$/.exec(detail))) parts = [...plain(m[1]!), room(m[2]!)];
      if (!parts) return undefined;
      return mirror ? applyPattern(parts, /\bagent ([A-Za-z0-9_-]+)\b/g, (a) => [{ text: "agent " }, agent(a[1]!)]) : parts;
    }
    case "owner.created":
    case "access.requested":
    case "person.signed_up":
    case "password.set":
    case "password.reset_created":
    case "access.denied":
    case "owner.two_factor_reset":
    case "owner.demoted":
    case "session.revoked":
    case "password.changed":
    case "password.reset_used":
    case "member.send_refused":
    case "member.rate_limited":
      if (ID.test(detail)) return [person(detail)];
      return undefined;
    default:
      return undefined;
  }
}

/** Replace matches in still-plain pieces, leaving already-named pieces alone. */
function applyPattern(parts: readonly DetailPart[], pattern: RegExp, replace: (m: RegExpExecArray) => DetailPart[]): DetailPart[] {
  const out: DetailPart[] = [];
  for (const part of parts) {
    if (part.title !== undefined) { out.push(part); continue; }
    const re = new RegExp(pattern.source, pattern.flags.includes("g") ? pattern.flags : `${pattern.flags}g`);
    let last = 0;
    for (let m = re.exec(part.text); m; m = re.exec(part.text)) {
      if (m[0] === "") { re.lastIndex += 1; continue; }
      if (m.index > last) out.push({ text: part.text.slice(last, m.index) });
      out.push(...replace(m));
      last = m.index + m[0].length;
    }
    if (last < part.text.length) out.push({ text: part.text.slice(last) });
  }
  return out;
}

/** Vault ids become the entry's label; a following word that is the same label (the server stores "id service") is dropped. */
function applyVault(parts: readonly DetailPart[], names: DetailNames): DetailPart[] {
  const out: DetailPart[] = [];
  for (const part of parts) {
    if (part.title !== undefined) { out.push(part); continue; }
    const text = part.text;
    const re = new RegExp(VAULT_ID.source, "g");
    let last = 0;
    for (let m = re.exec(text); m; m = re.exec(text)) {
      const name = names.vault(m[0]);
      let end = m.index + m[0].length;
      if (name && text.startsWith(` ${name}`, end)) {
        const after = text.charAt(end + 1 + name.length);
        if (after === "" || /[\s,.;:)]/.test(after)) end += 1 + name.length;
      }
      if (m.index > last) out.push({ text: text.slice(last, m.index) });
      out.push(named(m[0], name));
      last = end;
      re.lastIndex = end;
    }
    if (last < text.length) out.push({ text: text.slice(last) });
  }
  return out;
}

/**
 * Detail text split into shown words and ids kept only as title tooltips. Vault entry ids become the entry's label
 * (Passwords' row title), request #n becomes the request's question in short, and known id slots show the agent, room
 * or person name. A missing thing reads "(deleted)" in the current language.
 */
export function detailParts(kind: string, detail: string, names: DetailNames = NO_NAMES): DetailPart[] {
  if (kind.startsWith("browser.download_")) detail = downloadSizes(kind, detail);
  if (kind === "agent.profile_changed" || kind.startsWith("task.")) { const words = detailWords(kind, detail); if (words !== detail) return plain(words); }
  let parts: DetailPart[] = structuredParts(kind, detail, names) ?? plain(detail);
  if (kind === "vault.refused") {
    parts = applyPattern(parts, /\b(member|co-owner) (p_[A-Za-z0-9_-]+)\b/, (m) => [{ text: `${m[1]} ` }, named(m[2]!, names.person(m[2]!))]);
  }
  parts = applyVault(parts, names);
  const requestPattern = kind.startsWith("request.") || kind.startsWith("approval.") ? REQUEST_REF : REQUEST_REF_ONLY;
  parts = applyPattern(parts, requestPattern, (m) => {
    const id = Number(m[1]);
    const title = Number.isSafeInteger(id) ? names.request(id) : undefined;
    return [{ text: title ? shortRequestQuestion(title) : deleted(), title: `#${m[1]}` }];
  });
  return parts;
}

/**
 * #633: the server writes download sizes as raw bytes ("#3 3145728 bytes from host", or a trailing count on a saved file);
 * the owner reads them as "3.0 MB" in their language.
 */
export function downloadSizes(kind: string, detail: string): string {
  const size = (n: string) => (Number.isSafeInteger(Number(n)) ? bytesText(Number(n)) : n);
  let out = detail.replace(/^(#\d+ )(\d+) bytes\b/, (_m, head: string, n: string) => head + size(n)); // asked, allowed: only the leading size
  if (kind === "browser.download_saved") out = out.replace(/(\(file name chosen by the web page\) )(\d+)$/, (_m, head: string, n: string) => head + size(n));
  return out;
}

/** Render detail parts; only an id's replacement carries a title tooltip with the raw id. */
export function renderDetailParts(parts: readonly DetailPart[]): ReactNode {
  return parts.map((p, i) => (p.title !== undefined ? <span key={i} title={p.title}>{p.text}</span> : <span key={i}>{p.text}</span>));
}
