import { useCallback, useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import type { AgentView } from "@orcie/contract";
import { ApiError, SignedOutError, type Api, type McpConnectorRow } from "./api";
import type { AgentMcpPick } from "./contract";
import { connectorsLoadFor } from "./ConnectorsSection";
import { useFocusAfter } from "./focusAfter";
import { McpEndpointForm } from "./McpEndpointForm";
import { McpOAuthForm } from "./McpOAuthForm";
import { takeMcpOAuth, takeMcpOAuthLanding } from "./mcpOAuth";
import { McpOpenApiForm } from "./McpOpenApiForm";
import { useT } from "./i18n";
import { ago } from "./relativeTime";

type Uses = { agent: AgentView; picked: readonly AgentMcpPick[] };

/**
 * #642 slice 2, Settings → Connectors (docs/design/agent-skills-mcp.md §4): every connector the owner connected and which agents
 * use it. "Remove from all agents" takes it away from each of them (their other connectors stay); it stays connected.
 * "Forget connector" (after a confirm step) asks the server to drop it and every agent's ticks (DELETE /api/local/mcp/:server),
 * then reloads the page. A 404 means it was already gone (the list was stale): the page reloads and says so.
 */
export function ConnectorsSettingsSection({ api, onSignedOut, onSetUpTwoFactor }: {
  api: Api; onSignedOut: () => void; onSetUpTwoFactor?: (() => void) | undefined;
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
  const [note, setNote] = useState<{ ok: boolean; text: string; server?: string } | undefined>(undefined);
  const [confirm, setConfirm] = useState<string | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  /** [automapal-orcie-fe-2] Settings → Connectors a11y: busy buttons stay focusable (aria-disabled, as in #858); this ref stops a second
   * click or Enter while a Remove or Forget is still running. */
  const busyRef = useRef(false);
  const startBusy = (): boolean => { if (busyRef.current) return false; busyRef.current = true; setBusy(true); return true; };
  const endBusy = () => { busyRef.current = false; setBusy(false); };
  const [forgetting, setForgetting] = useState<string | undefined>(undefined);
  /** #1364 slice 6a [automapal-orcie-frontend]: the "Add endpoint" form is open (true), or Edit for this endpoint's name. */
  const [endpointForm, setEndpointForm] = useState<true | string | undefined>(undefined);
  /** #1364 slice 6 [automapal-orcie-frontend]: the "Import from OpenAPI" form is open. */
  const [importing, setImporting] = useState(false);
  /** #1364 OAuth sign-in [automapal-orcie-fe-4]: the "Add with sign-in" form is open (true), or "Sign in again" for this connector. */
  const [oauthForm, setOauthForm] = useState<true | string | undefined>(undefined);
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

  const load = useCallback(async () => {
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
    } catch (e) {
      if (!fail(e)) setNote({ ok: false, text: tr("common.tryAgain") });
    }
  }, [api, fail, tr]);
  /** #1364 OAuth sign-in [automapal-orcie-fe-4]: back from the provider's sign-in page (Settings read `?mcp_oauth=`), finish it. */
  const finishOAuth = useCallback(async (landing: "back" | "error") => {
    const pending = takeMcpOAuth();
    if (landing === "error") {
      await load();
      setNote({ ok: false, text: pending ? tr("connectors.oauth.refusedFor", { name: pending.name }) : tr("connectors.oauth.refused"), ...(pending ? { server: pending.name } : {}) });
      toNote();
      return;
    }
    if (!pending) { await load(); setNote({ ok: false, text: tr("connectors.oauth.lost") }); toNote(); return; }
    setNote({ ok: true, text: tr("connectors.oauth.finishing", { name: pending.name }) });
    try {
      const row = await api.completeMcpOAuth(pending.state);
      await load();
      setNote({ ok: true, text: tr(pending.adding ? "connectors.oauth.added" : "connectors.oauth.signedIn", { name: row.name, n: row.tools.length }) }); toNote();
    } catch (e) {
      if (e instanceof SignedOutError || (e instanceof ApiError && e.status === 401)) { onSignedOut(); return; }
      if (e instanceof ApiError && (e.code === "2fa_setup_required" || e.code === "not_enrolled")) { setState("needs2fa"); return; }
      await load();
      setNote({ ok: false, text: oauthFailText(e, tr), server: pending.name }); toNote();
    }
    // toNote and tr are new each render; this runs once, on the landing.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api, load, onSignedOut]);
  // useT() is a new function each render: load once on mount.
  useEffect(() => {
    const landing = takeMcpOAuthLanding();
    if (landing) void finishOAuth(landing); else void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api]);

  const usersOf = (server: string) => uses.filter((u) => u.picked.some((p) => p.server === server && p.tools.length > 0));

  const removeAll = async (server: string) => {
    if (!startBusy()) return;
    setNote(undefined);
    const failed: string[] = [];
    const next = [...uses];
    for (const [i, u] of uses.entries()) {
      if (!u.picked.some((p) => p.server === server)) continue;
      try { next[i] = { agent: u.agent, picked: await api.setAgentMcp(u.agent.id, u.picked.filter((p) => p.server !== server)) }; } catch (e) {
        if (e instanceof SignedOutError) { onSignedOut(); endBusy(); return; }
        failed.push(u.agent.name);
      }
    }
    setUses(next); endBusy(); setConfirm(undefined); toNote();
    setNote(failed.length ? { ok: false, text: tr("connectors.settings.removeFailed", { server, names: failed.join(tr("common.listSep")) }), server } : { ok: true, text: tr("connectors.settings.removed", { server }) });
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

  const openAdd = () => { if (busyRef.current) return; setConfirm(undefined); setForgetting(undefined); setNote(undefined); setImporting(false); setOauthForm(undefined); setEndpointForm(true); };
  const openEdit = (server: string) => { if (busyRef.current) return; setConfirm(undefined); setForgetting(undefined); setNote(undefined); setImporting(false); setOauthForm(undefined); setEndpointForm(server); };
  const openImport = () => { if (busyRef.current) return; setConfirm(undefined); setForgetting(undefined); setNote(undefined); setEndpointForm(undefined); setOauthForm(undefined); setImporting(true); };
  const openOAuth = (to: true | string) => { if (busyRef.current) return; setConfirm(undefined); setForgetting(undefined); setNote(undefined); setEndpointForm(undefined); setImporting(false); setOauthForm(to); };
  const closeOAuth = () => {
    const was = oauthForm; setOauthForm(undefined);
    if (was === true) focusAfter({ testid: "connectors-settings-oauth-add" }); else if (was !== undefined) inRow(was, "connectors-settings-sign-in");
  };
  const closeImport = () => { setImporting(false); focusAfter({ testid: "connectors-settings-import" }); };
  const importDone = async (row: McpConnectorRow) => {
    setImporting(false);
    await load();
    setNote({ ok: true, text: tr("connectors.openapi.added", { name: row.name, n: row.tools.length }) }); toNote();
  };
  const closeEndpoint = () => {
    const was = endpointForm; setEndpointForm(undefined);
    if (was === true) focusAfter({ testid: "connectors-settings-add" }); else if (was !== undefined) inRow(was, "connectors-settings-edit");
  };
  const endpointDone = async (row: McpConnectorRow) => {
    const added = endpointForm === true;
    setEndpointForm(undefined);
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
  if (state === "unserved") return <>{heading}<p className="admin-sub" data-testid="connectors-settings-unserved">{tr("connectors.settings.unserved")}</p></>;
  if (state === "needs2fa") {
    return <>{heading}
      <p className="admin-sub" role="note" data-testid="connectors-settings-needs2fa">{tr("connectors.needs2fa")}</p>
      {onSetUpTwoFactor ? <button type="button" data-testid="connectors-settings-setup-2fa" onClick={onSetUpTwoFactor}>{tr("settings.export.setUp2fa")}</button> : null}
    </>;
  }
  return (
    <>
      {heading}
      {endpointForm === true ? <McpEndpointForm {...endpointProps} />
        : <button type="button" data-testid="connectors-settings-add" aria-disabled={busy} onClick={openAdd}>{tr("connectors.endpoint.add")}</button>}
      {importing ? <McpOpenApiForm api={api} onSignedOut={onSignedOut} onDone={(row) => void importDone(row)} onCancel={closeImport} />
        : <button type="button" data-testid="connectors-settings-import" aria-disabled={busy} onClick={openImport}>{tr("connectors.openapi.open")}</button>}
      {oauthForm === true ? <McpOAuthForm api={api} onSignedOut={onSignedOut} onCancel={closeOAuth} />
        : <button type="button" data-testid="connectors-settings-oauth-add" aria-disabled={busy} onClick={() => openOAuth(true)}>{tr("connectors.oauth.add")}</button>}
      {note ? <p className={note.ok ? "admin-ok" : "error"} role={note.ok ? "status" : "alert"} tabIndex={-1} id={noteId} data-testid="connectors-settings-note">{note.text}</p> : null}
      {connectors === undefined ? (note ? null : <p role="status">{tr("common.loading")}</p>) : connectors.length === 0 ? <p className="admin-sub" data-testid="connectors-settings-none">{tr("connectors.settings.none")}</p> : (
        <ul className="provider-list connectors-settings" data-testid="connectors-settings-list">
          {connectors.map((c, i) => {
            const users = usersOf(c.name);
            const nameId = `${idBase}-connector-${i}`;
            return (
              <li key={c.name} data-testid="connectors-settings-row" data-name={c.name}>
                <p><strong id={nameId}>{c.name}</strong> <span className="admin-sub">· {c.transport === "stdio" ? tr("connectors.local") : c.host} · {tr("connectors.refreshed", { n: c.tools.length })}{c.refreshedAt ? ` · ${ago(c.refreshedAt)}` : ""}</span></p>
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
                {c.source === "workspace" && c.auth?.kind !== "oauth" && endpointForm !== c.name && confirm !== c.name && forgetting !== c.name ? (
                  <button type="button" data-testid="connectors-settings-edit" aria-describedby={describe(c.name, nameId)} aria-disabled={busy} onClick={() => openEdit(c.name)}>{tr("connectors.endpoint.edit")}</button>
                ) : null}
                {c.auth?.kind === "oauth" && oauthForm !== c.name && confirm !== c.name && forgetting !== c.name ? (
                  <button type="button" data-testid="connectors-settings-sign-in" aria-describedby={describe(c.name, nameId)} aria-disabled={busy} onClick={() => openOAuth(c.name)}>{tr("connectors.oauth.signInAgain")}</button>
                ) : null}
                {oauthForm === c.name ? <McpOAuthForm api={api} signingIn={c} onSignedOut={onSignedOut} onCancel={closeOAuth} /> : null}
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
    </>
  );
}

/** #1364 OAuth sign-in [automapal-orcie-fe-4]: why POST /api/mcp-oauth/complete refused, in the owner's words. */
export function oauthFailText(e: unknown, tr: ReturnType<typeof useT>): string {
  const code = e instanceof ApiError ? e.code : undefined;
  switch (code) {
    case "bad_state": return tr("connectors.oauth.err.badState");
    case "issuer_mismatch": return tr("connectors.oauth.err.issuer");
    case "exchange_failed": case "bad_token_answer": return tr("connectors.oauth.err.exchange");
    case "vault_unusable": return tr("connectors.oauth.err.vault");
    case "vault_unavailable": return tr("connectors.err.vault");
    case "needs_sign_in": return tr("connectors.failedCode.needs_sign_in");
    case "connector_failed": {
      const reason = e instanceof ApiError ? e.extra?.failedReason : undefined;
      return reason ? tr(`connectors.failedCode.${reason}`) : tr("connectors.err.failed");
    }
    default: return tr("common.tryAgain");
  }
}
