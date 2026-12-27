// D94 Needs you: the owner's security notices (`access.unusual_device`). Each says, in one of the nine lead-approved
// sentences, what was done from a device this person hadn't used before. The owner can sign that device out (it revokes
// exactly the session in the notice's `deviceId`, never the one in use here), open the room it names, or dismiss it.
// Owner only: the route answers 404 to anyone else, and then this shows nothing.
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { unusualDeviceText } from "./account";
import { ApiError, SignedOutError, type Api } from "./api";
import type { NoticeView } from "./notices-d94";
import { shortFileName } from "./notices-d94";
import { ago } from "./relativeTime";
import { t } from "./i18n";
import { isLanPower, tryAgainText } from "./notEncrypted";
import { LanPowerNote } from "./LanPowerNote";
import { focusedTestid, useFocusAfter } from "./focusAfter";

/** The section's words, in the chosen language: read when used, so a language switch applies at once. */
export const NOTICE_TEXT = {
  get heading() { return t("secNotice.heading"); },
  get signOut() { return t("secNotice.signOut"); },
  get signedOut() { return t("secNotice.signedOut"); },
  get thisDevice() { return t("secNotice.thisDevice"); },
  get openRoom() { return t("secNotice.openRoom"); },
  get dismiss() { return t("secNotice.dismiss"); },
  get headingAll() { return t("secNotice.headingAll"); },
  get failed() { return t("common.tryAgain"); },
  get allow() { return t("secNotice.download.allow"); },
  download: (agent: string, file: string) => t("secNotice.download.text", { agent, file }),
};

export function SecurityNotices({ api, changes, rooms, agents = [], lan = false, onCount, onOpenConversation, onSignedOut }: {
  api: Pick<Api, "notices" | "dismissNotice" | "sessions" | "revokeSession" | "browserClearDownloads">;
  /** Bumps on every `notices` stream event, so the list reloads. */
  changes: number;
  /** Rooms the owner can open; a notice links only to one of these. */
  rooms: readonly { id: string }[];
  /** #636: for the agent's name on a download notice. */
  agents?: readonly { id: string; name: string }[];
  /** #671: the page came in on the home-network listener (`via: "lan"`), which refuses "Allow" (lan_owner_power): say so up front. */
  lan?: boolean;
  onCount: (open: number) => void;
  onOpenConversation: (id: string) => void;
  onSignedOut: () => void;
}) {
  const [list, setList] = useState<NoticeView[]>([]);
  // The id of the session in use: undefined until GET /api/sessions answers, null when it failed. While it isn't known,
  // no notice offers Sign out, so a failed read can't lead the owner to sign out the device they're using.
  const [current, setCurrent] = useState<string | null | undefined>(undefined);
  // Shown above the list, so it stays after the signed-out device's notice is gone.
  const [done, setDone] = useState<string | undefined>(undefined);
  const load = useCallback(async () => {
    try {
      const n = await api.notices();
      setList(n); onCount(n.length);
      if (n.some((x) => x.deviceId)) {
        try { setCurrent((await api.sessions()).find((s) => s.current)?.id ?? null); } catch { setCurrent(null); }
      }
    } catch (e) {
      if (e instanceof SignedOutError) { onSignedOut(); return; }
      setList([]); onCount(0);
    }
  }, [api, onCount, onSignedOut]);
  useEffect(() => { void load(); }, [load, changes]);
  // #212 [automapal-orcie-frontend]: a card that is answered (dismissed, signed out, allowed) goes away with the button that had
  // focus. Focus then moves to the next card's first control (or the one before), else the "signed out" line, else the Needs
  // page's empty line or its panel, so the keyboard isn't sent back to the top of the page.
  const gone = useRef<{ id: number; at: number } | undefined>(undefined);
  const onGone = useCallback((id: number) => { gone.current = { id, at: list.findIndex((n) => n.id === id) }; }, [list]);
  useEffect(() => {
    const g = gone.current;
    if (!g) return;
    if (list.some((n) => n.id === g.id)) return; // not reloaded yet: wait for the list without it
    gone.current = undefined;
    const now = document.activeElement as HTMLElement | null;
    if (now && now !== document.body && now.isConnected && !(now as HTMLButtonElement).disabled) return; // the owner already moved on
    const next = list[Math.min(g.at, list.length - 1)];
    const card = next ? [...document.querySelectorAll<HTMLElement>('[data-testid="notice"]')].find((e) => e.dataset["id"] === String(next.id)) : undefined;
    const to = card?.querySelector<HTMLElement>("button:not(:disabled)")
      ?? ["notices-done", "needs-empty", "needs-panel"].map((t) => document.querySelector<HTMLElement>(`[data-testid="${t}"]`)).find(Boolean);
    to?.focus();
  }, [list, done]);
  const headingId = useId();
  if (list.length === 0 && !done) return null;
  return (
    <section className="security-notices" data-testid="notices" aria-labelledby={headingId}>
      <h2 className="plans-h" id={headingId}>{list.some((n) => n.download) ? NOTICE_TEXT.headingAll : NOTICE_TEXT.heading}</h2>
      {/* Always mounted, so the line is read out when it appears. */}
      <div role="status">{done ? <p className="admin-sub" data-testid="notices-done" tabIndex={-1}>{done}</p> : null}</div>
      <ol className="needs-list">
        {list.map((n) => n.download ? <DownloadCard key={n.id} n={n} d={n.download} agent={agents.find((a) => a.id === n.download!.agentId)?.name ?? n.download.agentId} api={api} lan={lan} onSignedOut={onSignedOut} reload={load} onGone={onGone} /> : <NoticeCard key={n.id} n={n} api={api} current={current} canOpenRoom={!!n.roomId && rooms.some((r) => r.id === n.roomId)} onOpenConversation={onOpenConversation} onSignedOut={onSignedOut} reload={load} onDone={setDone} onGone={onGone} />)}
      </ol>
    </section>
  );
}

