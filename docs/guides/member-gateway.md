# [Codex] Optional local member gateway

An operator can let a trusted service authenticate its own users and use the room message endpoints as distinct members. There is no new public listener or login session. Leave `ORCIE_MEMBER_GATEWAYS_FILE` unset to disable this adapter.

Point the variable at a protected JSON file containing an array. Each entry has a unique stable `id`, a unique `tokenHash` (lowercase SHA-256 hex of the bearer string), a nonempty `rooms` array of local room IDs, and a boolean `post`. Generate at least 32 random bytes per service, encode as unpadded base64url, and give only the service the bearer string. Reload by restarting the server.

Use a direct loopback connection without forwarding headers, browser headers or cookies. Only GET and optionally POST on `/api/conversations/:id/messages` are supported. Send the bearer via Authorization. Supply `x-orcie-subject` (opaque stable identifier, 1–128 base64url characters) and `x-orcie-display` (unpadded base64url of the UTF-8 display name). Use normal text message bodies and stable client message IDs for retries.

The service authenticates the user, enforces its tenant and user policies, and can assert **any** subject within its namespace. It can provision an unlimited number of members. Treat it as a trusted issuer. Never expose these headers through a reverse proxy. Use a different issuer and room list for each trust boundary. Do not reuse an issuer ID across tenants.

First use provisions a new approved member and grants the configured rooms. Existing people are never linked by email or display name. Subsequent requests respect both the service allowlist and live member permissions. Adding a room requires granting it separately to existing members. Removing a room or disabling the adapter blocks future delegated access but preserves the member and history. Suspend the person to revoke access. Remove a compromised service from configuration, restart and review the membership list. This does not grant direct browser sign-in, an owner credential or agent control.

Author: Codex
