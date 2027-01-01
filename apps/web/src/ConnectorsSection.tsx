import { useCallback, useEffect, useId, useRef, useState } from "react";
import { onEscape } from "./busy";
import { ApiError, SignedOutError, type Api } from "./api";
import { hideArgSecrets, VIEW_SECRET_SHORT_FLAGS, type AgentMcpPick, type AgentPluginToolsView, type LocalMcpView, type McpConnectorView, type McpServerView, type McpToolLabel, type McpToolApproval, type McpToolLabelsView, type McpToolView, type McpToolWho, type SetAgentMcpBody, type VaultEntryView } from "./contract";
import { formatDate } from "./i18n/dates";
import { useFocusAfter } from "./focusAfter";
import { useT } from "./i18n";
import { ago } from "./relativeTime";
import { ClipText, labelGap } from "./ClipText";
import { lanPowerText } from "./notEncrypted";

/** The providers the server offers connector tools to (mirrors CONNECTOR_PROVIDERS in packages/server/src/domain/activity.ts). */
export const CONNECTOR_PROVIDERS: readonly string[] = ["claude", "openai", "gemini"];

/**
 * #642 slice 3 (#756): connector tools reach a Claude Code, Codex or Gemini agent, and a host agent through /host-mcp (the
 * server is the MCP client and serves them through the Orcie bridge). A limited provider never gets them: connectors hold vault
 * secrets. Mirrors the server's offer rule in conversation-router.ts.
 */
export function connectorsLoadFor(agent: { readonly kind: string; readonly providerId: string }): boolean {
  return CONNECTOR_PROVIDERS.includes(agent.providerId) || agent.providerId === "host";
}

/** #642 slice 4 [automapal-orcie-fe-4]: the runner named in the note for a Codex or Gemini agent (Claude needs no note). */
export const CONNECTOR_RUNNERS: Readonly<Record<string, string>> = { claude: "Claude Code", openai: "Codex", gemini: "Gemini CLI" };

type HeaderMap = Record<string, { entry: string; bearer?: boolean }>;
const FULL = { dateStyle: "medium", timeStyle: "short" } as const;

/** The tools ticked per tool name: who may use it, or undefined for the label's default when called (§10.2), sent as a plain name. */
type Ticks = ReadonlyMap<string, McpToolWho | undefined>;
/**
 * The tools ticked per server, as sent: a server with no tool ticked is left out (the server takes it away).
 * #1364 §10.2 [automapal-orcie-fe-2]: a tick with a who is sent as `{name, who}`; one without is the plain name, as before.
 */
export function picksOf(pick: ReadonlyMap<string, ReadonlySet<string> | Ticks>, approvals?: Approvals, own?: OwnReplies): SetAgentMcpBody["connectors"] {
  return [...pick].filter(([, t]) => t.size > 0).map(([server, t]) => ({
    server,
    tools: [...(t instanceof Set ? [...t].map((n) => [n, undefined] as const) : [...(t as Ticks)])].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([name, who]) => {
        const approval = approvals?.get(server)?.get(name), ownReplies = own?.get(server)?.has(name) === true;
        return who === undefined && approval === undefined && !ownReplies ? name
          : { name, ...(who === undefined ? {} : { who }), ...(approval === undefined ? {} : { approval }), ...(ownReplies ? { ownReplies: true as const } : {}) };
      }),
  })).sort((a, b) => a.server.localeCompare(b.server));
}
/**
 * #1605 [automapal-orcie-frontend] (§10.2 slice 6): the write ticks whose approval was chosen, per server. A write tick not in it
 * is sent without one and the server gives it `always`; a read tick is never sent one (read tools never ask).
 */
type Approvals = ReadonlyMap<string, ReadonlyMap<string, McpToolApproval>>;
const approvalMap = (p: readonly AgentMcpPick[] | undefined): Map<string, ReadonlyMap<string, McpToolApproval>> =>
  new Map((p ?? []).map((c) => [c.server, new Map(Object.entries(c.approval ?? {}).filter(([t]) => c.tools.includes(t)))] as const));
/**
 * #1601 slice 4b [automapal-orcie-fe-2] (plugin-agent-ports.md §4.3, §4.5): the ticked plugin tools that may answer the plugin's
 * own messages without who or approval, per plugin id. Unticked unless the owner ticks it; a tool unticked loses it.
 */
type OwnReplies = ReadonlyMap<string, ReadonlySet<string>>;
const ownMap = (p: readonly AgentMcpPick[] | undefined): Map<string, ReadonlySet<string>> =>
  new Map((p ?? []).map((c) => [c.server, new Set(Object.keys(c.ownReplies ?? {}).filter((t) => c.tools.includes(t)))] as const));
/** #1601 §3.3 [automapal-orcie-fe-2]: a plugin's name as shown, plain text cut to 40 characters (as in chat). */
export const pluginShownName = (s: string) => { const c = Array.from(s); return c.length > 40 ? `${c.slice(0, 39).join("")}…` : s; };
/** Picks as read (#1364: `who` holds the tools whose trigger setting was chosen) to the ticks per server. */
const pickMap = (p: readonly AgentMcpPick[] | undefined): Map<string, Ticks> =>
  new Map((p ?? []).map((c) => [c.server, new Map(c.tools.map((t): [string, McpToolWho | undefined] => [t, c.who?.[t]]))] as const));
