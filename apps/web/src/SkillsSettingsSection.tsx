import { useCallback, useEffect, useId, useRef, useState } from "react";
import type { AgentView } from "@orcie/contract";
import { ApiError, SignedOutError, type Api } from "./api";
import type { LocalMcpView, McpServerView, SkillSourceView, SkillView } from "./contract";
import { skillsLoadFor } from "./SkillsSection";
import { commandLine, connectorsLoadFor } from "./ConnectorsSection";
import { bytesText } from "./exportImport";
import { ClipText } from "./ClipText";
import { useT } from "./i18n";
import { useFocusAfter } from "./focusAfter";

/** An agent's saved pick: skill names, or the MCP servers it has at least one tool ticked on. */
type Use = { readonly agent: AgentView; readonly names: readonly string[] };
type Skills = { readonly found: readonly SkillView[]; readonly uses: readonly Use[] } | "no_agent" | "unserved";
type Mcp = { readonly view: LocalMcpView; readonly uses: readonly Use[] } | "unserved";

/** The error that stops the whole page (signed out, two-step not passed), or undefined for one the page shows in place. */
const pageError = (e: unknown) =>
  e instanceof SignedOutError || (e instanceof ApiError && (e.status === 401 || e.code === "2fa_setup_required" || e.code === "not_enrolled"));

/**
 * [automapal-orcie-frontend] #642, Settings → Skills (docs/design/agent-skills-mcp.md §4): the owner's existing Claude Code
 * skills and MCP servers as the server finds them on this computer, and which agents use each. Read only: picking stays on
 * each agent's profile (SkillsSection, ConnectorsSection), where every change is reviewed. GET /api/local/skills needs an
 * agent, so the skills are read once per agent that can load them; an agent whose pick can't be read is left out of "Used by".
 * Never a folder path on the owner's box, a URL or an env or header value: the server doesn't send them.
 */
