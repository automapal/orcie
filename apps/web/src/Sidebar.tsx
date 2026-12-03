import { countsTowardOwnerUnread, type ConversationView } from "./contract";

function Item({ c, selected, onSelect }: { c: ConversationView; selected: boolean; onSelect: (c: ConversationView) => void }) {
  return (
    <li>
      <button type="button" data-testid="conversation-item" data-id={c.id} aria-current={selected ? "page" : undefined} onClick={() => onSelect(c)}>
        <span className="title">{c.title}</span>
        {c.unread > 0 ? <span className="badge">{c.unread}</span> : null}
      </button>
    </li>
  );
}

function Section({ id, label, items, selectedId, onSelect }: { id: string; label: string; items: readonly ConversationView[]; selectedId: string | undefined; onSelect: (c: ConversationView) => void }) {
  return (
    <section data-testid={id} aria-label={label}>
      <h2>{label}</h2>
      <ul>{items.map((c) => <Item key={c.id} c={c} selected={c.id === selectedId} onSelect={onSelect} />)}</ul>
    </section>
  );
}

export function Sidebar({ conversations, selectedId, onSelect, onNewAgent, onNewRoom }: { conversations: readonly ConversationView[]; selectedId: string | undefined; onSelect: (c: ConversationView) => void; onNewAgent?: () => void; onNewRoom?: () => void }) {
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
      <Section id="section-direct" label="Direct messages" items={conversations.filter((c) => c.kind === "owner-dm")} selectedId={selectedId} onSelect={onSelect} />
      <Section id="section-rooms" label="Rooms" items={conversations.filter((c) => c.kind === "room")} selectedId={selectedId} onSelect={onSelect} />
      <Section id="section-agent-chats" label="Agent chats" items={conversations.filter((c) => c.kind === "agent-pair")} selectedId={selectedId} onSelect={onSelect} />
    </nav>
  );
}
