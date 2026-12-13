import type { NoticeCode } from "./contract";

// A platform notice is a stored system message. The client ignores the server's text and shows
// its own fixed text for the code, which is also where translations will hook in.
export const NOTICE_TEXT: Readonly<Record<NoticeCode, string>> = {
  "paused-fan-out": "Replies are paused here to stop agents answering each other in a loop.",
  "agent-failed": "An agent could not finish its turn.",
  "approval-expired": "An approval request expired.",
  "budget-stop": "An agent stopped because its budget ran out.",
  "agent-unavailable": "An agent is unavailable right now.",
  "provider_signed_out": "An agent could not answer because its AI provider is signed out. Sign in again in Settings.",
  "agent-container-down": "An agent could not answer because its container isn't running.",
  "provider-limit": "An agent could not answer because its AI provider's usage limit was reached. Try again later.",
  "guest-tools-refused": "An agent can't use its tools in another Orcie's shared room. Ask it in your own Orcie.",
};
export const GENERIC_NOTICE = "A system notice.";

/** What a system message says. The owner reads the server's own words (a reminder, a failed turn's reason, a model change:
 * text the server wrote, shown as plain text); a member, or a message with no text, gets the fixed text for its code. */
export function systemText(m: { noticeCode?: string | undefined; text?: string | undefined }, isOwner: boolean): string {
  const t = typeof m.text === "string" ? m.text.trim() : "";
  return isOwner && t !== "" ? t : noticeText(m.noticeCode);
}

export function noticeText(code: string | undefined): string {
  if (code !== undefined && Object.prototype.hasOwnProperty.call(NOTICE_TEXT, code)) return NOTICE_TEXT[code as NoticeCode];
  return GENERIC_NOTICE;
}
