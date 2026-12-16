// D128: asynchronous delivery of the guest owner's posts in a shared room (replaces D105's wait-for-the-host rule). Design:
// docs/design/d128-async-delivery.md. Author: automapal-backend-dev-2.
//
// Only a post by this Orcie's owner in a mirror room (a room another Orcie shares with us) has these fields. They are on the
// owner's views only; the server omits them for everyone else and for every local message. The post id stays the hash of the
// conversation and the `clientMessageId` (D105), so a resend and a Retry are the same post on the host.
//
// POST /api/conversations/:id/messages {text, clientMessageId} on a mirror (owner only, text only): the line is stored at once and
//   answered 201 with `delivery: "pending"`; the same clientMessageId again is 200 with the line as it is now. A failed line with a
//   retriable failure goes back to pending and is sent again (Retry); a failed one that is not retriable is 409 `not_retriable`.
//   429 `too_many_pending` past DELIVERY_LIMITS.pendingMax. No mirror, a mirror that has ended, or not the owner: refused as before,
//   nothing stored.
// DELETE /api/conversations/:id/messages/:seq (owner only, CSRF, audited mirror.post_deleted): removes the owner's own post from
//   this Orcie's copy, only while it is `failed` (409 `not_failed` otherwise, 404 for anything else). The host's copy is not touched.
// Stream: every change is a `message` event for the same line (owner only until delivered; members get it when it is delivered).
//   On delivery the line takes the next seq (it joins the room when the host stored it), so clients match their pending copy by
//   `clientMessageId`, not by seq.

/** pending: sent, no answer yet. delivered: the host stored it (room.post_result "accepted"). failed: see DeliveryFailure. */
export type MessageDelivery = "pending" | "delivered" | "failed";

/** Why a post is `failed`. The first two can be tried again; the others end the post (Delete is the only action). */
export type DeliveryFailure = "host_unreachable" | "room_post_rate" | "not_shared" | "mirror_ended";

export const DELIVERY_LIMITS = {
  /** How long a post stays pending before it is `failed` with host_unreachable. */
  windowMs: 120_000,
  /** The guest resends the same room.post (same post id) this long after the first send, while it is still pending. */
  resendAfterMs: [5_000, 20_000, 60_000],
  /** Retry (a client's repeat of the same clientMessageId on a failed post) at most this often per post. */
  retryEveryMs: 5_000,
  /** Posts pending at once per mirror; the next is 429 `too_many_pending` and nothing is stored. */
  pendingMax: 20,
} as const;

export const RETRIABLE_FAILURES: readonly DeliveryFailure[] = ["host_unreachable", "room_post_rate"];
export const retriable = (f: DeliveryFailure): boolean => RETRIABLE_FAILURES.includes(f);

export interface DeliveryState { readonly delivery: MessageDelivery; readonly failure?: DeliveryFailure }

/** What can happen to a post: the host's answer, the window passing, the mirror ending, the owner's Retry. */
export type DeliveryEvent =
  | { readonly kind: "answer"; readonly result: "accepted" | "room_post_rate" | "not_shared" }
  | { readonly kind: "window" }
  | { readonly kind: "mirror_ended" }
  | { readonly kind: "retry" };

/**
 * The one state machine, used by the server and by tests. A delivered post never changes (a late "not_shared" for a post the host
 * stored cannot un-store it); a failed one changes only by Retry, and only when its failure is retriable; an answer after the
 * window still counts, because the host did store it: failed(host_unreachable) + accepted -> delivered.
 */
export function nextDelivery(s: DeliveryState, e: DeliveryEvent): DeliveryState {
  if (s.delivery === "delivered") return s;
  if (e.kind === "answer" && e.result === "accepted") return { delivery: "delivered" };
  if (s.delivery === "pending") {
    if (e.kind === "answer") return { delivery: "failed", failure: e.result as DeliveryFailure };
    if (e.kind === "window") return { delivery: "failed", failure: "host_unreachable" };
    if (e.kind === "mirror_ended") return { delivery: "failed", failure: "mirror_ended" };
    return s;
  }
  // failed
  if (e.kind === "retry") return s.failure !== undefined && retriable(s.failure) ? { delivery: "pending" } : s;
  return s;
}

/**
 * What an `accepted` answer does when it arrives, given what this Orcie has for the post (lead's ruling 2026-12-16):
 * - pending, or failed (late): the post becomes delivered and the owner's agents in the mirror wake, as for a normal accept;
 * - already delivered (a repeat answer): nothing;
 * - deleted by the owner: audited only (`mirror.late_accept_after_delete`); no agent wakes and the post does not come back. The
 *   host keeps its copy: Delete removes this Orcie's line only.
 */
export type AcceptedEffect = "deliver_and_wake" | "audit_only" | "none";
export const acceptedEffect = (have: DeliveryState | "deleted"): AcceptedEffect =>
  have === "deleted" ? "audit_only" : have.delivery === "delivered" ? "none" : "deliver_and_wake";

/**
 * Who may see a line by its delivery (QA on a38a27de). The line is stored before the host has it, so only the owner's own views
 * show `pending` and `failed` lines. Members and viewers (message events and views), and every agent path (history, the memory
 * block, `recall`, `read_room`, search, wakes), get a line only once it is `delivered`; a line with no `delivery` (every local
 * message) is always visible. A deleted line is visible to nobody.
 */
export type DeliveryAudience = "owner" | "other";
export const deliveryVisible = (d: MessageDelivery | undefined, audience: DeliveryAudience): boolean =>
  d === undefined || d === "delivered" || audience === "owner";
