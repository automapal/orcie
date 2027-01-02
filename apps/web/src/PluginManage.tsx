import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { PluginChannels } from "./PluginChannels";
import { ApiError, PluginUpdateRefusedError, type Api, type PluginPackage, type PluginRow } from "./api";
import type { ConversationView, MessageView, PluginGrants, PluginMessagesEntry } from "./contract";
import { useFocusAfter } from "./focusAfter";
import { useT, type TKey } from "./i18n";
import { rich } from "./i18n/rich";
import { messagesEntriesOf, targetRooms, threadLine, type PluginMessagesTarget } from "./pluginAgentPorts";
import { urlSlotSyntax, type UrlSlotCheck } from "./pluginUrlSlot";
import { setNewGrant, type GrantState } from "./pluginGrants";
import { ago } from "./relativeTime";

/**
 * #1440 step 3 slice 3 [automapal-orcie-fe-3]: one installed plugin's Settings (approved grants and secret slots), Update and
 * Remove (docs/design/plugins-settings-ui.md §4, §5, §9). It sits at the end of the row in "Installed plugins"; what it says goes
 * through `onNote` into the block's one `plugins-note`, so a row never carries a second live region of its own.
 */

/** A message for `plugins-note`: `id` is the control it belongs to (tied with `aria-describedby`), `alert` makes it `role="alert"`. */
export type PluginNote = { id?: string; text: string; alert: boolean };
type Tr = (key: TKey, vars?: Readonly<Record<string, string | number>>) => string;
/** #1440 slice 3b: `url` marks an owner-set URL slot; `urlHost` is the host its approved URL sends to (never the URL itself). */
type SecretInfo = { name: string; label: string; hosts: string[]; url?: true; urlHost?: string };

/** The upload refusals that have their own words (§7); anything else says `plugins.install.err.other`. */
const REFUSALS = new Set(["bad_tar", "too_big", "bad_manifest", "api_mismatch", "bad_signature", "author_changed", "needs_docker"]);
const NEEDS_2FA = new Set(["needs_2fa", "2fa_setup_required", "not_enrolled", "2fa_required"]);

/** Dotted numeric versions, compared part by part; anything after a "-" (a pre-release) is left out. -1 when `a` is older. */
export function compareVersions(a: string, b: string): number {
  const parts = (v: string) => v.split("-")[0]!.split(".").map((n) => (/^\d+$/.test(n) ? Number(n) : 0));
  const x = parts(a), y = parts(b);
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const d = (x[i] ?? 0) - (y[i] ?? 0);
    if (d !== 0) return d < 0 ? -1 : 1;
  }
  return 0;
}

/** The grants a confirmed update sends: the ones approved before, plus the new ones still ticked (ports by id or path). */
export function unionGrants(a: PluginGrants, b: PluginGrants, keep: (key: string) => boolean): PluginGrants {
  const by = <T,>(old: readonly T[] | undefined, add: readonly T[] | undefined, key: (x: T) => string, kind: string): T[] | undefined => {
    const out = [...(old ?? [])];
    for (const x of add ?? []) if (keep(`${kind}${key(x)}`) && !out.some((o) => key(o) === key(x))) out.push(x);
    return out.length ? out : undefined;
  };
  const words = (old: readonly string[], add: readonly string[], kind: string) => [...old, ...add.filter((w) => keep(`${kind}${w}`) && !old.includes(w))];
  const signin = by(a.ports.signin, b.ports.signin, (p) => p.id, "port:signin:");
  const notify = by(a.ports.notify, b.ports.notify, (p) => p.id, "port:notify:");
  const hooks = by(a.ports.hooks, b.ports.hooks, (p) => p.path, "port:hooks:");
  // #1662 §11 [automapal-orcie-fe-3]: channel entries, by id.
  const channels = by(a.ports.channels, b.ports.channels, (p) => p.id, "port:channels:");
  return {
    ports: { ...(signin ? { signin } : {}), ...(notify ? { notify } : {}), ...(hooks ? { hooks } : {}), ...(channels ? { channels } : {}) },
    net: words(a.net, b.net, "net:"), secrets: words(a.secrets, b.secrets, "secret:"),
    people: words(a.people, b.people, "people:") as PluginGrants["people"],
  };
}

/** #1518: the values typed for secrets this update newly grants: ticked, not already a slot (a slot keeps its value), not empty. */
export function newSecretValues(names: readonly string[], slots: readonly { name: string }[], ticked: ReadonlySet<string>, read: (name: string) => string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const name of names) {
    if (!ticked.has(`secret:${name}`) || slots.some((s) => s.name === name)) continue;
    const v = read(name);
    if (v !== "") out[name] = v;
  }
  return out;
}

const list = (hosts: string[]): ReactNode => hosts.map((h, i) => <span key={h}>{i ? ", " : ""}<code>{h}</code></span>);

/** Each grant as one line in the §3 words, with its `data-grant` key. `noNet` adds "No internet access" when there is no host. */
export function grantLines(id: string, g: PluginGrants, secrets: readonly SecretInfo[], tr: Tr, noNet: boolean): { key: string; text: ReactNode }[] {
  const out: { key: string; text: ReactNode }[] = [];
  const str = (v: unknown) => (typeof v === "string" ? v : "");
  for (const p of g.ports.signin ?? []) out.push({ key: `port:signin:${str(p.id)}`, text: tr("plugins.grant.signin", { label: str(p.label) }) });
  for (const p of g.ports.notify ?? []) out.push({ key: `port:notify:${str(p.id)}`, text: tr(p.link ? "plugins.grant.notifyLink" : "plugins.grant.notify", { label: str(p.label) }) });
  for (const h of g.ports.hooks ?? []) out.push({ key: `port:hooks:${str(h.path)}`, text: rich(tr("plugins.grant.hook"), { path: <code>{`/plugins/${id}/hook/${str(h.path)}`}</code> }) });
  for (const c of g.ports.channels ?? []) out.push({ key: `port:channels:${str(c.id)}`, text: tr("plugins.grant.channels", { label: str(c.label) }) });
  for (const host of g.net) out.push({ key: `net:${host}`, text: rich(tr("plugins.grant.net"), { host: <code>{host}</code> }) });
  if (noNet && g.net.length === 0) out.push({ key: "net:", text: tr("plugins.grant.noNet") });
  for (const name of g.secrets) {
    const s = secrets.find((x) => x.name === name);
    // #1440 slice 3b [automapal-orcie-frontend]: an approved URL slot names the host it sends to; a new one asks for a URL.
    if (s?.url === true) {
      const key = noNet ? (s.urlHost ? "plugins.grant.secretUrlHost" : "plugins.grant.secretUrlNotSet") : "plugins.grant.secretUrl";
      out.push({ key: `secret:${name}`, text: rich(tr(key), { label: s.label, secret: <code>{name}</code>, host: <code>{s.urlHost ?? ""}</code> }) });
      continue;
    }
    out.push({ key: `secret:${name}`, text: rich(tr("plugins.grant.secret"), { label: s?.label ?? name, secret: <code>{name}</code>, hosts: list(s?.hosts ?? []) }) });
  }
  for (const p of g.people) out.push({ key: `people:${p}`, text: tr("plugins.grant.people") });
  return out;
}

