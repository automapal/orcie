import { useCallback, useEffect, useState } from "react";
import { OrgTreeList, withPeople } from "./OrgTreeList";
import type { AgentView } from "@orcie/contract";
import { ApiError, SignedOutError, type Api } from "./api";
import type { VaultEntryView } from "./contract";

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
 * D71, Settings → Agents: the owner's per-agent sudo switch, off for a new agent. With sudo an agent can install what it needs
 * in its own container, and run anything there as root; it can then no longer use passwords, so turning it on for an agent
 * holding grants first lists the grants that stop working. A code-host token still reaches it (owner, #59), and root there can read it.
 */
export function AgentsSudoSection({ api, onSignedOut, vault }: { api: Api; onSignedOut: () => void; vault: boolean }) {
  const [agents, setAgents] = useState<readonly AgentView[] | undefined>(undefined);
  const [note, setNote] = useState<{ ok: boolean; text: string } | undefined>(undefined);
  const [confirming, setConfirming] = useState<{ agent: AgentView; grants: readonly string[] } | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [entries, setEntries] = useState<readonly VaultEntryView[]>([]);
  const fail = useCallback((e: unknown) => { if (e instanceof SignedOutError) onSignedOut(); else setNote({ ok: false, text: "That didn't work. Try again." }); }, [onSignedOut]);
  const load = useCallback(async () => {
    try { setAgents((await api.agents()).filter((a) => a.kind === "container")); } catch (e) { fail(e); }
    // The tokens beside each card; without the vault (or if it can't be read) the cards simply show none.
    if (vault) { try { setEntries(await api.vaultList()); } catch (e) { if (e instanceof SignedOutError) onSignedOut(); } }
  }, [api, fail, vault, onSignedOut]);
  useEffect(() => { void load(); }, [load]);

  async function set(a: AgentView, on: boolean, confirm = false) {
    setBusy(true); setNote(undefined);
    try {
      const v = await api.setAgentSudo(a.id, on, confirm);
      setAgents((list) => list?.map((x) => (x.id === v.id ? v : x)));
      setConfirming(undefined);
      setNote({ ok: true, text: on ? `${a.name} has sudo in its own container now. It restarts to pick it up.` : `${a.name} no longer has sudo. It restarts without it.` });
    } catch (e) {
      if (e instanceof ApiError && e.code === "sudo_has_grants") {
        let grants: readonly string[] = [];
        try { grants = vault ? (await api.vaultList()).filter((x) => x.kind !== "code_host" && x.grantedTo.includes(a.id)).map((x) => x.service) : []; } catch { /* listed by name below if known */ }
        setConfirming({ agent: a, grants });
      } else fail(e);
    } finally { setBusy(false); }
  }

  return (
    <>
      <h2>Agents</h2>
      <p className="admin-sub">Sudo lets an agent install tools in its own container (git, gh, compilers and so on). It can then run anything there as root, so it can no longer use passwords. A code-host token it's been given still works, but as root it could read that token and take it out, so give such an agent only a token limited to the repositories it needs, which you can revoke on GitHub. Its container stays cut off from this computer and its network limits stay.</p>
      {note ? <p className={note.ok ? "admin-ok" : "error"} role={note.ok ? "status" : "alert"} data-testid="sudo-note">{note.text}</p> : null}
      {confirming ? (
        <div className="confirm-card" role="alert" data-testid="sudo-confirm">
          <p>With sudo, {confirming.agent.name} can no longer use its passwords. Its fine-grained code-host tokens keep working, but it could read them, so use tokens limited to one repository: when you create one on GitHub, choose "Only select repositories", because a fine-grained token can still be set to all repositories. {confirming.grants.length > 0 ? `These grants will stop working: ${confirming.grants.join(", ")}.` : "Its password grants will stop working."}</p>
          <div className="row">
            <button type="button" className="danger" data-testid="sudo-confirm-yes" disabled={busy} onClick={() => void set(confirming.agent, true, true)}>Turn on sudo anyway</button>
            <button type="button" data-testid="sudo-confirm-no" disabled={busy} onClick={() => setConfirming(undefined)}>Cancel</button>
          </div>
        </div>
      ) : null}
      {agents === undefined ? <p>Loading…</p> : agents.length === 0 ? <p className="admin-sub">No agents yet.</p> : (
        // Owner request (2026-12-16): the org chart's order, reports indented under their manager, a fold per manager; an agent
        // with sudo on always shows (QA), as a granted agent does in Passwords.
        <OrgTreeList items={withPeople(agents)} scope="sudo" className="provider-list" testId="sudo-agents" keepOpen={new Set(agents.filter((a) => a.sudo === true).map((a) => a.id))} renderItem={(it) => {
            if (it.kind !== "agent") return <span>{it.name}</span>;
            const a = it.agent;
            const on = a.sudo === true;
            const tokens = codeHostTokensFor(a, entries);
            return (
              <div className="provider-row sudo-row">
                <label className="sudo-label">
                  <span className="sudo-text">
                    <strong>{a.name}</strong>
                    <span className={on ? "provider-state on" : "provider-state todo"} data-testid={`sudo-state-${a.name}`}>{on ? "Sudo on: can't use passwords" : "No sudo"}</span>
                  </span>
                  <input type="checkbox" role="switch" className="switch" data-testid={`sudo-${a.name}`} checked={on} disabled={busy}
                    aria-label={`Sudo for ${a.name} in its own container`} onChange={(ev) => void set(a, ev.currentTarget.checked)} />
                </label>
                {tokens.length > 0 ? (
                  <p className="admin-sub sudo-token" data-testid={`sudo-token-${a.name}`}>
                    {tokens.map((t) => `${t.service} (${t.host}, ${t.access === "write" ? "read and write" : "read only"})`).join("; ")}
                    {on ? " · with sudo it could read this token, so keep it limited to one repository (on GitHub, choose \"Only select repositories\")" : ""}
                  </p>
                ) : null}
              </div>
            );
          }} />
      )}
    </>
  );
}
