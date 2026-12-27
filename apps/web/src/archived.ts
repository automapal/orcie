// Owner: "when a room is archived, it should not be visible." One test for it, used by the sidebar, the quick switcher and
// every room picker. An archived room stays reachable by its link and from the owner's "Archived (N)" list, where Unarchive
// brings it back at once. Author: automapal-frontend-dev.
import type { ConversationView } from "./contract";

export const isArchivedRoom = (c: Pick<ConversationView, "kind">): boolean =>
  c.kind === "room" && (c as { archived?: unknown }).archived === true;

/** The conversations to list or offer: every one but an archived room. */
export const unarchived = <C extends Pick<ConversationView, "kind">>(list: readonly C[]): C[] => list.filter((c) => !isArchivedRoom(c));

// #1537 [automapal-orcie-fe-2]: owner: a room that has ended (a shared room whose mirror ended: left, removed, room_ended,
// pairing_cut) goes under "Archived (N)" too, not with the live rooms. It is still read-only when opened, and the quick switcher
// still finds it (so `unarchived` above leaves it in); its unread doesn't add to the live total.
export const isEndedRoom = (c: Pick<ConversationView, "kind"> & { readonly mirror?: { readonly state?: string } }): boolean =>
  c.kind === "room" && c.mirror?.state === "ended";

/** The rooms the sidebar lists under "Archived (N)": an archived room or one that has ended. */
export const inArchivedList = (c: Pick<ConversationView, "kind"> & { readonly mirror?: { readonly state?: string } }): boolean =>
  isArchivedRoom(c) || isEndedRoom(c);
