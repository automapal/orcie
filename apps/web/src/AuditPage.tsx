// The owner's audit log (web-ui-parity U11), from GET /api/audit: newest first, a filter by area, and Load older.
// Adapted under D38 from the earlier Orcie audit view: plain JSX and CSS classes only. `detail` is shown as text, never markup.
import { useCallback, useEffect, useState } from "react";
import { useFocusOnOpen } from "./focusOnOpen";
import { SignedOutError, type Api } from "./api";
import type { AuditEntry } from "./contract";
import { ago } from "./relativeTime";
import type { ReactNode } from "react";
import { t, useT, type TKey } from "./i18n";
import { formatDate, FULL } from "./i18n/dates";

const PAGE = 100;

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
];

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
  "vault.refused": "audit.kind.vault.refused",
};

/** Plain words for a kind; an unknown kind is shown as it is, so nothing is hidden. */
export function auditWords(kind: string): string {
  const key = Object.prototype.hasOwnProperty.call(WORDS, kind) ? WORDS[kind] : undefined;
  return key ? t(key) : kind;
}

/** Problems stand out: refusals, failures and locks. */
export function isWarning(kind: string): boolean {
  return /(refused|failed|locked|unavailable)/.test(kind);
}

export function AuditPage({ api, agentName, conversationTitle, onOpenConversation, onSignedOut, onBack, toolCalls }: {
  api: Api;
  agentName: (id: string) => string | undefined;
  conversationTitle: (id: string) => string | undefined;
  onOpenConversation: (id: string) => void;
  onSignedOut: () => void;
  onBack?: (() => void) | undefined;
  /** The tool-call feed (U11), shown on its own tab. */
  toolCalls?: ReactNode;
}) {
  const titleRef = useFocusOnOpen(); // #463: the title takes focus when the page opens
  const tr = useT();
  const [tab, setTab] = useState<"changes" | "calls">("changes");
  const [area, setArea] = useState("");
  const [entries, setEntries] = useState<AuditEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [more, setMore] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);

  const load = useCallback(async (kind: string, before: number | undefined) => {
    setLoading(true); setError(undefined);
    try {
      const page = await api.audit({ limit: PAGE, ...(before !== undefined ? { before } : {}), ...(kind ? { kind } : {}) });
      setEntries((old) => (before === undefined ? page : [...old, ...page.filter((e) => !old.some((o) => o.id === e.id))]));
      setMore(page.length === PAGE);
    } catch (e) {
      if (e instanceof SignedOutError) { onSignedOut(); return; }
      setError(t("audit.loadError"));
    } finally { setLoading(false); }
  }, [api, onSignedOut]);

  useEffect(() => { void load(area, undefined); }, [area, load]);

  return (
    <section className="admin audit-page" data-testid="audit-page" aria-label={tr("audit.title")}>
      <h1 className="org-title" ref={titleRef} tabIndex={-1} data-testid="audit-title">
        {onBack ? <button type="button" className="back" data-testid="back" onClick={onBack} aria-label={tr("audit.back")}>‹</button> : null}
        {tr("audit.title")}
      </h1>
      {toolCalls ? (
        <div className="audit-tabs" role="tablist" aria-label={tr("audit.views")}>
          <button type="button" role="tab" className="chip" data-testid="audit-tab-changes" aria-selected={tab === "changes"} aria-pressed={tab === "changes"} onClick={() => setTab("changes")}>{tr("audit.tab.changes")}</button>
          <button type="button" role="tab" className="chip" data-testid="audit-tab-calls" aria-selected={tab === "calls"} aria-pressed={tab === "calls"} onClick={() => setTab("calls")}>{tr("audit.tab.calls")}</button>
        </div>
      ) : null}
      {tab === "calls" && toolCalls ? toolCalls : <>
      <p className="admin-sub page-lead">{tr("audit.lead")}</p>
      <div className="audit-filters" role="group" aria-label={tr("audit.show")}>
        {AUDIT_AREAS.map((a) => (
          <button key={a.id || "all"} type="button" className="chip" data-testid="audit-filter" data-area={a.id} aria-pressed={area === a.id} onClick={() => setArea(a.id)}>{tr(a.label)}</button>
        ))}
      </div>
      {error ? <p className="error" role="alert" data-testid="audit-error">{error}</p> : null}
      {!loading && !error && entries.length === 0 ? <p className="admin-note" data-testid="audit-empty">{tr("audit.empty")}</p> : null}
      <ol className="audit-list">
        {entries.map((e) => {
          const agent = e.agentId ? agentName(e.agentId) ?? e.agentId : undefined;
          const conv = e.conversationId ? conversationTitle(e.conversationId) : undefined;
          return (
            <li key={e.id} className={isWarning(e.kind) ? "audit-row warn" : "audit-row"} data-testid="audit-row" data-kind={e.kind}>
              <time dateTime={e.at} title={formatDate(e.at, FULL)}>{ago(e.at)}</time>
              <span className="audit-what">
                <b>{auditWords(e.kind)}</b>
                {agent ? <span className="audit-agent"> · {agent}</span> : null}
                {e.conversationId && conv ? <> · <button type="button" className="gs-link" data-testid="audit-conversation" onClick={() => onOpenConversation(e.conversationId!)}>{conv}</button></> : null}
                {e.detail ? <small>{detailWords(e.kind, e.detail)}</small> : null}
              </span>
            </li>
          );
        })}
      </ol>
      {more ? (
        <button type="button" className="audit-more" data-testid="audit-more" disabled={loading} onClick={() => void load(area, entries[entries.length - 1]?.id)}>
          {loading ? tr("common.loading") : tr("audit.loadOlder")}
        </button>
      ) : null}
      {loading && entries.length === 0 ? <p className="admin-note">{tr("common.loading")}</p> : null}
      </>}
    </section>
  );
}

// Profile changes arrive as "fields: role, org.team, …" (server field names); the page says them the way the forms do.
const FIELD_WORDS: Readonly<Record<string, TKey>> = {
  "role": "audit.field.role",
  "description": "audit.field.description",
  "instructions": "audit.field.instructions",
  "org.team": "audit.field.org.team",
  "org.manager": "audit.field.org.manager",
  "org.responsibilities": "audit.field.org.responsibilities",
  "web=true": "audit.field.web=true",
  "web=false": "audit.field.web=false",
  "browser=true": "audit.field.browser=true",
  "browser=false": "audit.field.browser=false",
};
export function detailWords(kind: string, detail: string): string {
  if (kind !== "agent.profile_changed" || !detail.startsWith("fields: ")) return detail;
  const names = detail.slice("fields: ".length).split(",").map((f) => f.trim()).filter((f) => f && f !== "none");
  const word = (f: string) => { const key = Object.prototype.hasOwnProperty.call(FIELD_WORDS, f) ? FIELD_WORDS[f] : undefined; return key ? t(key) : f; };
  return names.length === 0 ? t("audit.nothingChanged") : t("audit.changed", { fields: names.map(word).join(t("audit.listSep")) });
}
