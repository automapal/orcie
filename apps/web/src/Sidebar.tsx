import { countsTowardOwnerUnread, type ConversationView } from "./contract";

function Item({ c, selected, pinned, onSelect }: { c: ConversationView; selected: boolean; pinned?: boolean; onSelect: (c: ConversationView) => void }) {
  return (
    <li>
      <button type="button" data-testid="conversation-item" data-id={c.id} aria-current={selected ? "page" : undefined} data-pinned={pinned ? "true" : undefined} onClick={() => onSelect(c)}>
        <span className="title">{c.title}</span>
        {c.unread > 0 ? <span className="badge">{c.unread}</span> : null}
      </button>
    </li>
  );
}

function Section({ id, label, items, selectedId, onSelect, pinnedId }: { id: string; label: string; items: readonly ConversationView[]; selectedId: string | undefined; onSelect: (c: ConversationView) => void; pinnedId?: string | undefined }) {
  return (
    <section data-testid={id} aria-label={label}>
      <h2>{label}</h2>
      <ul>{items.map((c) => <Item key={c.id} c={c} selected={c.id === selectedId} pinned={c.id === pinnedId} onSelect={onSelect} />)}</ul>
    </section>
  );
}

// The HR direct message goes first. Only a direct message can be pinned.
function pinFirst(items: readonly ConversationView[], id: string | undefined): readonly ConversationView[] {
  if (id === undefined) return items;
  const hit = items.find((c) => c.id === id);
  return hit ? [hit, ...items.filter((c) => c.id !== id)] : items;
}

export function Sidebar({ conversations, selectedId, onSelect, onNewAgent, onNewRoom, hrDmId }: { conversations: readonly ConversationView[]; selectedId: string | undefined; onSelect: (c: ConversationView) => void; onNewAgent?: () => void; onNewRoom?: () => void; hrDmId?: string | undefined }) {
  const total = conversations.filter((c) => countsTowardOwnerUnread(c.kind)).reduce((n, c) => n + c.unread, 0);
  return (
    <nav className="sidebar" data-testid="conversation-list" aria-label="Conversations">
      <p className="total">Unread <span data-testid="unread-total">{total}</span></p>
      {onNewAgent || onNewRoom ? (
        <div className="new-actions">
          {onNewAgent ? <button type="button" data-testid="new-agent" className="new" onClick={onNewAgent}>New agent</button> : null}
          {onNewRoom ? <button type="button" data-testid="new-room" className="new" onClick={onNewRoom}>New room</button> : null}
        </div>
      ) : null}
      <Section id="section-direct" label="Direct messages" items={pinFirst(conversations.filter((c) => c.kind === "owner-dm"), hrDmId)} selectedId={selectedId} onSelect={onSelect} pinnedId={hrDmId} />
      <Section id="section-rooms" label="Rooms" items={conversations.filter((c) => c.kind === "room")} selectedId={selectedId} onSelect={onSelect} />
      <Section id="section-agent-chats" label="Agent chats" items={conversations.filter((c) => c.kind === "agent-pair")} selectedId={selectedId} onSelect={onSelect} />
    </nav>
  );
}