const escape = (close: () => void) => (e: KeyboardEvent) => { if (e.key === "Escape" && !e.defaultPrevented) { e.preventDefault(); e.stopPropagation(); close(); } };

export function PluginManage({ api, row, rowId, needs2fa, needs2faId, noteFor, onNote, onRow, onUpdating, onRemoved, signedOut, onNeeds2fa, markBusy, isBusy, lead, tail, storeUpdate, conversations, loadThreads }: {
  api: Api; row: PluginRow;
  /** #1601 §3.1: the conversations (undefined while they load), to name a messages entry's room and offer the ones it can change to. */
  conversations?: readonly ConversationView[] | undefined;
  /** A room's recent threads, for the one-thread picker. */
  loadThreads?: ((roomId: string) => Promise<readonly MessageView[]>) | undefined;
  /** #1538 step 4: the package Browse → Update fetched for this row; `seq` grows with each press. */
  storeUpdate?: { pkg: PluginPackage; seq: number } | undefined;
  /** The row's id base (`${idBase}-plugin-${i}`): the ids in here start with it. */
  rowId: string;
  needs2fa: boolean; needs2faId: string;
  /** The note's element id when the note is about `key`, for `aria-describedby`. */
  noteFor: (key: string) => string | undefined;
  onNote: (note: PluginNote | undefined) => void;
  onRow: (row: PluginRow) => void;
  /** A confirmed update: the block says done or rolled back once the row shows which version runs. */
  onUpdating: (u: { id: string; name: string; from: string; to: string }, answer: PluginRow | undefined) => void;
  onRemoved: (row: PluginRow, already: boolean) => void;
  signedOut: (e: unknown) => boolean;
  onNeeds2fa: () => void;
  markBusy: (key: string, on: boolean) => boolean;
  isBusy: (key: string) => boolean;
  /** The row's own buttons (Restart, Review) and its Activity, kept on the same line as Settings, Update and Remove. */
  lead?: ReactNode; tail?: ReactNode;
}) {
  const tr = useT();
  const focusAfter = useFocusAfter();
  const toRow = (testid: string) => focusAfter({ row: row.id, rowTestid: "plugins-row", rowAttr: "plugin", testid });
  const approved = row.state !== "unapproved";
  const [settings, setSettings] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [card, setCard] = useState<{ from: "plugins-update" | "plugins-update-review"; stage: "file" | "loading" | "confirm"; pkg?: PluginPackage; error?: ReactNode } | undefined>(undefined);
  // #1518 [automapal-orcie-fe-2]: the new grants still ticked, and the new slots unticked because a new host they need was (as on the approve card).
  const [grantState, setGrantState] = useState<GrantState>({ on: new Set(), autoOff: new Map() });
  const ticked = grantState.on;
  /** An unsigned upload's "I understand" tick (§5): the same as an unsigned install's, and Confirm waits for it. */
  const [accepted, setAccepted] = useState(false);
  const unsignedRef = useRef<HTMLInputElement>(null);
  // #1440 slice 3b: a new URL slot's field on the update card, and its check result (the host or why it fails, never the URL).
  const urlFields = useRef(new Map<string, HTMLInputElement>());
  const [urlChecks, setUrlChecks] = useState<ReadonlyMap<string, UrlSlotCheck>>(new Map());
  const blocked = needs2fa ? needs2faId : undefined;
  const fail2fa = (e: unknown) => { if (e instanceof ApiError && e.code !== undefined && NEEDS_2FA.has(e.code)) onNeeds2fa(); };
  /** The element to focus as a card or confirm mounts, once. */
  const firstRef = useRef<HTMLElement | null>(null);
  const wantFirst = useRef(false);
  useEffect(() => { if (wantFirst.current && firstRef.current) { wantFirst.current = false; firstRef.current.focus(); } });
  const first = (el: HTMLElement | null) => { firstRef.current = el; };
  const fileRef = useRef<HTMLInputElement>(null), sigRef = useRef<HTMLInputElement>(null);
  // #1518: a newly granted secret's value lives only in its uncontrolled password field, read once at confirm and cleared at once,
  // as on the approve card (PluginApproveForm), so it never reaches React state, an attribute, the URL or storage.
  const secretFields = useRef(new Map<string, HTMLInputElement>());

  // ---- Remove (§5) ----
  const removeKey = `${row.id}/remove`;
  const openRemove = () => {
    if (needs2fa || removing) return;
    // One thing open at a time in a row: an update card being filled in is dropped, as Cancel would.
    if (card?.pkg && !(row.held && row.pendingId === card.pkg.pendingId)) void api.cancelPluginPackage(card.pkg.pendingId).catch(() => undefined);
    setCard(undefined);
    wantFirst.current = true; setRemoving(true);
  };
  const closeRemove = () => { setRemoving(false); toRow("plugins-remove"); };
  const remove = async () => {
    if (!markBusy(removeKey, true)) return;
    onNote(undefined);
    try {
      await api.removePlugin(row.id);
      markBusy(removeKey, false);
      onRemoved(row, false);
    } catch (e) {
      markBusy(removeKey, false);
      if (signedOut(e)) return;
      if (e instanceof ApiError && e.status === 404) { onRemoved(row, true); return; }
      fail2fa(e);
      setRemoving(false); toRow("plugins-remove");
      onNote({ id: removeKey, text: tr("plugins.remove.failed", { name: row.name }), alert: true });
    }
  };

  // ---- Update (§5) ----
  const updateKey = `${row.id}/update`;
  const openUpdate = () => {
    if (needs2fa || card) return;
    onNote(undefined); setGrantState({ on: new Set(), autoOff: new Map() }); wantFirst.current = true; setRemoving(false);
    setCard({ from: "plugins-update", stage: "file" });
  };
  const showPackage = (pkg: PluginPackage, from: "plugins-update" | "plugins-update-review") => {
    setGrantState({ on: new Set(grantLines(row.id, pkg.update?.newGrants ?? { ports: {}, net: [], secrets: [], people: [] }, pkg.secrets, tr, false).map((l) => l.key)), autoOff: new Map() });
    setAccepted(false);
    wantFirst.current = true; setUrlChecks(new Map());
    setCard({ from, stage: "confirm", pkg });
  };
  // #1538 step 4 [automapal-orcie-frontend]: Browse → Update had the server fetch the store's newer version; its card opens here.
  // A card already open on this row is replaced, and the upload it held is dropped as Cancel would (a held one is kept).
  const cardRef = useRef(card); cardRef.current = card;
  const showRef = useRef(showPackage); showRef.current = showPackage;
  useEffect(() => {
    if (!storeUpdate || storeUpdate.pkg.id !== row.id) return;
    const c = cardRef.current;
    if (c?.pkg && c.pkg.pendingId !== storeUpdate.pkg.pendingId && !(row.held && row.pendingId === c.pkg.pendingId)) {
      void api.cancelPluginPackage(c.pkg.pendingId).catch(() => undefined);
    }
    onNote(undefined); setRemoving(false); setSettings(false);
    showRef.current(storeUpdate.pkg, "plugins-update");
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per Update press (`seq`), not when the row is read again
  }, [storeUpdate]);
  const review = async () => {
    if (needs2fa || card || !row.pendingId) return;
    onNote(undefined); setRemoving(false);
    setCard({ from: "plugins-update-review", stage: "loading" });
    try { showPackage(await api.pluginPackage(row.pendingId), "plugins-update-review"); } catch (e) {
      if (signedOut(e)) return;
      fail2fa(e);
      wantFirst.current = true;
      setCard({ from: "plugins-update-review", stage: "file", error: tr(e instanceof ApiError && e.status === 410 ? "plugins.approve.expired" : "plugins.install.err.other") });
    }
  };
  const closeCard = (drop: boolean) => {
    const c = card;
    if (!c) return;
    setCard(undefined);
    const keepsHeld = row.held && row.pendingId && !(drop && c.pkg?.pendingId === row.pendingId);
    toRow(c.from === "plugins-update-review" && keepsHeld ? "plugins-update-review" : "plugins-update");
    // Cancel drops the upload (a held one too: the row stops offering Review); Not now keeps it so Review update can come back to it.
    if (drop && c.pkg && row.held && row.pendingId === c.pkg.pendingId) { const { held: _h, pendingId: _p, ...rest } = row; onRow(rest); }
    if (drop && c.pkg) void api.cancelPluginPackage(c.pkg.pendingId).catch(() => undefined);
  };
  const check = async () => {
    const file = fileRef.current?.files?.[0];
    if (!file || isBusy(updateKey) || !markBusy(updateKey, true)) return;
    const sig = sigRef.current?.files?.[0];
    try {
      const pkg = await api.uploadPluginUpdate(file, sig);
      markBusy(updateKey, false);
      if (pkg.id !== row.id) {
        void api.cancelPluginPackage(pkg.pendingId).catch(() => undefined);
        setCard((c) => c && { ...c, error: rich(tr("plugins.update.otherPlugin"), { id: <code>{pkg.id}</code>, name: row.name }) });
        return;
      }
      showPackage(pkg, card?.from ?? "plugins-update");
    } catch (e) {
      markBusy(updateKey, false);
      if (signedOut(e)) return;
      fail2fa(e);
      const code = e instanceof ApiError ? e.code : undefined;
      const text = e instanceof ApiError && e.status === 413 ? tr("plugins.install.tooBig")
        : code && REFUSALS.has(code) ? rich(tr(`plugins.install.err.${code}` as TKey), {
          field: <code>{e instanceof PluginUpdateRefusedError ? e.manifestField ?? "?" : "?"}</code>,
          range: <code>{e instanceof PluginUpdateRefusedError ? e.range ?? "?" : "?"}</code> })
        : tr("plugins.install.err.other");
      setCard((c) => c && { ...c, error: text });
    }
  };
  const confirmUpdate = async () => {
    const pkg = card?.pkg;
    if (!pkg) return;
    const unsigned = pkg.badge === "unsigned";
    if (unsigned && !accepted) { if (!isBusy(updateKey)) unsignedRef.current?.focus(); return; }
    if (!markBusy(updateKey, true)) return;
    const extra = pkg.update?.newGrants;
    const grants = extra ? unionGrants(row.grants, extra, (k) => ticked.has(k)) : row.grants;
    // #1518: the values typed for new plain secrets; new URL slots take theirs from the URL field instead.
    const secrets = newSecretValues((extra?.secrets ?? []).filter((n) => !isUrlSlot(`secret:${n}`)), row.slots, ticked, (name) => secretFields.current.get(name)?.value ?? "");
    for (const f of secretFields.current.values()) f.value = "";
    // The URLs typed into new URL slots that stay ticked; the fields are emptied now, whatever the answer.
    for (const [name, el] of urlFields.current) {
      if (ticked.has(`secret:${name}`) && el.value !== "") secrets[name] = el.value;
      el.value = "";
    }
    setUrlChecks(new Map());
    try {
      const next = await api.approvePluginUpdate(row.id, pkg.pendingId, grants, secrets, unsigned);
      markBusy(updateKey, false);
      setCard(undefined); toRow("plugins-update");
      onUpdating({ id: row.id, name: row.name, from: row.version, to: pkg.version }, next);
    } catch (e) {
      markBusy(updateKey, false);
      if (signedOut(e)) return;
      fail2fa(e);
      if (e instanceof ApiError && e.status === 410) {
        wantFirst.current = true;
        setCard((c) => c && { from: c.from, stage: "file", error: tr("plugins.approve.expired") });
        return;
      }
      const urlSlot = e instanceof ApiError ? e.extra?.urlSlot : undefined;
      const label = urlSlot ? slotsInfo.find((x) => x.name === urlSlot.name)?.label ?? urlSlot.name : "";
      setCard((c) => c && { ...c, error: urlSlot ? rich(tr("plugins.url.refused"), { label, reason: tr(`plugins.url.reason.${urlSlot.reason}` as TKey) })
        : tr("plugins.update.failed", { name: row.name }) });
    }
  };
  const notNow = () => {
    const pkg = card?.pkg;
    if (!pkg) return;
    setCard(undefined);
    onRow({ ...row, held: { version: pkg.version, newGrants: pkg.update?.newGrants ?? { ports: {}, net: [], secrets: [], people: [] } }, pendingId: pkg.pendingId });
    toRow("plugins-update-review");
  };

  const slotsInfo: SecretInfo[] = [...row.slots, ...(card?.pkg?.secrets ?? [])];
  const settingsId = `${rowId}-settings`, cardTitle = `${rowId}-update-title`, cardError = `${rowId}-update-error`;
  const pkg = card?.pkg;
  const more = pkg?.update?.moreGrants === true;
  const down = pkg ? compareVersions(pkg.version, row.version) < 0 : false;
  const updating = isBusy(updateKey);
  const unsignedPkg = pkg?.badge === "unsigned", unsignedId = `${rowId}-update-unsigned`;
  const isUrlSlot = (key: string) => key.startsWith("secret:") && slotsInfo.find((x) => x.name === key.slice(7))?.url === true;
  /** A new URL slot, still ticked, whose URL fails the checks: it blocks Update. */
  const badUrl = card?.stage === "confirm" ? slotsInfo.find((x) => x.url === true && ticked.has(`secret:${x.name}`) && urlChecks.get(x.name)?.ok === false) : undefined;
  const urlBlocksId = `${rowId}-update-url-blocks`;
  const newLines = pkg?.update ? grantLines(row.id, pkg.update.newGrants, slotsInfo, tr, false) : [];
  const newKeys = newLines.map((l) => l.key);
  /** A new URL slot's field on the update card, under its checkbox while it stays ticked. */
  const urlField = (l: { key: string }): ReactNode => {
    if (!isUrlSlot(l.key) || !ticked.has(l.key)) return null;
    const slot = slotsInfo.find((x) => `secret:${x.name}` === l.key)!;
    const check = urlChecks.get(slot.name), noteId = `${rowId}-update-url-${slot.name}`;
    return (
      <div key={`${l.key}/url`} className="plugins-url-field" data-secret={slot.name}>
        <label className="vault-field">
          <span>{rich(tr("plugins.secret.url"), { label: slot.label })}</span>
          <input type="password" inputMode="url" autoComplete="off" spellCheck={false} data-testid="plugins-secret-input" data-secret={slot.name}
            data-url="true" aria-invalid={check?.ok === false || undefined} aria-describedby={noteId}
            ref={(el) => { if (el) urlFields.current.set(slot.name, el); else urlFields.current.delete(slot.name); }}
            onInput={(e) => { const v = e.currentTarget.value; setUrlChecks((c) => { const n = new Map(c); if (v === "") n.delete(slot.name); else n.set(slot.name, urlSlotSyntax(v)); return n; }); }} />
        </label>
        {check === undefined ? <p className="admin-sub" id={noteId}>{tr("plugins.grant.urlEmpty")}</p>
          : check.ok ? <p className="admin-sub" id={noteId} data-testid="plugins-url-host" data-host={check.host}>{rich(tr("plugins.grant.urlHost"), { host: <strong><code>{check.host}</code></strong> })}</p>
          : <p className="error" id={noteId} data-testid="plugins-url-reason" data-reason={check.reason}>{tr(`plugins.url.reason.${check.reason}` as TKey)}</p>}
      </div>
    );
  };

  return (
    <>
      <div className="row plugins-actions">
        {lead}
        {approved ? (
          <button type="button" data-testid="plugins-settings" aria-expanded={settings} aria-controls={settings ? settingsId : undefined}
            aria-describedby={`${rowId}-name`} onClick={() => setSettings((s) => !s)}>{tr("plugins.settings")}</button>
        ) : null}
        {approved ? (
          <button type="button" data-testid="plugins-update" aria-expanded={card !== undefined && card.from === "plugins-update"}
            aria-disabled={needs2fa || undefined} aria-describedby={[`${rowId}-name`, blocked].filter(Boolean).join(" ")} onClick={openUpdate}>{tr("plugins.update")}</button>
        ) : null}
        {approved && row.held && row.pendingId ? (
          <button type="button" data-testid="plugins-update-review" aria-expanded={card !== undefined && card.from === "plugins-update-review"}
            aria-disabled={needs2fa || undefined} aria-describedby={[`${rowId}-name`, blocked].filter(Boolean).join(" ")} onClick={() => void review()}>{tr("plugins.update.review")}</button>
        ) : null}
        <button type="button" data-testid="plugins-remove" aria-disabled={needs2fa || undefined}
          aria-describedby={[`${rowId}-name`, blocked, noteFor(removeKey)].filter(Boolean).join(" ")} onClick={openRemove}>{tr("plugins.remove")}</button>
        {tail}
      </div>

      {settings ? (
        <div className="plugins-settings-panel" id={settingsId}>
          <p className="plugins-sub"><strong>{tr("plugins.grants.approved")}</strong></p>
          <ul className="plugins-grant-lines">
            {grantLines(row.id, row.grants, row.slots, tr, true).map((l) => <li key={l.key} data-grant={l.key}>{l.text}</li>)}
          </ul>
          <SavedSettings api={api} pluginId={row.id} signedOut={signedOut} />
          {messagesEntriesOf(row.grants.ports.messages, row.grants.people).map((e) => (
            <MessagesTarget key={e.id} api={api} row={row} entry={e} rowId={rowId} blocked={blocked} noteFor={noteFor} onNote={onNote} onRow={onRow}
              signedOut={signedOut} fail2fa={fail2fa} markBusy={markBusy} isBusy={isBusy} conversations={conversations} loadThreads={loadThreads} />
          ))}
          {(row.grants.ports.channels ?? []).length ? (
            <PluginChannels api={api} row={row} rowId={rowId} blocked={blocked} noteFor={noteFor} onNote={onNote} signedOut={signedOut}
              fail2fa={fail2fa} markBusy={markBusy} isBusy={isBusy} conversations={conversations} />
          ) : null}
          {row.slots.map((s) => (
            <SecretSlot key={s.name} api={api} row={row} slot={s} rowId={rowId} blocked={blocked} noteFor={noteFor} onNote={onNote} onRow={onRow}
              signedOut={signedOut} fail2fa={fail2fa} markBusy={markBusy} />
          ))}
        </div>
      ) : null}

      {card ? (
        <div className="plugins-update-card" role="group" aria-labelledby={cardTitle} data-testid="plugins-install-card" onKeyDown={escape(() => closeCard(true))}>
          <h4 id={cardTitle}>{tr("plugins.update.title", { name: row.name })}</h4>
          {card.stage === "loading" ? <p role="status">{tr("common.loading")}</p> : null}
          {card.stage === "file" ? <>
            <label className="vault-field">
              <span>{tr("plugins.install.file")}</span>
              <input type="file" accept=".orcieplugin" data-testid="plugins-install-file" ref={(el) => { fileRef.current = el; first(el); }}
                aria-describedby={card.error ? cardError : undefined} onChange={() => setCard((c) => c && { ...c, error: undefined })} />
            </label>
            <label className="vault-field">
              <span>{tr("plugins.install.sig")}</span>
              <input type="file" accept=".sig" data-testid="plugins-install-sig" ref={sigRef} />
            </label>
          </> : null}
          {card.stage === "confirm" && pkg ? <>
            {down ? <p className="plugins-warn" data-testid="plugins-update-downgrade">{tr("plugins.update.downgrade")}</p> : null}
            {more ? <>
              <p tabIndex={-1} ref={first}>{tr("plugins.update.moreGrants")}</p>
              <p className="plugins-sub"><strong>{tr("plugins.grants.approved")}</strong></p>
              <ul className="plugins-grant-lines">
                {grantLines(row.id, row.grants, slotsInfo, tr, true).map((l) => <li key={l.key}>{l.text}</li>)}
              </ul>
              <fieldset className="plugins-grants">
                <legend>{tr("plugins.update.newGrants")}</legend>
                {newLines.map((l) => {
                  const why = grantState.autoOff.get(l.key), whyId = `${rowId}-update-why-${l.key}`;
                  const name = l.key.startsWith("secret:") ? l.key.slice("secret:".length) : undefined;
                  const field = name !== undefined && ticked.has(l.key) && !isUrlSlot(l.key) && !row.slots.some((s) => s.name === name);
                  const hintId = `${rowId}-update-secret-${name}`;
                  return (
                    <div key={l.key} className="plugins-grant-item">
                      <label className="plugins-grant-line">
                        <input type="checkbox" data-testid="plugins-grant" data-grant={l.key} checked={ticked.has(l.key)}
                          aria-describedby={why ? whyId : undefined}
                          onChange={(e) => { const on = e.currentTarget.checked; setGrantState((s) => setNewGrant(newKeys, slotsInfo, s, l.key, on)); }} />
                        <span>{l.text} <span className="plugins-badge new">{tr("plugins.grant.new")}</span></span>
                      </label>
                      {why ? <p className="admin-sub" id={whyId} data-testid="plugins-secret-why">{rich(tr("plugins.grant.secretNeedsHost"), { host: <code>{why}</code> })}</p> : null}
                      {field ? (
                        <label className="vault-field plugins-update-secret">
                          {rich(tr("plugins.secret.value"), { label: slotsInfo.find((s) => s.name === name)?.label ?? name })}
                          <input type="password" autoComplete="off" spellCheck={false} data-testid="plugins-secret-input" data-secret={name}
                            aria-describedby={hintId}
                            ref={(el) => { if (el) secretFields.current.set(name, el); else secretFields.current.delete(name); }} />
                          <span className="field-hint" id={hintId}>{tr("plugins.update.secretLater")}</span>
                        </label>
                      ) : null}
                      {urlField(l)}
                    </div>
                  );
                })}
              </fieldset>
            </> : (
              <p tabIndex={-1} ref={first}>{rich(tr("plugins.update.confirm"), { name: row.name, from: <code>{row.version}</code>, to: <code>{pkg.version}</code> })}</p>
            )}
            {unsignedPkg ? (
              <label className="check plugins-unsigned">
                <input type="checkbox" data-testid="plugins-approve-unsigned" required aria-required="true" ref={unsignedRef}
                  checked={accepted} onChange={(e) => setAccepted(e.currentTarget.checked)} />
                <span id={unsignedId}>{tr("plugins.approve.unsigned")}</span>
              </label>
            ) : null}
          </> : null}
          {badUrl ? <p className="admin-sub" role="status" id={urlBlocksId} data-testid="plugins-url-blocks">{rich(tr("plugins.grant.urlBlocks"), { label: badUrl.label })}</p> : null}
          {card.error ? <p className="error" role="alert" id={cardError} data-testid="plugins-install-error">{card.error}</p> : null}
          {card.stage !== "loading" ? (
            <div className="row">
              {card.stage === "file" ? (
                <button type="button" data-testid="plugins-install-check" aria-disabled={updating || undefined} onClick={() => void check()}>{tr("plugins.install.check")}</button>
              ) : <>
                <button type="button" data-testid="plugins-update-confirm" aria-disabled={updating || badUrl !== undefined || (unsignedPkg && !accepted) || undefined}
                  aria-describedby={[badUrl ? urlBlocksId : "", unsignedPkg && !accepted ? unsignedId : "", card.error ? cardError : ""].filter(Boolean).join(" ") || undefined}
                  onClick={() => { if (badUrl) { urlFields.current.get(badUrl.name)?.focus(); return; } void confirmUpdate(); }}>{tr("plugins.update")}</button>
                {more ? <button type="button" data-testid="plugins-update-notnow" onClick={notNow}>{tr("plugins.update.notNow")}</button> : null}
              </>}
              <button type="button" data-testid="plugins-update-cancel" onClick={() => closeCard(true)}>{tr("common.cancel")}</button>
            </div>
          ) : null}
        </div>
      ) : null}

      {removing ? (
        <div className="confirm-card" role="note" data-testid="plugins-remove-confirm" onKeyDown={escape(closeRemove)}>
          <p>{tr("plugins.remove.lead", { name: row.name })}</p>
          {row.signInOnly > 0 ? <p>{tr("plugins.remove.warnSignIn", { count: row.signInOnly, name: row.name })}</p> : null}
          {/* #1601 slice 4a [automapal-orcie-fe-3] (plugin-agent-ports.md §7): what Remove takes from agents and rooms. */}
          {row.removes ? <p data-testid="plugins-remove-counts">{tr("plugins.remove.counts", { n: row.removes.tools, m: row.removes.agents, room: row.removes.room })}</p> : null}
          <div className="row">
            <button type="button" data-testid="plugins-remove-no" ref={first} onClick={closeRemove}>{tr("common.cancel")}</button>
            <button type="button" className="danger" data-testid="plugins-remove-yes" aria-disabled={isBusy(removeKey) || undefined}
              onClick={() => void remove()}>{tr("plugins.remove.yes", { name: row.name })}</button>
          </div>
        </div>
      ) : null}
    </>
  );
}