/** #1364: an owner's label ends a hold, so a relabelled tool keeps `labelHeld` only if the answer says so. */
const withoutHeld = ({ labelHeld: _, ...t }: McpToolView): McpToolView => t;
const sameKey = (p: SetAgentMcpBody["connectors"]) => JSON.stringify(p);
/**
 * #642 slice 3: a local connector's command line as shown (an arg with a space or quote is shown quoted). Never an env value.
 * #191 [automapal-orcie-be-3]: a URL's login and query, and a key/token/secret/password flag's value, are hidden (hideArgSecrets).
 * #885 1c [automapal-orcie-fe-3]: so is the value of `-k` (VIEW_SECRET_SHORT_FLAGS), as on the server.
 */
export function commandLine(command: string, args: readonly string[] | undefined): string {
  return [command, ...hideArgSecrets(args ?? [], { secretShortFlags: VIEW_SECRET_SHORT_FLAGS })].map((a) => (a === "" || /[\s"'\\]/.test(a) ? JSON.stringify(a) : a)).join(" ");
}

/**
 * #642 slice 2 (docs/design/agent-skills-mcp.md §4): the connectors half of the agent's "Skills and connectors" section. The
 * owner's MCP servers are listed as found (name, transport, host, env and header names: never a URL or a value). Connect maps
 * each header to a vault entry and lists the tools; every tool starts unticked and is ticked one by one. Saving takes effect at
 * the agent's next turn, with no restart. Hidden when the server has no connector routes (404).
 * Slice 3: a local (stdio) server shows its command and args; Connect maps each env name to a vault entry and probes it in this
 * agent's connector sidecar. A connected one whose config changed keeps its approved command until Refresh.
 */
export function ConnectorsSection({ api, agentId, name, providerId, onSignedOut, onSetUpTwoFactor }: {
  api: Api; agentId: string; name: string; /** #642 slice 4: the agent's provider; Codex and Gemini get a note on where the tools come from. */
  providerId?: string | undefined; onSignedOut?: (() => void) | undefined; onSetUpTwoFactor?: (() => void) | undefined;
}) {
  const tr = useT();
  const runner = providerId !== undefined && providerId !== "claude" && Object.hasOwn(CONNECTOR_RUNNERS, providerId) ? CONNECTOR_RUNNERS[providerId] : undefined;
  const [view, setView] = useState<LocalMcpView | undefined>(undefined);
  const [vault, setVault] = useState<readonly VaultEntryView[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | undefined>(undefined);
  const [needs2fa, setNeeds2fa] = useState(false);
  const [unserved, setUnserved] = useState(false);
  const [pick, setPick] = useState<ReadonlyMap<string, Ticks>>(new Map());
  const [appr, setAppr] = useState<Approvals>(new Map());
  const [own, setOwn] = useState<OwnReplies>(new Map());
  const touched = useRef(false);
  /** Header mappings being edited, per server; a connected server opens this only on "Change secrets" or header_unmapped. */
  const [drafts, setDrafts] = useState<Record<string, HeaderMap>>({});
  const [remap, setRemap] = useState<ReadonlySet<string>>(new Set());
  const [busy, setBusy] = useState<string | undefined>(undefined);
  const [rowError, setRowError] = useState<Record<string, string>>({});
  const [dropped, setDropped] = useState<Record<string, readonly string[]>>({});
  const [saveError, setSaveError] = useState<string | undefined>(undefined);
  const [saved, setSaved] = useState(false);
  /** #428 [automapal-orcie-fe-4]: what Connect, Refresh and Save are doing and what Connect found, said in a status that is always there. */
  const [said, setSaid] = useState("");
  const signedOut = useRef(onSignedOut); signedOut.current = onSignedOut;
  const words = useRef(tr); words.current = tr;
  /** #748: focus moves to the first new control when a button hides itself; each row's buttons are described by its name. */
  const sectionRef = useRef<HTMLElement>(null);
  const focusAfter = useFocusAfter(sectionRef);
  const inRow = (row: string, testid: string) => focusAfter({ row, rowTestid: "connector", testid });
  const idBase = useId();
  const titleId = `${idBase}-title`;
  /**
   * #311 [automapal-orcie-fe-2]: a busy button stays focusable (aria-disabled, as in Settings → Connectors) so focus does not fall
   * to the page while it runs; this ref stops a second press (or Escape) from starting anything until the first answer is in.
   */
  const busyRef = useRef(false);
  const startBusy = (what: string): boolean => { if (busyRef.current) return false; busyRef.current = true; setBusy(what); return true; };
  const endBusy = () => { busyRef.current = false; setBusy(undefined); };

  /** Errors every call can get; returns the text to show, or undefined when handled. */
  const failText = useCallback((e: unknown): string | undefined => {
    const w = words.current;
    if (e instanceof SignedOutError || (e instanceof ApiError && e.status === 401)) { signedOut.current?.(); return undefined; }
    if (e instanceof ApiError && (e.code === "2fa_setup_required" || e.code === "not_enrolled")) { setNeeds2fa(true); return undefined; }
    if (e instanceof ApiError) {
      switch (e.code) {
        case "header_unmapped": return w("connectors.err.unmapped", { headers: (e.extra?.headers ?? []).join(w("common.listSep")) });
        case "env_unmapped": return w("connectors.err.unmapped", { headers: (e.extra?.env ?? []).join(w("common.listSep")) });
        case "entry_not_found": return w("connectors.err.entryGone");
        case "connector_failed": return e.extra?.failedReason ? w(`connectors.failedCode.${e.extra.failedReason}`) : w("connectors.err.failed");
        case "vault_unavailable": return w("connectors.err.vault");
        // #1364 slice 6 [automapal-orcie-fe-3]: an OAuth endpoint whose sign-in ran out; Settings → Connectors signs in again.
        case "needs_sign_in": return w("connectors.failedCode.needs_sign_in");
        case "connector_refused": return e.extra?.refusedReason ? w("connectors.err.refusedWhy", { reason: w(`connectors.refusedCode.${e.extra.refusedReason}`) }) : w("connectors.err.refused");
        case "secrets_needed": return w("connectors.err.secretsNeeded");
        case "not_found": return w("connectors.err.notFound");
        case "tool_unknown": return w("connectors.err.toolGone", { tools: (e.extra?.tools ?? []).join(w("common.listSep")) });
        case "connector_unknown": return w("connectors.err.serverGone");
        // 1414 keeps a saved {people} who as is, so a retry fails the same way: say what to change. [automapal-orcie-fe-2]
        case "person_unknown": return w("connectors.err.personGone");
        default: break;
      }
    }
    // #671 Q104 [automapal-orcie-frontend]: an owner-power refusal over the home network says why and where, not "Try again".
    return lanPowerText(e) ?? w("common.tryAgain");
  }, []);

  /** #311: on Retry the error (and its button, which keeps focus) stays until the answer; once loaded, focus goes to the heading. */
  const load = useCallback(async (retry = false) => {
    setLoading(true);
    try {
      const [v, entries] = await Promise.all([api.localMcp(agentId), api.vaultList().catch(() => [] as VaultEntryView[])]);
      setView(v); setVault(entries); setLoadError(undefined);
      if (!touched.current) { setPick(pickMap(v.picked)); setAppr(approvalMap(v.picked)); setOwn(ownMap(v.picked)); }
      if (retry) focusAfter({ testid: "connectors-title" });
    } catch (e) {
      if (e instanceof ApiError && e.status === 404) { setUnserved(true); return; }
      const text = failText(e);
      if (text) setLoadError(text);
    } finally { setLoading(false); }
  }, [api, agentId, failText, focusAfter]);

  useEffect(() => { void load(); }, [load]);

  /**
   * #1364 [automapal-orcie-fe-2]: when a held tool was held and when an owner set a label, read (GET .../labels) for each
   * connector with such a tool, again when that set changes (a Refresh, a relabel). Not read is fine: the badge needs only the view.
   */
  const [labelTimes, setLabelTimes] = useState<Record<string, Readonly<Record<string, McpToolLabelsView["tools"][number]>>>>({});
  const timesKey = JSON.stringify((view?.connectors ?? []).map((c) => [c.name, c.tools.filter((t) => t.labelHeld || t.labelSource === "owner").map((t) => `${t.name}:${t.label}:${t.labelHeld ? 1 : 0}`)] as const)
    .filter(([, ts]) => ts.length > 0));
  useEffect(() => {
    let live = true;
    for (const [server] of JSON.parse(timesKey) as [string, string[]][]) {
      void api.mcpLabels(server).then((v) => {
        if (live) setLabelTimes((m) => ({ ...m, [server]: Object.fromEntries(v.tools.map((t) => [t.name, t])) }));
      }, () => undefined);
    }
    return () => { live = false; };
  }, [api, timesKey]);

  if (unserved) return null;
  const head = <h2 className="form-section" id={titleId} data-testid="connectors-title" tabIndex={-1}>{tr("connectors.title")}</h2>;
  if (needs2fa) {
    return (
      <section className="profile-skills" data-testid="connectors" aria-labelledby={titleId}>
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
  /** #1605: a chosen approval is sent only for a tool that is write now (an owner may have relabelled it read since). */
  /** #1601 slice 4b [automapal-orcie-fe-2]: installed plugins' tools, listed after the servers (a plugin id is never a server name, §4.2). */
  const plugins: readonly AgentPluginToolsView[] = view?.plugins ?? [];
  const pluginTool = (server: string, tool: string) => plugins.find((p) => p.id === server)?.tools.find((t) => t.name === tool);
  const isWrite = (server: string, tool: string) =>
    (view?.connectors.find((c) => c.name === server)?.tools.find((t) => t.name === tool)?.label ?? pluginTool(server, tool)?.label) === "write";
  const sendable = (a: Approvals): Approvals => new Map([...a].map(([server, m]) => [server, new Map([...m].filter(([t]) => isWrite(server, t)))]));
  /** #1601 §4.5: an own-messages tick is sent only for a plugin's tool (never a server's). */
  const ownSendable = (o: OwnReplies): OwnReplies => new Map([...o].map(([server, s]) => [server, new Set([...s].filter((t) => pluginTool(server, t) !== undefined))]));
  const dirty = view !== undefined && sameKey(picksOf(pick, sendable(appr), ownSendable(own)))
    !== sameKey(picksOf(pickMap(view.picked), sendable(approvalMap(view.picked)), ownSendable(ownMap(view.picked))));
  const entryLabel = (id: string) => { const v = vault.find((x) => x.id === id); return v ? `${v.service} (${v.account})` : tr("connectors.entryMissing"); };

  const toggle = (server: string, tool: string, on: boolean) => {
    touched.current = true; setSaved(false); setSaveError(undefined);
    setPick((p) => {
      const next = new Map(p); const t = new Map(next.get(server) ?? []);
      if (on) { if (!t.has(tool)) t.set(tool, undefined); } else t.delete(tool);
      next.set(server, t); return next;
    });
    if (!on) { dropApproval(server, [tool]); setOwnReply(server, tool, false); }
  };
  /** #1601 slice 4b [automapal-orcie-fe-2] §4.5: whether one ticked plugin tool may answer the plugin's own messages without asking. */
  const setOwnReply = (server: string, tool: string, on: boolean) => {
    touched.current = true; setSaved(false); setSaveError(undefined);
    setOwn((o) => { const s = new Set(o.get(server) ?? []); if (on) s.add(tool); else s.delete(tool); return new Map(o).set(server, s); });
  };
  /**
   * #1364 §10.2: who may use one ticked tool, or undefined for its label's default (sent as the plain name). A chosen who,
   * even one that matches the default, stays chosen if the label changes later.
   */
  const setWho = (server: string, tool: string, who: McpToolWho | undefined) => {
    touched.current = true; setSaved(false); setSaveError(undefined);
    setPick((p) => new Map(p).set(server, new Map(p.get(server) ?? []).set(tool, who)));
  };
  /** #1605 [automapal-orcie-frontend] §10.2 slice 6: whether a call to one ticked write tool waits for an owner's yes. */
  const setApproval = (server: string, tool: string, approval: McpToolApproval) => {
    touched.current = true; setSaved(false); setSaveError(undefined);
    setAppr((a) => new Map(a).set(server, new Map(a.get(server) ?? []).set(tool, approval)));
  };
  const dropApproval = (server: string, tools: readonly string[]) =>
    setAppr((a) => { const m = new Map(a.get(server) ?? []); tools.forEach((t) => m.delete(t)); return new Map(a).set(server, m); });
  /**
   * #1364 §10.2: an owner's label for one tool, for every agent, or `null` to go back to the default; focus stays on the button
   * pressed, which keeps its place (Use default goes, so focus moves to the label's own button).
   */
  const relabel = async (row: string, tool: string, label: McpToolLabel | null) => {
    if (!startBusy(`label:${row}:${tool}`)) return;
    setRowError((r) => { const { [row]: _, ...rest } = r; return rest; });
    try {
      const got = (await api.setToolLabel(row, tool, label))
        ?? (await api.localMcp(agentId)).connectors.find((c) => c.name === row)?.tools.find((t) => t.name === tool);
      if (label === null) focusAfter({ row: tool, rowTestid: "connector-tool", testid: "connector-tool-relabel" });
      if (!got) return;
      setView((v) => v && { ...v, connectors: v.connectors.map((c) => (c.name !== row ? c : { ...c, tools: c.tools.map((t) => (t.name === tool ? { ...withoutHeld(t), ...got } : t)) })) });
    } catch (e) {
      const text = failText(e);
      if (text) setRowError((r) => ({ ...r, [row]: text }));
    } finally { endBusy(); }
  };
  const setDraft = (server: string, header: string, m: { entry: string; bearer?: boolean } | undefined) => setDrafts((d) => {
    const cur = { ...(d[server] ?? {}) };
    if (m && m.entry !== "") cur[header] = m; else delete cur[header];
    return { ...d, [server]: cur };
  });

  /** `names` are the headers (remote) or env names (stdio) to send; a stdio probe runs in this agent's sidecar, so it names the agent. */
  const connect = async (row: string, names: readonly string[], withSecrets: boolean, stdio: boolean) => {
    if (!startBusy(row)) return;
    setRowError((r) => { const { [row]: _, ...rest } = r; return rest; });
    setSaid(tr("connectors.connectingSaid", { server: row }));
    try {
      const draft = drafts[row] ?? {};
      const secrets = withSecrets ? Object.fromEntries(names.map((h) => [h, stdio ? { entry: draft[h]!.entry } : draft[h]!])) : undefined;
      const got = await api.refreshMcpConnector(row, secrets, stdio ? agentId : undefined);
      const { dropped: gone, ...conn } = got;
      setView((v) => v && { ...v, connectors: [...v.connectors.filter((c) => c.name !== row), conn] });
      setDropped((d) => ({ ...d, [row]: gone }));
      if (gone.length) { setPick((p) => { const t = new Map(p.get(row) ?? []); gone.forEach((g) => t.delete(g)); return new Map(p).set(row, t); }); dropApproval(row, gone); }
      setRemap((s) => { const n = new Set(s); n.delete(row); return n; });
      inRow(row, "connector-refresh");
      setSaid(tr("connectors.connectedSaid", { server: row, n: conn.tools.length }));
    } catch (e) {
      setSaid("");
      const text = stdio && e instanceof ApiError && e.code === "connector_failed" && !e.extra?.failedReason ? tr("connectors.err.failedLocal") : failText(e);
      if (e instanceof ApiError && (e.code === "header_unmapped" || e.code === "env_unmapped" || e.code === "secrets_needed")) { setRemap((s) => new Set(s).add(row)); inRow(row, "connector-entry"); }
      else inRow(row, withSecrets ? "connector-connect" : "connector-refresh");
      if (text) setRowError((r) => ({ ...r, [row]: text }));
    } finally { endBusy(); }
  };

  const save = async () => {
    if (!startBusy("save")) return;
    setSaveError(undefined); setSaved(false); setSaid(tr("connectors.savingSaid", { name }));
    try {
      const got = await api.setAgentMcp(agentId, picksOf(pick, sendable(appr), ownSendable(own)));
      setView((v) => v && { ...v, picked: got });
      setPick(pickMap(got)); setAppr(approvalMap(got)); setOwn(ownMap(got)); touched.current = false; setSaved(true);
      focusAfter({ testid: "connectors-saved" });
    } catch (e) {
      const text = failText(e);
      if (text) setSaveError(text);
      focusAfter({ testid: "connectors-save" });
    } finally { endBusy(); setSaid((w) => (w === tr("connectors.savingSaid", { name }) ? "" : w)); }
  };

  /** Cancel, or Escape inside the secrets being changed: back to the connected row, focus on Change secrets. Not while it runs. */
  const cancelRemap = (row: string) => {
    if (busyRef.current) return;
    setRemap((s) => { const n = new Set(s); n.delete(row); return n; }); inRow(row, "connector-remap");
  };
  const isBusy = busy !== undefined || undefined;

  const toolHints = (t: McpToolView) => [
    t.annotations?.["readOnlyHint"] === true ? tr("connectors.readOnly") : undefined,
    t.annotations?.["destructiveHint"] === true ? tr("connectors.destructive") : undefined,
  ].filter((x): x is string => x !== undefined);

  return (
    <section ref={sectionRef} className="profile-skills" data-testid="connectors" aria-labelledby={titleId} aria-busy={loading || busy !== undefined || undefined}>
      {head}
      <p className="hint">{tr("connectors.hint", { name })}</p>
      {runner ? <p className="hint" data-testid="connectors-runner" role="note">{tr("connectors.runner", { name, runner })}</p> : null}
      {loadError ? <p className="error" role="alert" data-testid="connectors-load-error">{loadError} <button type="button" className="link" data-testid="connectors-retry" aria-disabled={loading || undefined} onClick={() => { if (!loading) void load(true); }}>{tr("skills.retry")}</button></p> : null}
      {!view && loading && !loadError ? <p className="hint" role="status" data-testid="connectors-loading">{tr("common.loading")}</p> : null}
      {view ? <>
        {rows.length === 0 ? <p className="hint" data-testid="connectors-none">{tr("connectors.none")}</p> : (
          <ul className="skills-list connectors-list" data-testid="connectors-list">
            {rows.map(({ name: row, server, conn }, i) => {
              const nameId = `${idBase}-connector-${i}`;
              const stdio = (server?.transport ?? conn?.transport) === "stdio";
              const headers = server?.headerNames ?? Object.keys(conn?.headers ?? {});
              /** What Connect maps to vault entries: the headers of a remote server, the env names of a local one. */
              const names = stdio ? (server?.envNames ?? Object.keys(conn?.env ?? {})) : headers;
              const mapped = stdio ? (conn?.env ?? {}) : (conn?.headers ?? {});
              const mapping = server?.refused === undefined && (!conn || remap.has(row));
              const draft = drafts[row] ?? {};
              const ready = names.every((h) => (draft[h]?.entry ?? "") !== "");
              const pin = conn?.command !== undefined ? commandLine(conn.command, conn.args) : undefined;
              const found = server?.command !== undefined ? commandLine(server.command, server.args) : undefined;
              const ticked: Ticks = pick.get(row) ?? new Map();
              /** #428: the row's error describes the buttons and fields it is about; Connect is also described by why it is off. */
              const errId = rowError[row] ? `${nameId}-error` : undefined;
              const unmappedId = `${nameId}-unmapped`;
              const about = [nameId, errId].filter(Boolean).join(" ");
              return (
                <li key={row} data-testid="connector" data-name={row} className="connector">
                  <p className="connector-head"><strong id={nameId}>{row}</strong>
                    <span className="hint" data-testid="connector-meta"> · {tr(`connectors.transport.${server?.transport ?? conn?.transport ?? "http"}`)}{(server?.host ?? conn?.host) ? ` · ${server?.host ?? conn?.host}` : ""}
                      {server?.source.kind === "folder" ? ` · ${tr("skills.src.folder", { folder: server.source.folder })}` : ""}</span></p>
                  {stdio && (pin ?? found) !== undefined ? <p className="hint" data-testid="connector-command">{labelGap(tr("connectors.command"))}<code>{pin ?? found}</code></p> : null}
                  {stdio && conn?.changed ? <p className="hint" role="note" data-testid="connector-changed">{found !== undefined && found !== pin
                    ? <>{tr("connectors.changed", { name })} {labelGap(tr("connectors.changedTo"))}<code>{found}</code></> : tr("connectors.changedGone", { name })}</p> : null}
                  {stdio && server?.refused === undefined && !conn ? <p className="hint" data-testid="connector-local">{tr("connectors.localHint", { name })}</p> : null}
                  {server && server.envNames.length > 0 ? <p className="hint" data-testid="connector-env">{tr("connectors.envNames", { list: server.envNames.join(tr("common.listSep")) })}</p> : null}
                  {headers.length > 0 ? <p className="hint" data-testid="connector-headers">{tr("connectors.headerNames", { list: headers.join(tr("common.listSep")) })}</p> : null}
                  {server?.refused !== undefined ? <p className="hint error" data-testid="connector-refused">{tr("connectors.cantUse", { reason: server.refusedCode ? tr(`connectors.refusedCode.${server.refusedCode}`) : server.refused })}</p> : null}
                  {/* #1364 [automapal-orcie-fe-3]: an endpoint added or imported in Settings is never in the Claude Code setup, so only a config connector can be gone from it. */}
                  {!server && conn && conn.source === undefined ? <p className="hint" data-testid="connector-not-found">{tr("connectors.notInConfig")}</p> : null}
                  {mapping ? (
                    <div className="connector-map" data-testid="connector-map" onKeyDown={conn ? onEscape(() => cancelRemap(row)) : undefined}>
                      {names.length > 0 ? <p className="hint">{tr(stdio ? "connectors.mapEnvHint" : "connectors.mapHint")}</p> : null}
                      {names.map((h) => (
                        <div key={h} className="connector-header" data-testid="connector-header" data-header={h}>
                          <label className="profile-field">
                            <span className="label-row">{tr(stdio ? "connectors.envLabel" : "connectors.headerLabel", { header: h })}</span>
                            <select data-testid="connector-entry" value={draft[h]?.entry ?? ""} disabled={busy !== undefined}
                              aria-describedby={errId} aria-invalid={errId !== undefined && (draft[h]?.entry ?? "") === "" ? true : undefined}
                              onChange={(e) => setDraft(row, h, { entry: e.target.value, ...(draft[h]?.bearer ? { bearer: true } : {}) })}>
                              <option value="">{tr("connectors.pickEntry")}</option>
                              {vault.map((v) => <option key={v.id} value={v.id}>{`${v.service} (${v.account})`}</option>)}
                            </select>
                          </label>
                          {stdio ? null : <label className="check">
                            <input type="checkbox" data-testid="connector-bearer" checked={draft[h]?.bearer === true} disabled={busy !== undefined || !draft[h]}
                              onChange={(e) => setDraft(row, h, { entry: draft[h]?.entry ?? "", ...(e.target.checked ? { bearer: true } : {}) })} />
                            {tr("connectors.bearer")}
                          </label>}
                        </div>
                      ))}
                      {names.length > 0 && vault.length === 0 ? <p className="hint" data-testid="connector-no-vault">{tr("connectors.noVault")}</p> : null}
                      <div className="row">
                        <button type="button" data-testid="connector-connect" aria-describedby={[about, !ready && names.length > 0 ? unmappedId : ""].filter(Boolean).join(" ")} disabled={!ready} aria-disabled={isBusy} onClick={() => void connect(row, names, true, stdio)}>
                          {busy === row ? tr("connectors.connecting") : tr("connectors.connect")}</button>
                        {conn ? <button type="button" data-testid="connector-remap-cancel" aria-describedby={about} aria-disabled={isBusy}
                          onClick={() => cancelRemap(row)}>{tr("common.cancel")}</button> : null}
                      </div>
                      {!ready && names.length > 0 ? <p className="hint" id={unmappedId} data-testid="connector-unmapped">{tr(stdio ? "connectors.mapAllEnv" : "connectors.mapAll")}</p> : null}
                    </div>
                  ) : null}
                  {conn ? <>
                    {Object.keys(mapped).length > 0 && !mapping ? <p className="hint" data-testid="connector-secrets">
                      {tr("connectors.secrets", { list: Object.entries(mapped).map(([h, m]) => `${h} → ${entryLabel(m.entry)}`).join(tr("common.listSep")) })}</p> : null}
                    <p className="hint" data-testid="connector-refreshed">
                      {tr("connectors.refreshed", { n: conn.tools.length })}{conn.refreshedAt ? <> · <time dateTime={conn.refreshedAt} title={formatDate(conn.refreshedAt, FULL)}>{ago(conn.refreshedAt)}</time></> : null}</p>
                    {(dropped[row] ?? []).length > 0 ? <p className="hint" role="status" data-testid="connector-dropped">{tr("connectors.dropped", { list: dropped[row]!.join(tr("common.listSep")) })}</p> : null}
                    {conn.tools.length === 0 ? <p className="hint" data-testid="connector-no-tools">{tr("connectors.noTools")}</p> : (
                      <>{conn.tools.some((t) => t.label) ? <p className="hint" data-testid="connector-labels-note" role="note">{tr("connectors.labelsNote")}</p> : null}
                      <ul className="connector-tools" data-testid="connector-tools" aria-label={tr("connectors.toolsLabel", { server: row })}>
                        {conn.tools.map((t, ti) => {
                          const hints = toolHints(t);
                          const toolId = `${nameId}-tool-${ti}`;
                          const label = t.label;
                          const ticks = ticked.has(t.name);
                          const who = ticked.get(t.name);
                          const saved = view?.picked?.find((c) => c.server === row)?.who?.[t.name];
                          const people = typeof who === "object" ? who : typeof saved === "object" ? saved : undefined;
                          const relabeling = busy === `label:${row}:${t.name}`;
                          const times = labelTimes[row]?.[t.name];
                          const when = t.labelHeld ? times?.heldAt : t.labelSource === "owner" ? times?.setAt : undefined;
                          return (
                            <li key={t.name} data-testid="connector-tool" data-name={t.name}>
                              <label className="check">
                                <input type="checkbox" data-testid="connector-tool-pick" checked={ticked.has(t.name)} disabled={busy !== undefined}
                                  onChange={(e) => toggle(row, t.name, e.target.checked)} />
                                <code id={toolId}>{t.name}</code>
                              </label>
                              {/* #1364 §10.2 [automapal-orcie-fe-2]: the tool's read/write label, where it came from, and the owner's override. */}
                              {/* A held tool (labelHeld) says so instead of where its label came from: it is write until an owner labels it. */}
                              {label ? <p className="hint connector-tool-label" data-testid="connector-tool-label" data-label={label} data-source={t.labelSource} {...(t.labelHeld ? { "data-held": "" } : {})}>
                                <span id={`${toolId}-label`}>{tr(`connectors.label.${label}`)}{t.labelHeld ? ` · ${tr("connectors.labelHeld")}` : t.labelSource ? ` · ${tr(`connectors.labelSource.${t.labelSource}`)}` : ""}
                                  {when ? <> · <time data-testid="connector-tool-label-when" dateTime={when} title={formatDate(when, FULL)}>{ago(when)}</time></> : null}</span>{" "}
                                <button type="button" className="link" data-testid="connector-tool-relabel" aria-describedby={`${toolId} ${toolId}-label`} aria-disabled={isBusy}
                                  onClick={() => void relabel(row, t.name, label === "read" ? "write" : "read")}>
                                  {relabeling ? tr("profile.saving") : tr(label === "read" ? "connectors.markWrite" : "connectors.markRead")}</button>
                                {t.labelSource === "owner" ? <>{" "}<button type="button" className="link" data-testid="connector-tool-label-default" aria-describedby={`${toolId} ${toolId}-label`} aria-disabled={isBusy}
                                  onClick={() => void relabel(row, t.name, null)}>{tr("connectors.labelDefault")}</button></> : null}</p> : null}
                              {/* #793 [automapal-orcie-fe-3]: its own line, indented under the tool name like the description (a span wrapped to the item's left edge). */}
                              {hints.length > 0 ? <p className="hint" data-testid="connector-tool-hints">{hints.join(" · ")}</p> : null}
                              {t.description ? <ClipText text={t.description} labelId={`${nameId}-tool-${ti}`} testid="connector-tool-desc" className="hint connector-tool-desc" more="connectors.descMore" less="connectors.descLess" /> : null}
                              {/* #1364 §10.2 [automapal-orcie-fe-2]: after the hints and description, at their left edge (QA-1 of 1428). "default" sends the plain name, and the tool's read/write label above decides. */}
                              {ticks ? <label className="profile-field connector-tool-who">
                                <span className="label-row">{tr("connectors.whoLabel", { name, tool: t.name })}</span>
                                <select data-testid="connector-tool-who" value={who === undefined ? "default" : typeof who === "string" ? who : "people"} disabled={busy !== undefined}
                                  onChange={(e) => { const v = e.target.value; const w = v === "default" ? undefined : v === "people" ? people : v === "owners" ? "owners" : "owners_and_members"; if (w || v === "default") setWho(row, t.name, w); }}>
                                  <option value="default">{tr("connectors.who.default")}</option>
                                  <option value="owners_and_members">{tr("connectors.who.everyone")}</option>
                                  <option value="owners">{tr("connectors.who.owners")}</option>
                                  {/* A list of people is kept as it was set (no way to pick people here yet), and can be chosen back. */}
                                  {people ? <option value="people">{tr("connectors.who.people", { n: people.people.length })}</option> : null}
                                </select>
                              </label> : null}
                              {/* #1605 [automapal-orcie-frontend] §10.2 slice 6: a ticked write tool asks an owner in Needs you before each call (always, the default) or not (never). A read tool never asks, so it has no choice. */}
                              {ticks && label === "write" ? <label className="profile-field connector-tool-approval">
                                <span className="label-row">{tr("connectors.approvalLabel", { name, tool: t.name })}</span>
                                <select data-testid="connector-tool-approval" value={appr.get(row)?.get(t.name) ?? "always"} disabled={busy !== undefined}
                                  onChange={(e) => setApproval(row, t.name, e.target.value === "never" ? "never" : "always")}>
                                  <option value="always">{tr("connectors.approval.always")}</option>
                                  <option value="never">{tr("connectors.approval.never")}</option>
                                </select>
                              </label> : null}
                            </li>
                          );
                        })}
                      </ul></>
                    )}
                    {/* #1364 [automapal-orcie-fe-3]: an OpenAPI import has no tools/list to refresh and its token is set in Settings (the server answers 409 is_openapi). */}
                    {!mapping && server?.refused === undefined && conn.source !== "openapi" ? (
                      <div className="row">
                        <button type="button" data-testid="connector-refresh" aria-describedby={about} aria-disabled={isBusy} onClick={() => void connect(row, names, false, stdio)}>
                          {busy === row ? tr("connectors.connecting") : tr("connectors.refresh")}</button>
                        {names.length > 0 ? <button type="button" data-testid="connector-remap" aria-describedby={about} aria-disabled={isBusy}
                          onClick={() => { if (busyRef.current) return; setDrafts((d) => ({ ...d, [row]: { ...mapped } })); setRemap((s) => new Set(s).add(row)); inRow(row, "connector-entry"); }}>{tr("connectors.remap")}</button> : null}
                      </div>
                    ) : null}
                  </> : null}
                  {rowError[row] ? <p className="error" role="alert" id={errId} data-testid="connector-error">{rowError[row]}</p> : null}
                </li>
              );
            })}
          </ul>
        )}
        {/* #1601 slice 4b [automapal-orcie-fe-2] (plugin-agent-ports.md §4.1 item 2, §4.5, §7): each installed plugin's approved tools,
            under its name (plain text, cut to 40), with the same who/approval as a server's tools (default from the label) and, per
            ticked tool, "Answer its own messages", unticked unless chosen, with what it risks. The description is the plugin's own. */}
        {plugins.length > 0 ? <>
          <ul className="skills-list connectors-list" data-testid="plugin-tools" aria-label={tr("agentTools.plugin.listLabel")}>
            {plugins.map((pl, pi) => {
              const nameId = `${idBase}-plugin-${pi}`;
              const shown = pluginShownName(pl.name);
              const ticked: Ticks = pick.get(pl.id) ?? new Map();
              return (
                <li key={pl.id} data-testid="plugin-tool-group" data-id={pl.id} className="connector">
                  <p className="connector-head"><strong id={nameId} data-testid="plugin-tool-group-name">{shown}</strong>
                    <span className="hint" data-testid="plugin-tool-group-tag"> · {tr("agentTools.plugin.tag")}</span></p>
                  <ul className="connector-tools" aria-label={tr("agentTools.plugin.toolsLabel", { plugin: shown })}>
                    {pl.tools.map((t, ti) => {
                      const toolId = `${nameId}-tool-${ti}`;
                      const ticks = ticked.has(t.name);
                      const who = ticked.get(t.name);
                      const saved = view?.picked?.find((c) => c.server === pl.id)?.who?.[t.name];
                      const people = typeof who === "object" ? who : typeof saved === "object" ? saved : undefined;
                      const ownOn = own.get(pl.id)?.has(t.name) === true;
                      return (
                        <li key={t.name} data-testid="plugin-tool" data-name={t.name}>
                          <label className="check">
                            <input type="checkbox" data-testid="plugin-tool-pick" checked={ticks} disabled={busy !== undefined}
                              onChange={(e) => toggle(pl.id, t.name, e.target.checked)} />
                            <code id={toolId}>{t.name}</code>
                          </label>
                          <p className="hint connector-tool-label" data-testid="plugin-tool-label" data-label={t.label}>{tr(`connectors.label.${t.label}`)}</p>
                          {t.description ? <ClipText text={tr("agentTools.plugin.desc", { text: t.description })} labelId={toolId} testid="plugin-tool-desc" className="hint connector-tool-desc" more="connectors.descMore" less="connectors.descLess" /> : null}
                          {ticks ? <label className="profile-field connector-tool-who">
                            <span className="label-row">{tr("connectors.whoLabel", { name, tool: t.name })}</span>
                            <select data-testid="plugin-tool-who" value={who === undefined ? "default" : typeof who === "string" ? who : "people"} disabled={busy !== undefined}
                              onChange={(e) => { const v = e.target.value; const w = v === "default" ? undefined : v === "people" ? people : v === "owners" ? "owners" : "owners_and_members"; if (w || v === "default") setWho(pl.id, t.name, w); }}>
                              <option value="default">{tr("connectors.who.default")}</option>
                              <option value="owners_and_members">{tr("connectors.who.everyone")}</option>
                              <option value="owners">{tr("connectors.who.owners")}</option>
                              {people ? <option value="people">{tr("connectors.who.people", { n: people.people.length })}</option> : null}
                            </select>
                          </label> : null}
                          {ticks && t.label === "write" ? <label className="profile-field connector-tool-approval">
                            <span className="label-row">{tr("connectors.approvalLabel", { name, tool: t.name })}</span>
                            <select data-testid="plugin-tool-approval" value={appr.get(pl.id)?.get(t.name) ?? "always"} disabled={busy !== undefined}
                              onChange={(e) => setApproval(pl.id, t.name, e.target.value === "never" ? "never" : "always")}>
                              <option value="always">{tr("connectors.approval.always")}</option>
                              <option value="never">{tr("connectors.approval.never")}</option>
                            </select>
                          </label> : null}
                          {ticks ? <div className="plugin-tool-own">
                            <label className="check">
                              <input type="checkbox" data-testid="plugin-tool-own-replies" checked={ownOn} disabled={busy !== undefined}
                                aria-label={tr("agentTools.plugin.ownRepliesLabel", { name, tool: t.name, plugin: shown })} aria-describedby={`${toolId}-risk`}
                                onChange={(e) => setOwnReply(pl.id, t.name, e.target.checked)} />
                              {tr("agentTools.plugin.ownReplies")}
                            </label>
                            <p className="hint" id={`${toolId}-risk`} data-testid="plugin-tool-risk" role="note">{tr("agentTools.plugin.risk")}</p>
                          </div> : null}
                        </li>
                      );
                    })}
                  </ul>
                </li>
              );
            })}
          </ul>
          <p className="hint" data-testid="plugin-tools-advice" role="note">{tr("agentTools.plugin.advice")}</p>
        </> : null}
        <p className="hint" data-testid="connectors-claudeai" role="note">{tr("connectors.claudeAi")}</p>
        {dirty || busy === "save" ? (
          <button type="button" data-testid="connectors-save" aria-disabled={isBusy} aria-describedby={saveError ? `${idBase}-save-error` : undefined} onClick={() => void save()}>{busy === "save" ? tr("profile.saving") : tr("connectors.save")}</button>
        ) : null}
        {saveError ? <p className="error" role="alert" id={`${idBase}-save-error`} data-testid="connectors-error">{saveError}</p> : null}
        {saved ? <p className="hint" role="status" tabIndex={-1} data-testid="connectors-saved">{tr("connectors.saved", { name })}</p> : null}
      </> : null}
      <p className="sr-only" role="status" data-testid="connectors-status">{said}</p>
    </section>
  );
}

