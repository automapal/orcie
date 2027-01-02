// Q202 [automapal-orcie-fe-2]: a sender the server marks with a code (a removed person, Q187) is named in this app's language;
// any other sender keeps the name the server sent. Call from a component that uses useT(), so a language change re-renders it.
import type { MessageView, SenderCode } from "./contract";
import { t } from "./i18n";

const codeWords = (code: unknown): string | undefined => (code === ("removed_person" satisfies SenderCode) ? t("sender.removedPerson") : undefined);

/** The author of a message as shown: the translated words for `senderCode`, else `senderName`. */
export const senderLabel = (m: Pick<MessageView, "senderName" | "senderCode">): string => codeWords(m.senderCode) ?? m.senderName;

/** The member a member DM belongs to (D116), or the translated words for `member.code`. */
export const memberLabelOf = (member: { name?: unknown; code?: unknown } | undefined): string | undefined => {
  const coded = codeWords(member?.code);
  if (coded !== undefined) return coded;
  return typeof member?.name === "string" && member.name.length > 0 ? member.name : undefined;
};
