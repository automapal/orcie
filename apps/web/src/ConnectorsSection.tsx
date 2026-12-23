import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError, SignedOutError, type Api } from "./api";
import type { AgentMcpPick, LocalMcpView, McpConnectorView, McpServerView, McpToolView, VaultEntryView } from "./contract";
import { formatDate } from "./i18n/dates";
import { useT } from "./i18n";
import { ago } from "./relativeTime";

/**
 * #642 slice 2: connector tools reach only a container agent on the Claude Code runner (the server is the MCP client and serves
 * them through the Orcie bridge). A limited provider never gets them: connectors hold vault secrets.
 */
export function connectorsLoadFor(agent: { readonly kind: string; readonly providerId: string }): boolean {
  return agent.kind === "container" && agent.providerId === "claude";
}

type HeaderMap = Record<string, { entry: string; bearer?: boolean }>;
const FULL = { dateStyle: "medium", timeStyle: "short" } as const;

/** The tools ticked per server, as sent: a server with no tool ticked is left out (the server takes it away). */
export function picksOf(pick: ReadonlyMap<string, ReadonlySet<string>>): AgentMcpPick[] {
  return [...pick].filter(([, t]) => t.size > 0).map(([server, t]) => ({ server, tools: [...t].sort() })).sort((a, b) => a.server.localeCompare(b.server));
}
const pickMap = (p: readonly AgentMcpPick[] | undefined) => new Map((p ?? []).map((c) => [c.server, new Set(c.tools)] as const));
const sameKey = (p: readonly AgentMcpPick[]) => JSON.stringify(p);

/**
 * #642 slice 2 (docs/design/agent-skills-mcp.md §4): the connectors half of the agent's "Skills and connectors" section. The
 * owner's MCP servers are listed as found (name, transport, host, env and header names: never a URL or a value). Connect maps
 * each header to a vault entry and lists the tools; every tool starts unticked and is ticked one by one. Saving takes effect at
 * the agent's next turn, with no restart. Hidden when the server has no connector routes (404).
 */
