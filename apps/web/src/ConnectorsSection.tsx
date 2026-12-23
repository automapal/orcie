import { useCallback, useEffect, useRef, useState } from "react";
import type { AgentView } from "@orcie/contract";
import { ApiError, SignedOutError, type Api } from "./api";
import type { AgentMcpPick, McpConnectorView } from "./contract";
import { useT } from "./i18n";

/** One agent's saved connector pick, as the page read it. */
export interface AgentPicks { readonly agent: Pick<AgentView, "id" | "name">; readonly picks: readonly AgentMcpPick[] }

/** #642 design §4: which agents use each connector, by name (a pick naming a connector that is no longer saved still counts). */
export function usersByConnector(all: readonly AgentPicks[]): Map<string, AgentPicks["agent"][]> {
  const out = new Map<string, AgentPicks["agent"][]>();
  for (const { agent, picks } of all) {
    for (const p of picks) { const list = out.get(p.server) ?? []; if (!list.some((a) => a.id === agent.id)) list.push(agent); out.set(p.server, list); }
  }
  for (const list of out.values()) list.sort((a, b) => a.name.localeCompare(b.name));
  return out;
}

/**
 * #642 design §4, Settings → Connectors: every MCP connector the owner saved, which agents use it, and "remove from all agents".
 * The server has no route to delete a connector record, so removing takes it off every agent's pick; the record itself stays and
 * an agent can pick it again from its profile.
 */
export function ConnectorsSection({ api, onSignedOut, onSetUpTwoFactor }: { api: Api; onSignedOut: () => void; onSetUpTwoFactor?: () => void }) {
  const tr = useT();
  const [connectors, setConnectors] = useState<readonly McpConnectorView[] | undefined>(undefined);
  const [picks, setPicks] = useState<readonly AgentPicks[]>([]);
  const [needs2fa, setNeeds2fa] = useState(false);
  /** A 404 means this server has no connector routes yet: the page shows nothing. */
  const [unserved, setUnserved] = useState(false);
  const [note, setNote] = useState<{ ok: boolean; text: string } | undefined>(undefined);
  const [confirming, setConfirming] = useState<string | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const signedOut = useRef(onSignedOut); signedOut.current = onSignedOut;
  const words = useRef(tr); words.current = tr;

  /** Shared handling; returns the text to show, or undefined when handled here. */
  const failText = useCallback((e: unknown): string | undefined => {
    if (e instanceof SignedOutError || (e instanceof ApiError && e.status === 401)) { signedOut.current(); return undefined; }
    if (e instanceof ApiError && (e.code === "2fa_setup_required" || e.code === "not_enrolled")) { setNeeds2fa(true); return undefined; }
    return words.current("common.tryAgain");
  }, []);

  const load = useCallback(async () => {
    try {
      const view = await api.localMcp();
      const agents = (await api.agents()).filter((a) => a.kind === "container");
      // One read per agent; an agent whose pick can't be read (gone meanwhile, 404) is left out rather than failing the page.
      const read = await Promise.all(agents.map(async (a): Promise<AgentPicks | undefined> => {
        try { return { agent: { id: a.id, name: a.name }, picks: (await api.localMcp(a.id)).picked ?? [] }; }
        catch (e) { if (e instanceof ApiError && e.status === 404) return undefined; throw e; }
      }));
      setPicks(read.filter((x): x is AgentPicks => x !== undefined));
      setConnectors(view.connectors);
    } catch (e) {
      if (e instanceof ApiError && e.status === 404) { setUnserved(true); return; }
      const text = failText(e);
      if (text) setNote({ ok: false, text });
    }
  }, [api, failText]);
  useEffect(() => { void load(); }, [load]);

  async function removeFromAll(name: string) {
    setBusy(true); setNote(undefined); setConfirming(undefined);
    let done = 0;
    try {
      for (const { agent, picks: own } of picks) {
        if (!own.some((p) => p.server === name)) continue;
        const kept = await api.setAgentMcp(agent.id, own.filter((p) => p.server !== name));
        setPicks((list) => list.map((x) => (x.agent.id === agent.id ? { agent: x.agent, picks: kept } : x)));
        done++;
      }
      setNote({ ok: true, text: tr("settings.connectors.removed", { name, count: done }) });
    } catch (e) {
      const text = failText(e);
      if (text) setNote({ ok: false, text: done > 0 ? tr("settings.connectors.partial", { name, count: done }) : text });
    } finally { setBusy(false); }
  }

  if (unserved) return null;
  if (needs2fa) {
    return (
      <>
        <h2>{tr("settings.connectors.heading")}</h2>
        <p className="hint" data-testid="connectors-needs2fa" role="note">{tr("settings.connectors.needs2fa")}</p>
        {onSetUpTwoFactor ? <button type="button" data-testid="connectors-setup-2fa" onClick={onSetUpTwoFactor}>{tr("settings.export.setUp2fa")}</button> : null}
      </>
    );
  }

  const users = usersByConnector(picks);
  return (
    <>
      <h2>{tr("settings.connectors.heading")}</h2>
      <p className="admin-sub">{tr("settings.connectors.lead")}</p>
      {note ? <p className={note.ok ? "admin-ok" : "error"} role={note.ok ? "status" : "alert"} data-testid="connectors-note">{note.text}</p> : null}
      {connectors === undefined ? (note ? null : <p>{tr("common.loading")}</p>) : connectors.length === 0 ? <p className="admin-sub" data-testid="connectors-none">{tr("settings.connectors.none")}</p> : (
        <ul className="provider-list" data-testid="connectors">
          {connectors.map((c) => {
            const using = users.get(c.name) ?? [];
            return (
              <li key={c.name} className="provider-row" data-testid={`connector-${c.name}`}>
                <div>
                  <strong>{c.name}</strong> <span className="admin-sub">{c.host}</span>
                  <p className="admin-sub">{tr("settings.connectors.tools", { count: c.tools.length })}</p>
                  <p className="admin-sub" data-testid={`connector-users-${c.name}`}>
                    {using.length === 0 ? tr("settings.connectors.unused") : tr("settings.connectors.usedBy", { names: using.map((a) => a.name).join(", ") })}
                  </p>
                </div>
                {using.length === 0 ? null : confirming === c.name ? (
                  <span>
                    <span role="note">{tr("settings.connectors.confirm", { name: c.name, count: using.length })}</span>{" "}
                    <button type="button" className="danger" data-testid={`connector-remove-yes-${c.name}`} disabled={busy} onClick={() => void removeFromAll(c.name)}>{tr("settings.connectors.remove.yes")}</button>{" "}
                    <button type="button" data-testid={`connector-remove-no-${c.name}`} disabled={busy} onClick={() => setConfirming(undefined)}>{tr("common.cancel")}</button>
                  </span>
                ) : (
                  <button type="button" data-testid={`connector-remove-${c.name}`} disabled={busy} onClick={() => setConfirming(c.name)}>{tr("settings.connectors.remove")}</button>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </>
  );
}
