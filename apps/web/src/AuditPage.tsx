// The owner's audit log (web-ui-parity U11), from GET /api/audit: newest first, a filter by area, and Load older.
// Adapted under D38 from the earlier Orcie audit view: plain JSX and CSS classes only. `detail` is shown as text, never markup.
import { useCallback, useEffect, useState } from "react";
import { SignedOutError, type Api } from "./api";
import type { AuditEntry } from "./contract";
import { ago } from "./relativeTime";
import type { ReactNode } from "react";

const PAGE = 100;

/** Areas the owner can filter by; each is a kind prefix the server matches. */
export const AUDIT_AREAS: readonly { id: string; label: string }[] = [
  { id: "", label: "Everything" },
  { id: "agent.", label: "Agents" },
  { id: "hr.", label: "HR and hiring" },
  { id: "room.", label: "Rooms" },
  { id: "tool.", label: "Refused tools" },
  { id: "person.", label: "People" },
  { id: "session.", label: "Sessions" },
  { id: "2fa.", label: "Two-factor" },
  { id: "google.", label: "Google sign-in" },
  { id: "vault.", label: "Passwords" },
  { id: "codehost.", label: "Code host" },
  { id: "task.", label: "Tasks" },
  { id: "request.", label: "Requests" },
  { id: "browser.", label: "Browser" },
  { id: "file.", label: "Files" },
  { id: "external.", label: "External agents" },
  { id: "cloud.", label: "Cloud" },
];

