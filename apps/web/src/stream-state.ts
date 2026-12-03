import { assertNever, type AgentStatus, type MessageView, type StreamEvent } from "./stream-types";

export interface StreamState {
  /** Messages per conversation, unique by seq and sorted ascending. Thread replies are included. */
  readonly messages: Readonly<Record<string, readonly MessageView[]>>;
  readonly unread: Readonly<Record<string, number>>;
  readonly agents: Readonly<Record<string, AgentStatus>>;
  /** Sent as Last-Event-ID when the stream reconnects. */
  readonly lastEventId: number;
  /** The server said the replay window was missed: refetch lists and message tails. */
  readonly needsResync: boolean;
  /** The session was revoked: stop, clear, show the signed-out screen. */
  readonly revoked: boolean;
}

export function initialState(): StreamState {
  return { messages: {}, unread: {}, agents: {}, lastEventId: 0, needsResync: false, revoked: false };
}

function insertMessage(list: readonly MessageView[], m: MessageView): readonly MessageView[] {
  if (list.some((x) => x.seq === m.seq)) return list; // delivered twice: harmless
  return [...list, m].sort((a, b) => a.seq - b.seq);
}

export function applyEvent(state: StreamState, ev: StreamEvent): StreamState {
  if (state.revoked) return state; // nothing after a revoke is trusted
  // Control events act whatever their id: after a server restart the ids can restart lower, and
  // ignoring a resync or a revoke because of that would leave stale data on screen.
  if (ev.type === "session-revoked") return { ...initialState(), lastEventId: ev.id, revoked: true };
  if (ev.type === "resync") return { ...state, lastEventId: ev.id, needsResync: true };
  if (ev.id <= state.lastEventId) return state; // already seen
  const base = { ...state, lastEventId: ev.id };
  switch (ev.type) {
    case "message": {
      const id = ev.message.conversationId;
      return { ...base, messages: { ...state.messages, [id]: insertMessage(state.messages[id] ?? [], ev.message) } };
    }
    case "conversation":
      return { ...base, unread: { ...state.unread, [ev.conversationId]: ev.unread } };
    case "agent":
      return { ...base, agents: { ...state.agents, [ev.agentId]: ev.status } };
    default:
      // session-revoked and resync returned above, so only the cases above can reach here.
      return assertNever(ev);
  }
}

/** Call after the lists and message tails have been refetched. */
export function resyncDone(state: StreamState): StreamState {
  return { ...state, needsResync: false };
}
