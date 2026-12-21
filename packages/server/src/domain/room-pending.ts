// C4 release 2, slice 2a (docs/design/c4-rooms.md; contract #1263): applications to join a room by Orcie identifier, between
// pairings that already exist. A guest's `room.apply` waits here for the host owner's answer; the owner's own apply goes out as a
// frame. Nothing here tells a guest whether a room exists (design §3): every refusal looks like no answer.
// Author: automapal-orcie-be-4.
import { ROOM_LIMITS, type RoomPendingItem } from "@orcie/contract";
import type { NetRoomStore } from "../adapters/sqlite-netrooms.js";

const DAY_MS = 86_400_000;

export interface RoomPendingDeps {
  store: NetRoomStore;
  now: () => Date;
  /** The active pairing whose Orcie name is `name`, if any. */
  peerByName(name: string): string | undefined;
  /** The name of the active pairing `peerId`. */
  nameOf(peerId: string): string | undefined;
  /** Whether `roomId` is a room hosted here that is not archived. */
  hosted(roomId: string): boolean;
  /** Sends a room frame to the pairing. */
  sendApply(peerId: string, roomId: string): boolean;
  sendAnswer(peerId: string, roomId: string, accept: boolean): boolean;
  /** The owner accepted a guest's application: share the room with the pairing (sends the invite). */
  share(roomId: string, peerId: string): boolean; // true when the room is now shared
  audit(kind: string, detail: string): void;
  /** The count of pending items changed. */
  changed(waiting: number): void;
  /** A Needs-you item for an application (the host owner answers there or on the list). Returns an opaque handle for `settle`. */
  notify?(item: RoomPendingItem): string | undefined;
  settle?(handle: string): void;
  /** What we know of the other side from the pairing's pinned record and the room (the name statement is checked at pairing). Null where unknown. */
  describe?(kind: "invite" | "apply", name: string, roomId: string): { title: string | null; org: string | null; fingerprint: string | null };
}

export type ApplyResult = { ok: true } | { ok: false; status: 429; code: "rate_limited" | "pending_full" };
export type AnswerResult = { ok: true } | { ok: false; status: 404; code: "pending_not_found" };

export const IDENTIFIER_SUFFIX = ".user.orcie.automapal.com";

export function createRoomPending(d: RoomPendingDeps) {
  const iso = (t: number) => new Date(t).toISOString();

  const view = (p: { id: number; kind: "invite" | "apply"; identifier: string; roomId: string; createdAt: string; expiresAt: string }): RoomPendingItem =>
  {
    const name = p.identifier.endsWith(IDENTIFIER_SUFFIX) ? p.identifier.slice(0, -IDENTIFIER_SUFFIX.length) : undefined;
    const x = (name ? d.describe?.(p.kind, name, p.roomId) : undefined) ?? { title: null, org: null, fingerprint: null };
    return { id: p.id, kind: p.kind, identifier: p.identifier, roomId: p.roomId, title: x.title, org: x.org, fingerprint: x.fingerprint, createdAt: p.createdAt, expiresAt: p.expiresAt };
  };
  const list = (): RoomPendingItem[] => d.store.pendingList(d.now()).map(view);
  const changed = () => d.changed(d.store.pendingList(d.now()).length);

  return {
    list,
    waiting: () => d.store.pendingList(d.now()).length,

    /** The owner applies to a room of another Orcie. Always `ok` for the page unless our own limits refuse (no probing). */
    apply(identifier: string, name: string, roomId: string): ApplyResult {
      const r = d.store.recordOutgoing(identifier, d.now(), { perIdentifierPerDay: ROOM_LIMITS.pendingPerIdentifierPerDay, total: ROOM_LIMITS.pendingTotal });
      if (r === "identifier_limit") return { ok: false, status: 429, code: "rate_limited" };
      if (r === "total_limit") return { ok: false, status: 429, code: "pending_full" };
      const peerId = d.peerByName(name);
      // Not paired yet: release 2b (pairing by name) takes it from here. Nothing is sent and the page sees the same answer.
      if (!peerId) d.audit("room.apply_unpaired", `apply to ${identifier} kept for pairing`);
      else if (!d.sendApply(peerId, roomId)) d.audit("room.apply_unsent", `pairing ${peerId}: apply not sent`);
      return { ok: true };
    },

    /** A `room.apply` frame from an active pairing. Refusals are silent: the guest gets no answer either way. */
    inboundApply(peerId: string, roomId: string): void {
      const name = d.nameOf(peerId);
      if (!name) return;
      const identifier = `${name.toLowerCase()}${IDENTIFIER_SUFFIX}`;
      if (!d.hosted(roomId)) { d.audit("room.refused", `pairing ${peerId}: room.apply refused: not_offered`); return; }
      if (d.store.sharedWith(roomId, d.now()).includes(peerId)) { d.audit("room.refused", `pairing ${peerId}: room.apply refused: already_shared`); return; }
      const r = d.store.addPending({ kind: "apply", identifier, roomId }, d.now(), { perIdentifierPerDay: ROOM_LIMITS.pendingPerIdentifierPerDay, total: ROOM_LIMITS.pendingTotal, ttlMs: 7 * DAY_MS });
      if (!r.ok) { d.audit("room.refused", `pairing ${peerId}: room.apply refused: ${r.reason}`); return; }
      const h = d.notify?.(view(r.pending)); if (h) d.store.setPendingHandle(r.pending.id, h);
      changed();
    },

    /** A `room.answer` from the host after our apply: acceptance arrives as a `room.invite`, so there is nothing to keep. */
    inboundAnswer(peerId: string, roomId: string, accept: boolean): void { d.audit("room.answered", `pairing ${peerId}: room ${accept ? "accepted" : "declined"} our application (${roomId})`); },

    answer(id: number, accept: boolean): AnswerResult {
      const p = d.store.pendingList(d.now()).find((x) => x.id === id);
      if (!p) return { ok: false, status: 404, code: "pending_not_found" };
      const h = d.store.pendingHandle(id);
      if (!d.store.answerPending(id, d.now())) return { ok: false, status: 404, code: "pending_not_found" };
      if (h !== undefined) d.settle?.(h);
      const name = p.identifier.endsWith(IDENTIFIER_SUFFIX) ? p.identifier.slice(0, -IDENTIFIER_SUFFIX.length) : undefined;
      const peerId = name ? d.peerByName(name) : undefined;
      if (p.kind === "apply" && peerId) {
        if (accept && d.hosted(p.roomId)) { if (!d.share(p.roomId, peerId)) d.audit("room.refused", `pairing ${peerId}: share after accept refused`); }
        else d.sendAnswer(peerId, p.roomId, false);
      }
      d.audit("room.pending_answered", `${p.kind} from ${p.identifier} ${accept ? "accepted" : "declined"} at ${iso(d.now().getTime())}`);
      changed();
      return { ok: true };
    },
  };
}
export type RoomPending = ReturnType<typeof createRoomPending>;
