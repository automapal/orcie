// Owner: "when a room is archived, it should not be visible." One test for it, used by the sidebar, the quick switcher and
// every room picker. An archived room stays reachable by its link and from the owner's "Archived (N)" list, where Unarchive
// brings it back at once. Author: automapal-frontend-dev.
import type { ConversationView } from "./contract";

export const isArchivedRoom = (c: Pick<ConversationView, "kind">): boolean =>
  c.kind === "room" && (c as { archived?: unknown }).archived === true;

/** The conversations to list or offer: every one but an archived room. */
export const unarchived = <C extends Pick<ConversationView, "kind">>(list: readonly C[]): C[] => list.filter((c) => !isArchivedRoom(c));