export function ConnectorsSection({ api, agentId, name, onSignedOut, onSetUpTwoFactor }: {
  api: Api; agentId: string; name: string; onSignedOut?: (() => void) | undefined; onSetUpTwoFactor?: (() => void) | undefined;
}) {
  const tr = useT();
  const [view, setView] = useState<LocalMcpView | undefined>(undefined);
  const [vault, setVault] = useState<readonly VaultEntryView[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | undefined>(undefined);
  const [needs2fa, setNeeds2fa] = useState(false);
  const [unserved, setUnserved] = useState(false);
  const [pick, setPick] = useState<ReadonlyMap<string, ReadonlySet<string>>>(new Map());
  const touched = useRef(false);
  /** Header mappings being edited, per server; a connected server opens this only on "Change secrets" or header_unmapped. */
  const [drafts, setDrafts] = useState<Record<string, HeaderMap>>({});
  const [remap, setRemap] = useState<ReadonlySet<string>>(new Set());
  const [busy, setBusy] = useState<string | undefined>(undefined);
  const [rowError, setRowError] = useState<Record<string, string>>({});
  const [dropped, setDropped] = useState<Record<string, readonly string[]>>({});
  const [saveError, setSaveError] = useState<string | undefined>(undefined);
  const [saved, setSaved] = useState(false);
  const signedOut = useRef(onSignedOut); signedOut.current = onSignedOut;
  const words = useRef(tr); words.current = tr;

  /** Errors every call can get; returns the text to show, or undefined when handled. */
  const failText = useCallback((e: unknown): string | undefined => {
    const w = words.current;
    if (e instanceof SignedOutError || (e instanceof ApiError && e.status === 401)) { signedOut.current?.(); return undefined; }
    if (e instanceof ApiError && (e.code === "2fa_setup_required" || e.code === "not_enrolled")) { setNeeds2fa(true); return undefined; }
    if (e instanceof ApiError) {
      switch (e.code) {
        case "header_unmapped": return w("connectors.err.unmapped", { headers: (e.extra?.headers ?? []).join(w("common.listSep")) });
        case "entry_not_found": return w("connectors.err.entryGone");
        case "connector_failed": return e.extra?.failedReason ? w(`connectors.failedCode.${e.extra.failedReason}`) : w("connectors.err.failed");
        case "vault_unavailable": return w("connectors.err.vault");
        case "connector_refused": return e.extra?.refusedReason ? w("connectors.err.refusedWhy", { reason: w(`connectors.refusedCode.${e.extra.refusedReason}`) }) : w("connectors.err.refused");
        case "secrets_needed": return w("connectors.err.secretsNeeded");
        case "not_found": return w("connectors.err.notFound");
        case "tool_unknown": return w("connectors.err.toolGone", { tools: (e.extra?.tools ?? []).join(w("common.listSep")) });
        case "connector_unknown": return w("connectors.err.serverGone");
        default: break;
      }
    }
    return w("common.tryAgain");
  }, []);

  const load = useCallback(async () => {
    setLoading(true); setLoadError(undefined);
    try {
      const [v, entries] = await Promise.all([api.localMcp(agentId), api.vaultList().catch(() => [] as VaultEntryView[])]);
      setView(v); setVault(entries);
      if (!touched.current) setPick(pickMap(v.picked));
    } catch (e) {
      if (e instanceof ApiError && e.status === 404) { setUnserved(true); return; }
      const text = failText(e);
      if (text) setLoadError(text);
    } finally { setLoading(false); }
  }, [api, agentId, failText]);

  useEffect(() => { void load(); }, [load]);

  if (unserved) return null;
  const head = <h2 className="form-section" id="connectors-title">{tr("connectors.title")}</h2>;
  if (needs2fa) {
    return (
      <section className="profile-skills" data-testid="connectors" aria-labelledby="connectors-title">
        {head}
        <p className="hint" data-testid="connectors-needs2fa" role="note">{tr("connectors.needs2fa")}</p>
        {onSetUpTwoFactor ? <button type="button" data-testid="connectors-setup-2fa" onClick={onSetUpTwoFactor}>{tr("settings.export.setUp2fa")}</button> : null}
      </section>
    );
  }

  const servers = view?.servers ?? [];
  const connectors = view?.connectors ?? [];
  const rows: { name: string; server?: McpServerView; conn?: McpConnectorView }[] = [
    ...servers.map((s) => ({ name: s.name, server: s, ...(connectors.find((c) => c.name === s.name) ? { conn: connectors.find((c) => c.name === s.name)! } : {}) })),
    ...connectors.filter((c) => !servers.some((s) => s.name === c.name)).map((c) => ({ name: c.name, conn: c })),
  ];
  const dirty = view !== undefined && sameKey(picksOf(pick)) !== sameKey(picksOf(pickMap(view.picked)));
  const entryLabel = (id: string) => { const v = vault.find((x) => x.id === id); return v ? `${v.service} (${v.account})` : tr("connectors.entryMissing"); };

  const toggle = (server: string, tool: string, on: boolean) => {
    touched.current = true; setSaved(false); setSaveError(undefined);
    setPick((p) => {
      const next = new Map(p); const t = new Set(next.get(server) ?? []);
      if (on) t.add(tool); else t.delete(tool);
      next.set(server, t); return next;
    });
  };
  const setDraft = (server: string, header: string, m: { entry: string; bearer?: boolean } | undefined) => setDrafts((d) => {
    const cur = { ...(d[server] ?? {}) };
    if (m && m.entry !== "") cur[header] = m; else delete cur[header];
    return { ...d, [server]: cur };
  });

  const connect = async (row: string, headers: readonly string[], withSecrets: boolean) => {
    setBusy(row); setRowError((r) => { const { [row]: _, ...rest } = r; return rest; });
    try {
      const draft = drafts[row] ?? {};
      const got = await api.refreshMcpConnector(row, withSecrets ? Object.fromEntries(headers.map((h) => [h, draft[h]!])) : undefined);
      const { dropped: gone, ...conn } = got;
      setView((v) => v && { ...v, connectors: [...v.connectors.filter((c) => c.name !== row), conn] });
      setDropped((d) => ({ ...d, [row]: gone }));
      if (gone.length) setPick((p) => { const t = new Set(p.get(row) ?? []); gone.forEach((g) => t.delete(g)); return new Map(p).set(row, t); });
      setRemap((s) => { const n = new Set(s); n.delete(row); return n; });
    } catch (e) {
      const text = failText(e);
      if (e instanceof ApiError && (e.code === "header_unmapped" || e.code === "secrets_needed")) setRemap((s) => new Set(s).add(row));
      if (text) setRowError((r) => ({ ...r, [row]: text }));
    } finally { setBusy(undefined); }
  };

  const save = async () => {
    setBusy("save"); setSaveError(undefined); setSaved(false);
    try {
      const got = await api.setAgentMcp(agentId, picksOf(pick));
      setView((v) => v && { ...v, picked: got });
      setPick(pickMap(got)); touched.current = false; setSaved(true);
    } catch (e) {
      const text = failText(e);
      if (text) setSaveError(text);
    } finally { setBusy(undefined); }
  };

  const toolHints = (t: McpToolView) => [
    t.annotations?.["readOnlyHint"] === true ? tr("connectors.readOnly") : undefined,
    t.annotations?.["destructiveHint"] === true ? tr("connectors.destructive") : undefined,
  ].filter((x): x is string => x !== undefined);

  return (
    <section className="profile-skills" data-testid="connectors" aria-labelledby="connectors-title" aria-busy={loading || busy !== undefined || undefined}>
      {head}
      <p className="hint">{tr("connectors.hint", { name })}</p>
      {loadError ? <p className="error" role="alert" data-testid="connectors-load-error">{loadError} <button type="button" className="link" onClick={() => void load()}>{tr("skills.retry")}</button></p> : null}
      {!view && loading ? <p className="hint" data-testid="connectors-loading">{tr("common.loading")}</p> : null}
      {view ? <>
        {rows.length === 0 ? <p className="hint" data-testid="connectors-none">{tr("connectors.none")}</p> : (
          <ul className="skills-list connectors-list" data-testid="connectors-list">
            {rows.map(({ name: row, server, conn }) => {
              const headers = server?.headerNames ?? Object.keys(conn?.headers ?? {});
              const mapping = server?.refused === undefined && (!conn || remap.has(row));
              const draft = drafts[row] ?? {};
              const ready = headers.every((h) => (draft[h]?.entry ?? "") !== "");
              const ticked = pick.get(row) ?? new Set<string>();
              return (
                <li key={row} data-testid="connector" data-name={row} className="connector">
                  <p className="connector-head"><strong>{row}</strong>
                    <span className="hint" data-testid="connector-meta"> · {tr(`connectors.transport.${server?.transport ?? "http"}`)}{(server?.host ?? conn?.host) ? ` · ${server?.host ?? conn?.host}` : ""}
                      {server?.source.kind === "folder" ? ` · ${tr("skills.src.folder", { folder: server.source.folder })}` : ""}</span></p>
                  {server && server.envNames.length > 0 ? <p className="hint" data-testid="connector-env">{tr("connectors.envNames", { list: server.envNames.join(tr("common.listSep")) })}</p> : null}
                  {headers.length > 0 ? <p className="hint" data-testid="connector-headers">{tr("connectors.headerNames", { list: headers.join(tr("common.listSep")) })}</p> : null}
                  {server?.refused !== undefined ? <p className="hint error" data-testid="connector-refused">{tr("connectors.cantUse", { reason: server.refusedCode ? tr(`connectors.refusedCode.${server.refusedCode}`) : server.refused })}</p> : null}
                  {!server && conn ? <p className="hint" data-testid="connector-not-found">{tr("connectors.notInConfig")}</p> : null}
                  {mapping ? (
                    <div className="connector-map" data-testid="connector-map">
                      {headers.length > 0 ? <p className="hint">{tr("connectors.mapHint")}</p> : null}
                      {headers.map((h) => (
                        <div key={h} className="connector-header" data-testid="connector-header" data-header={h}>
                          <label className="profile-field">
                            <span className="label-row">{tr("connectors.headerLabel", { header: h })}</span>
                            <select data-testid="connector-entry" value={draft[h]?.entry ?? ""} disabled={busy !== undefined}
                              onChange={(e) => setDraft(row, h, { entry: e.target.value, ...(draft[h]?.bearer ? { bearer: true } : {}) })}>
                              <option value="">{tr("connectors.pickEntry")}</option>
                              {vault.map((v) => <option key={v.id} value={v.id}>{`${v.service} (${v.account})`}</option>)}
                            </select>
                          </label>
                          <label className="check">
                            <input type="checkbox" data-testid="connector-bearer" checked={draft[h]?.bearer === true} disabled={busy !== undefined || !draft[h]}
                              onChange={(e) => setDraft(row, h, { entry: draft[h]?.entry ?? "", ...(e.target.checked ? { bearer: true } : {}) })} />
                            {tr("connectors.bearer")}
                          </label>
                        </div>
                      ))}
                      {headers.length > 0 && vault.length === 0 ? <p className="hint" data-testid="connector-no-vault">{tr("connectors.noVault")}</p> : null}
                      <div className="row">
                        <button type="button" data-testid="connector-connect" disabled={busy !== undefined || !ready} onClick={() => void connect(row, headers, true)}>
                          {busy === row ? tr("connectors.connecting") : tr("connectors.connect")}</button>
                        {conn ? <button type="button" data-testid="connector-remap-cancel" disabled={busy !== undefined}
                          onClick={() => setRemap((s) => { const n = new Set(s); n.delete(row); return n; })}>{tr("common.cancel")}</button> : null}
                      </div>
                      {!ready && headers.length > 0 ? <p className="hint" data-testid="connector-unmapped">{tr("connectors.mapAll")}</p> : null}
                    </div>
                  ) : null}
                  {conn ? <>
                    {Object.keys(conn.headers).length > 0 && !mapping ? <p className="hint" data-testid="connector-secrets">
                      {tr("connectors.secrets", { list: Object.entries(conn.headers).map(([h, m]) => `${h} → ${entryLabel(m.entry)}`).join(tr("common.listSep")) })}</p> : null}
                    <p className="hint" data-testid="connector-refreshed">
                      {tr("connectors.refreshed", { n: conn.tools.length })} <time dateTime={conn.refreshedAt} title={conn.refreshedAt ? formatDate(conn.refreshedAt, FULL) : undefined}>{conn.refreshedAt ? ago(conn.refreshedAt) : ""}</time></p>
                    {(dropped[row] ?? []).length > 0 ? <p className="hint" role="status" data-testid="connector-dropped">{tr("connectors.dropped", { list: dropped[row]!.join(tr("common.listSep")) })}</p> : null}
                    {conn.tools.length === 0 ? <p className="hint" data-testid="connector-no-tools">{tr("connectors.noTools")}</p> : (
                      <ul className="connector-tools" data-testid="connector-tools" aria-label={tr("connectors.toolsLabel", { server: row })}>
                        {conn.tools.map((t) => {
                          const hints = toolHints(t);
                          return (
                            <li key={t.name} data-testid="connector-tool" data-name={t.name}>
                              <label className="check">
                                <input type="checkbox" data-testid="connector-tool-pick" checked={ticked.has(t.name)} disabled={busy !== undefined}
                                  onChange={(e) => toggle(row, t.name, e.target.checked)} />
                                <code>{t.name}</code>
                              </label>
                              {hints.length > 0 ? <span className="hint" data-testid="connector-tool-hints">{` ${hints.join(" · ")}`}</span> : null}
                              {t.description ? <p className="hint skill-desc" title={t.description}>{t.description}</p> : null}
                            </li>
                          );
                        })}
                      </ul>
                    )}
                    {!mapping && server?.refused === undefined ? (
                      <div className="row">
                        <button type="button" data-testid="connector-refresh" disabled={busy !== undefined} onClick={() => void connect(row, headers, false)}>
                          {busy === row ? tr("connectors.connecting") : tr("connectors.refresh")}</button>
                        {headers.length > 0 ? <button type="button" data-testid="connector-remap" disabled={busy !== undefined}
                          onClick={() => { setDrafts((d) => ({ ...d, [row]: { ...conn.headers } })); setRemap((s) => new Set(s).add(row)); }}>{tr("connectors.remap")}</button> : null}
                      </div>
                    ) : null}
                  </> : null}
                  {rowError[row] ? <p className="error" role="alert" data-testid="connector-error">{rowError[row]}</p> : null}
                </li>
              );
            })}
          </ul>
        )}
        <p className="hint" data-testid="connectors-claudeai" role="note">{tr("connectors.claudeAi")}</p>
        {dirty || busy === "save" ? (
          <button type="button" data-testid="connectors-save" disabled={busy !== undefined} onClick={() => void save()}>{busy === "save" ? tr("profile.saving") : tr("connectors.save")}</button>
        ) : null}
        {saveError ? <p className="error" role="alert" data-testid="connectors-error">{saveError}</p> : null}
        {saved ? <p className="hint" role="status" data-testid="connectors-saved">{tr("connectors.saved", { name })}</p> : null}
      </> : null}
    </section>
  );
}
