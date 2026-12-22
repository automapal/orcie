// C4 release 2, slice 2a (docs/design/c4-rooms.md; contract #1263): applications to join a room by Orcie identifier, between
// pairings that already exist. A guest's `room.apply` waits here for the host owner's answer; the owner's own apply goes out as a
// frame. Nothing here tells a guest whether a room exists (design §3): every refusal looks like no answer.
// Author: automapal-orcie-be-4.
import { ROOM_LIMITS, type InvitePendingView, type RoomPendingItem } from "@orcie/contract";
import type { NetRoomStore } from "../adapters/sqlite-netrooms.js";

const DAY_MS = 86_400_000;

/** What an unsolicited `room.invite` carried; every field is the host's claim. */
export interface InviteData { org: string; roomId: string; roomName: string; orgs: readonly string[]; /** The host's latest roster, sent while the invite waited. */ roster?: readonly unknown[]; /** The pairing the item came from, kept so an answer or a cut can tell it from another Orcie that later takes the name. */ peerId?: string }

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
  /** The guest owner declined an invite: tells the host we are not in (a `room.leave`). */
  sendLeave?(peerId: string, roomId: string): boolean;
  /** The guest owner accepted an invite: makes the mirror from the invite as it was received. */
  adopt?(peerId: string, inv: InviteData): void;
  /** Why accepting an invite would make no mirror (the room already has one, or the pairing is at its room limit), if so. */
  adoptBlock?(peerId: string, roomId: string): "room_exists" | "room_limit" | undefined;
  /** The owner accepted a guest's application: share the room with the pairing (sends the invite). */
  share(roomId: string, peerId: string): boolean; // true when the room is now shared
  /** Our own invite of an Orcie that was not paired when the owner entered it, now that the pairing is active: sends `room.invite`
   *  (the same checks as a share). "retry": it could not go out yet; "refused": it never will (room gone, already shared, over the limit). */
  inviteOut?(roomId: string, peerId: string): "sent" | "retry" | "refused";
  audit(kind: string, detail: string): void;
  /** The count of pending items changed. */
  changed(waiting: number): void;
  /** A Needs-you item for an application (the host owner answers there or on the list). Returns an opaque handle for `settle`. */
  notify?(item: RoomPendingItem): string | undefined;
  /** The invites waiting in a room changed (added, sent, dropped): the owner's view of it refreshes. */
  roomChanged?(roomId: string): void;
  settle?(handle: string): void;
  /** Not paired with `name`: starts a pairing by name (D98; the name statement and fingerprint check happen there). False when it cannot start. */
  startPairing?(name: string): Promise<boolean>;
  /** Whether the cloud's name statement for `name` still gives this pairing's key and instance (design §3: checked even when paired). */
  nameHolds?(name: string, peerId: string): Promise<boolean>;
  /** What we know of the other side from the pairing's pinned record and the room (the name statement is checked at pairing). Null where unknown. */
  describe?(kind: "invite" | "apply", name: string, roomId: string): { title: string | null; org: string | null; fingerprint: string | null };
}

export type ApplyResult = { ok: true } | { ok: false; status: 429; code: "rate_limited" | "pending_full" };
export type AnswerResult = { ok: true } | { ok: false; status: 404; code: "pending_not_found" } | { ok: false; status: 409; code: "room_exists" | "room_limit" };

export const IDENTIFIER_SUFFIX = ".user.orcie.automapal.com";

