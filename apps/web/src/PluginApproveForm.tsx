// #1440 step 3 slice 2 [automapal-orcie-fe-4] (docs/design/plugins-settings-ui.md §3, §4, §9): the approval form, generated from
// the uploaded manifest. Every grant is a checkbox, ticked by default; the plugin gets only what stays ticked. The words are
// core's strings, never the plugin's: plugin text (name, author, labels, hosts) is React text only, hosts and ids in <code>, through i18n/rich so a
// plugin string holding `{x}` is never filled in.
// Secret values live only in the uncontrolled password fields: they are read once at submit and the fields are cleared at once,
// so a value never reaches React state, an attribute, the URL or storage.
// #1440 slice 3b [automapal-orcie-frontend] (plugin-host.md §2, §7): an owner-set URL slot (`url: true`) takes a URL instead of
// naming hosts. Only its check result (the host, or why it fails) is kept in state, never the URL: the path can be the credential.
// A ticked URL slot whose URL fails blocks Approve until it is fixed, emptied or unticked.
// #1601 slice 4a [automapal-orcie-fe-3] (docs/design/plugin-agent-ports.md §3, §4, §7): the `messages` entries, each with a required
// room (or one thread of it) while ticked, and its "as linked members" tick; the plugin's tools, its description quoted as plain text and
// marked as the plugin's; the agents that get them (none until chosen); and "Answer its own messages", unticked. A ticked entry with no
// room blocks Approve, as a failing URL slot does.
import { useEffect, useId, useRef, useState, type FormEvent, type KeyboardEvent, type ReactNode } from "react";
import type { PluginApproval, PluginPending } from "./api";
import type { AgentView, ConversationView, MessageView } from "./contract";
import { threadLine, type PluginAgentPortsApproval, type PluginMessagesTarget } from "./pluginAgentPorts";
import { useT, type TKey } from "./i18n";
import { rich } from "./i18n/rich";
import { initialGrants, msgKey, msgMemberKey, netKey, PEOPLE_LINK, peopleOffNote, portKey, secretKey, secretValues, setGrant, toGrants, toolKey, type GrantKey, type GrantState } from "./pluginGrants";
import { urlSlotSyntax, type UrlSlotCheck } from "./pluginUrlSlot";