/** One secret slot (§4): its label, NAME and hosts, whether it is set, and a value field that never shows a value back. */
function SecretSlot({ api, row, slot, rowId, blocked, noteFor, onNote, onRow, signedOut, fail2fa, markBusy }: {
  api: Api; row: PluginRow; slot: PluginRow["slots"][number]; rowId: string; blocked: string | undefined;
  noteFor: (key: string) => string | undefined; onNote: (n: PluginNote | undefined) => void; onRow: (row: PluginRow) => void;
  signedOut: (e: unknown) => boolean; fail2fa: (e: unknown) => void; markBusy: (key: string, on: boolean) => boolean;
}) {
  const tr = useT();
  const input = useRef<HTMLInputElement>(null);
  const [clearing, setClearing] = useState(false);
  const cancelRef = useRef<HTMLButtonElement | null>(null);
  const wantCancel = useRef(false);
  useEffect(() => { if (clearing && wantCancel.current && cancelRef.current) { wantCancel.current = false; cancelRef.current.focus(); } }, [clearing]);
  const key = `${row.id}/secret/${slot.name}`;
  const base = `${rowId}-secret-${slot.name}`;
  const putSlot = (next: PluginRow["slots"][number]) => onRow({ ...row, slots: row.slots.map((s) => (s.name === slot.name ? next : s)) });

  const save = async () => {
    const el = input.current;
    if (!el || blocked) return;
    const value = el.value;
    // #1440 slice 3b [automapal-orcie-frontend]: a URL that fails the checks stays in the field (it was never sent) and says why.
    const check = slot.url === true && value !== "" ? urlSlotSyntax(value) : undefined;
    if (check && !check.ok) {
      onNote({ id: key, text: tr("plugins.url.refused", { label: slot.label, reason: tr(`plugins.url.reason.${check.reason}` as TKey) }), alert: true });
      return;
    }
    // The value leaves the page with the request: the field is emptied now, whatever the answer.
    el.value = "";
    if (value === "" || !markBusy(key, true)) return;
    onNote(undefined);
    try {
      const r = await api.setPluginSecret(row.id, slot.name, value);
      markBusy(key, false);
      // A new host waits for approval: nothing was saved, the old URL (and its host) stays in use.
      if (r.held) { onNote({ id: key, text: tr("plugins.secret.held", { host: check?.ok ? check.host : "?" }), alert: false }); return; }
      const { setAt: _old, ...rest } = slot;
      putSlot({ ...rest, set: r.set, ...(r.setAt ? { setAt: r.setAt } : {}), ...(check?.ok ? { urlHost: check.host } : {}) });
      onNote({ id: key, text: tr("plugins.secret.saved", { label: slot.label }), alert: false });
    } catch (e) {
      markBusy(key, false);
      if (signedOut(e)) return;
      fail2fa(e);
      const urlSlot = e instanceof ApiError ? e.extra?.urlSlot : undefined;
      onNote({ id: key, text: urlSlot ? tr("plugins.url.refused", { label: slot.label, reason: tr(`plugins.url.reason.${urlSlot.reason}` as TKey) })
        : tr("plugins.secret.saveFailed", { label: slot.label }), alert: true });
    }
  };
  const close = () => { setClearing(false); input.current?.closest("[data-secret]")?.querySelector<HTMLButtonElement>("[data-testid=plugins-secret-clear]")?.focus(); };
  const clear = async () => {
    if (!markBusy(key, true)) return;
    onNote(undefined);
    setClearing(false);
    try {
      await api.clearPluginSecret(row.id, slot.name);
      markBusy(key, false);
      const { setAt: _old, ...rest } = slot;
      putSlot({ ...rest, set: false });
      onNote({ id: key, text: tr("plugins.secret.cleared", { label: slot.label }), alert: false });
      input.current?.focus();
    } catch (e) {
      markBusy(key, false);
      if (signedOut(e)) return;
      fail2fa(e);
      onNote({ id: key, text: tr("plugins.secret.clearFailed", { label: slot.label }), alert: true });
    }
  };
  const running = row.state === "running" || row.state === "starting" || row.state === "restarting" || row.state === "held";
  const stateText = slot.set ? (slot.setAt ? tr("plugins.secret.setAgo", { ago: ago(slot.setAt) }) : tr("plugins.secret.set"))
    : running ? `${tr("plugins.secret.notSet")} · ${tr("plugins.secret.notSetRunning")}` : tr("plugins.secret.notSet");
  const describedBy = [`${base}-state`, blocked, noteFor(key)].filter(Boolean).join(" ");
  return (
    <div className="plugins-secret" data-testid="plugins-secret" data-secret={slot.name} role="group" aria-labelledby={`${base}-label`}>
      <p className="plugins-sub" id={`${base}-label`}><strong>{slot.label}</strong> <code>{slot.name}</code></p>
      <p className="admin-sub" data-testid={slot.url === true ? "plugins-secret-url-host" : undefined} data-host={slot.urlHost}>
        {slot.url !== true ? list(slot.hosts)
          : slot.urlHost ? rich(tr("plugins.secret.urlHost"), { host: <code>{slot.urlHost}</code> }) : tr("plugins.secret.urlNone")}
      </p>
      <p><span className={slot.set ? "provider-state on" : "provider-state todo"} id={`${base}-state`} data-testid="plugins-secret-state" data-set={slot.set ? "true" : "false"}>{stateText}</span></p>
      <form className="row" onSubmit={(e) => { e.preventDefault(); void save(); }}>
        <label className="vault-field">
          <span>{tr(slot.url === true ? "plugins.secret.url" : "plugins.secret.value", { label: slot.label })}</span>
          <input type="password" inputMode={slot.url === true ? "url" : undefined} autoComplete="off" spellCheck={false} data-testid="plugins-secret-input" ref={input}
            aria-disabled={blocked ? true : undefined} readOnly={blocked !== undefined} aria-describedby={describedBy} />
        </label>
        <button type="submit" data-testid="plugins-secret-save" aria-disabled={blocked ? true : undefined} aria-describedby={describedBy}>{tr("plugins.secret.save")}</button>
        {slot.set ? (
          <button type="button" data-testid="plugins-secret-clear" aria-disabled={blocked ? true : undefined} aria-describedby={describedBy}
            onClick={() => { if (blocked) return; wantCancel.current = true; setClearing(true); }}>{tr("plugins.secret.clear")}</button>
        ) : null}
      </form>
      {clearing ? (
        <div className="confirm-card" role="note" onKeyDown={escape(close)}>
          <p>{tr("plugins.secret.clearConfirm", { label: slot.label })}</p>
          <div className="row">
            <button type="button" ref={cancelRef} onClick={close}>{tr("common.cancel")}</button>
            <button type="button" className="danger" data-testid="plugins-secret-clear-yes" onClick={() => void clear()}>{tr("plugins.secret.clear")}</button>
          </div>
        </div>
      ) : null}
    </div>
  );
}

