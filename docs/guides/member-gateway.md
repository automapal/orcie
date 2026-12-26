# [Codex] Optional local member gateway

An operator can let a trusted service authenticate its own users and use the room message endpoints as distinct members. The default gateway has no new public listener or login session. Leave `ORCIE_MEMBER_GATEWAYS_FILE` unset to disable this adapter.

Point the variable at a protected JSON file containing an array. Each entry has a unique stable `id`, a unique `tokenHash` (lowercase SHA-256 hex of the bearer string), a nonempty `rooms` array of local room IDs, and a boolean `post`. Generate at least 32 random bytes per service, encode as unpadded base64url, and give only the service the bearer string. Reload by restarting the server.

Use a direct loopback connection without forwarding headers, browser headers or cookies. Only GET and optionally POST on `/api/conversations/:id/messages` are supported. Send the bearer via Authorization. Supply `x-orcie-subject` (opaque stable identifier, 1–128 base64url characters) and `x-orcie-display` (unpadded base64url of the UTF-8 display name). Use normal text message bodies and stable client message IDs for retries.

The service authenticates the user, enforces its tenant and user policies, and can assert **any** subject within its namespace. It can provision an unlimited number of members. Treat it as a trusted issuer. Never expose these headers through a reverse proxy. Use a different issuer and room list for each trust boundary. Do not reuse an issuer ID across tenants.

First use provisions a new approved member and grants the configured rooms. Existing people are never linked by email or display name. Subsequent requests respect both the service allowlist and live member permissions. Adding a room requires granting it separately to existing members. Removing a room or disabling the adapter blocks future delegated access but preserves the member and history. Suspend the person to revoke access. Remove a compromised service from configuration, restart and review the membership list. This default mode does not grant browser sign-in, an owner credential or agent control.

## Optional local browser sign-in

Adding a login object with an integer port and a display label to one writable gateway enables an additional trust grant. Only use it with a trusted loopback service on the same machine. The login page links to its /native endpoint. The gateway must authenticate its own user before requesting a session. The local service and server share the browser cookie host, so all local listeners must be trusted.

POST /api/member-gateway/offer with the same bearer and identity headers plus x-orcie-rooms (comma-separated room IDs). Transfer the returned ticket to the browser only in a short-lived HttpOnly cookie named orcie_handoff with path /api/member-gateway/enter and redirect to that path on the local server. Never log tickets. Each ticket lasts one minute and can be redeemed once. By default only approved members without additional direct agent or out-of-scope room grants are eligible. This issues a normal member session with access to the full member UI, beyond the two message routes. Owner elevation and password or federated linking invalidate access. Sessions expire after at most eight hours or on restart. POST /api/member-gateway/revoke with the same identity headers to cancel outstanding tickets and sessions on logout, access change or suspension.

[Codex] Optional activity summaries

A login issuer can additionally opt in with `"activity":true`. GET /api/member-gateway/activity uses the same bearer, identity and room headers as offer and the same eligibility checks. It returns the member's personId, task summaries for the agents they manage, and open non-password request summaries for those agents in visible, granted rooms. It never grants management through room membership. Tasks are agent-scoped and may originate outside the listed rooms, so only grant this to a trusted personal client. No session, decision capability, task body, request details or results are returned. With the option omitted the route is disabled.

[Codex] Optional native grants

A trusted login issuer can separately opt in with `"nativeGrants":true`. The browser session may then use the member's own direct agent grants and native rooms outside the gateway's list. At least one authorized gateway room is still required. A grant inside that list but outside the current asserted scope blocks sign-in. Delegated message endpoints retain their strict room list. Only use this option when the issuer is trusted to authenticate the entire native member account. This does not grant an owner session or create any extra resource grants.

[Codex] Optional local member roles

Set `ORCIE_MEMBER_ROLES=1` and restart to enable the local role editor. By default both the API and the extra navigation are absent. The first owner uses Roles and permissions to create, edit and assign one preset per approved member. The initial signup policy is Orcie default, which leaves the original management and hiring rules in place. Changing the signup policy leaves existing assignments in place. The Employee preset starts with all six member operations enabled. A member assigned a custom preset sees My workspace. Role edits affect subsequent requests. Reload to refresh menus.

* Create rooms with your own or managed agents. Owners continue to grant room access to other people.
* Hire the first built-in agent or hire more through the existing org route. The default provider, quota and readiness checks still apply.
* Register an external agent. Its credential is returned once. Replacing it requires registration and management permissions.
* Manage your own eligible agents, including editing built-in profiles and revoking your own external agent tokens.
* Share direct chat with another approved member. You may withdraw shares you granted. Native owners can also remove access in People.
* Manage assigned agents subject to the existing reporting relationships. A role alone never assigns an agent.

The site owner's platform, provider account, secret and system controls stay on their existing owner-only paths. Member presets do not lift read-only or viewer restrictions. Role changes do not undo earlier room or DM grants, revoke issued external credentials, or remove reporting relationships. Review these separately when offboarding. Reverting to Orcie default or disabling the opt-in restores native manager rules for existing relationships. The settings and share attribution are workspace-scoped tables in orcie.db. Back up the database with the native workspace.

Author: Codex
