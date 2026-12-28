// Needs you (web-ui-parity U6, spec 05): what agents asked the owner, with answer buttons, plus overdue promises. Adapted under
// D38 from the earlier Orcie "Requests from agents" dialog and its request cards: plain JSX and CSS classes only. All request
// text is the agent's, so it is shown as plain text. A tainted request is labelled, and an approval gets a warning by Approve.
import { useCallback, useEffect, useId, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import type { PasswordAsk } from "./PasswordsPage";
import { useFocusAfter, type FocusTo } from "./focusAfter";
import { ApiError, SignedOutError, type Api } from "./api";
import { Avatar } from "./Avatar";
import { REQUEST_LIMITS, type PromiseView, type RequestMcp, type RequestView } from "./contract";
import { ago, until } from "./relativeTime";
import { AccessRequests } from "./AccessRequests";
import { SecurityNotices } from "./SecurityNotices";
import { UpdateNotice } from "./UpdateNotice";
import { IncomingInvites } from "./PeerInvites";
import { PendingRoomRequests } from "./RoomApply";
import { t, useT, type TKey, type TVars } from "./i18n";
import { lanPowerText } from "./notEncrypted";
import { bytesText } from "./exportImport";
import { isCannotSend } from "./ProfileHistory";
import { Todos } from "./Todos";

export type NeedsTab = "open" | "snoozed" | "fyi" | "history";
const TABS: readonly { id: NeedsTab; key: TKey }[] = [
  { id: "open", key: "needs.tab.open" }, { id: "snoozed", key: "needs.tab.snoozed" }, { id: "fyi", key: "needs.tab.fyi" }, { id: "history", key: "needs.tab.history" },
];
const SNOOZES: readonly { minutes: number; key: TKey }[] = [{ minutes: 60, key: "needs.snooze.1h" }, { minutes: 240, key: "needs.snooze.4h" }, { minutes: 1440, key: "needs.snooze.1d" }, { minutes: 10080, key: "needs.snooze.1w" }];
const KIND_KEY: Readonly<Record<RequestView["kind"], TKey>> = {
  password: "needs.kind.password", approval: "needs.kind.approval", fyi: "needs.kind.fyi", decision: "needs.kind.decision", input: "needs.kind.input",
};

export function needsErrorText(e: unknown): string {
  // #671 [automapal-orcie-fe-2]: an answer over the home-network address is owner power (403 lan_owner_power): say why and where instead.
  const lan = lanPowerText(e); if (lan !== undefined) return lan;
  if (e instanceof ApiError) {
    if (e.status === 409) return t("needs.err.closed");
    if (e.status === 404) return t("needs.err.gone");
    if (e.status === 501) return t("needs.err.unsupported");
    if (e.status === 400) return t("needs.err.refused");
    // #1317 [automapal-orcie-fe-3]: a manager answering an approval or a password request; those stay the owner's.
    if (e.status === 403 && e.code === "owner_only_request") return t("needs.err.ownerOnly");
    // #1363 QA-1 [automapal-orcie-fe-3]: a manager the owner made read-only (canSend false) is refused every answer, snooze and dismiss.
    if (isCannotSend(e)) return t("needs.err.readOnly");
  }
  return t("needs.err.generic");
}

/**
 * #1317 [automapal-orcie-fe-3]: who is reading Needs you. The owner by default; `member` is a manager, `meId` their person id, so
 * an answer a manager gave (`answeredByMember`) is said as theirs, the owner's, or another manager's. `personName` names a manager
 * for the owner when the org's people are known.
 */
export type NeedsViewer = {
  member?: boolean; meId?: string | undefined; personName?: ((id: string) => string | undefined) | undefined;
  /** False for a conversation the reader can't open (a manager isn't in the owner's chat with the agent): no Open conversation. */
  canOpen?: ((conversationId: string) => boolean) | undefined;
  /** A manager who can't post (canSend false): the requests are read, nothing on them is offered, and the page says why. */
  readOnly?: boolean | undefined;
};

/** What was answered, in words: "You ..." when the reader gave the answer, otherwise what it was and who gave it (#1317). */
export function answerWords(r: RequestView, viewer: NeedsViewer = {}): string {
  if (r.kind === "password" && r.state === "answered") return t("needs.answer.password");
  if (!r.answer) return r.state === "dismissed" ? t("needs.answer.dismissed") : r.state === "expired" ? t("needs.answer.expired") : "";
  const by = r.answeredByMember;
  const mine = viewer.member ? by !== undefined && by === viewer.meId : by === undefined;
  const who = mine ? undefined
    : viewer.member ? (by === undefined ? t("needs.by.owner") : t("needs.by.otherManager"))
      : (viewer.personName?.(by!) ?? t("needs.by.manager"));
  const said = (k: TKey, n: TKey, v?: TVars) => (who === undefined ? t(k, v) : t("needs.answer.by", { what: t(n, v), who }));
  if ("text" in r.answer) return said("needs.answer.wrote", "needs.answer.n.wrote", { text: r.answer.text });
  const o = r.options?.[r.answer.option];
  if (r.kind === "approval") return r.answer.option === 0 ? said("needs.answer.approved", "needs.answer.n.approved") : said("needs.answer.denied", "needs.answer.n.denied");
  // #645: the number is 1-based, the same "option N" as the answer message in the chat, so the two can be matched. [automapal-orcie-fe-3]
  const n = r.answer.option + 1;
  return o === undefined ? said("needs.answer.chose", "needs.answer.n.chose", { n }) : said("needs.answer.choseLabel", "needs.answer.n.choseLabel", { n, label: o });
}

/** #1317 [automapal-orcie-fe-3]: approval and password requests stay the owner's, so a manager is never offered them. */
export const MEMBER_KINDS: ReadonlySet<RequestView["kind"]> = new Set(["decision", "input", "fyi"]);

export function NeedsPage({ api, agents, rooms = [], changes, accessChanges = 0, onAccessCount, noticesChanges = 0, onNoticesCount, invitesChanges = 0, roomPendingChanges = 0, onInvitesCount, onRoomRequestsCount, onOpenConversation, onAddPassword, onSignedOut, onBack, onCount, viewer, onTodosCount, todosChanges = 0, requests = true }: {
  api: Api;
  agents: readonly { id: string; name: string }[];
  /** For the grants picker on an access request (D78). */
  rooms?: readonly { id: string; title: string }[];
  /** Bumps on every `access` stream event. */
  accessChanges?: number;
  /** D98: bumps on every `invites` event; the incoming invite cards refetch. */
  invitesChanges?: number;
  /** C4 r2: bumps on every `room_pending` event; the room request list refetches. */
  roomPendingChanges?: number;
  onInvitesCount?: ((waiting: number) => void) | undefined;
  onRoomRequestsCount?: ((waiting: number) => void) | undefined;
  onAccessCount?: ((waiting: number) => void) | undefined;
  /** D94: bumps on every `notices` stream event; the security notices show (and report their count) when this is given. */
  noticesChanges?: number;
  onNoticesCount?: ((open: number) => void) | undefined;
  /** Bumps on every `request` stream event, so the list reloads. */
  changes: number;
  onOpenConversation: (id: string) => void;
  /** D122: a password request opens Passwords with the site and the agent; nothing is saved until the owner confirms there. */
  onAddPassword?: ((r: PasswordAsk) => void) | undefined;
  onSignedOut: () => void;
  onBack?: (() => void) | undefined;
  onCount: (openCount: number) => void;
  /** #1317 [automapal-orcie-fe-3]: a manager's view: only their agents' decision, input and fyi requests, and whose answer it was. */
  viewer?: NeedsViewer | undefined;
  /** #1669 [automapal-orcie-fe-2]: the reader's to-dos show (and report their count) when this is given. */
  onTodosCount?: ((open: number) => void) | undefined;
  /** #1669: bumps when the to-dos may have changed (a resync); the list also reads itself once a minute. */
  todosChanges?: number;
  /** #1669: false for a member who answers no requests but has to-dos: the page shows only the to-dos and reads no requests. */
  requests?: boolean;
}) {
  const tr = useT();
  const [todosOpen, setTodosOpen] = useState(0);
  const reportTodos = useCallback((n: number) => { setTodosOpen(n); onTodosCount?.(n); }, [onTodosCount]);
  const [waiting, setWaiting] = useState(0);
  // D94: open security notices; while there are any, the page doesn't say nothing needs the owner.
  const [noticesOpen, setNoticesOpen] = useState(0);
  const [invitesOpen, setInvitesOpen] = useState(0);
  const [roomReqOpen, setRoomReqOpen] = useState(0);
  const reportInvites = useCallback((n: number) => { setInvitesOpen(n); onInvitesCount?.(n); }, [onInvitesCount]);
  useEffect(() => { onRoomRequestsCount?.(roomReqOpen); }, [roomReqOpen, onRoomRequestsCount]);
  const reportNotices = useCallback((n: number) => { setNoticesOpen(n); onNoticesCount?.(n); }, [onNoticesCount]);
  const [tab, setTab] = useState<NeedsTab>("open");
  const [list, setList] = useState<RequestView[]>([]);
  const [overdue, setOverdue] = useState<PromiseView[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | undefined>(undefined);
  const name = (id: string) => agents.find((a) => a.id === id)?.name ?? id;

  const focusAfter = useFocusAfter();
  // Needs a11y [automapal-orcie-frontend]: only the newest read is shown, so a slow read of a tab left behind never fills the one
  // now selected (or moves focus there).
  const loadSeq = useRef(0);
  // Lead review of #1025: the focus move after an answer belongs to whichever read of that tab is shown. Answering sends a change
  // event, whose newer read would otherwise win and drop it, leaving focus on the page. A read of another tab drops it.
  const pendingSeen = useRef<{ t: NeedsTab; seen: (rows: readonly RequestView[] | undefined) => void } | undefined>(undefined);
  /** `seen` hears the reloaded rows (undefined when they couldn't be read) just before they are shown. */
  const load = useCallback(async (t: NeedsTab, seen?: (rows: readonly RequestView[] | undefined) => void) => {
    const mine = ++loadSeq.current;
    const current = () => mine === loadSeq.current;
    if (seen) pendingSeen.current = { t, seen };
    else if (pendingSeen.current?.t !== t) pendingSeen.current = undefined;
    const takeSeen = () => { const p = pendingSeen.current; pendingSeen.current = undefined; return p?.t === t ? p.seen : undefined; };
    setError(undefined);
    try {
      const r = await api.requests({ state: t });
      if (!current()) return;
      // #1317 [automapal-orcie-fe-3]: the server lists a manager's approval and password requests too (and counts them); they are
      // left out here, and the count is the open ones that are left, so the badge never points at something they can't answer.
      const rows = viewer?.member ? r.requests.filter((q) => MEMBER_KINDS.has(q.kind)) : r.requests;
      takeSeen()?.(rows); setList(rows);
      if (!viewer?.member) onCount(r.openCount); else if (t === "open") onCount(rows.length);
    } catch (e) {
      if (e instanceof SignedOutError) { onSignedOut(); return; }
      if (!current()) return;
      takeSeen()?.(undefined); setError(needsErrorText(e)); setList([]);
    } finally { if (current()) setLoading(false); }
    // #1317 [automapal-orcie-fe-3]: promises are the owner's to read; a manager's page has none.
    if (t === "open" && !viewer?.member) {
      let rows: PromiseView[] = [];
      try { rows = (await api.promises({})).filter((p) => p.overdue); } catch { rows = []; }
      if (current()) setOverdue(rows);
    }
  }, [api, onSignedOut, onCount, viewer?.member]);
  useEffect(() => { if (!requests) return; setLoading(true); void load(tab); }, [tab, changes, load, requests]);

  /**
   * #857 [automapal-orcie-fe-4]: `answered` is the card just answered, whose options go away. If the card is still listed
   * (History), focus goes to its answer line; if it left the tab (Open, Snoozed), to the next card's first control, then the
   * card before it, then the empty note, or the selected tab when the list couldn't be read. Set before the reloaded list
   * renders, so that render moves it. On an error the card keeps the focus itself.
   */
  // #334 [automapal-orcie-fe-2]: what the last answer did, said in a live region that is always there, since the answered card
  // usually leaves the list and takes its buttons with it.
  const [said, setSaid] = useState("");
  useEffect(() => { setSaid(""); }, [tab]);
  // #1363 QA-1 [automapal-orcie-fe-3]: a manager refused with 403 cannot_send turns read-only too, like one who arrived without send
  // rights; the session check in App catches up later.
  const [refusedSend, setRefusedSend] = useState(false);
  const viewOnly = !!viewer?.member && (!!viewer.readOnly || refusedSend);
  const readOnlyId = useId();
  async function act(f: () => Promise<RequestView | undefined>, answered?: number, done?: string): Promise<string | undefined> {
    const before = list;
    const seen = answered === undefined ? undefined : (rows: readonly RequestView[] | undefined) => focusAfter(focusAfterAnswer(answered, before, rows, tab));
    setSaid("");
    try { await f(); if (done) setSaid(done); await load(tab, seen); return undefined; }
    catch (e) { if (e instanceof SignedOutError) { onSignedOut(); return undefined; } if (viewer?.member && isCannotSend(e)) setRefusedSend(true); return needsErrorText(e); }
  }

  const ids = useId();
  function onTabKey(e: KeyboardEvent<HTMLDivElement>) {
    const at = TABS.findIndex((t) => t.id === tab);
    const to = e.key === "ArrowRight" ? (at + 1) % TABS.length : e.key === "ArrowLeft" ? (at - 1 + TABS.length) % TABS.length
      : e.key === "Home" ? 0 : e.key === "End" ? TABS.length - 1 : -1;
    if (to < 0) return;
    e.preventDefault();
    const next = TABS[to]?.id ?? tab;
    setTab(next);
    document.getElementById(`${ids}-tab-${next}`)?.focus();
  }

  return (
    <section className="admin needs-page" data-testid="needs-page" aria-label={tr("needs.title")}>
      {/* #470 [automapal-orcie-fe-4]: Back sits beside the heading, not in it, so the heading's name is only its title. */}
      <div className="page-head">
        {onBack ? <button type="button" className="back" data-testid="back" onClick={onBack} aria-label={tr("gs.back")}>‹</button> : null}
        <h1>{tr("needs.title")}</h1>
      </div>
      <p className="admin-sub page-lead">{tr(!requests ? "needs.lead.todos" : viewer?.member ? "needs.lead.member" : "needs.lead")}</p>
      {viewOnly ? <p className="admin-note" id={readOnlyId} data-testid="needs-read-only">{tr("needs.readOnly")}</p> : null}
      {onTodosCount ? <Todos api={api} changes={todosChanges} onCount={reportTodos} onOpenConversation={onOpenConversation} onSignedOut={onSignedOut} /> : null}
      {!requests ? null : <>
      {/* #285 [automapal-orcie-fe-3]: an ARIA tab list: one tab stop (the selected tab), arrows and Home/End move and select, and the
          tab controls the panel below. No aria-pressed: it isn't allowed on a tab, and aria-selected already says which one. */}
      <div className="audit-filters" role="tablist" aria-label={tr("needs.tabs")} onKeyDown={onTabKey}>
        {TABS.map((t) => (
          <button key={t.id} type="button" role="tab" className="chip" id={`${ids}-tab-${t.id}`} aria-controls={`${ids}-panel`} tabIndex={tab === t.id ? 0 : -1}
            data-testid="needs-tab" data-tab={t.id} aria-selected={tab === t.id} onClick={() => setTab(t.id)}>{tr(t.key)}</button>
        ))}
      </div>
      <div role="tabpanel" id={`${ids}-panel`} aria-labelledby={`${ids}-tab-${tab}`} data-testid="needs-panel" tabIndex={0} aria-busy={loading || undefined}>
      {tab === "open" && onInvitesCount ? <IncomingInvites api={api} publicAddress={api.publicAddress} changes={invitesChanges} onCount={reportInvites} onSignedOut={onSignedOut} /> : null}
      {tab === "open" && onInvitesCount ? <PendingRoomRequests api={api} changes={roomPendingChanges} onCount={setRoomReqOpen} onSignedOut={onSignedOut} /> : null}
      {tab === "open" && onAccessCount ? <AccessRequests api={api} rooms={rooms} changes={accessChanges} onCount={(n) => { setWaiting(n); onAccessCount(n); }} onSignedOut={onSignedOut} /> : null}
      {/* D121: shown with the owner's other notices; not counted in the badge, since nothing is waiting on an answer. */}
      {tab === "open" && onNoticesCount ? <UpdateNotice api={api} onSignedOut={onSignedOut} /> : null}
      {tab === "open" && onNoticesCount ? <SecurityNotices api={api} lan={api.lanListener} changes={noticesChanges} rooms={rooms} agents={agents} onCount={reportNotices} onOpenConversation={onOpenConversation} onSignedOut={onSignedOut} /> : null}
      {error ? <p className="error" role="alert" data-testid="needs-error">{error}</p> : null}
      <p className="sr-only" role="status" data-testid="needs-status">{said}</p>
      {!loading && !error && list.length === 0 ? <p className="admin-note" data-testid="needs-empty" tabIndex={-1}>{tab === "open" ? (waiting > 0 || noticesOpen > 0 || invitesOpen > 0 || roomReqOpen > 0 || todosOpen > 0 ? tr("needs.empty.else") : tr("needs.empty.none")) : tr("needs.empty.here")}</p> : null}
      <ol className="needs-list">
        {list.map((r) => <RequestCard key={r.id} r={r} viewer={viewer} viewOnly={viewOnly ? readOnlyId : undefined} agentName={name(r.agentId)} onOpenConversation={onOpenConversation} onAddPassword={onAddPassword} act={act} api={api} />)}
      </ol>
      {tab === "open" && overdue.length > 0 ? (
        <>
          <h2 className="plans-h">{tr("needs.overdue")}</h2>
          <ol className="needs-list" data-testid="needs-overdue">
            {overdue.map((p) => (
              <li key={p.id} className="req-card overdue" data-testid="needs-promise">
                <div className="req-head"><Avatar name={name(p.agentId)} size="sm" /><b>{name(p.agentId)}</b><span className="req-meta">{p.dueAt ? tr("needs.promised.due", { when: ago(p.dueAt) }) : tr("needs.promised")}</span></div>
                <p className="req-title">{p.text}</p>
              </li>
            ))}
          </ol>
        </>
      ) : null}
      </div>
      </>}
    </section>
  );
}

/** A card's first control, or the card's answer line once it is closed. */
function cardFocus(r: RequestView): FocusTo {
  const open = r.state === "open" || r.state === "snoozed";
  const testid = !open ? "request-answer"
    : r.kind !== "fyi" && r.kind !== "password" && (r.options?.length ?? 0) > 0 ? "request-option"
      : r.kind === "input" || r.kind === "decision" ? "request-text" : "request-dismiss";
  return { testid, rowTestid: "request-card", row: String(r.id), rowAttr: "id" };
}

/** #857 [automapal-orcie-fe-4]: where focus goes once request `id` is answered and the tab reloaded as `rows`. */
export function focusAfterAnswer(id: number, before: readonly RequestView[], rows: readonly RequestView[] | undefined, tab: NeedsTab): FocusTo {
  if (rows === undefined) return { testid: "needs-tab", rowTestid: "needs-tab", row: tab, rowAttr: "tab" };
  const same = rows.find((r) => r.id === id);
  if (same) return cardFocus(same);
  const at = before.findIndex((r) => r.id === id);
  const shown = new Set(rows.map((r) => r.id));
  const next = before.slice(at + 1).find((r) => shown.has(r.id)) ?? [...before.slice(0, Math.max(at, 0))].reverse().find((r) => shown.has(r.id));
  const card = next ? rows.find((r) => r.id === next.id) : rows[Math.min(Math.max(at, 0), rows.length - 1)];
  return card ? cardFocus(card) : { testid: "needs-empty" };
}

/**
 * #633 [automapal-orcie-fe-2]: a big-download approval said in the owner's language from the server's facts; the address is the
 * approval's action ("download <url>"). Anything else, or a request without the facts, keeps its own title and body. All plain text.
 */
export function requestText(r: RequestView, agentName: string, tr: (k: TKey, v?: TVars) => string): { title: string; body?: string } {
  // #1605 [automapal-orcie-frontend]: a connector write-tool ask (#1604) is said from its facts too; the call itself is shown by McpAsk.
  const m = r.kind === "approval" ? r.mcp : undefined;
  if (m) return { title: tr("needs.mcp.title", { agent: agentName, tool: m.tool, server: m.server }), body: tr("needs.mcp.body", { agent: agentName }) };
  const d = r.kind === "approval" ? r.download : undefined;
  if (!d) return { title: r.title, ...(r.body ? { body: r.body } : {}) };
  const size = d.bytes !== undefined ? bytesText(d.bytes) : tr("needs.download.sizeUnknown");
  const url = r.action?.startsWith("download ") ? r.action.slice("download ".length).slice(0, 1500) : "";
  const body = url ? tr("needs.download.body", { agent: agentName, cap: d.capMb, url, limit: d.limitMb }) : tr("needs.download.bodyNoUrl", { agent: agentName, cap: d.capMb, limit: d.limitMb });
  return { title: tr("needs.download.title", { name: d.name, size, host: d.host }), body };
}

/**
 * #1605 [automapal-orcie-frontend] (agent-skills-mcp.md §10.2 slice 6): the connector write-tool call an approval asks about, from
 * RequestView.mcp: server, tool, label and the arguments as the server sent them (cut at 4 KB, said when cut), and who was behind
 * the turn. All of it is the tool's or the agent's text, so it is shown as plain text only.
 */
export function McpAsk({ m, viewer = {} }: { m: RequestMcp; viewer?: NeedsViewer | undefined }) {
  const tr = useT();
  // QA-1 [automapal-orcie-frontend]: triggeredBy holds person ids ("owner" for the owner), so each is named: "you" for the
  // reader's own id, "the owner" for a manager reading, a known person by name, else a neutral "a person"; never the raw id.
  const me = viewer.member ? viewer.meId : "owner";
  const who = (id: string) => (id === me ? tr("needs.mcp.you") : id === "owner" ? tr("needs.by.owner") : viewer.personName?.(id) ?? tr("needs.mcp.someone"));
  const people = [...new Set((m.triggeredBy ?? []).map(who))].join(tr("common.listSep")); // [automapal-orcie-fe-3] "、" in zh-CN (#7219)
  return (
    <div className="req-action req-mcp" data-testid="request-mcp">
      <dl className="req-mcp-facts">
        <dt>{tr("needs.mcp.server")}</dt><dd data-testid="request-mcp-server">{m.server}</dd>
        <dt>{tr("needs.mcp.tool")}</dt><dd data-testid="request-mcp-tool">{m.tool}</dd>
        <dt>{tr("needs.mcp.label")}</dt><dd data-testid="request-mcp-label">{m.label === "write" ? tr("needs.mcp.write") : m.label}</dd>
      </dl>
      <span>{tr("needs.mcp.args")}</span>
      <code data-testid="request-mcp-args">{m.args}</code>
      {m.argsTruncated ? <span className="req-meta" data-testid="request-mcp-truncated">{tr("needs.mcp.truncated")}</span> : null}
      {m.triggeredBy?.length ? <span className="req-meta" data-testid="request-mcp-by">{tr("needs.mcp.by", { people })}</span> : null}
    </div>
  );
}

function RequestCard({ r, viewer, viewOnly, agentName, onOpenConversation, onAddPassword, act, api }: {
  r: RequestView; viewer?: NeedsViewer | undefined;
  /** #1363: the id of the page's read-only note when the reader can't answer; every action is aria-disabled and described by it. */
  viewOnly?: string | undefined;
  agentName: string; onOpenConversation: (id: string) => void; api: Api; onAddPassword?: ((r: PasswordAsk) => void) | undefined;
  act: (f: () => Promise<RequestView | undefined>, answered?: number, done?: string) => Promise<string | undefined>;
}) {
  const tr = useT();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);
  const [text, setText] = useState("");
  const [snooze, setSnooze] = useState(false);
  /** A tainted approval needs a second click: the first turns Approve into "Approve anyway" (QA on c764030). */
  // The first click arms the card as it reads now; if it is reloaded with anything different, the first click is needed
  // again. Derived, not reset by an effect: a mount effect that hadn't run yet could clear the armed state after the first
  // click (CI run 47476261080, needs.test.tsx).
  const cardKey = JSON.stringify([r.action, r.title, r.body, r.state]);
  const [armedFor, setArmedFor] = useState<string | undefined>(undefined);
  const confirmApprove = armedFor === cardKey;
  const setConfirmApprove = (on: boolean) => setArmedFor(on ? cardKey : undefined);
  const open = r.state === "open" || r.state === "snoozed";
  const focusAfter = useFocusAfter();
  /** #857 [automapal-orcie-fe-4]: `back` set for an answer, a dismiss or a snooze. The page moves focus on success (this card
   * may leave the list); on an error focus goes back to what was used, set before the busy flag clears so the render that
   * follows moves it. */
  // #334 [automapal-orcie-fe-2]: busy buttons are aria-disabled, not disabled, so the one pressed keeps focus while the answer is
  // sent; this ref turns back a second press in the same tick, before `busy` has rendered.
  const going = useRef(false);
  const held = () => busy || going.current || viewOnly !== undefined;
  const off = busy || viewOnly !== undefined;
  async function run(f: () => Promise<RequestView | undefined>, back: FocusTo | undefined, done: string) {
    if (held()) return;
    going.current = true;
    setBusy(true); setError(undefined);
    let err: string | undefined;
    try { err = await act(f, back ? r.id : undefined, done); } finally { going.current = false; }
    if (back && err) focusAfter(back);
    setBusy(false); if (err) setError(err);
  }
  const answer = (f: () => Promise<RequestView | undefined>, back: FocusTo, done: string = tr("needs.done.answered", { id: r.id })) => void run(f, back, done);
  /** #334: Escape leaves the snooze choices, or takes back a first press on a tainted Approve; nothing while an answer is sent. */
  function onCardKey(e: KeyboardEvent<HTMLElement>) {
    if (e.key !== "Escape" || e.defaultPrevented || !(snooze || confirmApprove)) return;
    e.preventDefault(); e.stopPropagation();
    if (held()) return;
    if (snooze) { setSnooze(false); focusAfter(here("request-snooze")); } else setConfirmApprove(false);
  }
  const here = (testid: string): FocusTo => ({ testid, rowTestid: "request-card", row: String(r.id), rowAttr: "id" });
  function sendText(e: FormEvent) {
    e.preventDefault();
    const t = text.trim();
    if (t && t.length <= REQUEST_LIMITS.answerTextMax) answer(() => api.answerRequest(r.id, { text: t }), { testid: "request-text", rowTestid: "request-card", row: String(r.id), rowAttr: "id" });
  }
  const canText = open && (r.kind === "input" || r.kind === "decision");
  const said = requestText(r, agentName, tr);
  // Needs a11y [automapal-orcie-frontend]: every card has the same Open conversation, Dismiss, Snooze (and Approve, Deny) buttons,
  // so each is described by who asked and what; a tainted Approve also by its warning.
  const cid = useId();
  // #252 [automapal-orcie-frontend]: after a refusal, focus is back on the pressed button; the refusal describes it (and the
  // card's other buttons) too, so moving back to one later still says why.
  const about = `${cid}-who ${cid}-title${error ? ` ${cid}-error` : ""}${viewOnly ? ` ${viewOnly}` : ""}`;
  const textLabel = r.kind === "decision" ? tr("needs.text.own") : tr("needs.text.yours");
  return (
    <li className={`req-card urg-${r.urgency}${r.tainted ? " tainted" : ""}`} data-testid="request-card" data-id={r.id} data-kind={r.kind} data-state={r.state} onKeyDown={onCardKey}>
      <div className="req-head">
        <Avatar name={agentName} size="sm" />
        <b id={`${cid}-who`}>{agentName}</b>
        <span className="req-meta">
          #{r.id} · {tr(KIND_KEY[r.kind])} · {ago(r.createdAt)}
          {r.urgency === "high" ? <span className="req-urgent" data-testid="request-urgent"> · {tr("needs.urgent")}</span> : null}
        </span>
        {viewer?.canOpen?.(r.conversationId) === false ? null : <button type="button" className="gs-link" data-testid="request-conversation" aria-describedby={about} onClick={() => onOpenConversation(r.conversationId)}>{tr("needs.openConversation")}</button>}
      </div>
      {r.tainted ? <p className="req-taint" data-testid="request-tainted">{tr("needs.tainted")}</p> : null}
      <p className="req-title" id={`${cid}-title`} data-testid="request-title">{said.title}</p>
      {said.body ? <p className="req-body" data-testid="request-body">{said.body}</p> : null}
      {r.kind === "password" && r.site ? (
        <div className="req-action req-site"><span>{tr("needs.site", { name: agentName })}</span><code data-testid="request-site">{r.site}</code></div>
      ) : null}
      {r.kind === "password" && r.site && open && onAddPassword ? (
        <div className="req-options">
          <button type="button" className="primary" data-testid="request-add-password" aria-describedby={about} onClick={() => onAddPassword({ requestId: r.id, site: r.site!, agentId: r.agentId })}>{tr("needs.addPassword")}</button>
          <span className="req-meta">{tr("needs.addPassword.note")}</span>
        </div>
      ) : null}
      {r.kind === "approval" && r.mcp ? <McpAsk m={r.mcp} viewer={viewer} /> : null}
      {r.kind === "approval" && r.action ? (
        <div className="req-action"><span>{tr("needs.wantsTo")}</span><code data-testid="request-action">{r.action}</code></div>
      ) : null}
      {r.state === "snoozed" && r.snoozedUntil ? <p className="req-meta">{tr("needs.snoozedBack", { when: until(r.snoozedUntil) })}</p> : null}
      {r.kind === "approval" && r.expiresAt && open ? <p className="req-meta">{tr("needs.expires", { when: until(r.expiresAt) })}</p> : null}
      {!open ? <p className="req-answer" data-testid="request-answer" tabIndex={-1}>{answerWords(r, viewer)}{r.grant ? ` · ${r.grant.used ? tr("needs.grant.used") : tr("needs.grant.unused", { when: until(r.grant.expiresAt) })}` : ""}</p> : null}
      {open && r.kind !== "fyi" && r.kind !== "password" ? (
        <div className="req-options">
          {(r.options ?? []).map((o, i) => (
            <button key={i} type="button" className={r.kind === "approval" ? (i === 0 ? (r.tainted ? "" : "primary") : "danger") : ""} data-testid="request-option" data-option={i} aria-disabled={off}
              aria-describedby={r.kind === "approval" && i === 0 && r.tainted ? `${about} ${cid}-warn` : about}
              onClick={() => {
                if (held()) return;
                if (r.kind === "approval" && i === 0 && r.tainted && !confirmApprove) { setConfirmApprove(true); return; }
                answer(() => api.answerRequest(r.id, { option: i }), { testid: "request-option", rowTestid: "request-card", row: String(r.id), rowAttr: "id" });
              }}>{r.kind === "approval" ? (i === 0 ? (r.tainted && confirmApprove ? tr("needs.approveAnyway") : tr("needs.approve")) : tr("needs.deny")) : o}</button>
          ))}
          {r.kind === "approval" && r.tainted ? <span className="req-warn" id={`${cid}-warn`} data-testid="request-approve-warning">{tr("needs.approveWarning")}</span> : null}
        </div>
      ) : null}
      {canText ? (
        <form className="req-text" onSubmit={sendText}>
          <input data-testid="request-text" value={text} maxLength={REQUEST_LIMITS.answerTextMax} placeholder={textLabel} aria-label={textLabel} aria-describedby={about} onChange={(e) => setText(e.target.value)} readOnly={off} aria-disabled={off} />
          <button type="submit" data-testid="request-send" aria-disabled={off || text.trim() === ""} aria-describedby={about}>{tr("composer.send")}</button>
        </form>
      ) : null}
      {open ? (
        <div className="req-tools">
          {r.state === "open" ? (
            // #857 [automapal-orcie-fe-4]: Snooze and its Cancel hide themselves, so focus moves to the first duration, and back.
            snooze ? (
              <span className="req-snooze" role="group" aria-label={tr("needs.snoozeFor")}>
                {SNOOZES.map((s) => <button key={s.minutes} type="button" className="gs-link" data-testid="request-snooze-for" aria-describedby={about} aria-disabled={off} onClick={() => answer(() => api.snoozeRequest(r.id, s.minutes), here("request-snooze-for"), tr("needs.done.snoozed", { id: r.id }))}>{tr(s.key)}</button>)}
                <button type="button" className="gs-link" data-testid="request-snooze-cancel" aria-describedby={about} aria-disabled={off} onClick={() => { if (held()) return; setSnooze(false); focusAfter(here("request-snooze")); }}>{tr("common.cancel")}</button>
              </span>
            ) : <button type="button" className="gs-link" data-testid="request-snooze" aria-describedby={about} aria-disabled={off} onClick={() => { if (held()) return; setSnooze(true); focusAfter(here("request-snooze-for")); }}>{tr("needs.snooze")}</button>
          ) : null}
          <button type="button" className="gs-link" data-testid="request-dismiss" aria-describedby={about} aria-disabled={off} onClick={() => answer(() => api.dismissRequest(r.id), here("request-dismiss"), tr("needs.done.dismissed", { id: r.id }))}>{tr("needs.dismiss")}</button>
        </div>
      ) : r.kind === "fyi" && r.state === "fyi" ? (
        <div className="req-tools"><button type="button" className="gs-link" data-testid="request-dismiss" aria-describedby={about} aria-disabled={off} onClick={() => answer(() => api.dismissRequest(r.id), here("request-dismiss"), tr("needs.done.dismissed", { id: r.id }))}>{tr("needs.dismiss")}</button></div>
      ) : null}
      {error ? <p className="error" role="alert" id={`${cid}-error`} data-testid="request-error">{error}</p> : null}
    </li>
  );
}
