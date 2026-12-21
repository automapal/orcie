import type { NoticeCode } from "./contract";
import { t, type TKey } from "./i18n";
import { reasonText, signedOutAccountText } from "./noticeReason";

// A platform notice is a stored system message. The client ignores the server's text and shows
// its own fixed text for the code, which is also where translations will hook in.
const NOTICE_CODES: readonly NoticeCode[] = ["paused-fan-out", "agent-failed", "approval-expired", "budget-stop", "agent-unavailable", "provider_signed_out", "agent-container-down", "provider-limit", "guest-tools-refused"];
// D140: each entry reads the catalog in the current language when it is read (getters, as PASSWORD_TEXT).
export const NOTICE_TEXT: Readonly<Record<NoticeCode, string>> = Object.defineProperties({} as Record<NoticeCode, string>,
  Object.fromEntries(NOTICE_CODES.map((c) => [c, { enumerable: true, get: () => t(`notice.${c}` as TKey) }])));
export const GENERIC_NOTICE_KEY = "notice.generic" satisfies TKey;
/** English, for tests and logs; the screen uses noticeText(). */
export const GENERIC_NOTICE = t(GENERIC_NOTICE_KEY, undefined, "en");

/** What a system message says. The owner reads the server's own words (a reminder, a failed turn's reason, a model change:
 * text the server wrote, shown as plain text), in another language built from its #183 reason and params when they fit; a
 * member, or a message with no text, gets the fixed text for its code. */
export function systemText(m: { noticeCode?: string | undefined; text?: string | undefined; noticeReason?: unknown; noticeParams?: unknown }, isOwner: boolean, account?: string): string {
  const t = typeof m.text === "string" ? m.text.trim() : "";
  const withAccount = isOwner ? signedOutAccountText(m, account) : undefined;
  if (withAccount !== undefined) return withAccount;
  return isOwner && t !== "" ? reasonText(m) ?? t : noticeText(m.noticeCode);
}

export function noticeText(code: string | undefined): string {
  if (code !== undefined && Object.prototype.hasOwnProperty.call(NOTICE_TEXT, code)) return NOTICE_TEXT[code as NoticeCode];
  return t(GENERIC_NOTICE_KEY);
}
