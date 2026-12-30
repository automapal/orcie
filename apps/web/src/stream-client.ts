import { normalizeEvent } from "./normalize";
import type { StreamEvent } from "./contract";

// Every event type in the contract, checked by the compiler: a type added there and missing here fails the build, so the
// page never drops a real event (pause, request and browser were dropped this way until B3).
// C4 #359 and #385: `room_activity` and `provider-setup` are contract events now; every type in the contract is listed here,
// so one added there and missing here fails the build.
const KNOWN_TYPES: Readonly<Record<StreamEvent["type"], true>> = {
  message: true, conversation: true, agent: true, typing: true, activity: true, "session-revoked": true, resync: true,
  pause: true, request: true, browser: true, hire_plan: true, access: true, notices: true, invites: true, room_pending: true, "remotedm.updated": true, room_changed: true,
  room_activity: true, "provider-setup": true, "server-drain": true, proposal: true, notify: true, "perms.changed": true, "todos.changed": true, "policy.changed": true,
};
const KNOWN = new Set<string>(Object.keys(KNOWN_TYPES));

interface ES { onmessage: ((e: { data: string; lastEventId?: string }) => void) | null; onerror: (() => void) | null; onopen?: (() => void) | null; close(): void }
export interface StreamOptions {
  url?: string;
  EventSourceImpl?: new (url: string) => ES;
  onEvent: (e: StreamEvent) => void;
  onError?: () => void;
  onOpen?: () => void;
}

// EventSource reconnects by itself and sends Last-Event-ID from the last id it saw, so resume needs
// no code here. Anything that is not a well-formed event is dropped before it reaches the reducer.
export function openStream(opts: StreamOptions): { close(): void } {
  const Impl = opts.EventSourceImpl ?? (EventSource as unknown as new (url: string) => ES);
  const es = new Impl(opts.url ?? "/api/events");
  es.onmessage = (e) => {
    let v: unknown;
    try { v = JSON.parse(e.data); } catch { return; }
    if (typeof v !== "object" || v === null) return;
    const o = v as { id?: unknown; type?: unknown };
    if (typeof o.type !== "string" || !KNOWN.has(o.type)) return;
    if (typeof o.id !== "number" || !Number.isSafeInteger(o.id) || o.id < 1) return;
    opts.onEvent(normalizeEvent(v as StreamEvent));
  };
  es.onerror = () => opts.onError?.();
  es.onopen = () => opts.onOpen?.();
  return { close: () => es.close() };
}