const WORDS: Readonly<Record<string, string>> = {
  "agent.laid_off": "Agent laid off",
  "agent.profile_changed": "Agent profile changed",
  "agent.restarted": "Agent restarted",
  "agent.stopped": "Agent stopped",
  "hr.hired": "HR hired an agent",
  "hr.refused": "HR request refused",
  "hr.room_created": "HR created a room",
  "hire.refused": "Hire refused",
  "room.member_added": "Agent added to a room",
  "room.member_removed": "Agent removed from a room",
  "room.updated": "Room changed",
  "tool.refused": "Tool call refused",
  "person.signed_in": "Person signed in",
  "person.signed_up": "Person asked to join",
  "person.state": "Person approved or turned off",
  "session.revoked": "Sign-in ended",
  "2fa.enroll_started": "Two-factor set-up started",
  "2fa.enrolled": "Two-factor turned on",
  "2fa.failed": "Wrong two-factor code",
  "2fa.locked": "Two-factor locked after too many tries",
  "2fa.refused_locked": "Two-factor refused while locked",
  "2fa.passed": "Two-factor passed",
  "2fa.reset": "Two-factor reset",
  "2fa.key_unavailable": "Two-factor key unavailable",
  "google.linked": "Google account linked",
  "google.unlinked": "Google account unlinked",
  "google.link_started": "Google linking started",
  "google.link_refused": "Google linking refused",
  "google.owner_bound": "Owner's Google account bound",
  "google.signin_failed": "Google sign-in failed",
  "google.signin_refused": "Google sign-in refused",
  "settings.google_client": "Google client settings changed",
  "pause.on": "All agents paused",
  "pause.off": "All agents resumed",
  "agent.autonomy": "Agent autonomy changed",
  "agent.resources": "Agent CPU, memory or model changed",
  "agent.pause": "Agent paused",
  "agent.resume": "Agent resumed",
  "agent.limits": "Agent daily limits changed",
  "agent.sudo": "Agent sudo switched",
  "agent.contains_token": "Agent post held a live token (refused)",
  "agent.empty_turn": "Agent turn ended with no answer",
  "agent.model_reset": "Agent model reset (model not found)",
  "agent.wake": "Agent woken",
  "approval.refused": "Approval refused",
  "approval.used": "Approval used",
  "browser.help": "Agent asked for help with the browser",
  "browser.live_refused": "Live browser view refused",
  "browser.no_capacity": "No room for another browser",
  "browser.off": "Browser turned off",
  "browser.release": "Browser handed back to the agent",
  "browser.type": "Owner typed in the agent's browser",
  "cloud.keys_refused": "Cloud key list refused",
  "cloud.name_active": "Cloud address active",
  "cloud.name_changed": "Cloud address changed",
  "cloud.name_claimed": "Cloud address claimed",
  "cloud.name_refused": "Cloud address refused",
  "cloud.register_failed": "Cloud connection failed",
  "cloud.register_started": "Cloud connection started",
  "cloud.registered": "Connected to the cloud",
  "cloud.traffic_warning": "Cloud traffic warning",
  "cloud.tunnel_up": "Cloud tunnel up",
  "codehost.use": "Code-host token asked for",
  "disk.attach": "Agent disk attached",
  "disk.migrate": "Agent disk moved",
  "disk.resize": "Agent disk resized",
  "external.created": "External agent created",
  "external.deny": "External agent's denied list changed",
  "external.refused": "External agent refused",
  "external.reply": "External agent replied",
  "external.send": "Message sent to an external agent",
  "external.token_issued": "External agent token issued",
  "external.token_revoked": "External agent token revoked",
  "file.fetched": "Agent opened a file",
  "file.refused": "File refused to an agent",
  "file.shared": "Agent shared a file",
  "hr.plan": "HR proposed a plan",
  "member.budget_exhausted": "Member's daily budget used up",
  "member.posted": "Member posted",
  "member.rate_limited": "Member slowed down (too many posts)",
  "member.send_refused": "Member post refused",
  "model.call": "Model call",
  "person.access": "Person's access changed",
  "provider.signed_in": "Provider signed in",
  "provider.signed_out": "Provider signed out",
  "provider.signin_failed": "Provider sign-in failed",
  "provider.signin_started": "Provider sign-in started",
  "reminder.cancelled": "Reminder cancelled",
  "request.answered": "Request answered",
  "request.asked": "Agent asked the owner",
  "request.dismissed": "Request dismissed",
  "request.expired": "Request expired",
  "request.refused": "Request refused",
  "request.snoozed": "Request snoozed",
  "request.tainted": "Request asked again from an untrusted turn",
  "signin.public": "Signed in from the public address",
  "signin.public_link": "One-time public sign-in link made",
  "task.created": "Task added",
  "task.refused": "Task refused (autonomy off)",
  "task.started": "Task started",
  "task.cancel": "Task cancelled by the owner",
  "task.approve": "Task approved by the owner",
  "task.retry": "Task retried by the owner",
  "turn.abandoned": "Agent turn given up",
  "turn.retry": "Agent turn retried",
  "vault.created": "Password added",
  "vault.egress_refused": "Tool refused: password in reach",
  "vault.fill": "Agent signed in with a password",
  "vault.get": "Agent read a password",
  "vault.grants": "Password sharing changed",
  "vault.grants_removed": "Password sharing removed on lay-off",
  "vault.list": "Agent listed its passwords",
  "vault.off": "Passwords closed to an agent",
  "vault.redacted": "Password hidden from a reply",
  "vault.redacted_ungranted": "Unshared password hidden from a reply",
  "vault.removed": "Password removed",
  "vault.turn_stopped": "Agent turn stopped (another signed in)",
  "vault.updated": "Password changed",
  "vault.refused": "Password action refused",
};

/** Plain words for a kind; an unknown kind is shown as it is, so nothing is hidden. */
export function auditWords(kind: string): string {
  return WORDS[kind] ?? kind;
}