function NoticeCard({ n, api, current, canOpenRoom, onOpenConversation, onSignedOut, reload, onDone, onGone }: {
  n: NoticeView; api: Pick<Api, "dismissNotice" | "revokeSession">; current: string | null | undefined; canOpenRoom: boolean;
  onOpenConversation: (id: string) => void; onSignedOut: () => void; reload: () => Promise<void>; onDone: (text: string | undefined) => void;
  onGone: (id: number) => void;
}) {
  const ids = useId();
  // #212: a refused action leaves the card; focus, lost while its button was off, goes back to that button.
  const focusAfter = useFocusAfter();
  const back = (testid: string | undefined) => { if (testid) focusAfter({ testid, row: String(n.id), rowTestid: "notice", rowAttr: "id" }); };
  // [automapal-orcie-fe-3] a11y pass: while busy the buttons stay focusable (aria-disabled, and a second press does nothing),
  // so the keyboard stays on the one pressed instead of falling to the page.
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const [failed, setFailed] = useState<string | undefined>(undefined);
  const gone = (e: unknown) => e instanceof ApiError && e.status === 404;
  async function run(f: () => Promise<void>, done?: string) {
    if (busyRef.current) return;
    const from = focusedTestid();
    busyRef.current = true; setBusy(true); setFailed(undefined); onDone(undefined);
    try { await f(); onGone(n.id); onDone(done); await reload(); }
    catch (e) { if (e instanceof SignedOutError) { onSignedOut(); return; } setFailed(tryAgainText(e)); back(from); }
    finally { busyRef.current = false; setBusy(false); }
  }
  // A session that has already ended (404) counts as signed out; the notice is dismissed once the device is out.
  const signOut = (id: string) => run(async () => {
    try { await api.revokeSession(id); } catch (e) { if (!gone(e)) throw e; }
    try { await api.dismissNotice(n.id); } catch (e) { if (!gone(e)) throw e; }
  }, NOTICE_TEXT.signedOut);
  const dismiss = () => run(async () => { try { await api.dismissNotice(n.id); } catch (e) { if (!gone(e)) throw e; } });
  const isHere = n.deviceId !== undefined && n.deviceId === current;
  // Each card's buttons have the same names, so each says which notice it answers, and the error once one failed.
  const about = failed ? `${ids}-text ${ids}-error` : `${ids}-text`;
  return (
    <li className="req-card notice-card" data-testid="notice" data-id={n.id}>
      <p className="req-title" data-testid="notice-text" id={`${ids}-text`}>{unusualDeviceText(n)}</p>
      <p className="req-meta">{ago(n.createdAt)}</p>
      {isHere ? <p className="req-meta" data-testid="notice-this-device">{NOTICE_TEXT.thisDevice}</p> : null}
      <div className="req-tools">
        {n.deviceId && typeof current === "string" && !isHere ? <button type="button" className="danger" data-testid="notice-sign-out" aria-disabled={busy} aria-describedby={about} onClick={() => void signOut(n.deviceId!)}>{NOTICE_TEXT.signOut}</button> : null}
        {canOpenRoom ? <button type="button" className="gs-link" data-testid="notice-room" aria-describedby={`${ids}-text`} onClick={() => onOpenConversation(n.roomId!)}>{NOTICE_TEXT.openRoom}</button> : null}
        <button type="button" className="gs-link" data-testid="notice-dismiss" aria-disabled={busy} aria-describedby={about} onClick={() => void dismiss()}>{NOTICE_TEXT.dismiss}</button>
      </div>
      {failed ? <p className="error" role="alert" data-testid="notice-error" id={`${ids}-error`}>{failed}</p> : null}
    </li>
  );
}

