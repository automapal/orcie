import { useCallback, useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import type { AgentView } from "@orcie/contract";
import { ApiError, SignedOutError, mcpTicksBody, type Api, type McpConnectorRow } from "./api";
import type { AgentMcpPick } from "./contract";
import { connectorsLoadFor } from "./ConnectorsSection";
import { useFocusAfter } from "./focusAfter";
import { McpEndpointForm, type PendingOAuth } from "./McpEndpointForm";
import { McpOpenApiForm } from "./McpOpenApiForm";
import { PluginsInstalledSection } from "./PluginsInstalledSection";
import type { PluginFormat } from "./PluginFormatChoice";
import { PluginInstall } from "./PluginInstall";
import { useT } from "./i18n";
import { ago } from "./relativeTime";

type Uses = { agent: AgentView; picked: readonly AgentMcpPick[] };
/** #1364 slice 6 [automapal-orcie-fe-3]: how the server sent the owner back from a sign-in, and the sign-in this tab started. */
export type OAuthReturn = { how: "back" | "error"; pending?: PendingOAuth };

/**
 * #642 slice 2, Settings → Plugins (docs/design/agent-skills-mcp.md §4): every connector the owner connected and which agents
 * use it. "Remove from all agents" takes it away from each of them (their other connectors stay); it stays connected.
 * "Forget connector" (after a confirm step) asks the server to drop it and every agent's ticks (DELETE /api/local/mcp/:server),
 * then reloads the page. A 404 means it was already gone (the list was stale): the page reloads and says so.
 */
export function ConnectorsSettingsSection({ api, onSignedOut, onSetUpTwoFactor, twoFactor, oauthReturn, onOAuthTaken }: {
  api: Api; onSignedOut: () => void; onSetUpTwoFactor?: (() => void) | undefined;
  /** #1440 step 3: the session's two-step state when known, for the installed plugins block below. */
  twoFactor?: boolean | undefined;
  /** Back from an MCP server's sign-in: finish it here, once; `onOAuthTaken` says it was taken. */
  oauthReturn?: OAuthReturn | undefined; onOAuthTaken?: (() => void) | undefined;
}) {
  const tr = useT();
  const [connectors, setConnectors] = useState<readonly McpConnectorRow[] | undefined>(undefined);
  const [uses, setUses] = useState<readonly Uses[]>([]);
  /** #856 [automapal-orcie-fe-4]: false until the agents' picks are read the first time; until then a row says it is loading and
   * offers neither Remove nor Forget, instead of "No agent uses it" next to a Forget that would warn about no one. Not reset on a
   * reload, so the rows don't flicker after Remove or Forget. */
  const [usesLoaded, setUsesLoaded] = useState(false);
  const [state, setState] = useState<"ok" | "unserved" | "needs2fa">("ok");
  /** `server` is the connector a failed Remove or Forget was about: that row's button is described by the note, so going back to
   * it to try again says why. [automapal-orcie-fe] */
  const [note, setNote] = useState<{ ok: boolean; text: string; server?: string; signIn?: true } | undefined>(undefined);
  const [confirm, setConfirm] = useState<string | undefined>(undefined);
  /** #1440 [automapal-orcie-fe-4]: the unapproved row whose Review reopens the approval card, and a key that reads the list again. */
  const [review, setReview] = useState<{ pendingId: string; seq: number } | undefined>(undefined);
  const [pluginsReload, setPluginsReload] = useState(0);
  const [busy, setBusy] = useState(false);
  /** [automapal-orcie-fe-2] Settings → Connectors a11y: busy buttons stay focusable (aria-disabled, as in #858); this ref stops a second
   * click or Enter while a Remove or Forget is still running. */
  const busyRef = useRef(false);
  const startBusy = (): boolean => { if (busyRef.current) return false; busyRef.current = true; setBusy(true); return true; };
  const endBusy = () => { busyRef.current = false; setBusy(false); };
  const [forgetting, setForgetting] = useState<string | undefined>(undefined);
  /** #1364 slice 6a [automapal-orcie-frontend]: Edit is open for this endpoint's name. */
  const [endpointForm, setEndpointForm] = useState<string | undefined>(undefined);
  /** #1464 [automapal-orcie-fe-3]: "Add a plugin by address" is open in this format (MCP shows the endpoint form, OpenAPI the
   * import form). `switched`: the owner changed the format, so the new form opens with focus on the choice they just made. */
  const [adding, setAdding] = useState<{ format: PluginFormat; switched: boolean } | undefined>(undefined);
  /** #1364 slice 6 [automapal-orcie-fe-3]: "Sign in again" is open for this OAuth endpoint. */
  const [signingIn, setSigningIn] = useState<string | undefined>(undefined);
  /** #748: focus moves to the first safe new control (Cancel) or back to the trigger; after Remove or Forget, to the note. */
  const focusAfter = useFocusAfter();
  const inRow = (row: string, testid: string) => focusAfter({ row, rowTestid: "connectors-settings-row", testid });
  const toNote = () => focusAfter({ testid: "connectors-settings-note" });
  const idBase = useId();
  const noteId = `${idBase}-note`;
  /** The row's name, and the failed note when it is about this row. */
  const describe = (server: string, nameId: string) => note && !note.ok && note.server === server ? `${nameId} ${noteId}` : nameId;
  /** #250 [automapal-orcie-fe]: a confirm says it is working through a status mounted with it (empty until then), since the busy
   * button's new words are not read while it has focus. */
  const busyLive = <span role="status" className="sr-only" data-testid="connectors-settings-busy">{busy ? tr("profile.saving") : ""}</span>;

  const fail = useCallback((e: unknown): boolean => {
    if (e instanceof SignedOutError || (e instanceof ApiError && e.status === 401)) { onSignedOut(); return true; }
    if (e instanceof ApiError && (e.code === "2fa_setup_required" || e.code === "not_enrolled")) { setState("needs2fa"); return true; }
    if (e instanceof ApiError && e.status === 404) { setState("unserved"); return true; }
    return false;
  }, [onSignedOut]);

  /** Returns the connectors it read (undefined when it couldn't), for the sign-in's way back [automapal-orcie-fe-3]. */
  const load = useCallback(async (): Promise<readonly McpConnectorRow[] | undefined> => {
    setNote(undefined);
    try {
      const [v, agents] = await Promise.all([api.localMcp(), api.agents()]);
      setConnectors(v.connectors);
      const mine = agents.filter(connectorsLoadFor);
      // An agent whose picks can't be read is left out of "Used by" rather than failing the page.
      const got = await Promise.all(mine.map(async (agent) => {
        try { return { agent, picked: (await api.localMcp(agent.id)).picked ?? [] }; } catch (e) { if (e instanceof SignedOutError) throw e; return undefined; }
      }));
      setUses(got.filter((u): u is Uses => u !== undefined)); setUsesLoaded(true);
      return v.connectors;
    } catch (e) {
      if (!fail(e)) setNote({ ok: false, text: tr("common.tryAgain") });
      return undefined;
    }
  }, [api, fail, tr]);
  // useT() is a new function each render: load once on mount.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { void load(); }, [api]);

  // #1364 slice 6 [automapal-orcie-fe-3]: finish the sign-in the server sent the owner back from. Once (StrictMode runs effects
  // twice): `state` is good for one try.
  const finished = useRef(false);
  useEffect(() => {
    if (!oauthReturn || finished.current) return;
    finished.current = true;
    onOAuthTaken?.();
    const { how, pending } = oauthReturn;
    if (how === "error" || !pending) { setNote({ ok: false, text: tr(how === "error" ? "connectors.endpoint.signInFailed" : "connectors.endpoint.signInLost") }); toNote(); return; }
    setNote({ ok: true, text: tr("connectors.endpoint.finishing") });
    void (async () => {
      try {
        const row = await api.completeMcpOAuth(pending.state);
        await load();
        setNote({ ok: true, text: tr(pending.again ? "connectors.endpoint.signedInAgain" : "connectors.endpoint.signedIn", { name: row.name, n: row.tools.length }) });
      } catch (e) {
        if (fail(e)) return;
        const listed = await load();
        // [automapal-orcie-fe-3] QA on 777fa09e5: complete does not keep a new connector it can't use, so needs_sign_in on a first
        // sign-in leaves no row to sign in to again: say the sign-in didn't finish (nothing changed) instead.
        const saved = listed?.some((c) => c.name === pending.name && c.auth?.kind === "oauth");
        if (e instanceof ApiError && e.code === "needs_sign_in" && !saved) setNote({ ok: false, text: tr("connectors.endpoint.signInFailed") });
        else setNote({ ...oauthRefused(e, pending.name), server: pending.name });
      }
      toNote();
    })();
    // Once, on the way back.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [oauthReturn]);
  const oauthRefused = (e: unknown, name: string): { ok: false; text: string; signIn?: true } => {
    const code = e instanceof ApiError ? e.code : undefined;
    const text = (k: Parameters<typeof tr>[0]) => ({ ok: false as const, text: tr(k, { name }) });
    if (code === "bad_state") return text("connectors.endpoint.signInLost");
    if (code === "needs_sign_in") return { ...text("connectors.endpoint.needsSignIn"), signIn: true };
    if (code === "issuer_mismatch") return text("connectors.endpoint.err.issuer");
    if (code === "exchange_failed" || code === "bad_token_answer") return text("connectors.endpoint.err.exchange");
    if (code === "vault_unusable") return text("connectors.endpoint.err.vaultUnusable");
    if (code === "private_address") return text("connectors.endpoint.err.private");
    if (code === "name_taken") return text("connectors.endpoint.err.nameTaken");
    if (code === "not_workspace") return text("connectors.endpoint.err.notWorkspace");
    if (code === "connector_failed") {
      const reason = e instanceof ApiError ? e.extra?.failedReason : undefined;
      return reason ? text(`connectors.failedCode.${reason}` as Parameters<typeof tr>[0]) : text("connectors.err.failed");
    }
    return text("common.tryAgain");
  };

  const usersOf = (server: string) => uses.filter((u) => u.picked.some((p) => p.server === server && p.tools.length > 0));

  const removeAll = async (server: string) => {
    if (!startBusy()) return;
    setNote(undefined);
    const failed: string[] = [], people: string[] = [];
    const next = [...uses];
    for (const [i, u] of uses.entries()) {
      if (!u.picked.some((p) => p.server === server)) continue;
      try { next[i] = { agent: u.agent, picked: await api.setAgentMcp(u.agent.id, mcpTicksBody(u.picked.filter((p) => p.server !== server))) }; } catch (e) {
        if (e instanceof SignedOutError) { onSignedOut(); endBusy(); return; }
        (e instanceof ApiError && e.code === "person_unknown" ? people : failed).push(u.agent.name);
      }
    }
    setUses(next); endBusy(); setConfirm(undefined); toNote();
    // #1364 [automapal-orcie-fe-2]: an agent whose other ticks name someone no longer in the workspace fails every retry until its who is changed.
    const bad = [failed.length ? tr("connectors.settings.removeFailed", { server, names: failed.join(tr("common.listSep")) }) : "",
      people.length ? tr("connectors.settings.removePersonGone", { server, names: people.join(tr("common.listSep")) }) : ""].filter(Boolean);
    setNote(bad.length ? { ok: false, text: bad.join(" "), server } : { ok: true, text: tr("connectors.settings.removed", { server }) });
  };

  const forget = async (server: string) => {
    if (!startBusy()) return;
    setNote(undefined);
    try {
      await api.forgetMcpConnector(server);
    } catch (e) {
      endBusy(); setForgetting(undefined);
      if (e instanceof SignedOutError || (e instanceof ApiError && e.status === 401)) { onSignedOut(); return; }
      // Already gone (the list was stale): show the list as the server has it now, and say so.
      if (e instanceof ApiError && e.status === 404) { await load(); setNote({ ok: true, text: tr("connectors.settings.alreadyGone", { server }) }); toNote(); return; }
      setNote({ ok: false, text: tr("connectors.settings.forgetFailed", { server }), server }); toNote();
      return;
    }
    setForgetting(undefined);
    await load();
    endBusy();
    setNote({ ok: true, text: tr("connectors.settings.forgotten", { server }) }); toNote();
  };

  // Cancel (and Escape inside a confirm) closes it and gives focus back to the button that opened it; not while it is running.
  const closeRemove = (server: string) => { if (busyRef.current) return; setConfirm(undefined); inRow(server, "connectors-settings-remove"); };
  const closeForget = (server: string) => { if (busyRef.current) return; setForgetting(undefined); inRow(server, "connectors-settings-forget"); };
  // Settings a11y [automapal-orcie-frontend]: an Escape a control inside already handled isn't acted on twice, and this one goes
  // no further, so it closes only the confirm, not whatever holds the page.
  const onEscape = (close: () => void) => (e: KeyboardEvent) => { if (e.key === "Escape" && !e.defaultPrevented) { e.preventDefault(); e.stopPropagation(); close(); } };

  const openAdd = () => { if (busyRef.current) return; setConfirm(undefined); setForgetting(undefined); setSigningIn(undefined); setNote(undefined); setEndpointForm(undefined); setAdding({ format: "mcp", switched: false }); };
  const openEdit = (server: string) => { if (busyRef.current) return; setConfirm(undefined); setForgetting(undefined); setSigningIn(undefined); setNote(undefined); setAdding(undefined); setEndpointForm(server); };
  const openSignIn = (server: string) => { if (busyRef.current) return; setConfirm(undefined); setForgetting(undefined); setEndpointForm(undefined); setNote(undefined); setAdding(undefined); setSigningIn(server); };
  const closeSignIn = () => { const was = signingIn; setSigningIn(undefined); if (was !== undefined) inRow(was, "connectors-settings-sign-in"); };
  const closeAdd = () => { setAdding(undefined); focusAfter({ testid: "connectors-settings-add" }); };
  const format = adding && { value: adding.format, focus: adding.switched, onChange: (to: PluginFormat) => setAdding({ format: to, switched: true }) };
  const importDone = async (row: McpConnectorRow) => {
    setAdding(undefined);
    await load();
    setNote({ ok: true, text: tr("connectors.openapi.added", { name: row.name, n: row.tools.length }) }); toNote();
  };
  const closeEndpoint = () => {
    const was = endpointForm; setEndpointForm(undefined);
    if (was !== undefined) inRow(was, "connectors-settings-edit");
  };
  const endpointDone = async (row: McpConnectorRow) => {
    const added = adding !== undefined;
    setEndpointForm(undefined); setAdding(undefined);
    await load();
    setNote({ ok: true, text: tr(added ? "connectors.endpoint.added" : "connectors.endpoint.saved", { name: row.name, n: row.tools.length }) }); toNote();
  };
  const endpointGone = async (server: string) => {
    setEndpointForm(undefined);
    await load();
    setNote({ ok: true, text: tr("connectors.endpoint.gone", { name: server }) }); toNote();
  };
  const endpointProps = { api, onSignedOut, onDone: (row: McpConnectorRow) => void endpointDone(row), onCancel: closeEndpoint };

  const heading = <><h2>{tr("connectors.settings.heading")}</h2><p className="admin-sub">{tr("connectors.settings.lead")}</p></>;
  // #1440 step 3 [automapal-orcie-fe-3]: the installed plugins block sits below the list in every state, with its own load and errors.
  // #1440 slice 2 [automapal-orcie-fe-4]: Install a plugin sits under the installed list; an unapproved row's Review reopens its card.
  const plugins = (setUp: boolean) => <>
    <PluginsInstalledSection api={api} onSignedOut={onSignedOut} twoFactor={twoFactor} onSetUpTwoFactor={setUp ? onSetUpTwoFactor : undefined}
      onReview={(pendingId) => setReview((r) => ({ pendingId, seq: (r?.seq ?? 0) + 1 }))} reloadKey={pluginsReload} />
    <PluginInstall api={api} onSignedOut={onSignedOut} onSetUpTwoFactor={setUp ? onSetUpTwoFactor : undefined}
      review={review} onChanged={() => setPluginsReload((n) => n + 1)} />
  </>;
  if (state === "unserved") return <>{heading}<p className="admin-sub" data-testid="connectors-settings-unserved">{tr("connectors.settings.unserved")}</p>{plugins(true)}</>;
  if (state === "needs2fa") {
    return <>{heading}
      <p className="admin-sub" role="note" data-testid="connectors-settings-needs2fa">{tr("connectors.needs2fa")}</p>
      {onSetUpTwoFactor ? <button type="button" data-testid="connectors-settings-setup-2fa" onClick={onSetUpTwoFactor}>{tr("settings.export.setUp2fa")}</button> : null}
      {plugins(false)}
    </>;
  }
  return (
    <>
      {heading}
      {adding?.format === "mcp" ? <McpEndpointForm {...endpointProps} onCancel={closeAdd} format={format} />
        : adding?.format === "openapi" ? <McpOpenApiForm api={api} onSignedOut={onSignedOut} onDone={(row) => void importDone(row)} onCancel={closeAdd} format={format} />
        : <button type="button" data-testid="connectors-settings-add" aria-disabled={busy} onClick={openAdd}>{tr("connectors.endpoint.add")}</button>}
      {note ? <p className={note.ok ? "admin-ok" : "error"} role={note.ok ? "status" : "alert"} tabIndex={-1} id={noteId} data-testid="connectors-settings-note">{note.text}</p> : null}
      {note?.signIn && note.server && connectors?.some((c) => c.name === note.server && c.auth?.kind === "oauth") && signingIn !== note.server ? (
        <button type="button" data-testid="connectors-settings-note-sign-in" aria-describedby={noteId} aria-disabled={busy} onClick={() => openSignIn(note.server!)}>{tr("connectors.endpoint.signInAgain")}</button>
      ) : null}
      {connectors === undefined ? (note ? null : <p role="status">{tr("common.loading")}</p>) : connectors.length === 0 ? <p className="admin-sub" data-testid="connectors-settings-none">{tr("connectors.settings.none")}</p> : (
        <ul className="provider-list connectors-settings" data-testid="connectors-settings-list">
          {connectors.map((c, i) => {
            const users = usersOf(c.name);
            const nameId = `${idBase}-connector-${i}`;
            return (
              <li key={c.name} data-testid="connectors-settings-row" data-name={c.name}>
                <p><strong id={nameId}>{c.name}</strong> <span className="admin-sub">· {c.transport === "stdio" ? tr("connectors.local") : c.host} · {tr("connectors.refreshed", { n: c.tools.length })}{c.refreshedAt ? ` · ${ago(c.refreshedAt)}` : ""}{c.auth?.kind === "oauth" ? <> · <span data-testid="connectors-settings-oauth">{tr("connectors.endpoint.oauth")}</span></> : null}</span></p>
                <p className="admin-sub" data-testid="connectors-settings-users" role={usesLoaded ? undefined : "status"}>{!usesLoaded ? tr("common.loading") : users.length ? tr("connectors.settings.usedBy", { names: users.map((u) => u.agent.name).join(tr("common.listSep")) }) : tr("connectors.settings.unused")}</p>
                {usesLoaded && users.length > 0 && confirm !== c.name && forgetting !== c.name ? (
                  <button type="button" data-testid="connectors-settings-remove" aria-describedby={describe(c.name, nameId)} aria-disabled={busy} onClick={() => { if (busyRef.current) return; setForgetting(undefined); setConfirm(c.name); inRow(c.name, "connectors-settings-confirm-no"); }}>{tr("connectors.settings.remove")}</button>
                ) : null}
                {confirm === c.name ? (
                  <div className="confirm-card" role="note" data-testid="connectors-settings-confirm" onKeyDown={onEscape(() => closeRemove(c.name))}>
                    <p>{tr("connectors.settings.confirm", { server: c.name, names: users.map((u) => u.agent.name).join(tr("common.listSep")) })}</p>
                    <div className="row">
                      <button type="button" className="danger" data-testid="connectors-settings-confirm-yes" aria-describedby={nameId} aria-disabled={busy} onClick={() => void removeAll(c.name)}>{busy ? tr("profile.saving") : tr("connectors.settings.removeYes")}</button>
                      <button type="button" data-testid="connectors-settings-confirm-no" aria-describedby={nameId} aria-disabled={busy} onClick={() => closeRemove(c.name)}>{tr("common.cancel")}</button>
                    </div>
                    {busyLive}
                  </div>
                ) : null}
                {c.source === "workspace" && c.auth?.kind === "oauth" && signingIn !== c.name && confirm !== c.name && forgetting !== c.name ? (
                  <button type="button" data-testid="connectors-settings-sign-in" aria-describedby={describe(c.name, nameId)} aria-disabled={busy} onClick={() => openSignIn(c.name)}>{tr("connectors.endpoint.signInAgain")}</button>
                ) : null}
                {signingIn === c.name ? <McpEndpointForm {...endpointProps} signIn={c} onCancel={closeSignIn} /> : null}
                {/* An OAuth endpoint changes by signing in again: the token picker here would drop its sign-in. */}
                {c.source === "workspace" && c.auth?.kind !== "oauth" && endpointForm !== c.name && confirm !== c.name && forgetting !== c.name ? (
                  <button type="button" data-testid="connectors-settings-edit" aria-describedby={describe(c.name, nameId)} aria-disabled={busy} onClick={() => openEdit(c.name)}>{tr("connectors.endpoint.edit")}</button>
                ) : null}
                {endpointForm === c.name ? <McpEndpointForm {...endpointProps} editing={c} onGone={() => void endpointGone(c.name)} /> : null}
                {usesLoaded && confirm !== c.name && forgetting !== c.name ? (
                  <button type="button" data-testid="connectors-settings-forget" aria-describedby={describe(c.name, nameId)} aria-disabled={busy} onClick={() => { if (busyRef.current) return; setConfirm(undefined); setForgetting(c.name); inRow(c.name, "connectors-settings-forget-no"); }}>{tr("connectors.settings.forget")}</button>
                ) : null}
                {forgetting === c.name ? (
                  <div className="confirm-card" role="note" data-testid="connectors-settings-forget-confirm" onKeyDown={onEscape(() => closeForget(c.name))}>
                    <p>{users.length ? tr("connectors.settings.forgetConfirm", { server: c.name, names: users.map((u) => u.agent.name).join(tr("common.listSep")) }) : tr("connectors.settings.forgetConfirmUnused", { server: c.name })}</p>
                    <div className="row">
                      <button type="button" className="danger" data-testid="connectors-settings-forget-yes" aria-describedby={nameId} aria-disabled={busy} onClick={() => void forget(c.name)}>{busy ? tr("profile.saving") : tr("connectors.settings.forgetYes")}</button>
                      <button type="button" data-testid="connectors-settings-forget-no" aria-describedby={nameId} aria-disabled={busy} onClick={() => closeForget(c.name)}>{tr("common.cancel")}</button>
                    </div>
                    {busyLive}
                  </div>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
      {plugins(true)}
    </>
  );
}
