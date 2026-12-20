// D111: two agents with one name in a shared room, ours and another Orcie's. A plain @name means ours; @name@<org> names
// theirs. The server decides who is woken; the page only offers both in the @ list and labels both sides' posts.
import type { MessageView } from "./contract";
import type { Mentionable } from "./mentions";
import { t } from "./i18n";

/** Names compare as the server compares them: trimmed, spaces collapsed, NFC, case-folded. */
export const nameKey = (s: string): string => s.trim().replace(/\s+/g, " ").normalize("NFC").toLowerCase();

/** The names both sides use in this room, as keys. */
export function clashKeys(ours: readonly string[], theirs: readonly string[]): Set<string> {
  const mine = new Set(ours.map(nameKey));
  return new Set(theirs.map(nameKey).filter((k) => mine.has(k)));
}

/** Another Orcie's agent in the @ list: `@name@<org>` when one of ours has the name, else a plain `@name`. */
export function remoteMentionable(id: string, name: string, org: string, clash: ReadonlySet<string>): Mentionable {
  const clashing = clash.has(nameKey(name));
  return { id, name, role: t("mention.from", { org }), ...(clashing ? { insert: `${name}@${org}` } : {}) };
}

/** The org label to show beside one of our own agents' posts: only in a room with a clash, only for a clashing name. */
export function ownOrgOf(m: Pick<MessageView, "senderRole" | "senderName" | "senderOrg">, selfOrg: string | undefined, clash: ReadonlySet<string>): string | undefined {
  return selfOrg && m.senderRole === "agent" && !m.senderOrg && clash.has(nameKey(m.senderName)) ? selfOrg : undefined;
}
