// D98 owner API (backend-dev): what the owner's page sees of an Orcie-to-Orcie invite, and how the store's refusals answer.
// The pairing record (PairingStore, orcie-backend-dev) keeps the protocol state. This module is the second guard on what leaves
// the instance: a fresh object with only the agreed fields, so a fingerprint, key, nonce or Google address in the record never
// reaches the page; a sender never sees `declined` (or any state outside the sender's list); `code` only in state `code`.
import { InviteError, type InviteErrorCode, type InviteReceiverState, type InviteSenderState, type InviteView } from "../ports.js";

const SENDER: readonly InviteSenderState[] = ["waiting", "code", "paired", "not_accepted", "failed", "cancelled"];
const RECEIVER: readonly InviteReceiverState[] = ["code", "confirming", "paired", "failed", "declined"];
const CODE = /^\d{6}$/;

/** The owner's view of one invite. Anything else the record holds is left behind. */
export function ownerInviteView(v: InviteView, now: Date): InviteView {
  const expiresAt = typeof v.expiresAt === "string" && !Number.isNaN(Date.parse(v.expiresAt)) ? new Date(Date.parse(v.expiresAt)).toISOString() : undefined;
  const base = { id: String(v.id), name: String(v.name), ...(expiresAt !== undefined ? { expiresAt } : {}) };
  if (v.direction === "out") {
    // A decline (or anything the sender may not see) reads as still waiting until the invite's time is up, then as not accepted.
    const state: InviteSenderState = (SENDER as readonly string[]).includes(v.state)
      ? v.state as InviteSenderState
      : expiresAt !== undefined && Date.parse(expiresAt) <= now.getTime() ? "not_accepted" : "waiting";
    return { ...base, direction: "out", state, ...(state === "code" && typeof v.code === "string" && CODE.test(v.code) ? { code: v.code } : {}) };
  }
  const state: InviteReceiverState = (RECEIVER as readonly string[]).includes(v.state) ? v.state as InviteReceiverState : "failed";
  return { ...base, direction: "in", state, ...(state === "code" && typeof v.code === "string" && CODE.test(v.code) ? { code: v.code } : {}) };
}

/** The `invites` event's count: incoming invites showing their code, waiting for the owner. */
export function invitesWaiting(list: readonly InviteView[]): number {
  return list.filter((v) => v.direction === "in" && v.state === "code").length;
}

const STATUS: Readonly<Record<InviteErrorCode, number>> = {
  name_unknown: 404, self_invite: 400, already_open: 409, invite_blocked: 409, invite_ended: 409, rate_limited: 429, cloud_unreachable: 502, no_name: 409,
};

/** A store refusal as the owner API answers it. A code outside the agreed eight, or any other failure, is `cloud_unreachable`. */
export function inviteRefusal(e: unknown): { status: number; code: InviteErrorCode } {
  if (e instanceof InviteError && Object.prototype.hasOwnProperty.call(STATUS, e.code)) return { status: STATUS[e.code], code: e.code };
  return { status: 502, code: "cloud_unreachable" };
}
