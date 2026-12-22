// C4 design tests 9 and 17 [automapal-orcie-be-3]: the host's resend queue of room.msg frames, one per guest pairing. Every frame
// is stored before it is sent and stays until the guest acks it (room.ack upTo). While a peer is offline nothing is sent; when its
// session opens the queue is sent again in order (the guest drops what it already has by roomSeq). A frame older than 24 hours,
// or the oldest frames over 5 MB for one peer, are dropped and the room says they were not delivered to that org.
// Only for a peer that has acked at least once: an older guest never sends room.ack and doesn't drop by roomSeq, so for it frames
// are sent directly as before (no queue, no resend, no line) until its first ack.
import type { NetRoomStore, ResendRow } from "../adapters/sqlite-netrooms.js";

export const RESEND_LIMITS = { maxBytesPerPeer: 5 * 1024 * 1024, maxAgeMs: 24 * 60 * 60 * 1000 } as const;

export interface RoomOutboxDeps {
  store: Pick<NetRoomStore, "queueResend" | "resendQueue" | "ackResend" | "trimResend" | "expireResend" | "dropResend" | "markAcks" | "acks">;
  /** Sends one stored room.msg body; false when the peer has no open session. */
  send(peerId: string, body: Record<string, unknown>): boolean;
  /** The room says frames were not delivered to the pairing `peerId` (once per room per drop). */
  notDelivered(r: { peerId: string; roomId: string; count: number }): void;
  now(): Date;
  maxBytesPerPeer?: number;
  maxAgeMs?: number;
}

export interface RoomOutbox {
  /** Queue and (unless the peer is waiting for a session) send one room.msg body. */
  msg(peerId: string, body: Record<string, unknown> & { roomId: string; roomSeq: number }): void;
  /** A session with the peer opened: send its queue again, in order, until a send fails. */
  onSession(peerId: string): void;
  acked(r: { peerId: string; roomId: string; upTo: number }): void;
  /** The session closed or is being replaced: new frames only queue until onSession sends the queue again in order. */
  offline(peerId: string): void;
  /** The peer left the room (roomId) or the pairing was cut: its frames go without a line. */
  drop(peerId: string, roomId?: string): void;
  /** Drops frames older than the age limit (run on a timer). */
  sweep(): void;
}

export function createRoomOutbox(d: RoomOutboxDeps): RoomOutbox {
  const maxBytes = d.maxBytesPerPeer ?? RESEND_LIMITS.maxBytesPerPeer;
  const maxAge = d.maxAgeMs ?? RESEND_LIMITS.maxAgeMs;
  // Peers whose last send failed: new frames only queue until the session opens again, so the order never breaks.
  const waiting = new Set<string>();
  const report = (rows: readonly ResendRow[]) => {
    const n = new Map<string, { peerId: string; roomId: string; count: number }>();
    for (const r of rows) {
      const k = `${r.peerId}\n${r.roomId}`;
      const e = n.get(k) ?? { peerId: r.peerId, roomId: r.roomId, count: 0 };
      e.count++; n.set(k, e);
    }
    for (const e of n.values()) { try { d.notDelivered(e); } catch { /* a line that fails must not stop the queue */ } }
  };
  const parse = (body: string): Record<string, unknown> | undefined => {
    try { const v: unknown = JSON.parse(body); return v && typeof v === "object" && !Array.isArray(v) ? v as Record<string, unknown> : undefined; } catch { return undefined; }
  };
  return {
    msg(peerId, body) {
      if (!d.store.acks(peerId)) { d.send(peerId, body); return; }
      d.store.queueResend({ peerId, roomId: body.roomId, roomSeq: body.roomSeq, body: JSON.stringify(body), at: d.now() });
      const trimmed = d.store.trimResend(peerId, maxBytes);
      report(trimmed);
      // A frame over the limit on its own was just said to be not delivered: don't send it after all.
      if (trimmed.some((r) => r.roomId === body.roomId && r.roomSeq === body.roomSeq)) return;
      if (waiting.has(peerId)) return;
      if (!d.send(peerId, body)) waiting.add(peerId);
    },
    onSession(peerId) {
      waiting.delete(peerId);
      if (!d.store.acks(peerId)) return;
      for (const r of d.store.resendQueue(peerId)) {
        const body = parse(r.body);
        if (!body) continue;
        if (!d.send(peerId, body)) { waiting.add(peerId); return; }
      }
    },
    acked(r) { d.store.markAcks(r.peerId); d.store.ackResend(r.peerId, r.roomId, r.upTo); },
    offline(peerId) { waiting.add(peerId); },
    drop(peerId, roomId) {
      d.store.dropResend(peerId, roomId);
      if (roomId === undefined) waiting.delete(peerId);
    },
    sweep() { report(d.store.expireResend(new Date(d.now().getTime() - maxAge))); },
  };
}