/** Why a target change was refused, by the server's code; anything else says `plugins.target.failed`. */
const TARGET_REFUSALS: Readonly<Record<string, TKey>> = {
  bad_target: "plugins.target.badTarget", grant_not_requested: "plugins.target.notGranted",
};

/**
 * #1601 §3.1 [automapal-orcie-frontend] (docs/design/plugin-agent-ports.md §3.1): where one granted `messages` entry posts, and Change,
 * which offers the rooms it can post into (never a DM or a room shared from a peer Orcie) or one thread of one. Saving needs two-step
 * sign-in, as every other plugin change does. An entry without a target, or whose room is gone, says it has none.
 */
function MessagesTarget({ api, row, entry, rowId, blocked, noteFor, onNote, onRow, signedOut, fail2fa, markBusy, isBusy, conversations, loadThreads }: {
  api: Api; row: PluginRow; entry: PluginMessagesEntry; rowId: string; blocked: string | undefined;
  noteFor: (key: string) => string | undefined; onNote: (n: PluginNote | undefined) => void; onRow: (row: PluginRow) => void;
  signedOut: (e: unknown) => boolean; fail2fa: (e: unknown) => void; markBusy: (key: string, on: boolean) => boolean; isBusy: (key: string) => boolean;
  conversations: readonly ConversationView[] | undefined; loadThreads: ((roomId: string) => Promise<readonly MessageView[]>) | undefined;
}) {
  const tr = useT();
  const key = `${row.id}/target/${entry.id}`;
  const base = `${rowId}-target-${entry.id}`;
  const current = row.targets?.find((t) => t.entry === entry.id);
  const room = current ? conversations?.find((c) => c.id === current.conversationId) : undefined;
  // A target whose room is no longer listed (deleted) is no target.
  const has = current !== undefined && (conversations === undefined || room !== undefined);
  const [draft, setDraft] = useState<PluginMessagesTarget | null | undefined>(undefined);
  const editing = draft !== undefined;
  const [threads, setThreads] = useState<ReadonlyMap<string, readonly MessageView[]>>(new Map());
  const changeRef = useRef<HTMLButtonElement>(null);
  const firstRef = useRef<HTMLSelectElement>(null);
  const refocus = useRef(false);
  useEffect(() => {
    if (editing) firstRef.current?.focus();
    else if (refocus.current) { refocus.current = false; changeRef.current?.focus(); }
  }, [editing]);
  const rooms = targetRooms(conversations ?? []);
  const want = (roomId: string) => {
    if (roomId !== "" && loadThreads && !threads.has(roomId)) {
      loadThreads(roomId).then((ms) => setThreads((t) => new Map(t).set(roomId, ms)), () => { /* only the room can be chosen then */ });
    }
  };
  const open = () => {
    if (blocked) return;
    const start = has && current ? { conversationId: current.conversationId, ...(current.parentSeq ? { parentSeq: current.parentSeq } : {}) } : null;
    if (start) want(start.conversationId);
    setDraft(start);
  };
  // Change is not mounted while the editor is open, so focus goes back to it once it is.
  const close = () => { refocus.current = true; setDraft(undefined); };
  // #1680 [automapal-orcie-frontend]: the server says not_found both for an uninstalled plugin and for an entry an update dropped, so
  // the installed list tells them apart. A row without the entry is shown as it now is. If the list can't be read, or still has the
  // entry, the page says only that it failed.
  const whyNotFound = async (): Promise<TKey> => {
    let fresh: PluginRow | undefined;
    try { fresh = (await api.plugins()).plugins.find((p) => p.id === row.id); } catch { return "plugins.target.failed"; }
    if (!fresh) return "plugins.target.gone";
    if (fresh.grants.ports.messages?.some((m) => m.id === entry.id)) return "plugins.target.failed";
    onRow(fresh);
    return "plugins.target.entryGone";
  };
  const save = async () => {
    if (blocked || !draft || !markBusy(key, true)) return;
    onNote(undefined);
    try {
      const r = await api.setPluginTarget(row.id, entry.id, draft, current?.asMember);
      markBusy(key, false);
      onRow(r ?? { ...row, targets: [...(row.targets ?? []).filter((t) => t.entry !== entry.id), { entry: entry.id, ...draft, asMember: current?.asMember ?? false }] });
      close();
      onNote({ id: key, text: tr("plugins.target.saved", { label: entry.label }), alert: false });
    } catch (e) {
      markBusy(key, false);
      if (signedOut(e)) return;
      fail2fa(e);
      const code = e instanceof ApiError ? e.code : undefined;
      const why = code === "not_found" ? await whyNotFound() : (code && TARGET_REFUSALS[code]) || "plugins.target.failed";
      onNote({ id: key, text: tr(why, { label: entry.label }), alert: true });
    }
  };
  const title = room?.title ?? "";
  const stateText = !has ? tr("plugins.target.none")
    : conversations === undefined ? tr("common.loading")
    : current?.parentSeq ? tr("plugins.target.thread", { room: title, seq: current.parentSeq }) : tr("plugins.target.room", { room: title });
  const describedBy = [`${base}-state`, blocked, noteFor(key)].filter(Boolean).join(" ");
  const draftThreads = draft ? threads.get(draft.conversationId) ?? [] : [];
  return (
    <div className="plugins-secret" data-testid="plugins-target" data-entry={entry.id} role="group" aria-labelledby={`${base}-label`}>
      <p className="plugins-sub" id={`${base}-label`}>{rich(tr("plugins.target.title"), { label: <strong>{entry.label}</strong> })}</p>
      <p><span className={has ? "provider-state on" : "provider-state todo"} id={`${base}-state`} data-testid="plugins-target-state"
        data-has={has ? "true" : "false"}>{stateText}</span></p>
      {!editing ? (
        <button type="button" data-testid="plugins-target-change" ref={changeRef} aria-disabled={blocked ? true : undefined} aria-describedby={describedBy}
          onClick={open}>{tr("plugins.target.change")}</button>
      ) : (
        <form className="plugins-messages-target" onKeyDown={escape(close)} onSubmit={(ev) => { ev.preventDefault(); void save(); }}>
          <label className="vault-field">{tr("plugins.messages.room")}
          <select data-testid="plugins-messages-target" data-entry={entry.id} required aria-required="true" ref={firstRef}
            aria-describedby={[blocked, noteFor(key)].filter(Boolean).join(" ") || undefined} value={draft?.conversationId ?? ""}
            onChange={(ev) => { const id = ev.currentTarget.value; want(id); setDraft(id === "" ? null : { conversationId: id }); }}>
            <option value="">{tr("plugins.messages.chooseRoom")}</option>
            {rooms.map((r) => <option key={r.id} value={r.id}>{r.title}</option>)}
          </select></label>
          {conversations !== undefined && rooms.length === 0 ? <p className="admin-sub" data-testid="plugins-messages-no-rooms">{tr("plugins.target.noRooms")}</p> : null}
          {draft ? (
            <label className="vault-field">{tr("plugins.messages.thread")}
            <select data-testid="plugins-messages-thread" data-entry={entry.id} value={draft.parentSeq ?? ""}
              onChange={(ev) => { const v = Number(ev.currentTarget.value); setDraft({ conversationId: draft.conversationId, ...(v > 0 ? { parentSeq: v } : {}) }); }}>
              <option value="">{tr("plugins.messages.newThread")}</option>
              {draft.parentSeq && !draftThreads.some((m) => m.seq === draft.parentSeq) ? <option value={draft.parentSeq}>{`#${draft.parentSeq}`}</option> : null}
              {draftThreads.map((m) => <option key={m.seq} value={m.seq}>{threadLine(m)}</option>)}
            </select></label>
          ) : null}
          <div className="row">
            <button type="submit" data-testid="plugins-target-save" aria-disabled={blocked || !draft || isBusy(key) ? true : undefined}
              aria-describedby={describedBy}>{tr("plugins.target.save")}</button>
            <button type="button" data-testid="plugins-target-cancel" onClick={close}>{tr("common.cancel")}</button>
          </div>
        </form>
      )}
    </div>
  );
}

/** Q169 (#2038 §6.2) [automapal-orcie-fe-3]: the saved mode, read from GET /api/plugins/:id/settings as the panel opens. A plugin
 *  with no settings (404), or a failed read, shows nothing. */
function SavedSettings({ api, pluginId, signedOut }: { api: Api; pluginId: string; signedOut: (e: unknown) => boolean }) {
  const tr = useT();
  const [reach, setReach] = useState<"cloud" | "own" | undefined>(undefined);
  const signedOutRef = useRef(signedOut); signedOutRef.current = signedOut;
  useEffect(() => {
    let live = true;
    api.pluginSettings(pluginId).then((v) => { if (live) setReach(v.reach); }, (e: unknown) => { if (live) signedOutRef.current(e); });
    return () => { live = false; };
  }, [api, pluginId]);
  if (!reach) return null;
  return (
    <p className="plugins-sub" data-testid="plugin-settings-saved" data-reach={reach}>
      {tr("plugins.settings.saved", { mode: tr(reach === "cloud" ? "plugins.settings.saved.cloud" : "plugins.settings.saved.own") })}
    </p>
  );
}
