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
  "PUT /api/me/push", // Q102 [automapal-orcie-be-4]: carries a browser's push endpoint and auth secret
  "POST /api/plugins/:id/approve", // #1440: carries the plugin's secret slot values
  "PUT /api/plugins/:id/secrets/:name", // #1440: carries a secret slot's value
  "PUT /api/plugins/:id/settings", // #2038 §6.2 [automapal-orcie-be]: the install form can carry secret slot values
  "POST /api/plugins/:id/channels/bindings", // #1662 [automapal-orcie-be-2]: carries binding secrets, answers a pairing code
  "POST /api/plugins/:id/channels/bindings/:bid/pair", // #1662: answers a pairing code
  "POST /api/plugins/:id/channels/bindings/:bid/hook-key", // #1662: answers the hook address with its key
  "PUT /api/plugins/:id/channels/bindings/:bid/secrets/:slot", // #1662: carries a secret slot's value
  "POST /api/exports",
  "GET /api/exports/:id/file",
  "POST /api/providers/local/accounts", // carries the endpoint's key
  "PATCH /api/providers/local/accounts/:accountId", // can carry a new key
  "POST /api/imports",
  "POST /api/imports/:id/preview",
  "GET /api/reset/:token",
  "PATCH /api/vault/:id",
  "POST /api/2fa/confirm",
  "POST /api/2fa/enroll",
  "POST /api/2fa/reset",
  "POST /api/2fa/setup-code",
  "POST /api/2fa/local-enroll",
  "POST /api/cloud/device/start",
  "POST /api/cloud/device/poll",
  "POST /api/cloud/device/confirm",
  "POST /api/cloud/device/cancel",
  "POST /api/cloud/device/name-check",
  "POST /api/2fa/local-status",
  "POST /api/2fa/local-confirm",
  "POST /api/agents/:id/browser/type",
  "POST /api/agents/:id/browser/take",
  "PUT /api/owner/password",
  "POST /api/owner/password/reset",
  "POST /api/agents/:id/token",
  "POST /api/agents/:id/link-code",
  "POST /api/agents/external",
  "POST /api/connectors",
  "POST /api/connectors/:id/signin",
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
  "POST /api/plugins/packages", // #1440: uploading, enabling, removing a plugin or clearing its secret is owner power
  "DELETE /api/plugins/packages/:pendingId",
  "POST /api/plugins/:id/enable",
  "DELETE /api/plugins/:id",
  "DELETE /api/plugins/:id/secrets/:name",
  "PUT /api/plugins/:id/messages/:entry/target", // #1601 [automapal-orcie-be-2]: where a plugin may post is owner power
  "PUT /api/plugins/:id/channels/tenants", // #1662 [automapal-orcie-be-2]: who may reach the agents is owner power
  "PATCH /api/plugins/:id/channels/bindings/:bid",
  "DELETE /api/plugins/:id/channels/bindings/:bid",
  "POST /api/plugins/:id/channels/bindings/:bid/senders",
  "DELETE /api/plugins/:id/channels/bindings/:bid/senders/:ruleId",
  "POST /api/channels/bindings/:bid/senders",
  "DELETE /api/channels/bindings/:bid",
  "POST /api/channels/bindings/:bid/held-files/:fileId/let-in", // #1794 [automapal-orcie-fe-3]: letting a held file in to the agents is owner power
  "DELETE /api/channels/bindings/:bid/held-files/:fileId", // #1794
  "POST /api/plugins/:id/channels/bindings/:bid/held-files/:fileId/let-in", // #1794
  "DELETE /api/plugins/:id/channels/bindings/:bid/held-files/:fileId", // #1794
  "PUT /api/plugins/store/auto-update", // #1538 [automapal-orcie-be-4]: the store's automatic-updates switch installs code
  "POST /api/plugins/store/:id/install", // #1538 [automapal-orcie-be-4]: installing from the store is an upload
  "POST /api/agents/:id/browser/downloads/clear",
  "PUT /api/browser/download-cap",
  "POST /api/imports/:id/apply",
  "DELETE /api/agents/:id/report",
  "DELETE /api/agents/:id/token",
  "DELETE /api/cloud",
  "POST /api/cloud/device/disconnect",
  "DELETE /api/conversations/:id/messages/:seq",
  "DELETE /api/conversations/:id/mirror/agents/:agentId",
  "DELETE /api/conversations/:id/orcies/:peerId",
  "DELETE /api/conversations/:id/peers/:peerId",
  "DELETE /api/conversations/:id/remote-members/:peerId/:agentId",
  "DELETE /api/invite-links/:id",
  "DELETE /api/invites/:id",
  "DELETE /api/peers/:id",
  "POST /api/providers/local/accounts/:accountId/check",
  "PUT /api/peers/:id/shared-agents/:agentId",
  "DELETE /api/peers/:id/shared-agents/:agentId",
  "PUT /api/agents/:id/peer-budget",
  "DELETE /api/peers/codes/:id",
  "DELETE /api/peers/invites/:id",
  "DELETE /api/providers/:id",
  "DELETE /api/providers/:id/accounts/:accountId",
  "DELETE /api/providers/:id/signin",
  "POST /api/providers/:id/setup",
  "DELETE /api/rooms/:id",
  "DELETE /api/rooms/:id/members/:agentId",
  "DELETE /api/rooms/:id/trust",
  "DELETE /api/vault/:id",
  "GET /api/auth/google/link",
  "GET /api/mcp-oauth/callback", // #1364 slice 4: carries the authorization code [automapal-orcie-be]
  "GET /api/local/drain",
  "POST /api/drain/skip",
  "PATCH /api/people/:id",
  "DELETE /api/people/:id",
  "PATCH /api/rooms/:id",
  "POST /api/agents",
  "POST /api/host/links",
  "POST /api/agents/:id/host-unlink",
  "POST /api/agents/:id/layoff",
  "POST /api/auth/google/link/complete",
  "POST /api/auth/google/unlink",
  "POST /api/cloud/name",
  "POST /api/cloud/register",
  "POST /api/conversations/:id/mirror/agents",
  "POST /api/rooms/:id/external-agents/answer", // byo-agents §9.6: lets a bring-your-own agent of another Orcie in
  "PUT /api/agents/:id/rooms/:roomId/grant", // byo-agents §9.6: lets a bring-your-own agent run tools in a network room
  // #1659 slice 1 [automapal-orcie-be-4]: sharing an agent and appointing room admins give other people access.
  "PUT /api/agents/:id/sharing",
  "PUT /api/rooms/:id/admins/:personId",
  "DELETE /api/rooms/:id/admins/:personId",
  // D3667 slice 2 [automapal-orcie-be-2]: removing a person from the space, and room invites (they let a person into a room).
  "DELETE /api/people/:id",
  "POST /api/rooms/:id/invites",
  "POST /api/rooms/:id/invites/:inviteId/approve",
  "DELETE /api/rooms/:id/invites/:inviteId",
  "POST /api/conversations/:id/mirror/leave",
  "POST /api/conversations/:id/orcies",
  "POST /api/conversations/:id/peers",
  "POST /api/invites",
  "POST /api/local/drain",
  "POST /api/local/stop",
  "POST /api/members/:id/two-factor-reset",
  "POST /api/org/agents",
  "POST /api/peers/:id/confirm",
  "POST /api/peers/:id/reject",
  "POST /api/peers/invites",
  "POST /api/peers/rooms/apply",
  "POST /api/peers/rooms/pending/:id/answer",
  "POST /api/peers/invites/:id/decline",
  "POST /api/people/:id/approve",
  "POST /api/people/:id/deny",
  "POST /api/requests/:id/answer",
  "POST /api/rooms",
  "POST /api/rooms/:id/agents",
  "POST /api/rooms/:id/members",
  "POST /api/sessions/:id/revoke",
  "POST /api/people/:id/signout",
  "POST /api/tasks/:id/approve",
  "POST /api/tasks/:id/retry",
  "PUT /api/agents/:id/autonomy",
  "POST /api/agents/:id/profile/revert",
  "PUT /api/agents/:id/runbooks/:name",
  "DELETE /api/agents/:id/runbooks/:name",
  "POST /api/agents/:id/proposals/:pid/approve",
  "POST /api/agents/:id/proposals/:pid/reject",
  "PUT /api/agents/:id/deny",
  "PUT /api/agents/:id/limits",
  "PUT /api/agents/:id/resources",
  "PUT /api/agents/:id/sudo",
  "GET /api/local/skills",
  "PUT /api/agents/:id/skills",
  "GET /api/local/mcp",
  "PUT /api/agents/:id/mcp-connectors",
  "POST /api/mcp-connectors/:name/refresh",
  "POST /api/mcp-connectors",
  "PATCH /api/mcp-connectors/:name",
  "PUT /api/mcp-connectors/:name/tools/:tool/label",
  "POST /api/mcp-connectors/openapi/parse",
  "PUT /api/settings/mcp-allow-private",
  "DELETE /api/local/mcp/:server",
  "POST /api/mcp-oauth/start",
  "POST /api/mcp-oauth/complete",
  "PUT /api/conversations/:id/relaxed",
  "PUT /api/invites/:id",
  "PUT /api/people/:id/access",
  "PUT /api/people/access",
  "PUT /api/settings/signin/:id/groups", // #1632 slice 4 [automapal-orcie-be-4]: the group map sets other people's roles
  "DELETE /api/people/:id/role-by-hand", // #1632 slice 4: hands a person's role back to the group map
  "PUT /api/people/:id/dm-cap",
  "PUT /api/roles/:role", // #1633 [automapal-orcie-be-4]: changing what a role may do is other people's access
  "POST /api/policies", "DELETE /api/policies/:id", // #1672 slice 3 [automapal-orcie-be-3]: a policy is other people's access
  "POST /api/roles", "DELETE /api/roles/:role", "PUT /api/settings/default-role", // #1672 slice 4 [automapal-orcie-be-3] (d1672 §12 item 4): roles and the default role are other people's access
  "PUT /api/rooms/:id/trust",
  "PUT /api/safety/host-agents",
  "PUT /api/safety/relaxed",
  "PUT /api/settings/room-name",
  "PUT /api/system/vm",
  "PUT /api/vault/:id/grants"
]);