export function PluginApproveForm({ pending, busy, error, errorId, onApprove, onCancel, rooms = [], agents = [], loadThreads }: {
  pending: PluginPending;
  busy: boolean;
  /** The id of the card's refusal (`plugins-install-error`) when one shows, so Approve is described by it. */
  error: boolean;
  errorId: string;
  onApprove: (approval: PluginApproval) => void;
  onCancel: () => void;
  /** #1601: rooms a `messages` entry can post into (`targetRooms`), and the agents the tools can go to. */
  rooms?: readonly ConversationView[];
  agents?: readonly AgentView[];
  /** #1601: a room's top-level messages, for the "one thread" choice. Without it only a room can be chosen. */
  loadThreads?: (roomId: string) => Promise<readonly MessageView[]>;
}) {
  const tr = useT();
  const id = useId();
  const m = pending.manifest;
  const unsigned = pending.badge === "unsigned";
  const [grants, setGrants] = useState<GrantState>(() => initialGrants(m));
  const [accepted, setAccepted] = useState(false);
  const fields = useRef(new Map<string, HTMLInputElement>());
  const [urlChecks, setUrlChecks] = useState<ReadonlyMap<string, UrlSlotCheck>>(new Map());
  const form = useRef<HTMLFormElement>(null);
  const entries = m.ports.messages ?? [];
  const tools = m.tools ?? [];
  const [targets, setTargets] = useState<ReadonlyMap<string, PluginMessagesTarget>>(new Map());
  const [threads, setThreads] = useState<ReadonlyMap<string, readonly MessageView[]>>(new Map());
  const [chosenAgents, setChosenAgents] = useState<ReadonlySet<string>>(new Set());
  const [ownMessages, setOwnMessages] = useState<ReadonlySet<string>>(new Set());
  const targetEls = useRef(new Map<string, HTMLSelectElement>());
  // §9: opening the card moves focus to its first field.
  useEffect(() => { form.current?.querySelector<HTMLInputElement>("input")?.focus(); }, []);

  const on = (k: GrantKey) => grants.on.has(k);
  const flip = (k: GrantKey, tick: boolean) => setGrants((s) => setGrant(m, s, k, tick));
  /** The first ticked URL slot whose URL fails the checks: it blocks Approve. */
  const badUrl = (m.secrets ?? []).find((s) => s.url === true && on(secretKey(s.name)) && urlChecks.get(s.name)?.ok === false);
  /** The first ticked `messages` entry with no room chosen: it blocks Approve (§3.1, required while ticked). */
  const noTarget = entries.find((e) => on(msgKey(e.id)) && !targets.has(e.id));
  const blocked = busy || (unsigned && !accepted) || badUrl !== undefined || noTarget !== undefined;
  const chooseRoom = (entry: string, roomId: string) => {
    setTargets((t) => { const n = new Map(t); if (roomId === "") n.delete(entry); else n.set(entry, { conversationId: roomId }); return n; });
    if (roomId !== "" && loadThreads && !threads.has(roomId)) {
      loadThreads(roomId).then((ms) => setThreads((t) => new Map(t).set(roomId, ms)), () => { /* only a room can be chosen then */ });
    }
  };
  const chooseThread = (entry: string, roomId: string, seq: string) => setTargets((t) =>
    new Map(t).set(entry, seq === "" ? { conversationId: roomId } : { conversationId: roomId, parentSeq: Number(seq) }));
  const toggle = (set: (f: (s: ReadonlySet<string>) => ReadonlySet<string>) => void, k: string, tick: boolean) =>
    set((s) => { const n = new Set(s); if (tick) n.add(k); else n.delete(k); return n; });
  const ticked = tools.filter((x) => on(toolKey(x.name)));

  const checkUrl = (name: string, value: string) => setUrlChecks((c) => {
    const n = new Map(c);
    if (value === "") n.delete(name); else n.set(name, urlSlotSyntax(value));
    return n;
  });

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (blocked) {
      if (busy) return;
      if (badUrl) fields.current.get(badUrl.name)?.focus();
      else if (noTarget) targetEls.current.get(noTarget.id)?.focus();
      else if (unsigned) form.current?.querySelector<HTMLInputElement>("[data-testid=plugins-approve-unsigned]")?.focus();
      return;
    }
    const secrets = secretValues(m, grants, (name) => fields.current.get(name)?.value ?? "");
    // §4: cleared whether the approve works or not.
    for (const f of fields.current.values()) f.value = "";
    setUrlChecks(new Map());
    const ports: PluginAgentPortsApproval = {
      ...(entries.length ? {
        messages: entries.flatMap((e) => {
          const target = targets.get(e.id);
          if (!on(msgKey(e.id)) || !target) return [];
          const asMember = e.as.includes("member") && on(msgMemberKey(e.id)) && on(PEOPLE_LINK);
          return [{ id: e.id, target, ...(asMember ? { asMember: true as const } : {}) }];
        }),
      } : {}),
      ...(tools.length ? {
        tools: {
          names: ticked.map((x) => x.name),
          agents: ticked.length ? agents.filter((a) => chosenAgents.has(a.id)).map((a) => a.id) : [],
          ownMessages: entries.length ? ticked.filter((x) => ownMessages.has(x.name)).map((x) => x.name) : [],
        },
      } : {}),
    };
    onApprove({ pendingId: pending.pendingId, grants: toGrants(m, grants), secrets, ...ports, ...(unsigned ? { acceptUnsigned: true as const } : {}) });
  };
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === "Escape" && !e.defaultPrevented) { e.preventDefault(); e.stopPropagation(); if (!busy) onCancel(); }
  };

  const grant = (k: GrantKey, label: ReactNode, opts: { described?: string; children?: ReactNode } = {}) => (
    <li key={k}>
      <label className="check">
        <input type="checkbox" data-testid="plugins-grant" data-grant={k} checked={on(k)} aria-describedby={opts.described}
          onChange={(e) => flip(k, e.currentTarget.checked)} />
        <span>{label}</span>
      </label>
      {opts.children}
    </li>
  );
  const code = (s: string) => <code>{s}</code>;
  /** §7: the plugin's own words, plain text, marked as the plugin's. */
  const asDescribed = <span className="admin-sub" data-testid="plugins-as-described">{" "}{tr("plugins.grant.asDescribed")}</span>;
  const messageRows = entries.map((e) => {
    const k = msgKey(e.id);
    const target = targets.get(e.id);
    const roomThreads = target ? threads.get(target.conversationId) : undefined;
    return grant(k, <>{rich(tr("plugins.grant.messages"), { label: e.label })}{asDescribed}</>, {
      children: on(k) ? <div className="plugins-messages-target">
        <label className="vault-field">{tr("plugins.messages.room")}
        <select data-testid="plugins-messages-target" data-entry={e.id} required aria-required="true"
          aria-invalid={!target || undefined} aria-describedby={!target ? `${id}-msg-blocks` : undefined}
          value={target?.conversationId ?? ""} onChange={(ev) => chooseRoom(e.id, ev.currentTarget.value)}
          ref={(el) => { if (el) targetEls.current.set(e.id, el); else targetEls.current.delete(e.id); }}>
          <option value="">{tr("plugins.messages.chooseRoom")}</option>
          {rooms.map((r) => <option key={r.id} value={r.id}>{r.title}</option>)}
        </select></label>
        {rooms.length === 0 ? <p className="admin-sub" data-testid="plugins-messages-no-rooms">{tr("plugins.messages.noRooms")}</p> : null}
        {target ? <>
          <label className="vault-field">{tr("plugins.messages.thread")}
          <select data-testid="plugins-messages-thread" data-entry={e.id} value={target.parentSeq ?? ""}
            onChange={(ev) => chooseThread(e.id, target.conversationId, ev.currentTarget.value)}>
            <option value="">{tr("plugins.messages.newThread")}</option>
            {(roomThreads ?? []).map((msg) => <option key={msg.seq} value={msg.seq}>{threadLine(msg)}</option>)}
          </select></label>
        </> : null}
        {e.as.includes("member") ? <ul>{grant(msgMemberKey(e.id), rich(tr("plugins.grant.messagesMember"), { name: m.name }))}</ul> : null}
      </div> : null,
    });
  });
  const ports = [
    ...(m.ports.signin ?? []).map((p) => grant(portKey("signin", p.id), rich(tr("plugins.grant.signin"), { label: p.label }))),
    ...(m.ports.notify ?? []).map((p) => grant(portKey("notify", p.id), rich(tr(p.link ? "plugins.grant.notifyLink" : "plugins.grant.notify"), { label: p.label }))),
    ...(m.ports.hooks ?? []).map((h) => grant(portKey("hooks", h.path), rich(tr("plugins.grant.hook"), { path: code(`/plugins/${m.id}/hook/${h.path}`) }))),
    ...messageRows,
    // #1662 §11 [automapal-orcie-fe-3]: a channel entry. With a `hook` it is tied to that hook (unticking the hook unticks it);
    // without one, the card says the plugin alone checks where events come from.
    ...(m.ports.channels ?? []).map((e) => {
      const k = portKey("channels", e.id);
      const why = grants.autoOff.get(k);
      const noteId = `${id}-ch-${e.id}`;
      // #1794 §9 [automapal-orcie-fe-2]: what the entry's files let it do, and that let-in files other than text aren't scanned.
      const files = e.files;
      const filesNote = files ? (
        <>
          {files.in ? <p className="admin-sub" data-testid="plugins-channel-files-in" data-entry={e.id}>{tr("plugins.grant.channelFilesIn")}</p> : null}
          {files.out ? <p className="admin-sub" data-testid="plugins-channel-files-out" data-entry={e.id}>{tr("plugins.grant.channelFilesOut")}</p> : null}
          {files.out ? <p className="admin-sub" role="note" data-testid="plugins-channel-files-noscan" data-entry={e.id}>{tr("plugins.grant.channelFilesNoScan")}</p> : null}
        </>
      ) : null;
      // #1795 §14.4 [automapal-orcie-fe-3]: with `jwt`, who signs the entry's events and where their keys come from.
      const jwtId = `${id}-jwt-${e.id}`;
      const jwtNote = e.jwt ? <p className="admin-sub" id={jwtId} data-testid="plugins-channel-jwt" data-entry={e.id}>
        {rich(tr("plugins.grant.channelJwt"), { label: e.label, issuer: code(e.jwt.issuer), host: code(new URL(e.jwt.jwksUrl).host) })}</p> : null;
      return grant(k, rich(tr("plugins.grant.channels"), { label: e.label }), {
        described: [why || !e.hook ? noteId : "", e.jwt ? jwtId : ""].filter(Boolean).join(" ") || undefined,
        children: <>
          {jwtNote}
          {why ? <p className="admin-sub" id={noteId} data-testid="plugins-channel-why" data-entry={e.id}>{rich(tr("plugins.grant.channelNeedsHook"), { path: code(`/plugins/${m.id}/hook/${why}`) })}</p>
            : !e.hook ? <p className="admin-sub" role="note" id={noteId} data-testid="plugins-channel-nohook" data-entry={e.id}>{tr("plugins.grant.channelNoHook")}</p> : null}
          {filesNote}
        </>,
      });
    }),
  ];
  const peopleOff = peopleOffNote(m, grants);
  const sep = tr("common.listSep");

  return (
    <form ref={form} className="mcp-endpoint-form plugins-approve" data-testid="plugins-approve" data-id={m.id} noValidate aria-labelledby={`${id}-h`}
      onSubmit={submit} onKeyDown={onKeyDown}>
      <h3 id={`${id}-h`}>
        {rich(tr("plugins.approve.heading"), { name: m.name, version: m.version })}{" "}
        <span className={`plugins-badge ${pending.badge}`} data-testid="plugins-badge" data-badge={pending.badge}>{tr(`plugins.badge.${pending.badge}` as TKey)}</span>
      </h3>
      <div className="plugins-approve-intro">
        <p className="admin-sub" id={`${id}-badge`}>{tr(`plugins.badge.${pending.badge}.hint` as TKey)}</p>
        {m.author ? <p className="admin-sub">{rich(tr("plugins.approve.author"), { author: m.author })}</p> : null}
        <p className="admin-sub">{tr("plugins.approve.lead")}</p>
      </div>
      {unsigned ? (
        <label className="check plugins-unsigned">
          <input type="checkbox" data-testid="plugins-approve-unsigned" required aria-required="true" aria-describedby={`${id}-badge`}
            checked={accepted} onChange={(e) => setAccepted(e.currentTarget.checked)} />
          <span id={`${id}-unsigned`}>{tr("plugins.approve.unsigned")}</span>
        </label>
      ) : null}
      {ports.length ? (
        <fieldset className="plugins-grants"><legend>{tr("plugins.approve.ports")}</legend><ul>{ports}</ul></fieldset>
      ) : null}
      {tools.length ? (
        <fieldset className="plugins-grants" data-testid="plugins-tools">
          <legend>{tr("plugins.approve.tools")}</legend>
          <ul>
            {tools.map((x) => {
              const k = toolKey(x.name);
              return grant(k, <>{rich(tr(x.label === "read" ? "plugins.grant.toolRead" : "plugins.grant.toolWrite"), { name: code(x.name), description: x.description })}{asDescribed}</>, {
                children: on(k) && entries.length ? (
                  <label className="check plugins-own-messages">
                    <input type="checkbox" data-testid="plugins-own-messages" data-tool={x.name} checked={ownMessages.has(x.name)}
                      onChange={(ev) => toggle(setOwnMessages, x.name, ev.currentTarget.checked)} />
                    <span>{tr("plugins.grant.ownMessages")}</span>
                  </label>
                ) : null,
              });
            })}
          </ul>
        </fieldset>
      ) : null}
      {ticked.length ? (
        <fieldset className="plugins-grants" data-testid="plugins-agents">
          <legend>{tr("plugins.grant.agents")}</legend>
          {agents.length ? <ul>{agents.map((a) => (
            <li key={a.id}>
              <label className="check">
                <input type="checkbox" data-testid="plugins-agent" data-agent={a.id} checked={chosenAgents.has(a.id)}
                  onChange={(ev) => toggle(setChosenAgents, a.id, ev.currentTarget.checked)} />
                <span>{a.name}</span>
              </label>
            </li>
          ))}</ul> : <p className="admin-sub" data-testid="plugins-agents-none">{tr("plugins.grant.agentsNone")}</p>}
        </fieldset>
      ) : null}
      <fieldset className="plugins-grants">
        <legend>{tr("plugins.approve.net")}</legend>
        {m.net.length ? <ul>{m.net.map((h) => grant(netKey(h), rich(tr("plugins.grant.net"), { host: code(h) })))}</ul>
          : <p className="admin-sub" data-testid="plugins-no-net">{tr("plugins.grant.noNet")}</p>}
        {/* #1795 §14.4 [automapal-orcie-fe-3]: core, not the plugin, signs in to the token host, so it isn't a `net` grant. */}
        {m.oauth ? <p className="admin-sub" id={`${id}-oauth`} data-testid="plugins-oauth">{rich(tr("plugins.grant.oauth"), {
          host: code(new URL(m.oauth.tokenUrl).host), scopes: m.oauth.scopes.map((x, i) => <span key={x}>{i ? sep : ""}<code>{x}</code></span>),
        })}</p> : null}
      </fieldset>
      {m.secrets?.length ? (
        <fieldset className="plugins-grants">
          <legend>{tr("plugins.approve.secrets")}</legend>
          <ul>
            {m.secrets.map((s) => {
              const k = secretKey(s.name);
              const why = grants.autoOff.get(k);
              const whyId = `${id}-why-${s.name}`;
              if (s.url === true) {
                const check = on(k) ? urlChecks.get(s.name) : undefined;
                const noteId = `${id}-url-${s.name}`;
                return grant(k, rich(tr("plugins.grant.secretUrl"), { label: s.label, secret: code(s.name) }), {
                  children: on(k) ? <>
                    <label className="vault-field">
                      {rich(tr("plugins.secret.url"), { label: s.label })}
                      <input type="password" inputMode="url" autoComplete="off" spellCheck={false} data-testid="plugins-secret-input" data-secret={s.name}
                        data-url="true" aria-invalid={check?.ok === false || undefined} aria-describedby={noteId}
                        onInput={(e) => checkUrl(s.name, e.currentTarget.value)}
                        ref={(el) => { if (el) fields.current.set(s.name, el); else fields.current.delete(s.name); }} />
                    </label>
                    {check === undefined ? <p className="admin-sub" id={noteId}>{tr("plugins.grant.urlEmpty")}</p>
                      : check.ok ? <p className="admin-sub" id={noteId} data-testid="plugins-url-host" data-host={check.host}>{rich(tr("plugins.grant.urlHost"), { host: <strong><code>{check.host}</code></strong> })}</p>
                      : <p className="error" id={noteId} data-testid="plugins-url-reason" data-reason={check.reason}>{tr(`plugins.url.reason.${check.reason}` as TKey)}</p>}
                  </> : null,
                });
              }
              if (s.key === "rs256") {
                // #1795 §14.4 [automapal-orcie-fe-3]: a service key, used only by core to sign in to the `oauth` token host.
                const hintId = `${id}-key-${s.name}`;
                return grant(k, rich(tr("plugins.grant.secretKey"), { label: s.label, secret: code(s.name) }), {
                  described: m.oauth ? `${id}-oauth` : undefined,
                  children: on(k) ? <>
                    <label className="vault-field">
                      {rich(tr("plugins.secret.value"), { label: s.label })}
                      <input type="password" autoComplete="off" spellCheck={false} data-testid="plugins-secret-input" data-secret={s.name}
                        data-key="rs256" aria-describedby={hintId}
                        ref={(el) => { if (el) fields.current.set(s.name, el); else fields.current.delete(s.name); }} />
                    </label>
                    <p className="admin-sub" id={hintId} data-testid="plugins-key-hint">{tr("plugins.secret.keyHint")}</p>
                  </> : null,
                });
              }
              const hosts = (s.hosts ?? []).map((h, i) => <span key={h}>{i ? sep : ""}<code>{h}</code></span>);
              return grant(k, rich(tr("plugins.grant.secret"), { label: s.label, secret: code(s.name), hosts }), {
                described: why ? whyId : undefined,
                children: <>
                  {why ? <p className="admin-sub" id={whyId} data-testid="plugins-secret-why">{rich(tr("plugins.grant.secretNeedsHost"), { host: code(why) })}</p> : null}
                  {on(k) ? (
                    <label className="vault-field">
                      {rich(tr("plugins.secret.value"), { label: s.label })}
                      <input type="password" autoComplete="off" spellCheck={false} data-testid="plugins-secret-input" data-secret={s.name}
                        ref={(el) => { if (el) fields.current.set(s.name, el); else fields.current.delete(s.name); }} />
                    </label>
                  ) : null}
                </>,
              });
            })}
          </ul>
        </fieldset>
      ) : null}
      {(m.people ?? []).includes("link") ? (
        <fieldset className="plugins-grants">
          <legend>{tr("plugins.approve.people")}</legend>
          <ul>{grant(PEOPLE_LINK, tr("plugins.grant.people"), {
            described: peopleOff ? `${id}-people-off` : undefined,
            children: peopleOff ? <p className="admin-sub" role="note" id={`${id}-people-off`} data-testid="plugins-people-off">{tr("plugins.grant.peopleOff")}</p> : null,
          })}</ul>
        </fieldset>
      ) : null}
      {noTarget ? <p className="admin-sub" role="status" id={`${id}-msg-blocks`} data-testid="plugins-messages-blocks">{rich(tr("plugins.messages.blocks"), { label: noTarget.label })}</p> : null}
      {badUrl ? <p className="admin-sub" role="status" id={`${id}-url-blocks`} data-testid="plugins-url-blocks">{rich(tr("plugins.grant.urlBlocks"), { label: badUrl.label })}</p> : null}
      <div className="row">
        <button type="submit" data-testid="plugins-approve-submit" aria-disabled={blocked}
          aria-describedby={[unsigned && !accepted ? `${id}-unsigned` : "", badUrl ? `${id}-url-blocks` : "", noTarget ? `${id}-msg-blocks` : "", error ? errorId : ""].filter(Boolean).join(" ") || undefined}>
          {tr("plugins.approve.submit")}
        </button>
        <button type="button" data-testid="plugins-approve-cancel" aria-disabled={busy} onClick={() => { if (!busy) onCancel(); }}>{tr("common.cancel")}</button>
      </div>
    </form>
  );
}
