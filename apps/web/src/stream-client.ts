import { normalizeEvent } from "./normalize";
import type { StreamEvent } from "./contract";

const KNOWN = new Set(["message", "conversation", "agent", "typing", "activity", "session-revoked", "resync"]);

interface ES { onmessage: ((e: { data: string }) => void) | null; onerror: (() => void) | null; onopen?: (() => void) | null; close(): void }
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
    if (typeof o.id !== "number" || !Number.isSafeInteger(o.id) || o.id < 1) return;
    if (typeof o.type !== "string" || !KNOWN.has(o.type)) return;
    opts.onEvent(normalizeEvent(v as StreamEvent));
  };
  es.onerror = () => opts.onError?.();
  es.onopen = () => opts.onOpen?.();
  return { close: () => es.close() };
}