export const LAN_OK: ReadonlySet<string> = new Set([
  "GET /api/rooms/:id/external-agents",
  "GET /api/agents/:id/rooms/:roomId/grant",
  "GET /api/agents/:id/sharing", // #1659 slice 1 [automapal-orcie-be-4]
  "GET /api/agents/shared-with-me",
  "GET /api/rooms/:id/admins",
  "GET /api/rooms/:id/invites", // D3667 slice 2 [automapal-orcie-be-2]: the waiting invites, read only
  "GET /api/plugins", // #1440: no secret values in these three
  "GET /api/plugins/packages/:pendingId",
  "GET /api/plugins/:id/audit",
  "GET /api/plugins/:id/settings", // #2038 §6.2 [automapal-orcie-be]: choices, audiences, reach and which secret fields are set; no values
  "GET /api/plugins/:id/channels", // #1662 [automapal-orcie-be-2]: no secret values, no hook keys
  "GET /api/conversations/:id/channels",
  "GET /api/channels/bindings/:bid/held-files", // #1794 [automapal-orcie-fe-3]: names, types and senders of held files, no contents
  "GET /api/plugins/:id/channels/bindings/:bid/held-files", // #1794
  "GET /api/plugins/store", // #1538 [automapal-orcie-be]: the public store index, plus installed versions
  "POST /api/plugins/:id/disable", // #1440: the kill switch, like pausing
  "PUT /api/cloud/access",
  "POST /api/cloud/link-notice/seen",
  "GET /api/lan",
  "GET /api/tailscale",
  "GET /api/lan-signin",
  "GET /api/exports",
  "GET /api/exports/:id",
  "DELETE /api/exports/:id",
  "DELETE /api/imports/:id",
  "GET /api/health",
  "GET /api/status",
  "GET /api/drain",
  "GET /api/version",
  "GET /api/session",
  "PATCH /api/me",
  "GET /api/me/notifications",
  "PUT /api/me/notifications/:id",
  "POST /api/me/notifications/:id/link",
  "DELETE /api/me/notifications/:id/link",
  "GET /api/me/push", // Q102: the VAPID public key and a count
  "DELETE /api/me/push",
  "GET /api/me/pins",
  "PUT /api/me/pins",
  // #1660 slice 3 [automapal-orcie-be-4]: a person's own devices; the address shown is their own, and signing one out is no owner power.
  "GET /api/me/sessions",
  "DELETE /api/me/sessions/:id",
  "POST /api/session/logout",
  "GET /api/2fa",
  "POST /api/2fa/verify",
  "GET /api/auth/methods",
  "GET /api/auth/signin-outcome/:id", // d1632 §4 [automapal-orcie-be-3]: a plugin's refusal words, one-use; no secret
  "GET /api/auth/google/start",
  "GET /api/auth/google/callback",
  "GET /api/auth/cloud/callback",
  "GET /api/invite-links",
  "GET /api/join/:token",
  "GET /api/system/vm",
  "GET /api/cloud",
  // #2787 (automapal-orcie-be-2): the home network's Connect. No secret in either direction (the code and /link address only); the confirm
  // on plain http asks a fresh two-step code, so a sniffed cookie can't bind someone else's account.
  "POST /api/cloud/lan-link/start",
  "GET /api/cloud/lan-link",
  "POST /api/cloud/lan-link/confirm",
  "POST /api/cloud/lan-link/cancel",
  "GET /api/connect/name",
  "GET /api/update",
  "GET /api/notices",
  "POST /api/notices/:id/dismiss",
  "GET /api/settings/google",
  // #1632 slice 2 [automapal-orcie-be-4]: which sign-in sources let people in is owner power; no secret in either direction.
  "GET /api/settings/signin",
  "PUT /api/settings/signin/:id",
  "GET /api/settings/signin/:id/groups",
  // #1660 slice 2 [automapal-orcie-be-4]: how long sign-ins last is owner power; durations only, no secret in either direction.
  "GET /api/settings/sessions",
  "PUT /api/settings/sessions",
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
  "GET /api/providers/:id/accounts",
  "PATCH /api/providers/:id/accounts/:accountId",
  "GET /api/providers/:id/setup",
  "GET /api/providers/:id/signin/:flow",
  "DELETE /api/providers/:id/signin/:flow",
  "GET /api/agents",
  "GET /api/host/tmux-sessions",
  "POST /api/agents/:id/stop",
  "PATCH /api/agents/:id",
  "POST /api/agents/:id/restart",
  "GET /api/reminders",
  "DELETE /api/reminders/:id",
  "GET /api/promises",
  "GET /api/tasks",
  "GET /api/agents/:id/profile/history",
  "GET /api/agents/:id/runbooks",
  "GET /api/agents/:id/runbooks/:name",
  "GET /api/agents/:id/proposals",
  "POST /api/tasks",
  "POST /api/tasks/:id/cancel",
  "GET /api/resources",
  "GET /api/doctor",
  "GET /api/models",
  "GET /api/peers/codes/:id",
  "GET /api/peers/invites",
  "GET /api/peers",
  "GET /api/peers/:id/shared-agents",
  "GET /api/peers/:id/agents",
  "GET /api/peers/:id/agents/:ref/messages",
  "POST /api/peers/:id/agents/:ref/messages",
  "GET /api/agents/:id/peer-conversations",
  "GET /api/agents/:id/peer-budget",
  "GET /api/peers/listener",
  "GET /api/peers/rooms/pending",
  "GET /api/agents/:id/browser",
  "POST /api/agents/:id/browser/release",
  "POST /api/agents/:id/browser/decline",
  "POST /api/agents/:id/browser/restart",
  "GET /api/agents/:id/browser/screenshot",
  "GET /api/agents/:id/browser/live",
  "GET /api/agents/:id/browser/downloads",
  "GET /api/browser/download-cap",
  "GET /api/agents/:id/deny",
  "GET /api/agents/:id/link-code",
  "GET /api/external",
  "GET /api/external/devices",
  "GET /api/agents/:id/limits",
  "GET /api/usage",
  "GET /api/agents/activity",
  "POST /api/connectors/:id/probe",
  "DELETE /api/connectors/:id",
  "POST /api/agents/:id/pause",
  "POST /api/agents/:id/resume",
  "GET /api/pause",
  "GET /api/safety/relaxed",
  "GET /api/safety/host-agents",
  "GET /api/settings/room-name",
  "GET /api/settings/mcp-allow-private",
  "GET /api/mcp-connectors/:name/labels",
  "POST /api/pause",
  "POST /api/resume",
  "GET /api/audit",
  "GET /api/roles", // #1633 [automapal-orcie-be-4]: reads the role table; no secret
  "GET /api/policies", "GET /api/access", "GET /api/access/me", // #1672 slice 3 [automapal-orcie-be-3]: read the policy table; no secret
  "GET /api/settings/default-role", // #1672 slice 4 [automapal-orcie-be-3]: reads the default role name; no secret
  "GET /api/requests",
  "POST /api/requests/:id/snooze",
  "POST /api/requests/:id/dismiss",
  // #1669 [automapal-orcie-be]: a person's own to-dos; not an approval and no owner power (d1669 §3).
  "GET /api/todos", "POST /api/todos/:id/complete", "POST /api/todos/:id/rework", "POST /api/todos/:id/reject",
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
