// #1662 slice 5 [automapal-orcie-fe-3] (docs/design/d1662-chat-channels.md §3, §4, §8, §9, §11): Settings → Plugins → plugin →
// Channels. The tenant list, each granted channel entry's bindings (Edit, Pair again, Revoke, New hook address, allowed senders), "Add
// a binding" with its pairing code, and the last 100 channel audit lines. Every vendor or plugin string is React text only. A
// binding's secrets live only in uncontrolled password fields, read once at submit and cleared at once.
import { Fragment, useEffect, useId, useRef, useState, type FormEvent, type KeyboardEvent, type ReactNode } from "react";
import { ApiError, type Api, type PluginRow } from "./api";
import { isPluginAudienceSlot, type AgentView, type ConversationView, type PluginChatChannelEntry } from "./contract";
import { useT, type TKey } from "./i18n";
import { FULL, formatDate } from "./i18n/dates";
import { rich } from "./i18n/rich";
import { targetRooms } from "./pluginAgentPorts";
import {
  bindingStateWord, canPairAgain, cutText, groupLabelOk, parseTenants, vendorIdOk,
  type ChannelBinding, type ChannelGrant, type ChannelSenders, type PluginChannelsView,
} from "./channelBindings";
import type { PluginNote } from "./PluginManage";
import { ChannelFilesForm } from "./ChannelFilesForm";
import { entryFilesOf } from "./channelFiles";
import { useScrolls } from "./MessageText";
import { ago } from "./relativeTime";

const escape = (close: () => void) => (e: KeyboardEvent) => { if (e.key === "Escape" && !e.defaultPrevented) { e.preventDefault(); e.stopPropagation(); close(); } };

/** Why a channel request was refused, by the server's code; anything else says `plugins.channels.failed`. */
const REFUSALS: Readonly<Record<string, TKey>> = {
  no_tenants: "plugins.channels.noTenants", bad_room: "plugins.channels.badRoom", not_member: "plugins.channels.notMember",
  bad_label: "plugins.channels.badLabel", bad_tenant: "plugins.channels.badTenant", taken: "plugins.channels.taken",
  pair_locked: "plugins.channels.pairLocked", not_found: "plugins.channels.notFound",
  // #1794 [automapal-orcie-fe-2]: files to the group is owner-only; a cap past the entry's maxBytes is refused.
  owner_only: "plugins.channels.ownerOnly", bad_cap: "plugins.channels.badCap",
};

export interface ChannelsProps {
  api: Api; row: PluginRow; rowId: string; blocked: string | undefined;
  noteFor: (key: string) => string | undefined; onNote: (n: PluginNote | undefined) => void;
  signedOut: (e: unknown) => boolean; fail2fa: (e: unknown) => void; markBusy: (key: string, on: boolean) => boolean; isBusy: (key: string) => boolean;
  conversations: readonly ConversationView[] | undefined;
  /** For tests: the clock. */
  now?: () => number;
}

