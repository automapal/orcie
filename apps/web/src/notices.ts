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
};
export const GENERIC_NOTICE = "A system notice.";

export function noticeText(code: string | undefined): string {
  if (code !== undefined && Object.prototype.hasOwnProperty.call(NOTICE_TEXT, code)) return NOTICE_TEXT[code as NoticeCode];
  return GENERIC_NOTICE;
}