export function SkillsSettingsSection({ api, onSignedOut, onSetUpTwoFactor }: {
  api: Api; onSignedOut: () => void; onSetUpTwoFactor?: (() => void) | undefined;
}) {
  const tr = useT();
  const idBase = useId();
  const [skills, setSkills] = useState<Skills | undefined>(undefined);
  const [mcp, setMcp] = useState<Mcp | undefined>(undefined);
  const [state, setState] = useState<"ok" | "needs2fa" | "error">("ok");
  // [automapal-orcie-fe-3] #350: while a load runs. Try again stays on the page, aria-disabled (not disabled, so focus stays
  // on it), and the always-there status says Loading. `failures` remounts the alert, so a retry that fails again is heard again.
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const [failures, setFailures] = useState(0);
  const focusAfter = useFocusAfter();

  /** `retried`: the owner pressed Try again; focus is put on what shows next (#822). Try again stays while it loads (#350). */
  const load = useCallback(async (retried = false) => {
    if (busyRef.current) return;
    const land = (testid: string) => { if (retried) focusAfter({ testid }); };
    busyRef.current = true; setBusy(true);
    try {
      const agents = await api.agents();
      const skillAgents = agents.filter(skillsLoadFor), mcpAgents = agents.filter(connectorsLoadFor);
      const [s, m] = await Promise.all([
        (async (): Promise<Skills> => {
          if (skillAgents.length === 0) return "no_agent";
          const got = await Promise.allSettled(skillAgents.map((a) => api.localSkills(a.id)));
          const firstErr = got.find((g): g is PromiseRejectedResult => g.status === "rejected" && pageError(g.reason));
          if (firstErr) throw firstErr.reason;
          const ok = got.flatMap((g, i) => g.status === "fulfilled" ? [{ agent: skillAgents[i]!, view: g.value }] : []);
          if (ok.length === 0) {
            const e = (got[0] as PromiseRejectedResult).reason;
            if (e instanceof ApiError && e.status === 404) return "unserved";
            throw e;
          }
          return { found: ok[0]!.view.skills, uses: ok.map((o) => ({ agent: o.agent, names: o.view.picked })) };
        })(),
        (async (): Promise<Mcp> => {
          let view: LocalMcpView;
          try { view = await api.localMcp(); } catch (e) { if (e instanceof ApiError && e.status === 404) return "unserved"; throw e; }
          const got = await Promise.all(mcpAgents.map(async (agent): Promise<Use | undefined> => {
            try { return { agent, names: (await api.localMcp(agent.id)).picked?.filter((p) => p.tools.length > 0).map((p) => p.server) ?? [] }; }
            catch (e) { if (pageError(e)) throw e; return undefined; }
          }));
          return { view, uses: got.filter((u): u is Use => u !== undefined) };
        })(),
      ]);
      land("skills-settings-heading");
      setSkills(s); setMcp(m); setState("ok");
    } catch (e) {
      if (e instanceof SignedOutError || (e instanceof ApiError && e.status === 401)) { onSignedOut(); return; }
      if (e instanceof ApiError && (e.code === "2fa_setup_required" || e.code === "not_enrolled")) { land(onSetUpTwoFactor ? "skills-settings-setup-2fa" : "skills-settings-heading"); setState("needs2fa"); return; }
      land("skills-settings-retry");
      setState("error"); setFailures((n) => n + 1);
    } finally {
      busyRef.current = false; setBusy(false);
    }
    // focusAfter is a new function each render but only sets a ref; onSetUpTwoFactor is only checked for being there.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api, onSignedOut]);
  // useT() is a new function each render: load once on mount.
  useEffect(() => { void load(); }, [load]);

  const usedBy = (uses: readonly Use[], name: string) => {
    const who = uses.filter((u) => u.names.includes(name)).map((u) => u.agent.name);
    return who.length ? tr("connectors.settings.usedBy", { names: who.join(tr("common.listSep")) }) : tr("connectors.settings.unused");
  };
  const sourceText = (s: SkillSourceView) => s.kind === "user" ? tr("skills.src.user") : s.kind === "plugin" ? tr("skills.src.plugin", { plugin: s.plugin }) : tr("skills.src.folder", { folder: s.folder });
  const where = (sv: McpServerView) => sv.transport === "stdio" ? (sv.command ? commandLine(sv.command, sv.args) : tr("connectors.local")) : sv.host ?? "";

  // [automapal-orcie-fe-3] #350: one status, there from the first render, so "Loading" is heard on the first load and on each Try again.
  const heading = <><h2 tabIndex={-1} data-testid="skills-settings-heading">{tr("skills.settings.heading")}</h2><p className="admin-sub">{tr("skills.settings.lead")}</p>
    <p className="sr-only" role="status" data-testid="skills-settings-status">{busy ? tr("common.loading") : ""}</p></>;
  if (state === "needs2fa") {
    return <>{heading}
      <p className="admin-sub" role="note" data-testid="skills-settings-needs2fa">{tr("skills.settings.needs2fa")}</p>
      {onSetUpTwoFactor ? <button type="button" data-testid="skills-settings-setup-2fa" onClick={onSetUpTwoFactor}>{tr("settings.export.setUp2fa")}</button> : null}
    </>;
  }
  if (state === "error") {
    // [automapal-orcie-fe-3] #350: the alert is the message alone (not Try again inside it), and Try again is described by it.
    return <>{heading}<p className="error" data-testid="skills-settings-error"><span role="alert" id={`${idBase}-error`} key={failures}>{tr("skills.settings.loadFailed")}</span>{tr("common.sentenceSep")}<button
      type="button" className="link" data-testid="skills-settings-retry" aria-describedby={`${idBase}-error`} aria-disabled={busy || undefined}
      onClick={() => void load(true)}>{tr("skills.retry")}</button></p></>;
  }
  if (skills === undefined || mcp === undefined) return <>{heading}<p data-testid="skills-settings-loading">{tr("common.loading")}</p></>;

  const gone = typeof skills === "object" ? [...new Set(skills.uses.flatMap((u) => u.names))].filter((n) => !skills.found.some((s) => s.name === n)).sort() : [];
  return (
    <>
      {heading}
      <h3 id={`${idBase}-skills`}>{tr("skills.settings.skills")}</h3>
      {skills === "unserved" ? <p className="admin-sub" data-testid="skills-settings-unserved">{tr("skills.settings.unserved")}</p>
        : skills === "no_agent" ? <p className="admin-sub" data-testid="skills-settings-noagent">{tr("skills.settings.noAgent")}</p>
        : skills.found.length === 0 && gone.length === 0 ? <p className="admin-sub" data-testid="skills-settings-none">{tr("skills.settings.none")}</p>
        : (
          <ul className="provider-list connectors-settings" data-testid="skills-settings-list" aria-labelledby={`${idBase}-skills`}>
            {skills.found.map((s, i) => (
              <li key={s.name} data-testid="skills-settings-row" data-name={s.name}>
                <p><strong id={`${idBase}-skill-${i}`}>{s.name}</strong> <span className="admin-sub" data-testid="skills-settings-meta">· {tr("skills.meta", { source: sourceText(s.source), count: s.files, size: bytesText(s.bytes) })}</span></p>
                {s.description ? <ClipText text={s.description} labelId={`${idBase}-skill-${i}`} testid="skills-settings-desc" className="admin-sub skill-desc" more="skills.descMore" less="skills.descLess" /> : null}
                {s.refused !== undefined ? <p className="admin-sub error" data-testid="skills-settings-refused">{tr("skills.cantCopy", { reason: s.refusedCode ? tr(`skills.refusedCode.${s.refusedCode}`) : s.refused })}</p> : null}
                <p className="admin-sub" data-testid="skills-settings-users">{usedBy(skills.uses, s.name)}</p>
              </li>
            ))}
            {gone.map((g) => (
              <li key={`gone-${g}`} data-testid="skills-settings-gone" data-name={g}>
                <p><strong>{g}</strong></p>
                <p className="admin-sub">{tr("skills.settings.gone")}</p>
                <p className="admin-sub" data-testid="skills-settings-users">{usedBy(skills.uses, g)}</p>
              </li>
            ))}
          </ul>
        )}
      {mcp === "unserved" ? null : <>
        <h3 id={`${idBase}-mcp`}>{tr("skills.settings.mcp")}</h3>
        {mcp.view.servers.length === 0 ? <p className="admin-sub" data-testid="skills-settings-mcp-none">{tr("skills.settings.mcpNone")}</p> : (
          <ul className="provider-list connectors-settings" data-testid="skills-settings-mcp-list" aria-labelledby={`${idBase}-mcp`}>
            {mcp.view.servers.map((sv) => {
              const connected = mcp.view.connectors.some((c) => c.name === sv.name);
              const secrets = [...sv.envNames, ...sv.headerNames];
              return (
                <li key={`${sv.source.kind === "folder" ? sv.source.folder : ""}\n${sv.name}`} data-testid="skills-settings-mcp-row" data-name={sv.name}>
                  <p><strong>{sv.name}</strong> <span className="admin-sub" data-testid="skills-settings-mcp-meta">· {tr(`connectors.transport.${sv.transport}`)}{where(sv) ? <> · <code>{where(sv)}</code></> : null}
                    {sv.source.kind === "folder" ? ` · ${tr("skills.src.folder", { folder: sv.source.folder })}` : ""}</span></p>
                  {secrets.length > 0 ? <p className="admin-sub" data-testid="skills-settings-mcp-secrets">{tr("skills.settings.secrets", { names: secrets.join(tr("common.listSep")) })}</p> : null}
                  {sv.refused !== undefined ? <p className="admin-sub error" data-testid="skills-settings-mcp-refused">{tr("connectors.cantUse", { reason: sv.refusedCode ? tr(`connectors.refusedCode.${sv.refusedCode}`) : sv.refused })}</p> : null}
                  <p className="admin-sub" data-testid="skills-settings-mcp-users">{connected ? usedBy(mcp.uses, sv.name) : tr("skills.settings.notConnected")}</p>
                </li>
              );
            })}
          </ul>
        )}
      </>}
    </>
  );
}
