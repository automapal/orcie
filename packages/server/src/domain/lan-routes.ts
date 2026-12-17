// D136: how each route behaves on the LAN listener (plain http, anyone on the network can read the traffic). One table, one class per
// route; a test fails for a route in the registry that is in none of the three sets, so a new route can't reach the LAN unclassified.
//   secret - sends or shows a secret, or lets the owner type one into the live browser (taking control; a passphrase, a password, a token, a TOTP secret or recovery code): refused,
//            `needs_encrypted_connection`. The two-step code at sign-in (POST /api/2fa/verify) and the one-time sign-in link are the
//            sign-in itself and are in OK.
//   power  - an owner-power action (sudo, relaxed, approvals, grants, hiring, retiring, deleting, trust, remote access, other people's
//            access): refused, `lan_owner_power`. A sniffed cookie can read and chat; it cannot escalate.
//   ok     - everything else (reading, chatting, pausing and resuming, the browser live view).
// Author: automapal-backend-dev-2.

export const LAN_SECRET: ReadonlySet<string> = new Set([
  "GET /api/reset/:token",
  "PATCH /api/vault/:id",
  "POST /api/2fa/confirm",
  "POST /api/2fa/enroll",
  "POST /api/2fa/reset",
  "POST /api/2fa/setup-code",
  "POST /api/agents/:id/browser/type",
  "POST /api/agents/:id/browser/take",
  "POST /api/agents/:id/token",
  "POST /api/agents/external",
  "POST /api/auth/password",
  "POST /api/invite-links",
  "POST /api/join/:token/password",
  "POST /api/members/:id/password-reset",
  "POST /api/peers/accept",
  "POST /api/peers/codes",
  "POST /api/peers/invites/:id/accept",
  "POST /api/providers/:id/signin",
  "POST /api/reset/:token",
  "POST /api/vault",
  "PUT /api/me/password",
  "PUT /api/providers/:id",
  "PUT /api/providers/:id/signin",
  "PUT /api/settings/google"
]);

export const LAN_POWER: ReadonlySet<string> = new Set([
  "DELETE /api/agents/:id/report",
  "DELETE /api/agents/:id/token",
  "DELETE /api/cloud",
  "DELETE /api/conversations/:id/messages/:seq",
  "DELETE /api/conversations/:id/mirror/agents/:agentId",
  "DELETE /api/conversations/:id/peers/:peerId",
  "DELETE /api/conversations/:id/remote-members/:peerId/:agentId",
  "DELETE /api/invite-links/:id",
  "DELETE /api/invites/:id",
  "DELETE /api/peers/:id",
  "DELETE /api/peers/codes/:id",
  "DELETE /api/peers/invites/:id",
  "DELETE /api/providers/:id",
  "DELETE /api/providers/:id/signin",
  "DELETE /api/rooms/:id/members/:agentId",
  "DELETE /api/rooms/:id/trust",
  "DELETE /api/vault/:id",
  "GET /api/auth/google/link",
  "PATCH /api/people/:id",
  "PATCH /api/rooms/:id",
  "POST /api/agents",
  "POST /api/agents/:id/layoff",
  "POST /api/auth/google/link/complete",
  "POST /api/auth/google/unlink",
  "POST /api/cloud/name",
  "POST /api/cloud/register",
  "POST /api/conversations/:id/mirror/agents",
  "POST /api/conversations/:id/mirror/leave",
  "POST /api/conversations/:id/peers",
  "POST /api/invites",
  "POST /api/local/stop",
  "POST /api/members/:id/two-factor-reset",
  "POST /api/org/agents",
  "POST /api/peers/:id/confirm",
  "POST /api/peers/:id/reject",
  "POST /api/peers/invites",
  "POST /api/peers/invites/:id/decline",
  "POST /api/people/:id/approve",
  "POST /api/people/:id/deny",
  "POST /api/requests/:id/answer",
  "POST /api/rooms",
  "POST /api/rooms/:id/agents",
  "POST /api/rooms/:id/members",
  "POST /api/sessions/:id/revoke",
  "POST /api/tasks/:id/approve",
  "POST /api/tasks/:id/retry",
  "PUT /api/agents/:id/autonomy",
  "PUT /api/agents/:id/deny",
  "PUT /api/agents/:id/limits",
  "PUT /api/agents/:id/resources",
  "PUT /api/agents/:id/sudo",
  "PUT /api/conversations/:id/relaxed",
  "PUT /api/invites/:id",
  "PUT /api/people/:id/access",
  "PUT /api/people/:id/dm-cap",
  "PUT /api/rooms/:id/trust",
  "PUT /api/safety/host-agents",
  "PUT /api/safety/relaxed",
  "PUT /api/settings/room-name",
  "PUT /api/system/vm",
  "PUT /api/vault/:id/grants"
]);

