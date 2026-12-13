// D110: why a Connect (the cloud link that also links the owner's Google account) did not finish. GET /api/cloud carries one of
// these as `connectError`; the web shows `connectErrorText` for it, so each refusal says why and what the owner can do.
export const CONNECT_ERROR_CODES = [
  "request_expired", "refused", "name_taken", "token_stale", "token_invalid", "email_unverified",
  "owner_linked_elsewhere", "google_account_is_member", "google_account_disabled",
] as const;
export type ConnectErrorCode = (typeof CONNECT_ERROR_CODES)[number];

export function connectErrorText(code: string | undefined): string {
  switch (code) {
    case "request_expired": return "The approval took too long. Press Connect again.";
    case "refused": return "The cloud refused the connection. Press Connect to try again.";
    case "name_taken": return "That name was taken while you were approving. Pick another name and press Connect.";
    case "token_stale": return "Google's sign-in came back too late, or this computer's clock is off. Check the clock and press Connect again.";
    case "token_invalid": return "Google's sign-in didn't check out. Press Connect again.";
    case "email_unverified": return "That Google account's email isn't verified. Verify it with Google, or use another account.";
    case "owner_linked_elsewhere": return "This Orcie is already linked to a different Google account. Approve with that account, or unlink it first in Settings.";
    case "google_account_is_member": return "That Google account is a member of this Orcie. Remove it in People first, or approve with another account.";
    case "google_account_disabled": return "That Google account is blocked on this Orcie. Remove it in People first, or approve with another account.";
    default: return code ? "Connecting didn't finish. Press Connect to try again." : "";
  }
}