export function createRoomPending(d: RoomPendingDeps) {
  const iso = (t: number) => new Date(t).toISOString();

  const inviteOf = (payload: string | undefined): InviteData | undefined => { try { return payload ? JSON.parse(payload) as InviteData : undefined; } catch { return undefined; } };
  const view = (p: { id: number; kind: "invite" | "apply"; identifier: string; roomId: string; createdAt: string; expiresAt: string; payload?: string }): RoomPendingItem =>
  {
    const name = p.identifier.endsWith(IDENTIFIER_SUFFIX) ? p.identifier.slice(0, -IDENTIFIER_SUFFIX.length) : undefined;
    const x = (name ? d.describe?.(p.kind, name, p.roomId) : undefined) ?? { title: null, org: null, fingerprint: null };
    const inv = p.kind === "invite" ? inviteOf(p.payload) : undefined;
    return { id: p.id, kind: p.kind, identifier: p.identifier, roomId: p.roomId, title: inv?.roomName ?? x.title, org: x.org, fingerprint: x.fingerprint, ...(inv?.orgs ? { orgs: [...inv.orgs] } : {}), paired: name ? d.peerByName(name.toLowerCase()) !== undefined : false, createdAt: p.createdAt, expiresAt: p.expiresAt };
  };
  /** The pairing a pending item was received from (rows from before this was kept have none). */
  const boundPeer = (payload: string | undefined): string | undefined => { try { const v = payload ? (JSON.parse(payload) as { peerId?: unknown }).peerId : undefined; return typeof v === "string" ? v : undefined; } catch { return undefined; } };
  const list = (): RoomPendingItem[] => d.store.pendingList(d.now()).map(view);
  const changed = () => d.changed(d.store.pendingList(d.now()).length);

  /** Sends the apply only if the name still belongs to the pairing's Orcie; otherwise a silent audited refusal. */
  const inFlight = new Set<string>();
  /** A send that did not go out: backed off per record, and only the first failure is audited. */
  const unsent = (identifier: string, roomId: string, why: string): void => {
    if (d.store.failApplied(identifier, roomId, d.now()) === 1) d.audit("room.apply_unsent", why);
  };
  const inviteFlight = new Set<string>();
  /** An invite kept for an unpaired Orcie goes out once the pairing is active, and only if the name still belongs to that Orcie. */
  const inviteAfterCheck = async (identifier: string, name: string, peerId: string, roomId: string): Promise<void> => {
    const key = `${identifier}\n${roomId}`;
    if (inviteFlight.has(key)) return;
    inviteFlight.add(key);
    const fail = (why: string) => { if (d.store.failApplied(identifier, roomId, d.now(), "invite") === 1) d.audit("room.invite_unsent", why); };
    try {
      if (d.nameHolds && !(await d.nameHolds(name, peerId))) {
        d.store.takeApplied(identifier, roomId, d.now(), "invite"); d.roomChanged?.(roomId);
        d.audit("room.refused", `invite to ${identifier} refused: this name now belongs to a different Orcie`);
        return;
      }
      const r = d.inviteOut?.(roomId, peerId) ?? "refused";
      if (r === "retry") fail(`pairing ${peerId}: invite not sent`);
      else {
        d.store.takeApplied(identifier, roomId, d.now(), "invite"); d.roomChanged?.(roomId);
        if (r === "refused") d.audit("room.refused", `invite to ${identifier} refused when the pairing became active`);
      }
    } catch { fail(`pairing ${peerId}: name not checked`); }
    finally { inviteFlight.delete(key); }
  };
  const sendAfterCheck = async (identifier: string, name: string, peerId: string, roomId: string): Promise<void> => {
    const key = `${identifier}\n${roomId}`;
    if (inFlight.has(key)) return; // the sweep and the pairing becoming active can both ask: one send per record
    inFlight.add(key);
    try {
      if (d.nameHolds && !(await d.nameHolds(name, peerId))) {
        d.store.takeApplied(identifier, roomId, d.now());
        d.audit("room.refused", `apply to ${identifier} refused: this name now belongs to a different Orcie`);
        return;
      }
      if (d.sendApply(peerId, roomId)) d.store.markAppliedSent(identifier, roomId);
      else unsent(identifier, roomId, `pairing ${peerId}: apply not sent`);
    } catch { unsent(identifier, roomId, `pairing ${peerId}: name not checked`); }
    finally { inFlight.delete(key); }
  };

  /** Closes a pending item with no frame and no answer to the other side. */
  const drop = (p: { id: number; kind: string; identifier: string; roomId: string }, why: string): void => {
    const h = d.store.pendingHandle(p.id);
    if (!d.store.answerPending(p.id, d.now())) return;
    if (h !== undefined) d.settle?.(h);
    d.audit("room.pending_answered", `${p.kind} from ${p.identifier} dropped: ${why} (room ${p.roomId})`);
    changed();
  };

  return {
    list,
    waiting: () => d.store.pendingList(d.now()).length,

    /** The owner applies to a room of another Orcie. Always `ok` for the page unless our own limits refuse (no probing). */
    apply(identifier: string, name: string, roomId: string): ApplyResult {
      const r = d.store.recordOutgoing(identifier, d.now(), { perIdentifierPerDay: ROOM_LIMITS.pendingPerIdentifierPerDay, total: ROOM_LIMITS.pendingTotal });
      if (r === "identifier_limit") return { ok: false, status: 429, code: "rate_limited" };
      if (r === "total_limit") return { ok: false, status: 429, code: "pending_full" };
      const peerId = d.peerByName(name);
      d.store.addApplied(identifier, roomId, d.now(), 7 * DAY_MS, false);
      if (peerId) void sendAfterCheck(identifier, name, peerId, roomId);
      else {
        // Not paired yet: the application starts the pairing (D98); the frame goes out once the pairing is active (`paired`).
        d.audit("room.apply_unpaired", `apply to ${identifier} kept for pairing`);
        void Promise.resolve(d.startPairing?.(name)).then((ok) => { if (!ok) d.audit("room.apply_unsent", `no pairing started with ${identifier}`); }, () => d.audit("room.apply_unsent", `pairing with ${identifier} not started`));
      }
      return { ok: true };
    },

    /** The owner invites an Orcie that is not paired yet: the invite starts the pairing (D98) and `room.invite` goes out once it is active. */
    inviteUnpaired(identifier: string, name: string, roomId: string): ApplyResult {
      const r = d.store.recordOutgoing(identifier, d.now(), { perIdentifierPerDay: ROOM_LIMITS.pendingPerIdentifierPerDay, total: ROOM_LIMITS.pendingTotal });
      if (r === "identifier_limit") return { ok: false, status: 429, code: "rate_limited" };
      if (r === "total_limit") return { ok: false, status: 429, code: "pending_full" };
      d.store.addApplied(identifier, roomId, d.now(), 7 * DAY_MS, false, "invite");
      d.audit("room.invite_unpaired", `invite of ${identifier} kept for pairing`);
      d.roomChanged?.(roomId);
      void Promise.resolve(d.startPairing?.(name)).then((ok) => { if (!ok) d.audit("room.invite_unsent", `no pairing started with ${identifier}`); }, () => d.audit("room.invite_unsent", `pairing with ${identifier} not started`));
      return { ok: true };
    },

    /** The pairing `peerId` was cut: what it left waiting goes, so an answer cannot reach whoever takes its name next. */
    peerCut(peerId: string): void {
      for (const p of d.store.pendingList(d.now())) if (boundPeer(p.payload) === peerId) drop(p, "its pairing was cut");
    },

    /** The invites of `roomId` still waiting for a pairing (the host owner's room view). `since` is the expiry minus the 7 days they are kept. */
    invitesPending(roomId: string): InvitePendingView[] {
      return d.store.appliedOfRoom(roomId, d.now(), "invite").map((i) => ({
        identifier: i.identifier,
        name: i.identifier.endsWith(IDENTIFIER_SUFFIX) ? i.identifier.slice(0, -IDENTIFIER_SUFFIX.length) : i.identifier,
        since: new Date(Date.parse(i.expiresAt) - 7 * DAY_MS).toISOString(),
      }));
    },

    /** Drops the invites whose 7 days ran out, with an audit line each, and refreshes their rooms. */
    sweepInvites(): void {
      for (const e of d.store.expireApplied(d.now(), "invite")) { d.audit("room.invite_expired", `invite of ${e.identifier} dropped: no pairing within 7 days`); d.roomChanged?.(e.roomId); }
    },

    /** A pairing with `name` became active: the applications waiting for it go out. */
    paired(name: string, peerId?: string): void {
      const identifier = `${name.toLowerCase()}${IDENTIFIER_SUFFIX}`;
      const id = peerId ?? d.peerByName(name.toLowerCase()); if (!id) return;
      for (const roomId of d.store.unsentApplied(identifier, d.now())) void sendAfterCheck(identifier, name.toLowerCase(), id, roomId);
      for (const roomId of d.store.unsentApplied(identifier, d.now(), "invite")) void inviteAfterCheck(identifier, name.toLowerCase(), id, roomId);
    },

    /** The host's `room.invite` for a room. One we applied for is answered (the caller makes the mirror: "adopt"). An unsolicited one waits
     *  for the owner (design §3.1): "held", with a Needs-you item and nothing created; over the limits it is refused and audited. */
    inboundInvite(peerId: string, inv: InviteData): "adopt" | "held" | "refused" {
      const name = d.nameOf(peerId);
      if (!name) return "refused";
      const identifier = `${name.toLowerCase()}${IDENTIFIER_SUFFIX}`;
      if (d.store.takeApplied(identifier, inv.roomId, d.now())) { d.audit("room.applied_invited", `pairing ${peerId}: invited to ${inv.roomId} after our application`); return "adopt"; }
      const r = d.store.addPending({ kind: "invite", identifier, roomId: inv.roomId, payload: JSON.stringify({ ...inv, peerId }) }, d.now(), { perIdentifierPerDay: ROOM_LIMITS.pendingPerIdentifierPerDay, total: ROOM_LIMITS.pendingTotal, ttlMs: 7 * DAY_MS });
      if (!r.ok) { d.audit("room.refused", `pairing ${peerId}: room.invite refused: ${r.reason}`); return "refused"; }
      d.audit("room.invite_pending", `pairing ${peerId}: room.invite waits for the owner (${inv.roomId})`);
      const h = d.notify?.(view(r.pending)); if (h) d.store.setPendingHandle(r.pending.id, h);
      changed();
      return "held";
    },

    /** A host's `room.orgs` or `room.roster` for a room whose invite still waits: kept in the held invite and replayed on Accept.
     *  True when an invite was holding it (so it is not a refusal). */
    holdUpdate(peerId: string, roomId: string, patch: { orgs?: readonly string[]; roster?: readonly unknown[] }): boolean {
      const name = d.nameOf(peerId);
      if (!name) return false;
      const identifier = `${name.toLowerCase()}${IDENTIFIER_SUFFIX}`;
      const p = d.store.pendingList(d.now()).find((x) => x.kind === "invite" && x.identifier === identifier && x.roomId === roomId);
      const inv = p && inviteOf(p.payload);
      if (!p || !inv) return false;
      d.store.setPendingPayload(p.id, JSON.stringify({ ...inv, ...patch }));
      return true;
    },

    /** The host's `room.leave` for a room whose invite still waits (un-shared or ended): the held invite goes. True when one was dropped. */
    dropInvite(peerId: string, roomId: string): boolean {
      const name = d.nameOf(peerId);
      if (!name) return false;
      const identifier = `${name.toLowerCase()}${IDENTIFIER_SUFFIX}`;
      const p = d.store.pendingList(d.now()).find((x) => x.kind === "invite" && x.identifier === identifier && x.roomId === roomId);
      if (!p) return false;
      const h = d.store.pendingHandle(p.id);
      if (!d.store.answerPending(p.id, d.now())) return false;
      if (h !== undefined) d.settle?.(h);
      d.audit("room.pending_answered", `invite from ${p.identifier} withdrawn by the host (room ${roomId} left) at ${iso(d.now().getTime())}`);
      changed();
      return true;
    },

    /** A `room.apply` frame from an active pairing. Refusals are silent: the guest gets no answer either way. */
    inboundApply(peerId: string, roomId: string): void {
      const name = d.nameOf(peerId);
      if (!name) return;
      const identifier = `${name.toLowerCase()}${IDENTIFIER_SUFFIX}`;
      if (!d.hosted(roomId)) { d.audit("room.refused", `pairing ${peerId}: room.apply refused: not_offered`); return; }
      if (d.store.sharedWith(roomId, d.now()).includes(peerId)) { d.audit("room.refused", `pairing ${peerId}: room.apply refused: already_shared`); return; }
      const r = d.store.addPending({ kind: "apply", identifier, roomId, payload: JSON.stringify({ peerId }) }, d.now(), { perIdentifierPerDay: ROOM_LIMITS.pendingPerIdentifierPerDay, total: ROOM_LIMITS.pendingTotal, ttlMs: 7 * DAY_MS });
      if (!r.ok) { d.audit("room.refused", `pairing ${peerId}: room.apply refused: ${r.reason}`); return; }
      const h = d.notify?.(view(r.pending)); if (h) d.store.setPendingHandle(r.pending.id, h);
      changed();
    },

    /** A `room.answer` from the host after our apply: acceptance only audits (the invite mirrors); a decline audits and closes the record. */
    inboundAnswer(peerId: string, roomId: string, accept: boolean): void {
      const name = d.nameOf(peerId);
      const ours = name !== undefined && d.store.takeApplied(`${name.toLowerCase()}${IDENTIFIER_SUFFIX}`, roomId, d.now());
      if (!ours) { d.audit("room.refused", `pairing ${peerId}: room.answer refused: not_expected`); return; }
      d.audit("room.answered", `pairing ${peerId}: room ${accept ? "accepted" : "declined"} our application (${roomId})`);
    },

    /** The host shared `roomId` with the pairing (an invite went out): its open application for that room is answered by it, with no frame. */
    closeApply(roomId: string, peerId: string): void {
      const name = d.nameOf(peerId); if (!name) return;
      const identifier = `${name.toLowerCase()}${IDENTIFIER_SUFFIX}`;
      let any = false;
      for (const p of d.store.pendingList(d.now())) {
        if (p.kind !== "apply" || p.identifier !== identifier || p.roomId !== roomId) continue;
        const h = d.store.pendingHandle(p.id);
        if (!d.store.answerPending(p.id, d.now())) continue;
        if (h !== undefined) d.settle?.(h);
        d.audit("room.pending_answered", `apply from ${p.identifier} closed: room shared with it at ${iso(d.now().getTime())}`);
        any = true;
      }
      if (any) changed();
    },

    answer(id: number, accept: boolean): AnswerResult {
      const p = d.store.pendingList(d.now()).find((x) => x.id === id);
      if (!p) return { ok: false, status: 404, code: "pending_not_found" };
      const bound = boundPeer(p.payload);
      if (bound !== undefined) {
        const name = p.identifier.endsWith(IDENTIFIER_SUFFIX) ? p.identifier.slice(0, -IDENTIFIER_SUFFIX.length) : undefined;
        if ((name ? d.peerByName(name.toLowerCase()) : undefined) !== bound) { // the pairing was cut, or another Orcie now holds the name: nothing is sent or adopted
          drop(p, "its pairing is gone");
          return { ok: false, status: 404, code: "pending_not_found" };
        }
      }
      if (accept && p.kind === "invite") {
        const name = p.identifier.endsWith(IDENTIFIER_SUFFIX) ? p.identifier.slice(0, -IDENTIFIER_SUFFIX.length) : undefined;
        const pid = name ? d.peerByName(name.toLowerCase()) : undefined;
        const why = pid ? d.adoptBlock?.(pid, p.roomId) : undefined;
        // The item stays, so the owner sees why and can decline it (or accept after leaving a room).
        if (why) { d.audit("room.refused", `accept of invite ${p.roomId} from ${p.identifier} refused: ${why}`); return { ok: false, status: 409, code: why }; }
      }
      const h = d.store.pendingHandle(id);
      if (!d.store.answerPending(id, d.now())) return { ok: false, status: 404, code: "pending_not_found" };
      if (h !== undefined) d.settle?.(h);
      const name = p.identifier.endsWith(IDENTIFIER_SUFFIX) ? p.identifier.slice(0, -IDENTIFIER_SUFFIX.length) : undefined;
      const peerId = name ? d.peerByName(name.toLowerCase()) : undefined;
      if (p.kind === "apply" && peerId) {
        if (accept && d.hosted(p.roomId)) { if (!d.share(p.roomId, peerId)) d.audit("room.refused", `pairing ${peerId}: share after accept refused`); }
        else d.sendAnswer(peerId, p.roomId, false);
      }
      if (p.kind === "invite") {
        const inv = inviteOf(p.payload);
        if (accept && inv && peerId) d.adopt?.(peerId, inv);
        else if (peerId) d.sendLeave?.(peerId, p.roomId);
      }
      d.audit("room.pending_answered", `${p.kind} from ${p.identifier} ${accept ? "accepted" : "declined"} at ${iso(d.now().getTime())}`);
      changed();
      return { ok: true };
    },
  };
}
export type RoomPending = ReturnType<typeof createRoomPending>;