export const LAN_OK: ReadonlySet<string> = new Set([
  "GET /api/health",
  "GET /api/status",
  "GET /api/version",
  "GET /api/session",
  "POST /api/session/logout",
  "GET /api/2fa",
  "POST /api/2fa/verify",
  "GET /api/auth/methods",
  "GET /api/auth/google/start",
  "GET /api/auth/google/callback",
  "GET /api/auth/cloud/callback",
  "GET /api/invite-links",
  "GET /api/join/:token",
  "GET /api/system/vm",
  "GET /api/cloud",
  "GET /api/connect/name",
  "GET /api/update",
  "GET /api/notices",
  "POST /api/notices/:id/dismiss",
  "GET /api/settings/google",
  "GET /api/vault",
  "GET /api/people",
  "GET /api/people/requests",
  "GET /api/invites",
  "GET /api/sessions",
  "GET /api/events",
  "GET /api/conversations",
  "GET /api/org",
  "PATCH /api/org/agents/:id",
  "GET /api/conversations/:id",
  "GET /api/conversations/:id/messages",
  "POST /api/conversations/:id/messages",
  "GET /api/conversations/:id/threads/:seq",
  "GET /api/conversations/:id/hire-plan",
  "GET /api/search",
  "GET /api/providers",
  "GET /api/providers/:id/signin/:flow",
  "DELETE /api/providers/:id/signin/:flow",
  "GET /api/agents",
  "POST /api/agents/:id/stop",
  "PATCH /api/agents/:id",
  "POST /api/agents/:id/restart",
  "GET /api/reminders",
  "DELETE /api/reminders/:id",
  "GET /api/promises",
  "GET /api/tasks",
  "POST /api/tasks",
  "POST /api/tasks/:id/cancel",
  "GET /api/resources",
  "GET /api/doctor",
  "GET /api/models",
  "GET /api/peers/codes/:id",
  "GET /api/peers/invites",
  "GET /api/peers",
  "GET /api/peers/listener",
  "GET /api/agents/:id/browser",
  "POST /api/agents/:id/browser/release",
  "POST /api/agents/:id/browser/restart",
  "GET /api/agents/:id/browser/screenshot",
  "GET /api/agents/:id/browser/live",
  "GET /api/agents/:id/deny",
  "GET /api/external",
  "GET /api/agents/:id/limits",
  "GET /api/usage",
  "POST /api/agents/:id/pause",
  "POST /api/agents/:id/resume",
  "GET /api/pause",
  "GET /api/safety/relaxed",
  "GET /api/safety/host-agents",
  "GET /api/settings/room-name",
  "POST /api/pause",
  "POST /api/resume",
  "GET /api/audit",
  "GET /api/requests",
  "POST /api/requests/:id/snooze",
  "POST /api/requests/:id/dismiss",
  "GET /api/activity",
  "GET /api/activity/:id/detail",
  "POST /api/files",
  "GET /api/files/:id"
]);

export type LanClass = "ok" | "secret" | "power" | "unclassified";
export const lanClassOf = (method: string, pattern: string): LanClass => {
  const k = `${method} ${pattern}`;
  return LAN_SECRET.has(k) ? "secret" : LAN_POWER.has(k) ? "power" : LAN_OK.has(k) ? "ok" : "unclassified";
};

export interface LanRefusal { readonly status: number; readonly code: "needs_encrypted_connection" | "lan_owner_power" | "lan_owner_only" }
/**
 * What the LAN listener answers instead of running a route, or undefined to run it. `person` is the signed-in person, if any: only the
 * install's owners (the first owner and co-owners) may use this listener at all; anyone else is `lan_owner_only` (a signed-out request
 * for a public sign-in route passes, so the owner can sign in). An unclassified route is refused as a secret (fail closed).
 */
export function lanRefusal(method: string, pattern: string, person: { readonly role: string } | undefined): LanRefusal | undefined {
  const c = lanClassOf(method, pattern);
  if (c === "secret" || c === "unclassified") return { status: 403, code: "needs_encrypted_connection" };
  if (c === "power") return { status: 403, code: "lan_owner_power" };
  if (person && person.role !== "owner") return { status: 403, code: "lan_owner_only" };
  return undefined;
}