/** Problems stand out: refusals, failures and locks. */
export function isWarning(kind: string): boolean {
  return /(refused|failed|locked|unavailable|abandoned|exhausted|rate_limited|contains_token|traffic_warning)/.test(kind);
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
      setError("Could not load the audit log. Try again.");
    } finally { setLoading(false); }
  }, [api, onSignedOut]);

  useEffect(() => { void load(area, undefined); }, [area, load]);

  return (
    <section className="admin audit-page" data-testid="audit-page" aria-label="Audit log">
      <h1 className="org-title">
        {onBack ? <button type="button" className="back" data-testid="back" onClick={onBack} aria-label="Back to conversations">‹</button> : null}
        Audit log
      </h1>
      {toolCalls ? (
        <div className="audit-tabs" role="tablist" aria-label="Audit log views">
          <button type="button" role="tab" className="chip" data-testid="audit-tab-changes" aria-selected={tab === "changes"} aria-pressed={tab === "changes"} onClick={() => setTab("changes")}>Changes</button>
          <button type="button" role="tab" className="chip" data-testid="audit-tab-calls" aria-selected={tab === "calls"} aria-pressed={tab === "calls"} onClick={() => setTab("calls")}>Tool calls</button>
        </div>
      ) : null}
      {tab === "calls" && toolCalls ? toolCalls : <>
      <p className="admin-sub page-lead">Everything that changed who can do what: hiring, lay-offs, rooms, sign-ins, two-factor, passwords, tasks, requests, and tool calls the platform refused. Newest first.</p>
      {/* One drop-down, not a chip per area: 17 chips took five rows on a phone before the first entry (UI review 2). */}
      <label className="audit-filters">
        <span>Show</span>
        <select data-testid="audit-filter" value={area} onChange={(e) => setArea(e.target.value)}>
          {AUDIT_AREAS.map((a) => <option key={a.id || "all"} value={a.id}>{a.label}</option>)}
        </select>
      </label>
      {error ? <p className="error" role="alert" data-testid="audit-error">{error}</p> : null}
      {!loading && !error && entries.length === 0 ? <p className="admin-note" data-testid="audit-empty">Nothing recorded here yet.</p> : null}
      <ol className="audit-list">
        {entries.map((e) => {
          const agent = e.agentId ? agentName(e.agentId) ?? e.agentId : undefined;
          const conv = e.conversationId ? conversationTitle(e.conversationId) : undefined;
          return (
            <li key={e.id} className={isWarning(e.kind) ? "audit-row warn" : "audit-row"} data-testid="audit-row" data-kind={e.kind}>
              <time dateTime={e.at} title={new Date(e.at).toLocaleString()}>{ago(e.at)}</time>
              <span className="audit-what">
                <b>{auditWords(e.kind)}</b>
                {agent ? <span className="audit-agent"> · {agent}</span> : null}
                {e.conversationId && conv ? <> · <button type="button" className="gs-link" data-testid="audit-conversation" onClick={() => onOpenConversation(e.conversationId!)}>{conv}</button></> : null}
                {e.detail && detailWords(e.kind, e.detail) ? <small>{detailWords(e.kind, e.detail)}</small> : null}
              </span>
            </li>
          );
        })}
      </ol>
      {more ? (
        <button type="button" className="audit-more" data-testid="audit-more" disabled={loading} onClick={() => void load(area, entries[entries.length - 1]?.id)}>
          {loading ? "Loading…" : "Load older"}
        </button>
      ) : null}
      {loading && entries.length === 0 ? <p className="admin-note">Loading…</p> : null}
      </>}
    </section>
  );
}

// Profile changes arrive as "fields: role, org.team, …" (server field names); the page says them the way the forms do.
const FIELD_WORDS: Readonly<Record<string, string>> = {
  role: "role", description: "short description", instructions: "standing instructions",
  "org.team": "team", "org.manager": "manager", "org.responsibilities": "responsibilities",
  "web=true": "web access on", "web=false": "web access off", "browser=true": "browser on", "browser=false": "browser off",
};
// Task rows carry the task id first ("t-… source user", "t-… attempt 2"); the id means nothing on this page.
const TASK_ID = /^t-[A-Za-z0-9_-]+\s*/;
export function detailWords(kind: string, detail: string): string {
  if (kind.startsWith("task.") && TASK_ID.test(detail)) {
    const rest = detail.replace(TASK_ID, "");
    if (kind === "task.created") {
      const by = /\bsource user\b/.test(rest) ? "Added by you" : /\bsource agent\b/.test(rest) ? "Added by the agent" : "";
      return [by, /\bheld\b/.test(rest) ? "waiting for your approval" : ""].filter(Boolean).join(", ");
    }
    const attempt = /^attempt (\d+)$/.exec(rest);
    return attempt ? `Attempt ${attempt[1]}` : rest;
  }
  if (kind !== "agent.profile_changed" || !detail.startsWith("fields: ")) return detail;
  const names = detail.slice("fields: ".length).split(",").map((f) => f.trim()).filter((f) => f && f !== "none");
  return names.length === 0 ? "Nothing changed" : `Changed: ${names.map((f) => FIELD_WORDS[f] ?? f).join(", ")}`;
}