// #636: an agent's browser saved a file. Its file tools stay marked untrusted until the owner allows it to read the file; that
// clears just this file's entry (the file stays in the agent's storage) and the server dismisses the notice. A file already
// cleared or allowed (404) just drops the notice.
function DownloadCard({ n, d, agent, api, lan, onSignedOut, reload, onGone }: {
  n: NoticeView; d: { agentId: string; file: string }; agent: string; api: Pick<Api, "dismissNotice" | "browserClearDownloads">; lan: boolean;
  onSignedOut: () => void; reload: () => Promise<void>; onGone: (id: number) => void;
}) {
  const ids = useId();
  // #212: a refused action leaves the card; focus, lost while its button was off, goes back to that button.
  const focusAfter = useFocusAfter();
  const back = (testid: string | undefined) => { if (testid) focusAfter({ testid, row: String(n.id), rowTestid: "notice", rowAttr: "id" }); };
  // [automapal-orcie-fe-3] a11y pass: Allow stays focusable while busy (aria-disabled, and a second press does nothing). On the
  // home network it stays disabled, as spec 08's #671 entry says.
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  // #239 [automapal-orcie-fe]: blocked on the home network, Allow stays focusable (aria-disabled) so its reason is read;
  // this ref makes a press while blocked do nothing.
  const lanRef = useRef(lan); lanRef.current = lan;
  // #671: the catch's own words (tryAgainText), and whether it was the home-network refusal, which also says what to do.
  const [failed, setFailed] = useState<{ text: string; lanPower: boolean } | undefined>(undefined);
  async function allow() {
    if (busyRef.current || lanRef.current) return;
    const from = focusedTestid();
    busyRef.current = true; setBusy(true); setFailed(undefined);
    try {
      try { await api.browserClearDownloads(d.agentId, d.file); } catch (e) {
        if (!(e instanceof ApiError && e.status === 404)) throw e;
        try { await api.dismissNotice(n.id); } catch (e2) { if (!(e2 instanceof ApiError && e2.status === 404)) throw e2; }
      }
      onGone(n.id);
      await reload();
    } catch (e) { if (e instanceof SignedOutError) { onSignedOut(); return; } setFailed({ text: tryAgainText(e), lanPower: isLanPower(e) }); back(from); }
    finally { busyRef.current = false; setBusy(false); }
  }
  const noteId = `notice-lan-${n.id}`;
  const about = [`${ids}-text`, lan ? noteId : "", failed ? `${ids}-error` : ""].filter(Boolean).join(" ");
  return (
    <li className="req-card notice-card" data-testid="notice" data-id={n.id}>
      <p className="req-title" data-testid="notice-text" id={`${ids}-text`} title={d.file}>{NOTICE_TEXT.download(agent, shortFileName(d.file))}</p>
      <p className="req-meta">{ago(n.createdAt)}</p>
      <div className="req-tools">
        <button type="button" data-testid="notice-allow" aria-disabled={busy || lan} aria-describedby={about} onClick={() => void allow()}>{NOTICE_TEXT.allow}</button>
      </div>
      {lan ? <LanPowerNote id={noteId} testId="notice-lan" /> : null}
      {failed?.lanPower ? <LanPowerNote id={`${ids}-error`} testId="notice-error" role="alert" />
        : failed ? <p className="error" role="alert" data-testid="notice-error" id={`${ids}-error`}>{failed.text}</p> : null}
    </li>
  );
}
