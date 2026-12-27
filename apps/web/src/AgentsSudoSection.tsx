import { useCallback, useEffect, useId, useRef, useState } from "react";
import { tryAgainText } from "./notEncrypted";
import { OrgTreeList, withPeople } from "./OrgTreeList";
import type { AgentView } from "@orcie/contract";
import { SignedOutError, type Api } from "./api";
import type { VaultEntryView } from "./contract";
import { t, useT } from "./i18n";

const startsWithAny = (name: string, prefixes: readonly string[]) =>
  prefixes.some((p) => p.trim() !== "" && name.toLowerCase().startsWith(p.trim().toLowerCase()));

/**
 * The code-host tokens that reach this agent, by the server's rule (packages/server/src/domain/code-host.ts codeHostGrant): an
 * excluded prefix wins, then a grant by id, then a granted prefix; short entries and HR never get one (owner, #59: shown beside sudo).
 */
export function codeHostTokensFor(a: Pick<AgentView, "id" | "name" | "role">, entries: readonly VaultEntryView[]): VaultEntryView[] {
  if (a.role === "hr") return [];
  return entries.filter((e) => e.kind === "code_host" && !e.short && !startsWithAny(a.name, e.excludePrefixes)
    && (e.grantedTo.includes(a.id) || startsWithAny(a.name, e.grantPrefixes)));
}

/**
 * D71, Settings → Agents: the owner's per-agent sudo switch. With sudo an agent can install what it needs in its own container,
 * and run anything there as root. It keeps its passwords (#455). A code-host token reaches it too, and root there can read it.
 */
export function AgentsSudoSection({ api, onSignedOut, vault }: { api: Api; onSignedOut: () => void; vault: boolean }) {
  const tr = useT();
  const [agents, setAgents] = useState<readonly AgentView[] | undefined>(undefined);
  const [note, setNote] = useState<{ ok: boolean; text: string } | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  // #858: a ref too, so a second press before the re-render is ignored as well.
  const busyRef = useRef(false);
  const [entries, setEntries] = useState<readonly VaultEntryView[]>([]);
  // A failed first load: the error says so, and "Loading…" goes away rather than staying forever.
  const [loadFailed, setLoadFailed] = useState(false);
  // Stale-read guard: a switch saved while the list is still loading wins over that older list.
  const seq = useRef(0);
  const uid = useId();
  const headingId = `${uid}-h`;
  const noteId = `${uid}-note`;
  // #435 [automapal-orcie-fe-4]: the switch whose save failed, so the alert describes it; and "Saving…" said while a save runs,
  // in a status line that is in the page before its text appears (the note above says how it went).
  const [failedId, setFailedId] = useState<string | undefined>(undefined);
  const [saving, setSaving] = useState<string | undefined>(undefined);
  const fail = useCallback((e: unknown) => { if (e instanceof SignedOutError) onSignedOut(); else setNote({ ok: false, text: tryAgainText(e) }); }, [onSignedOut]);
  const load = useCallback(async () => {
    const mine = ++seq.current;
    try {
      const list = (await api.agents()).filter((a) => a.kind === "container");
      if (mine === seq.current) setAgents(list);
    } catch (e) { if (mine === seq.current) { setLoadFailed(true); fail(e); } }
    // The tokens beside each card; without the vault (or if it can't be read) the cards simply show none.
    if (vault) { try { setEntries(await api.vaultList()); } catch (e) { if (e instanceof SignedOutError) onSignedOut(); } }
  }, [api, fail, vault, onSignedOut]);
  useEffect(() => { void load(); }, [load]);

  async function set(a: AgentView, on: boolean) {
    if (busyRef.current) return;
    busyRef.current = true; setBusy(true); setNote(undefined); setFailedId(undefined); seq.current++;
    setSaving(t(on ? "settings.agents.turningOn" : "settings.agents.turningOff", { name: a.name }));
    try {
      const v = await api.setAgentSudo(a.id, on);
      setAgents((list) => list?.map((x) => (x.id === v.id ? v : x)));
      setNote({ ok: true, text: t(on ? "settings.agents.on" : "settings.agents.off", { name: a.name }) });
    } catch (e) { if (!(e instanceof SignedOutError)) setFailedId(a.id); fail(e); } finally { busyRef.current = false; setBusy(false); setSaving(undefined); }
  }

  return (
    <>
      <h2 id={headingId}>{tr("settings.agents.heading")}</h2>
      <p className="admin-sub">{tr("settings.agents.lead")}</p>
      {note ? <p className={note.ok ? "admin-ok" : "error"} role={note.ok ? "status" : "alert"} id={noteId} data-testid="sudo-note">{note.text}</p> : null}
      <p className="sr-only" role="status" data-testid="sudo-said">{saving ?? ""}</p>
      {agents === undefined ? (loadFailed ? null : <p role="status" data-testid="sudo-loading">{tr("common.loading")}</p>) : agents.length === 0 ? <p className="admin-sub">{tr("settings.agents.none")}</p> : (
        // Owner request (2026-12-16): the org chart's order, reports indented under their manager, a fold per manager; an agent
        // with sudo on always shows (QA), as a granted agent does in Passwords.
        <OrgTreeList items={withPeople(agents)} scope="sudo" className="provider-list" testId="sudo-agents" labelledBy={headingId} keepOpen={new Set(agents.filter((a) => a.sudo === true).map((a) => a.id))} renderItem={(it) => {
            if (it.kind !== "agent") return <span>{it.name}</span>;
            const a = it.agent;
            const on = a.sudo === true;
            const tokens = codeHostTokensFor(a, entries);
            const tokenId = `${uid}-tok-${a.id}`;
            return (
              <div className="provider-row sudo-row">
                <label className="sudo-label">
                  <span className="sudo-text">
                    <strong>{a.name}</strong>
                    <span className={on ? "provider-state on" : "provider-state todo"} data-testid={`sudo-state-${a.name}`}>{tr(on ? "settings.agents.state.on" : "settings.agents.state.off")}</span>
                  </span>
                  <input type="checkbox" role="switch" className="switch" data-testid={`sudo-${a.name}`} checked={on}
                    // #858: aria-disabled, not disabled, while the change is saved: a disabled switch drops keyboard focus to the page.
                    aria-disabled={busy} aria-describedby={[tokens.length > 0 ? tokenId : "", note && !note.ok && failedId === a.id ? noteId : ""].filter(Boolean).join(" ") || undefined} aria-label={tr("settings.agents.switch", { name: a.name })} onChange={(ev) => void set(a, ev.currentTarget.checked)} />
                </label>
                {tokens.length > 0 ? (
                  <p className="admin-sub sudo-token" id={tokenId} data-testid={`sudo-token-${a.name}`}>
                    {tokens.map((x) => tr("settings.agents.token", { service: x.service, host: String(x.host), access: tr(x.access === "write" ? "settings.agents.token.write" : "settings.agents.token.read") })).join("; ")}
                    {on ? ` · ${tr("settings.agents.token.warn")}` : ""}
                  </p>
                ) : null}
              </div>
            );
          }} />
      )}
    </>
  );
}