export function PluginChannels(props: ChannelsProps) {
  const { api, row, onNote, signedOut, fail2fa } = props;
  const tr = useT();
  const [view, setView] = useState<PluginChannelsView | "error" | undefined>(undefined);
  const [agents, setAgents] = useState<readonly AgentView[]>([]);
  const entries = row.grants.ports.channels ?? [];
  useEffect(() => {
    let live = true;
    api.pluginChannels(row.id).then((v) => { if (live) setView(v); }, (e) => { if (live && !signedOut(e)) setView("error"); });
    api.agents().then((a) => { if (live) setAgents(a); }, () => { /* the agent list stays empty: the form says no agent can be chosen */ });
    return () => { live = false; };
  }, [api, row.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const fail = (key: string, e: unknown, why: TKey = "plugins.channels.failed") => {
    if (signedOut(e)) return;
    fail2fa(e);
    const code = e instanceof ApiError ? e.code : undefined;
    onNote({ id: key, text: tr((code && REFUSALS[code]) || why), alert: true });
  };
  const put = (b: ChannelBinding) => setView((v) => v && v !== "error"
    ? { ...v, bindings: v.bindings.some((x) => x.bindingId === b.bindingId) ? v.bindings.map((x) => x.bindingId === b.bindingId ? b : x) : [...v.bindings, b] } : v);

  return (
    <section className="plugins-secret plugins-channels" data-testid="plugins-channels" aria-labelledby={`${props.rowId}-ch-h`}>
      <p className="plugins-sub" id={`${props.rowId}-ch-h`}><strong>{tr("plugins.channels.title")}</strong></p>
      {view === undefined ? <p role="status">{tr("common.loading")}</p>
        : view === "error" ? <p className="error" role="alert" data-testid="plugins-channels-error">{tr("plugins.channels.loadFailed")}</p>
        : <>
          <Tenants {...props} tenants={view.tenants} onTenants={(t) => setView({ ...view, tenants: t })} fail={fail} />
          {entries.map((e) => (
            <ChannelEntry key={e.id} {...props} entry={e} view={view} agents={agents} put={put} fail={fail} />
          ))}
          <Audit view={view} />
        </>}
    </section>
  );
}

type Fail = (key: string, e: unknown, why?: TKey) => void;

function Tenants({ api, row, rowId, blocked, noteFor, onNote, markBusy, isBusy, tenants, onTenants, fail }: ChannelsProps & {
  tenants: readonly string[]; onTenants: (t: readonly string[]) => void; fail: Fail;
}) {
  const tr = useT();
  const key = `${row.id}/channels/tenants`;
  const [text, setText] = useState(tenants.join("\n"));
  const parsed = parseTenants(text);
  const save = async (ev: FormEvent) => {
    ev.preventDefault();
    if (blocked || parsed.bad.length || !markBusy(key, true)) return;
    onNote(undefined);
    try {
      await api.setChannelTenants(row.id, parsed.tenants);
      markBusy(key, false);
      onTenants(parsed.tenants);
      setText(parsed.tenants.join("\n"));
      onNote({ id: key, text: tr("plugins.channels.tenantsSaved"), alert: false });
    } catch (e) { markBusy(key, false); fail(key, e); }
  };
  const hint = `${rowId}-ch-tenants-hint`;
  const badId = `${rowId}-ch-tenants-bad`;
  return (
    <form className="plugins-channel-tenants" onSubmit={(ev) => void save(ev)} noValidate>
      <label className="vault-field">{tr("plugins.channels.tenants")}
        <textarea data-testid="plugins-channel-tenants" rows={3} spellCheck={false} autoComplete="off" value={text}
          aria-invalid={parsed.bad.length ? true : undefined} aria-describedby={[hint, parsed.bad.length ? badId : "", noteFor(key)].filter(Boolean).join(" ")}
          onChange={(ev) => setText(ev.currentTarget.value)} />
      </label>
      <p className="admin-sub" id={hint}>{tr("plugins.channels.tenantsHint")}</p>
      {parsed.bad.length ? <p className="error" id={badId} data-testid="plugins-channel-tenants-bad">
        {rich(tr("plugins.channels.tenantsBad"), { line: <code>{cutText(parsed.bad[0]!, 60)}</code> })}</p> : null}
      <button type="submit" data-testid="plugins-channel-tenants-save" aria-disabled={(!!blocked || parsed.bad.length > 0 || isBusy(key)) || undefined}
        aria-describedby={[blocked, parsed.bad.length ? badId : ""].filter(Boolean).join(" ") || undefined}>{tr("plugins.channels.tenantsSave")}</button>
    </form>
  );
}

// QA-1 #7644 [automapal-orcie-fe-3]: below 640 px the 9 columns don't fit, so the table keeps its words whole and scrolls sideways in
// its own box. While it scrolls, the box is a named region in the Tab order, so a keyboard user can scroll it too (as a chat table is).
function ChannelScroll({ rows, children }: { rows: string; children: ReactNode }) {
  const tr = useT();
  const [box, scrolls] = useScrolls<HTMLDivElement>(rows);
  return (
    <div ref={box} className="plugins-channel-scroll" data-testid="plugins-channel-scroll"
      {...(scrolls ? { tabIndex: 0, role: "region", "aria-label": tr("msgText.tableScrolls") } : {})}>{children}</div>
  );
}

function ChannelEntry(props: ChannelsProps & { entry: PluginChatChannelEntry; view: PluginChannelsView; agents: readonly AgentView[]; put: (b: ChannelBinding) => void; fail: Fail }) {
  const { row, rowId, entry, view, conversations, agents } = props;
  const tr = useT();
  const base = `${rowId}-ch-${entry.id}`;
  const bindings = view.bindings.filter((b) => b.channelId === entry.id && b.state !== "revoked");
  const [adding, setAdding] = useState(false);
  const addRef = useRef<HTMLButtonElement>(null);
  const refocus = useRef(false);
  useEffect(() => { if (!adding && refocus.current) { refocus.current = false; addRef.current?.focus(); } }, [adding]);
  const now = (props.now ?? Date.now)();
  const enabled = row.state !== "off";
  const roomName = (id: string) => conversations?.find((c) => c.id === id)?.title ?? tr("plugins.channels.roomGone");
  const agentName = (id: string) => agents.find((a) => a.id === id)?.name ?? tr("plugins.channels.agentGone");
  return (
    <div className="plugins-channel-entry" role="group" aria-labelledby={`${base}-h`} data-testid="plugins-channel-entry" data-entry={entry.id}>
      <p className="plugins-sub" id={`${base}-h`}>{rich(tr("plugins.channels.entry"), { label: <strong>{cutText(entry.label, 40)}</strong> })}</p>
      {!entry.hook ? <p className="admin-sub" role="note" data-testid="plugins-channel-nohook" data-entry={entry.id}>{tr("plugins.grant.channelNoHook")}</p> : null}
      {bindings.length ? (
        <ChannelScroll rows={bindings.map((b) => b.bindingId).join()}>
        <table className="plugins-channel-table">
          <caption className="sr-only">{rich(tr("plugins.channels.tableCaption"), { label: cutText(entry.label, 40) })}</caption>
          <thead><tr>
            <th scope="col">{tr("plugins.channels.col.group")}</th><th scope="col">{tr("plugins.channels.col.room")}</th>
            <th scope="col">{tr("plugins.channels.col.agent")}</th><th scope="col">{tr("plugins.channels.col.grant")}</th>
            <th scope="col">{tr("plugins.channels.col.senders")}</th><th scope="col">{tr("plugins.channels.col.state")}</th>
            <th scope="col">{tr("plugins.channels.col.last")}</th><th scope="col">{tr("plugins.channels.col.today")}</th>
            <th scope="col">{tr("plugins.channels.col.actions")}</th>
          </tr></thead>
          <tbody>
            {bindings.map((b) => {
              const word = bindingStateWord(b, enabled, now);
              return (
                <BindingActions key={b.bindingId} {...props} b={b} canPair={enabled && canPairAgain(b, now)} cells={<>
                  <th scope="row">{cutText(b.groupLabel, 40)}</th>
                  <td>{roomName(b.conversationId)}</td>
                  <td>{agentName(b.agentId)}</td>
                  <td>{tr(`plugins.channels.grant.${b.grant}` as TKey)}</td>
                  <td>{tr(`plugins.channels.senders.${b.senders}` as TKey)}</td>
                  <td><span className={word === "on" ? "provider-state on" : "provider-state todo"} data-testid="plugins-channel-state" data-state={word}>
                    {tr(`plugins.channels.state.${word}` as TKey)}</span></td>
                  <td>{b.lastDeliveryAt ? ago(b.lastDeliveryAt, now) : tr("plugins.channels.never")}</td>
                  <td data-testid="plugins-channel-today">{tr("plugins.channels.today", { n: b.deliveredToday, m: b.refusedToday })}</td>
                </>} />
              );
            })}
          </tbody>
        </table>
        </ChannelScroll>
      ) : <p className="admin-sub" data-testid="plugins-channel-none">{tr("plugins.channels.none")}</p>}
      {!adding ? (
        <button type="button" ref={addRef} data-testid="plugins-channel-add" aria-disabled={props.blocked ? true : undefined}
          aria-describedby={props.blocked} onClick={() => { if (!props.blocked) setAdding(true); }}>{tr("plugins.channels.add")}</button>
      ) : (
        <AddBinding {...props} close={() => { refocus.current = true; setAdding(false); }} />
      )}
    </div>
  );
}

// QA-1 #7684 [automapal-orcie-fe-3]: the binding's cells, then, while something is open (Edit, Senders, Revoke's confirm, a new
// pairing code or hook address), a full-width row under it. That row's box stays at the left of the scroll box and is no wider
// than it, so its words wrap and its buttons are on screen without scrolling sideways.
function BindingActions({ api, row, b, canPair, blocked, onNote, markBusy, isBusy, put, fail, entry, view, conversations, agents, cells }: ChannelsProps & {
  b: ChannelBinding; canPair: boolean; cells: ReactNode; entry: PluginChatChannelEntry; view: PluginChannelsView; agents: readonly AgentView[]; put: (b: ChannelBinding) => void; fail: Fail;
}) {
  const tr = useT();
  const key = `${row.id}/channels/${b.bindingId}`;
  const [open, setOpen] = useState<"edit" | "revoke" | "senders" | "files" | undefined>(undefined);
  const [code, setCode] = useState<{ code: string; expiresAt: string } | undefined>(undefined);
  const [hook, setHook] = useState<string | undefined>(undefined);
  const first = useRef<HTMLElement | null>(null);
  const opener = useRef<HTMLButtonElement | null>(null);
  useEffect(() => { if (open) first.current?.focus(); }, [open]);
  const close = () => { setOpen(undefined); opener.current?.focus(); };
  const run = async (f: () => Promise<void>) => {
    if (blocked || !markBusy(key, true)) return;
    onNote(undefined);
    try { await f(); markBusy(key, false); } catch (e) { markBusy(key, false); fail(key, e); }
  };
  const busy = isBusy(key) || undefined;
  const label = cutText(b.groupLabel, 40);
  const entryFiles = entryFilesOf(entry.files);
  const pairAgain = () => run(async () => {
    const r = await api.pairChannelAgain(row.id, b.bindingId);
    setCode(r);
    put({ ...b, pairExpiresAt: r.expiresAt });
  });
  const newHook = () => run(async () => {
    const address = await api.newChannelHookAddress(row.id, b.bindingId);
    setHook(address);
    put({ ...b, hookAddress: address });
    onNote({ id: key, text: tr("plugins.channels.hookNew", { label }), alert: false });
  });
  const revoke = () => run(async () => {
    await api.revokeChannelBinding(row.id, b.bindingId);
    put({ ...b, state: "revoked" });
    onNote({ id: key, text: tr("plugins.channels.revoked", { label }), alert: false });
  });
  const opens = (which: "edit" | "revoke" | "senders" | "files") => (el: HTMLButtonElement | null) => { if (el && open === undefined) opener.current = el === document.activeElement ? el : opener.current; void which; };
  const btn = (which: "edit" | "revoke" | "senders" | "files", testId: string, text: string, danger = false) => (
    <button type="button" className={danger ? "danger" : undefined} data-testid={testId} ref={opens(which)} aria-expanded={open === which}
      aria-disabled={blocked ? true : undefined} aria-describedby={blocked}
      onClick={(ev) => { if (blocked) return; opener.current = ev.currentTarget; setOpen(open === which ? undefined : which); }}>{text}</button>
  );
  const address = hook ?? b.hookAddress;
  const panel = !!(code || address || open);
  return (
    <>
    <tr data-testid="plugins-channel-binding" data-binding={b.bindingId}>
      {cells}
      <td>
      <div className="row plugins-channel-actions">
        {btn("edit", "plugins-channel-edit", tr("plugins.channels.edit"))}
        {canPair ? <button type="button" data-testid="plugins-channel-pair-again" aria-disabled={blocked || busy ? true : undefined} aria-describedby={blocked}
          onClick={() => void pairAgain()}>{tr("plugins.channels.pairAgain")}</button> : null}
        {entry.hook && b.state === "on" ? <button type="button" data-testid="plugins-channel-new-hook" aria-disabled={blocked || busy ? true : undefined}
          aria-describedby={blocked} onClick={() => void newHook()}>{tr("plugins.channels.newHook")}</button> : null}
        {btn("senders", "plugins-channel-senders-open", tr("plugins.channels.sendersOpen", { n: b.rules.length }))}
        {entryFiles && b.state !== "revoked" ? btn("files", "plugins-channel-files-open", tr("plugins.channels.filesOpen")) : null}
        {btn("revoke", "plugins-channel-revoke", tr("plugins.channels.revoke"), true)}
      </div>
      </td>
    </tr>
    {panel ? <tr className="plugins-channel-panel-row" data-testid="plugins-channel-panel" data-binding={b.bindingId}><td colSpan={9}>
    <div className="plugins-channel-panel">
      {code ? <PairCode code={code.code} expiresAt={code.expiresAt} /> : null}
      {address ? <p className="admin-sub" data-testid="plugins-channel-hook-address">
        {rich(tr("plugins.channels.hookAddress"), { address: <code>{address}</code> })}</p> : null}
      {open === "edit" ? <EditBinding api={api} row={row} b={b} first={first} close={close} run={run} put={put} onNote={onNote} busy={!!busy}
        refuses={view.refusesGuests.includes(b.agentId)} /> : null}
      {open === "files" && entryFiles ? <ChannelFilesForm api={api} row={row} b={b} files={entryFiles} first={first} close={close} run={run} put={put}
        onNote={onNote} busy={!!busy} /> : null}
      {open === "senders" ? <Senders api={api} row={row} b={b} first={first} close={close} run={run} put={put} /> : null}
      {open === "revoke" ? (
        <div className="confirm-card" role="note" data-testid="plugins-channel-revoke-confirm" onKeyDown={escape(close)}>
          <p>{tr("plugins.channels.revokeLead", { label, room: conversations?.find((c) => c.id === b.conversationId)?.title ?? "",
            agent: agents.find((a) => a.id === b.agentId)?.name ?? "" })}</p>
          <div className="row">
            <button type="button" data-testid="plugins-channel-revoke-no" ref={(el) => { first.current = el; }} onClick={close}>{tr("common.cancel")}</button>
            <button type="button" className="danger" data-testid="plugins-channel-revoke-yes" aria-disabled={busy}
              onClick={() => void revoke()}>{tr("plugins.channels.revokeYes", { label })}</button>
          </div>
        </div>
      ) : null}
    </div>
    </td></tr> : null}
    </>
  );
}

function PairCode({ code, expiresAt }: { code: string; expiresAt?: string }) {
  const tr = useT();
  const at = expiresAt ? new Date(expiresAt) : undefined;
  return (
    <div className="plugins-channel-code" role="status" data-testid="plugins-channel-code-box">
      <p>{tr("plugins.channels.codeLead")}</p>
      <p><code data-testid="plugins-channel-code">{code}</code></p>
      {at && !Number.isNaN(at.getTime()) ? <p className="admin-sub" data-testid="plugins-channel-code-expires">
        {tr("plugins.channels.codeExpires", { time: formatDate(at, { hour: "2-digit", minute: "2-digit" }) })}</p> : null}
    </div>
  );
}

/** §8: discuss, or execute behind its warning. Choosing execute shows the warning; only its Allow button sets it. */
function GrantPicker({ name, grant, setGrant, refuses }: { name: string; grant: ChannelGrant; setGrant: (g: ChannelGrant) => void; refuses: boolean }) {
  const tr = useT();
  const [asking, setAsking] = useState(false);
  const yesRef = useRef<HTMLButtonElement>(null);
  const execRef = useRef<HTMLInputElement>(null);
  useEffect(() => { if (asking) yesRef.current?.focus(); }, [asking]);
  const stop = () => { setAsking(false); execRef.current?.focus(); };
  return (
    <fieldset className="plugins-grants">
      <legend>{tr("plugins.channels.grantLegend")}</legend>
      <label className="check"><input type="radio" name={name} data-testid="plugins-channel-grant" data-grant="discuss" checked={grant === "discuss" && !asking}
        onChange={() => { setAsking(false); setGrant("discuss"); }} /><span>{tr("plugins.channels.grant.discuss")}</span></label>
      <label className="check"><input type="radio" name={name} ref={execRef} data-testid="plugins-channel-grant" data-grant="execute" checked={grant === "execute" || asking}
        onChange={() => { if (grant !== "execute") setAsking(true); }} /><span>{tr("plugins.channels.grant.execute")}</span></label>
      {asking ? (
        <div className="confirm-card" role="note" data-testid="plugins-channel-execute-warn" onKeyDown={escape(stop)}>
          <p>{tr("plugins.channels.executeWarn")}</p>
          <div className="row">
            <button type="button" data-testid="plugins-channel-execute-no" onClick={() => { stop(); setGrant("discuss"); }}>{tr("common.cancel")}</button>
            <button type="button" className="danger" ref={yesRef} data-testid="plugins-channel-execute-yes"
              onClick={() => { setAsking(false); setGrant("execute"); execRef.current?.focus(); }}>{tr("plugins.channels.executeYes")}</button>
          </div>
        </div>
      ) : null}
      {refuses ? <p className="admin-sub" role="note" data-testid="plugins-channel-refuses">{tr("plugins.channels.refusesGuests")}</p> : null}
    </fieldset>
  );
}

function SendersPicker({ name, senders, setSenders }: { name: string; senders: ChannelSenders; setSenders: (s: ChannelSenders) => void }) {
  const tr = useT();
  return (
    <fieldset className="plugins-grants">
      <legend>{tr("plugins.channels.sendersLegend")}</legend>
      {(["all", "listed"] as const).map((s) => (
        <label className="check" key={s}><input type="radio" name={name} data-testid="plugins-channel-senders" data-senders={s} checked={senders === s}
          onChange={() => setSenders(s)} /><span>{tr(`plugins.channels.senders.${s}` as TKey)}</span></label>
      ))}
    </fieldset>
  );
}

function EditBinding({ api, row, b, first, close, run, put, onNote, busy, refuses }: {
  api: Api; row: PluginRow; b: ChannelBinding; first: { current: HTMLElement | null }; close: () => void; run: (f: () => Promise<void>) => Promise<void>;
  put: (b: ChannelBinding) => void; onNote: (n: PluginNote | undefined) => void; busy: boolean; refuses: boolean;
}) {
  const tr = useT();
  const id = useId();
  const [grant, setGrant] = useState<ChannelGrant>(b.grant);
  const [senders, setSenders] = useState<ChannelSenders>(b.senders);
  const [label, setLabel] = useState(b.groupLabel);
  const labelOk = groupLabelOk(label);
  const save = (ev: FormEvent) => {
    ev.preventDefault();
    if (!labelOk) { first.current?.focus(); return; }
    void run(async () => {
      const patch = { ...(grant !== b.grant ? { grant } : {}), ...(senders !== b.senders ? { senders } : {}), ...(label.trim() !== b.groupLabel ? { groupLabel: label.trim() } : {}) };
      const r = await api.editChannelBinding(row.id, b.bindingId, patch);
      put(r);
      onNote({ id: `${row.id}/channels/${b.bindingId}`, text: tr("plugins.channels.saved", { label: cutText(r.groupLabel, 40) }), alert: false });
      close();
    });
  };
  return (
    <form className="mcp-endpoint-form" data-testid="plugins-channel-edit-form" noValidate onKeyDown={escape(close)} onSubmit={save}>
      <label className="vault-field">{tr("plugins.channels.label")}
        <input data-testid="plugins-channel-label" value={label} maxLength={80} ref={(el) => { first.current = el; }}
          aria-invalid={!labelOk || undefined} aria-describedby={`${id}-label`} onChange={(ev) => setLabel(ev.currentTarget.value)} /></label>
      <p className={labelOk ? "admin-sub" : "error"} id={`${id}-label`}>{tr("plugins.channels.labelHint")}</p>
      <GrantPicker name={`${id}-grant`} grant={grant} setGrant={setGrant} refuses={refuses} />
      <SendersPicker name={`${id}-senders`} senders={senders} setSenders={setSenders} />
      <div className="row">
        <button type="submit" data-testid="plugins-channel-edit-save" aria-disabled={busy || !labelOk || undefined}>{tr("plugins.channels.save")}</button>
        <button type="button" onClick={close}>{tr("common.cancel")}</button>
      </div>
    </form>
  );
}

function Senders({ api, row, b, first, close, run, put }: {
  api: Api; row: PluginRow; b: ChannelBinding; first: { current: HTMLElement | null }; close: () => void; run: (f: () => Promise<void>) => Promise<void>; put: (b: ChannelBinding) => void;
}) {
  const tr = useT();
  const id = useId();
  const [label, setLabel] = useState("");
  const [sender, setSender] = useState("");
  const ok = label.trim() !== "" && Array.from(label.trim()).length <= 40 && vendorIdOk(sender.trim(), 128);
  const add = (ev: FormEvent) => {
    ev.preventDefault();
    if (!ok) return;
    void run(async () => {
      put(await api.addChannelSender(row.id, b.bindingId, { rule: "allow", label: label.trim(), senderId: sender.trim() }));
      setLabel(""); setSender("");
      first.current?.focus();
    });
  };
  return (
    <div className="plugins-channel-senders" role="group" aria-labelledby={`${id}-h`} onKeyDown={escape(close)}>
      <p className="plugins-sub" id={`${id}-h`}>{rich(tr("plugins.channels.sendersTitle"), { label: cutText(b.groupLabel, 40) })}</p>
      {b.senders === "all" ? <p className="admin-sub">{tr("plugins.channels.sendersAllNote")}</p> : null}
      {b.rules.length ? <ul>{b.rules.map((r) => (
        <li key={r.ruleId} data-testid="plugins-channel-sender" data-rule={r.rule}>
          {tr(r.rule === "allow" ? "plugins.channels.ruleAllow" : "plugins.channels.ruleBlock", { label: cutText(r.label, 40) })}{" "}
          <button type="button" data-testid="plugins-channel-sender-remove" aria-label={tr("plugins.channels.ruleRemove", { label: cutText(r.label, 40) })}
            onClick={() => void run(async () => { put(await api.removeChannelSender(row.id, b.bindingId, r.ruleId)); first.current?.focus(); })}>{tr("plugins.channels.remove")}</button>
        </li>
      ))}</ul> : <p className="admin-sub" data-testid="plugins-channel-senders-none">{tr("plugins.channels.sendersNone")}</p>}
      <form className="row" onSubmit={add} noValidate>
        <label className="vault-field">{tr("plugins.channels.senderLabel")}
          <input data-testid="plugins-channel-sender-label" value={label} ref={(el) => { first.current = el; }} onChange={(ev) => setLabel(ev.currentTarget.value)} /></label>
        <label className="vault-field">{tr("plugins.channels.senderId")}
          <input data-testid="plugins-channel-sender-id" value={sender} spellCheck={false} autoComplete="off" onChange={(ev) => setSender(ev.currentTarget.value)} /></label>
        <button type="submit" data-testid="plugins-channel-sender-add" aria-disabled={!ok || undefined}>{tr("plugins.channels.senderAdd")}</button>
      </form>
    </div>
  );
}

function AddBinding({ api, row, entry, view, agents, conversations, blocked, onNote, markBusy, isBusy, put, fail, close }: ChannelsProps & {
  entry: PluginChatChannelEntry; view: PluginChannelsView; agents: readonly AgentView[]; put: (b: ChannelBinding) => void; fail: Fail; close: () => void;
}) {
  const tr = useT();
  const id = useId();
  const key = `${row.id}/channels/add/${entry.id}`;
  const [room, setRoom] = useState("");
  const [agent, setAgent] = useState("");
  const [grant, setGrant] = useState<ChannelGrant>("discuss");
  const [senders, setSenders] = useState<ChannelSenders>("all");
  const [label, setLabel] = useState("");
  const [hand, setHand] = useState(false);
  const [tenant, setTenant] = useState("");
  const [group, setGroup] = useState("");
  const [made, setMade] = useState<{ label: string; code?: string; expiresAt?: string } | undefined>(undefined);
  const [tried, setTried] = useState(false);
  const fields = useRef(new Map<string, HTMLInputElement>());
  const roomRef = useRef<HTMLSelectElement>(null);
  const doneRef = useRef<HTMLButtonElement>(null);
  useEffect(() => { roomRef.current?.focus(); }, []);
  useEffect(() => { if (made) doneRef.current?.focus(); }, [made]);
  const rooms = targetRooms(conversations ?? []);
  const chosen = rooms.find((r) => r.id === room);
  const members = chosen ? agents.filter((a) => chosen.memberIds.includes(a.id)) : [];
  const noTenants = view.tenants.length === 0;
  const handOk = !hand || (view.tenants.includes(tenant.trim()) && vendorIdOk(group.trim()));
  const problem: TKey | undefined = noTenants ? "plugins.channels.noTenants" : !chosen ? "plugins.channels.needRoom"
    : !members.some((a) => a.id === agent) ? "plugins.channels.needAgent" : !groupLabelOk(label) ? "plugins.channels.badLabel"
    : !handOk ? "plugins.channels.badHand" : undefined;
  const submit = async (ev: FormEvent) => {
    ev.preventDefault();
    setTried(true);
    if (blocked || problem || !markBusy(key, true)) return;
    const secrets: Record<string, string> = {};
    for (const s of entry.secrets ?? []) { const v = fields.current.get(s.name)?.value ?? ""; if (v !== "") secrets[s.name] = v; }
    for (const f of fields.current.values()) f.value = "";
    onNote(undefined);
    try {
      const r = await api.addChannelBinding(row.id, {
        channelId: entry.id, conversationId: room, agentId: agent, grant, senders, groupLabel: label.trim(), secrets,
        ...(hand ? { tenant: tenant.trim(), group: group.trim() } : {}),
      });
      markBusy(key, false);
      put(r.binding);
      setMade({ label: r.binding.groupLabel, ...(r.code ? { code: r.code } : {}), ...(r.expiresAt ? { expiresAt: r.expiresAt } : {}) });
    } catch (e) { markBusy(key, false); fail(key, e); }
  };
  if (made) {
    return (
      <div className="plugins-update-card" data-testid="plugins-channel-made" onKeyDown={escape(close)}>
        {made.code ? <PairCode code={made.code} {...(made.expiresAt ? { expiresAt: made.expiresAt } : {})} />
          : <p role="status">{tr("plugins.channels.madeOn", { label: cutText(made.label, 40) })}</p>}
        <button type="button" ref={doneRef} data-testid="plugins-channel-made-done" onClick={close}>{tr("plugins.channels.done")}</button>
      </div>
    );
  }
  const problemId = `${id}-problem`;
  return (
    <form className="mcp-endpoint-form plugins-update-card" data-testid="plugins-channel-add-form" data-entry={entry.id} noValidate aria-labelledby={`${id}-h`}
      onKeyDown={escape(close)} onSubmit={(ev) => void submit(ev)}>
      <h4 id={`${id}-h`}>{rich(tr("plugins.channels.addTitle"), { label: cutText(entry.label, 40) })}</h4>
      <p className="admin-sub" role="note" data-testid="plugins-channel-leaves">{tr("plugins.channels.leaves")}</p>
      {noTenants ? <p className="error" data-testid="plugins-channel-no-tenant">{tr("plugins.channels.noTenants")}</p> : null}
      <label className="vault-field">{tr("plugins.messages.room")}
        <select data-testid="plugins-channel-room" ref={roomRef} required aria-required="true" value={room}
          aria-invalid={tried && !chosen ? true : undefined} onChange={(ev) => { setRoom(ev.currentTarget.value); setAgent(""); }}>
          <option value="">{tr("plugins.messages.chooseRoom")}</option>
          {rooms.map((r) => <option key={r.id} value={r.id}>{r.title}</option>)}
        </select></label>
      {conversations !== undefined && rooms.length === 0 ? <p className="admin-sub" data-testid="plugins-channel-no-rooms">{tr("plugins.target.noRooms")}</p> : null}
      <label className="vault-field">{tr("plugins.channels.agent")}
        <select data-testid="plugins-channel-agent" required aria-required="true" value={agent} aria-describedby={`${id}-agent`}
          aria-invalid={tried && !members.some((a) => a.id === agent) ? true : undefined} onChange={(ev) => setAgent(ev.currentTarget.value)}>
          <option value="">{tr("plugins.channels.chooseAgent")}</option>
          {members.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
        </select></label>
      <p className="admin-sub" id={`${id}-agent`}>{tr(chosen && !members.length ? "plugins.channels.noAgents" : "plugins.channels.agentHint")}</p>
      <label className="vault-field">{tr("plugins.channels.label")}
        <input data-testid="plugins-channel-label" value={label} maxLength={80} required aria-required="true" aria-describedby={`${id}-label`}
          aria-invalid={tried && !groupLabelOk(label) ? true : undefined} onChange={(ev) => setLabel(ev.currentTarget.value)} /></label>
      <p className="admin-sub" id={`${id}-label`}>{tr("plugins.channels.labelHint")}</p>
      <GrantPicker name={`${id}-grant`} grant={grant} setGrant={setGrant} refuses={view.refusesGuests.includes(agent)} />
      <SendersPicker name={`${id}-senders`} senders={senders} setSenders={setSenders} />
      {(entry.secrets ?? []).length ? (
        <fieldset className="plugins-grants"><legend>{tr("plugins.channels.secrets")}</legend>
          {/* #1795 §14.4 [automapal-orcie-fe-3]: an audience value isn't secret, so it shows in clear; a key slot says who keeps it. */}
          {(entry.secrets ?? []).map((s) => {
            const audience = isPluginAudienceSlot(s), key = !audience && s.key === "rs256", hintId = `${id}-key-${s.name}`;
            return <Fragment key={s.name}>
              <label className="vault-field">{cutText(s.label, 40)}
                <input type={audience ? "text" : "password"} autoComplete="off" spellCheck={false} data-testid="plugins-channel-secret" data-secret={s.name}
                  {...(audience ? { "data-audience": "true", maxLength: 255 } : {})} {...(key ? { "data-key": "rs256", "aria-describedby": hintId } : {})}
                  ref={(el) => { if (el) fields.current.set(s.name, el); else fields.current.delete(s.name); }} /></label>
              {key ? <p className="admin-sub" id={hintId} data-testid="plugins-key-hint">{tr("plugins.secret.keyHint")}</p> : null}
            </Fragment>;
          })}
        </fieldset>
      ) : null}
      <label className="check"><input type="checkbox" data-testid="plugins-channel-hand" checked={hand} onChange={(ev) => setHand(ev.currentTarget.checked)} />
        <span>{tr("plugins.channels.hand")}</span></label>
      {hand ? <>
        <label className="vault-field">{tr("plugins.channels.tenant")}
          <select data-testid="plugins-channel-tenant" value={tenant} onChange={(ev) => setTenant(ev.currentTarget.value)}>
            <option value="">{tr("plugins.channels.chooseTenant")}</option>
            {view.tenants.map((t) => <option key={t} value={t}>{t}</option>)}
          </select></label>
        <label className="vault-field">{tr("plugins.channels.group")}
          <input data-testid="plugins-channel-group" value={group} spellCheck={false} autoComplete="off" onChange={(ev) => setGroup(ev.currentTarget.value)} /></label>
      </> : null}
      {tried && problem ? <p className="error" role="status" id={problemId} data-testid="plugins-channel-add-problem">{tr(problem)}</p> : null}
      <div className="row">
        <button type="submit" data-testid="plugins-channel-add-submit" aria-disabled={(!!blocked || isBusy(key) || (tried && !!problem)) || undefined}
          aria-describedby={[blocked, tried && problem ? problemId : ""].filter(Boolean).join(" ") || undefined}>
          {tr(hand ? "plugins.channels.addHand" : "plugins.channels.addPair")}</button>
        <button type="button" data-testid="plugins-channel-add-cancel" onClick={close}>{tr("common.cancel")}</button>
      </div>
    </form>
  );
}

function Audit({ view }: { view: PluginChannelsView }) {
  const tr = useT();
  if (!view.audit.length) return null;
  return (
    <details className="plugins-channel-audit" data-testid="plugins-channel-audit">
      <summary>{tr("plugins.channels.audit", { n: view.audit.length })}</summary>
      <ul>{view.audit.map((a, i) => (
        <li key={`${a.at}-${i}`} data-testid="plugins-channel-audit-line" data-kind={a.kind}>
          <time dateTime={a.at}>{formatDate(a.at, FULL)}</time>{" "}<code>{a.kind}</code>{" "}{cutText(a.detail, 200)}
        </li>
      ))}</ul>
    </details>
  );
}
