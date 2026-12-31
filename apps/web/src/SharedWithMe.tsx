// #1659 slice 5 [automapal-orcie-fe-2] (docs/design/d1659-agent-sharing.md §10, §11): the sidebar's "Shared with me" list,
// from GET /api/agents/shared-with-me. An agent shared with the viewer by name or with the whole workspace gets a Message
// button when the viewer already has a DM with it (a member-dm conversation whose memberIds hold the agent; no route opens a
// new one yet). An agent shared through rooms only says so (sharing.roomsOnly) and links the rooms the viewer can open.
// A server without the route (404, 405, 501) and an empty list show nothing.
import { useEffect, useRef, useState } from "react";
import { ApiError, SignedOutError, type Api } from "./api";
import { useT } from "./i18n";
import type { ConversationView, SharedWithMeAgent } from "./contract";

export function SharedWithMe({ api, conversations, onSelect, onSignedOut }: {
  api: Api; conversations: readonly ConversationView[]; onSelect: (c: ConversationView) => void;
  onSignedOut?: (() => void) | undefined;
}) {
  const tr = useT();
  const [agents, setAgents] = useState<readonly SharedWithMeAgent[] | undefined>();
  const [collapsed, setCollapsed] = useState(false);
  const signedOut = useRef(onSignedOut); signedOut.current = onSignedOut;

  useEffect(() => {
    let live = true;
    // Through a promise so that a throw (an Api without the method, as in older test doubles) also just hides the list.
    Promise.resolve().then(() => api.sharedWithMe()).then((s) => { if (live) setAgents(s?.agents ?? []); }, (e: unknown) => {
      if (!live) return;
      if (e instanceof SignedOutError || (e instanceof ApiError && e.status === 401)) signedOut.current?.();
      setAgents([]);   // unserved (404, 405, 501) or failed: the list stays away, the rest of the sidebar is unaffected
    });
    return () => { live = false; };
  }, [api]);

  if (!agents || agents.length === 0) return null;
  const dmOf = (id: string) => conversations.find((c) => c.kind === "member-dm" && c.memberIds.includes(id));
  const roomOf = (id: string) => conversations.find((c) => c.kind === "room" && c.id === id);
  return (
    <section data-testid="section-shared" aria-label={tr("sharing.sharedWithMe")} className="side-section">
      <div className="section-head">
        <button type="button" className="section-toggle" data-testid="toggle-section-shared" aria-expanded={!collapsed} onClick={() => setCollapsed((x) => !x)}>
          <span className="caret" aria-hidden="true">{collapsed ? "▸" : "▾"}</span>{tr("sharing.sharedWithMe")}
        </button>
      </div>
      {collapsed ? null : (
        <ul>
          {agents.map((a) => {
            const dm = a.via === "room" ? undefined : dmOf(a.id);
            const rooms = a.via === "room" ? (a.rooms ?? []).flatMap((r) => { const c = roomOf(r); return c ? [c] : []; }) : [];
            return (
              <li key={a.id} className="shared-agent" data-testid="shared-agent" data-id={a.id}>
                <span className="shared-agent-name">{a.name}</span>{a.role ? <span className="shared-agent-role"> · {a.role}</span> : null}
                {dm ? <button type="button" className="section-extra" data-testid="shared-dm" aria-label={tr("sharing.dmFor", { agent: a.name })} onClick={() => onSelect(dm)}>{tr("sharing.dm")}</button> : null}
                {a.via === "room" ? (
                  <>
                    <p className="section-empty" data-testid="shared-rooms-only">{tr("sharing.roomsOnly", { agent: a.name })}</p>
                    {rooms.length > 0 ? (
                      <ul className="shared-rooms" data-testid="shared-rooms">
                        {rooms.map((c) => <li key={c.id}><button type="button" className="section-extra" data-testid="shared-room" data-id={c.id} onClick={() => onSelect(c)}>
                          <span className="hash" aria-hidden="true">#</span>{c.title}</button></li>)}
                      </ul>
                    ) : null}
                  </>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
