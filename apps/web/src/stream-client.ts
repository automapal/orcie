import { normalizeEvent } from "./normalize";
import type { StreamEvent } from "./contract";

// Every event type in the contract, checked by the compiler: a type added there and missing here fails the build, so the
// page never drops a real event (pause, request and browser were dropped this way until B3).
// C4 #359: `room_activity` (remote agents' live state in a shared room) is listed here ahead of the contract's #359 event, so
// the page accepts it as soon as the server sends it and the compiler still checks every other event type.
const KNOWN_TYPES: Readonly<Record<StreamEvent["type"] | "room_activity" | "provider-setup" | "server-drain", true>> = {
  message: true, conversation: true, agent: true, typing: true, activity: true, "session-revoked": true, resync: true,
  pause: true, request: true, browser: true, hire_plan: true, access: true, notices: true, invites: true, room_pending: true, "remotedm.updated": true, room_changed: true, "server-drain": true,
  room_activity: true,
  // #385: a provider's setup progress changed (state, steps, step, percent, error). Listed ahead of the contract type, like room_activity.
  "provider-setup": true,
  // #453: upgrade drain state changed (draining, running: [{ agentId, name }]). Listed ahead of the contract type.
  "server-drain": true,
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
    const o = v as { id?: unknown; type?: unknown; providerId?: unknown };
    if (typeof o.type !== "string" || !KNOWN.has(o.type)) return;
    // #385: the provider-setup payload's `id` is the provider id string; its numeric event id is in the SSE envelope.
    if (o.type === "provider-setup") {
      const envelope = typeof e.lastEventId === "string" && /^\d{1,15}$/.test(e.lastEventId) ? Number(e.lastEventId) : undefined;
      const payloadId = o.id;
      const providerId = typeof payloadId === "string" ? payloadId : typeof o.providerId === "string" ? o.providerId : undefined;
      const eventId = typeof payloadId === "number" && Number.isSafeInteger(payloadId) && payloadId >= 1 ? payloadId : envelope;
      if (providerId === undefined || eventId === undefined || !Number.isSafeInteger(eventId) || eventId < 1) return;
      opts.onEvent(normalizeEvent({ ...(v as Record<string, unknown>), id: eventId, providerId } as unknown as StreamEvent));
      return;
    }
    if (typeof o.id !== "number" || !Number.isSafeInteger(o.id) || o.id < 1) return;
    opts.onEvent(normalizeEvent(v as StreamEvent));
  };
  es.onerror = () => opts.onError?.();
  es.onopen = () => opts.onOpen?.();
  return { close: () => es.close() };
}
