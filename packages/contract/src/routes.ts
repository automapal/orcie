import type { RoutePolicy } from "./index.js";

/**
 * M1 route table. Anything not listed is owner-only (default deny, spec 04 section 4).
 * An owner whose second factor is still pending is refused on every route except `session`
 * and `health` (spec 04 section 2).
 * Access meaning:
 *   health  - data-free, the only public route
 *   local   - no sign-in only for a local request (loopback socket, local Host, no proxy
 *             headers); everyone else needs an owner session
 *   session - any signed-in session
 *   viewer  - approved person with a grant for the target (read). On list-style routes with no
 *             single target (events, conversation list, search) any approved person may call
 *             them and results are filtered by that person's grants.
 *   member  - approved person with a grant and "can send" (write)
 *   owner   - owner session that passed the second factor
 */
export const M1_ROUTES: readonly RoutePolicy[] = [
  { method: "GET", pattern: "/api/health", access: "health" },
  { method: "GET", pattern: "/api/status", access: "local" },
  /** The running version for the owner's page, on either address (/api/status is this computer only). */
  { method: "GET", pattern: "/api/version", access: "owner" },
  { method: "GET", pattern: "/api/session", access: "session" },
  { method: "POST", pattern: "/api/session/logout", access: "session" },
  /** Owner 2FA (spec 04 section 2): open to an owner session before the second factor; see twofa.ts. */
  { method: "GET", pattern: "/api/2fa", access: "session" },
  { method: "POST", pattern: "/api/2fa/enroll", access: "session" },
  { method: "POST", pattern: "/api/2fa/confirm", access: "session" },
  { method: "POST", pattern: "/api/2fa/verify", access: "session" },
  /** Sign-in methods and Google sign-in (spec 04 section 1, L2.2): open, also signed out. The callback always redirects to "/". */
  { method: "GET", pattern: "/api/auth/methods", access: "public" },
  /** d1632 §4 [automapal-orcie-be-3]: a plugin's refusal for the sign-in page, once, by the one-use `outcome` id of its redirect (2 minutes). */
  { method: "GET", pattern: "/api/auth/signin-outcome/:id", access: "public" },
  { method: "GET", pattern: "/api/auth/google/start", access: "public" },
  { method: "GET", pattern: "/api/auth/google/callback", access: "public" },
  { method: "GET", pattern: "/api/auth/cloud/callback", access: "public" },
  /** D113: invite links (owner, two-step like /api/invites). The join answer is public: it says only whether a link works and the Orcie's name. */
  { method: "GET", pattern: "/api/invite-links", access: "owner" },
  { method: "POST", pattern: "/api/invite-links", access: "owner" },
  { method: "DELETE", pattern: "/api/invite-links/:id", access: "owner" },
  { method: "GET", pattern: "/api/join/:token", access: "public" },
  /** D109: a member's email and password. Sign-in and the join/reset pages are public; the reset link is made by the owner (two-step). */
  { method: "POST", pattern: "/api/join/:token/password", access: "public" },
  { method: "POST", pattern: "/api/auth/password", access: "public" },
  { method: "POST", pattern: "/api/members/:id/password-reset", access: "owner" },
  { method: "PATCH", pattern: "/api/me", access: "session" },
  /** #1444: the person's own notification channels and whether each is on; PUT turns one on or off ({on: boolean}). */
  { method: "GET", pattern: "/api/me/notifications", access: "session" },
  { method: "PUT", pattern: "/api/me/notifications/:id", access: "session" },
  { method: "POST", pattern: "/api/me/notifications/:id/link", access: "session" },
  { method: "DELETE", pattern: "/api/me/notifications/:id/link", access: "session" },
  { method: "GET", pattern: "/api/me/push", access: "session" },
  { method: "PUT", pattern: "/api/me/push", access: "session" },
  { method: "DELETE", pattern: "/api/me/push", access: "session" },
  /** #1639 [automapal-orcie-be-4]: the person's own pinned conversations, in their order (MePins). Per person; PUT replaces the whole list. */
  { method: "GET", pattern: "/api/me/pins", access: "session" },
  { method: "PUT", pattern: "/api/me/pins", access: "session" },
  /** #1660 slice 3 [automapal-orcie-be-4]: the person's own signed-in devices (MySessions); DELETE signs out that one device by its public id. */
  { method: "GET", pattern: "/api/me/sessions", access: "session" },
  { method: "DELETE", pattern: "/api/me/sessions/:id", access: "session" },
  { method: "PUT", pattern: "/api/me/password", access: "session" },
  { method: "PUT", pattern: "/api/owner/password", access: "owner" },
  { method: "POST", pattern: "/api/owner/password/reset", access: "local" },
  /** D115: the first owner clears a co-owner's authenticator and recovery codes (and ends their sessions); they enrol again. */
  { method: "POST", pattern: "/api/members/:id/two-factor-reset", access: "owner" },
  { method: "GET", pattern: "/api/reset/:token", access: "public" },
  { method: "POST", pattern: "/api/reset/:token", access: "public" },
  /** D75/D79: Orcie's own Colima VM (system-vm.ts). Owner; PUT needs two-step sign-in. Never on the public address (PUBLIC_DENY). */
  { method: "GET", pattern: "/api/system/vm", access: "owner" },
  { method: "PUT", pattern: "/api/system/vm", access: "owner" },
  { method: "GET", pattern: "/api/cloud", access: "owner" },
  { method: "POST", pattern: "/api/cloud/register", access: "owner" },
  /** #2787 [automapal-orcie-be-2]: Connect from the home network, device-code style (the code and the cloud's /link address only; the
   *  owner approves on the cloud page over HTTPS; the confirm on plain http needs a fresh two-step code). First owner, this session's flow. */
  { method: "POST", pattern: "/api/cloud/lan-link/start", access: "owner" },
  { method: "GET", pattern: "/api/cloud/lan-link", access: "owner" },
  { method: "POST", pattern: "/api/cloud/lan-link/confirm", access: "owner" },
  { method: "POST", pattern: "/api/cloud/lan-link/cancel", access: "owner" },
  /** D94: is this name free at the cloud? The Connect screen asks as the owner types (30 a minute per session). Owner. */
  { method: "GET", pattern: "/api/connect/name", access: "owner" },
  /** D121: is a newer Orcie out? From the daily registry check; the version and the command that updates. Owner. */
  { method: "GET", pattern: "/api/update", access: "owner" },
  /** D94: the owner's security notices (Needs you: access.unusual_device); dismissing one. Owner. */
  { method: "GET", pattern: "/api/notices", access: "owner" },
  { method: "POST", pattern: "/api/notices/:id/dismiss", access: "owner" },
  /** C1: claim or change this instance's name ({name}.user.orcie.automapal.com); the owner approves it at the cloud. Owner, 2FA. */
  { method: "POST", pattern: "/api/cloud/name", access: "owner" },
  /** #388: the switch for the cloud address (Settings). Owner; home network only. */
  { method: "PUT", pattern: "/api/cloud/access", access: "owner" },
  { method: "DELETE", pattern: "/api/cloud", access: "owner" },
  /** D84 step 3: the owner saw the one-time "Linked to {full email}" notice (GET /api/session's cloud.linkNotice). Owner. */
  { method: "POST", pattern: "/api/cloud/link-notice/seen", access: "owner" },
  /** Link the owner's Google account: starts the flow for this session only; unlink removes it. Owner, 2FA. */
  { method: "GET", pattern: "/api/auth/google/link", access: "owner" },
  { method: "POST", pattern: "/api/auth/google/link/complete", access: "owner" },
  { method: "POST", pattern: "/api/auth/google/unlink", access: "owner" },
  { method: "GET", pattern: "/api/settings/signin", access: "owner" },
  { method: "PUT", pattern: "/api/settings/signin/:id", access: "owner" },
  /** #1632 slice 4: one source's group-to-role map ({groups: [{group, role: member|viewer}]}, at most 200); PUT replaces it whole. */
  { method: "GET", pattern: "/api/settings/signin/:id/groups", access: "owner" },
  { method: "PUT", pattern: "/api/settings/signin/:id/groups", access: "owner" },
  /** D1660 §2: session policy (workspace row + per-source overrides). Owner, 2FA; settings.signin is owner-only in v1. */
  { method: "GET", pattern: "/api/settings/sessions", access: "owner" },
  { method: "PUT", pattern: "/api/settings/sessions", access: "owner" },
  { method: "GET", pattern: "/api/settings/google", access: "owner" },
  { method: "PUT", pattern: "/api/settings/google", access: "owner" },
  /** The vault (spec 07.2, D37): owner only; no route ever returns a secret. */
  { method: "GET", pattern: "/api/vault", access: "owner" },
  { method: "POST", pattern: "/api/vault", access: "owner" },
  { method: "PATCH", pattern: "/api/vault/:id", access: "owner" },
  { method: "DELETE", pattern: "/api/vault/:id", access: "owner" },
  { method: "PUT", pattern: "/api/vault/:id/grants", access: "owner" },
  /** #1633 gap 7: ?q= (name or email prefix, any case), ?limit= (1 to 200) and ?cursor= (PeopleListBody.nextCursor). */
  { method: "GET", pattern: "/api/people", access: "owner" },
  /** #1633 gap 7: one role for many people (PeopleBulkAccess), all or nothing; each keeps their rooms and agents. */
  { method: "PUT", pattern: "/api/people/access", access: "owner" },
  { method: "PATCH", pattern: "/api/people/:id", access: "owner" },
  /** D3667 slice 2 [automapal-orcie-be-2] (§3) and Q187 [automapal-orcie-fe-2]: Remove from space. Never yourself, the first owner or the last
   * owner; their past lines stay, as "Removed person"; 204. */
  { method: "DELETE", pattern: "/api/people/:id", access: "owner" },
  /** L2.3: role (member or viewer), can-send, and the rooms and agents a member is granted. The owner's record is never changed. */
  { method: "PUT", pattern: "/api/people/:id/access", access: "owner" },
  /** #1632 slice 4: clears the set-by-hand mark, so the next sign-in's groups set the role again. */
  { method: "DELETE", pattern: "/api/people/:id/role-by-hand", access: "owner" },
  /** D116: the owner sets how many agent turns a member may use in their DMs per day ({perDay: 1 to 1000}, or null for the default of 50). */
  { method: "PUT", pattern: "/api/people/:id/dm-cap", access: "owner" },
  /** D108: relaxed mode for one conversation ({mode: default|on|off}); the first owner only. */
  { method: "PUT", pattern: "/api/conversations/:id/relaxed", access: "owner" },
  /** D78 part (b): people waiting for approval; approve (grants default to nothing) or deny (blocks the account for 7 days). */
  { method: "GET", pattern: "/api/people/requests", access: "owner" },
  { method: "POST", pattern: "/api/people/:id/approve", access: "owner" },
  { method: "POST", pattern: "/api/people/:id/deny", access: "owner" },
  /** D78 part (c): invites (owner, two-step, CSRF). Never on the public listener. */
  { method: "GET", pattern: "/api/invites", access: "owner" },
  { method: "POST", pattern: "/api/invites", access: "owner" },
  { method: "PUT", pattern: "/api/invites/:id", access: "owner" },
  { method: "DELETE", pattern: "/api/invites/:id", access: "owner" },
  { method: "GET", pattern: "/api/sessions", access: "owner" },
  { method: "POST", pattern: "/api/sessions/:id/revoke", access: "owner" },
  /** D1660 §5 [automapal-orcie-be-4]: ends every sign-in of one person now (key people.signout, owner-only in v1); 204. */
  { method: "POST", pattern: "/api/people/:id/signout", access: "owner" },
  /** Lost phone: `orcie 2fa-reset` on the machine (local request and the service token). The only way to remove 2FA. */
  { method: "POST", pattern: "/api/2fa/reset", access: "local" },
  /** Windows audit B3: `orcie down` asks the server to stop (a signal can't, on Windows). A local request with the service token. */
  { method: "POST", pattern: "/api/local/stop", access: "local" },
  /** #453: `orcie up`/upgrade drains first: no new turns start, running ones finish. GET shows who is still working. Local request with the service token. */
  { method: "POST", pattern: "/api/local/drain", access: "local" },
  { method: "GET", pattern: "/api/local/drain", access: "local" },
  /** #453: the owner's page reads the drain state and can skip the wait ("Update now"): the CLI then restarts at once. */
  { method: "GET", pattern: "/api/drain", access: "owner" },
  { method: "POST", pattern: "/api/drain/skip", access: "owner" },
  /** D85: `orcie 2fa setup-code` (service token): a single-use code, valid for 10 minutes, that first-time two-step setup on the public address needs. */
  { method: "POST", pattern: "/api/2fa/setup-code", access: "local" },
  /** D141: `orcie 2fa enroll` at the machine (service token): starts two-step enrolment and returns the secret for the terminal. Never from a browser, never over the network. */
  { method: "POST", pattern: "/api/2fa/local-enroll", access: "local" },
  /** D141: `orcie 2fa enroll`, second step: the code from the phone confirms it and returns the recovery codes. */
  { method: "POST", pattern: "/api/2fa/local-confirm", access: "local" },
  /** D143 (D86's instance side), `orcie connect` and `setup --server` at the machine (service token): link this server to the owner's Automapal account by a code typed at the cloud's /link. Never from a browser, never over the network. */
  { method: "POST", pattern: "/api/cloud/device/start", access: "local" },
  { method: "POST", pattern: "/api/cloud/device/poll", access: "local" },
  { method: "POST", pattern: "/api/cloud/device/confirm", access: "local" },
  { method: "POST", pattern: "/api/cloud/device/cancel", access: "local" },
  /** Before the code is spent: is the typed name free (the cloud's public answer, or unknown). */
  { method: "POST", pattern: "/api/cloud/device/name-check", access: "local" },
  /** `orcie disconnect` (service token): Disconnect (C1) from the terminal, the same steps as DELETE /api/cloud. The fix for a wrong account after the link (owner, 2026-12-18). */
  { method: "POST", pattern: "/api/cloud/device/disconnect", access: "local" },
  /** `orcie lan on`: whether two-step is set up (read-only, service token), so the CLI can say what the home network will ask. */
  { method: "POST", pattern: "/api/2fa/local-status", access: "local" },
  // #1672 slice 1 [automapal-orcie-be-3]: `verb` and `resource` are the d1672 policy-check columns; the server still checks `perm` only (slice 2 reads them).
  { method: "GET", pattern: "/api/events", access: "viewer", perm: "rooms.read" },
  { method: "GET", pattern: "/api/conversations", access: "viewer", perm: "rooms.read" },
  /** D125: the caller's managed agents (org-managers.ts OrgBody); any approved person, filtered: a non-manager gets an empty list. */
  { method: "GET", pattern: "/api/org", access: "viewer", perm: "agents.view" },
  /** D125: a manager edits a managed agent's profile (org-managers.ts ManagerProfilePatch); 404 for any other agent. */
  { method: "PATCH", pattern: "/api/org/agents/:id", access: "member", perm: "agents.manage", verb: "agent.configure", resource: "agent:id" },
  /** D125: a manager hires into their own chain (org-managers.ts ManagerHireBody); counts against the owner's hire limits. */
  { method: "POST", pattern: "/api/org/agents", access: "member", perm: "agents.manage", verb: "agent.configure" },
  { method: "GET", pattern: "/api/conversations/:id", access: "viewer", perm: "rooms.read", resource: "conv:id" },
  { method: "GET", pattern: "/api/conversations/:id/messages", access: "viewer", perm: "rooms.read", resource: "conv:id" },
  { method: "POST", pattern: "/api/conversations/:id/messages", access: "member", perm: "rooms.post", resource: "conv:id" },
  /** D128: the owner deletes their own failed post in a shared room (this Orcie's copy only). */
  { method: "DELETE", pattern: "/api/conversations/:id/messages/:seq", access: "owner" },
  /** #1662 slice 2 [automapal-orcie-be-2]: the room's chat channels {channels: [{bindingId, pluginId, pluginName, groupLabel, state, mode, agentId?}]}; #2035 §15.6: mode "agent"|"room", agentId the room binding's default. */
  { method: "GET", pattern: "/api/conversations/:id/channels", access: "viewer", perm: "rooms.read", resource: "conv:id" },
  /** #1662 slice 2: from a guest line, by binding id alone: block or allow a guest (body as the plugin route's), and revoke. */
  { method: "POST", pattern: "/api/channels/bindings/:bid/senders", access: "owner" },
  { method: "DELETE", pattern: "/api/channels/bindings/:bid", access: "owner" },
  /** #1794 §4.3 [automapal-orcie-fe-3]: the binding's held files from the room, the same as the plugin routes below. */
  { method: "GET", pattern: "/api/channels/bindings/:bid/held-files", access: "owner" },
  { method: "POST", pattern: "/api/channels/bindings/:bid/held-files/:fileId/let-in", access: "owner" },
  { method: "DELETE", pattern: "/api/channels/bindings/:bid/held-files/:fileId", access: "owner" },
  /** Parent and its replies. No grant on the conversation means 404, same as the conversation. */
  { method: "GET", pattern: "/api/conversations/:id/threads/:seq", access: "viewer", perm: "rooms.read", resource: "conv:id" },
  /** The latest plan HR proposed in its DM (agents.ts HirePlanView), 404 when none. */
  { method: "GET", pattern: "/api/conversations/:id/hire-plan", access: "owner" },
  { method: "GET", pattern: "/api/search", access: "viewer", perm: "rooms.read" },
  /** #1669 [automapal-orcie-be] (d1669-personal-todos.md §2): the caller's open to-dos (todos.ts TodoListBody). */
  { method: "GET", pattern: "/api/todos", access: "viewer", perm: "rooms.read" },
  /** #1669: the recipient acts on an open to-do (body todos.ts TodoActionBody, answers TodoBody); 409 todo_closed when not open. */
  { method: "POST", pattern: "/api/todos/:id/complete", access: "viewer", perm: "rooms.read", resource: "todo:id" },
  { method: "POST", pattern: "/api/todos/:id/rework", access: "viewer", perm: "rooms.read", resource: "todo:id" },
  { method: "POST", pattern: "/api/todos/:id/reject", access: "viewer", perm: "rooms.read", resource: "todo:id" },
  { method: "GET", pattern: "/api/providers", access: "owner" },
  /** P1: save or delete a provider's API key (providers.ts). Never returns the key. */
  { method: "PUT", pattern: "/api/providers/:id", access: "owner" },
  /** #385: build a provider's agent image (POST starts or retries, GET reads progress). */
  { method: "POST", pattern: "/api/providers/:id/setup", access: "owner" },
  { method: "GET", pattern: "/api/providers/:id/setup", access: "owner" },
  { method: "POST", pattern: "/api/providers/:id/signin", access: "owner" },
  { method: "GET", pattern: "/api/providers/:id/signin/:flow", access: "owner" },
  { method: "DELETE", pattern: "/api/providers/:id/signin/:flow", access: "owner" },
  { method: "DELETE", pattern: "/api/providers/:id/signin", access: "owner" },
  { method: "PUT", pattern: "/api/providers/:id/signin", access: "owner" },
  { method: "GET", pattern: "/api/providers/:id/accounts", access: "owner" }, // #474
  { method: "POST", pattern: "/api/providers/local/accounts", access: "owner" }, // #558
  { method: "POST", pattern: "/api/providers/local/accounts/:accountId/check", access: "owner" },
  { method: "PATCH", pattern: "/api/providers/local/accounts/:accountId", access: "owner" }, // #558 edit label/key
  { method: "PATCH", pattern: "/api/providers/:id/accounts/:accountId", access: "owner" },
  { method: "DELETE", pattern: "/api/providers/:id/accounts/:accountId", access: "owner" },
  { method: "DELETE", pattern: "/api/providers/:id", access: "owner" },
  { method: "GET", pattern: "/api/agents", access: "owner" },
  { method: "POST", pattern: "/api/agents", access: "owner" },
  /** Stop: cancels the running turn of the agent and clears its queue; nothing from the cancelled turn is posted (spec 01.9). */
  { method: "POST", pattern: "/api/agents/:id/stop", access: "owner", perm: "agents.manage", verb: "agent.run", resource: "agent:id" },
  { method: "PATCH", pattern: "/api/agents/:id", access: "owner" },
  { method: "POST", pattern: "/api/rooms", access: "owner" },
  /** #1659 slice 3 [automapal-orcie-be-4] (d1659 §6): a room admin adds `{personId}` or `{agentId}`; an agent's sharer adds it to a room they read and post in. */
  { method: "POST", pattern: "/api/rooms/:id/members", access: "member", perm: "agents.manage", verb: "room.manage", resource: "room:id" },
  /** D125: a manager adds a managed agent to a room they are granted with "can send" (org-managers.ts ManagerAddAgentBody). */
  { method: "POST", pattern: "/api/rooms/:id/agents", access: "member", perm: "agents.manage", verb: "room.manage", resource: "room:id" },
  /** #1659 slice 3 [automapal-orcie-be-4]: a room admin removes a person or an agent; a sharer removes their own agent. */
  { method: "DELETE", pattern: "/api/rooms/:id/members/:agentId", access: "member", perm: "agents.manage", verb: "room.manage", resource: "room:id" },
  { method: "PATCH", pattern: "/api/rooms/:id", access: "owner" },
  { method: "DELETE", pattern: "/api/rooms/:id", access: "owner" },
  /** Trust (owner's request #87): PUT trusts the room, DELETE takes it back. Owner only, CSRF, body {}; a mirror or a DM is a 404. Answers { trusted }. */
  { method: "PUT", pattern: "/api/rooms/:id/trust", access: "owner" },
  { method: "DELETE", pattern: "/api/rooms/:id/trust", access: "owner" },
  { method: "POST", pattern: "/api/agents/:id/restart", access: "owner" },
  /** #195: link a host agent to a tmux session already running on the owner's Mac. The list is owner only; a link is {name, session, model?} (201 an agent; 409 tmux_session_gone | tmux_session_linked); unlink is body {} and leaves the session running. */
  { method: "GET", pattern: "/api/host/tmux-sessions", access: "owner" },
  { method: "POST", pattern: "/api/host/links", access: "owner" },
  { method: "POST", pattern: "/api/agents/:id/host-unlink", access: "owner" },
  { method: "POST", pattern: "/api/agents/:id/layoff", access: "owner" },
  /** Reminders and promises (U7, spec 03.3-03.4): read by the owner; the owner may cancel a pending reminder. */
  { method: "GET", pattern: "/api/reminders", access: "owner", perm: "agents.view" },
  { method: "DELETE", pattern: "/api/reminders/:id", access: "owner" },
  { method: "GET", pattern: "/api/promises", access: "owner", perm: "agents.view" },
  /** Autonomy and Pause all (U8, spec 06). */
  { method: "PUT", pattern: "/api/agents/:id/autonomy", access: "owner", perm: "agents.manage", verb: "agent.configure", resource: "agent:id" },
  /** Autonomous mode (#576, self-edit.ts): history, revert, runbooks and held proposals; owner only, 2FA session. */
  { method: "GET", pattern: "/api/agents/:id/profile/history", access: "owner", perm: "agents.view", resource: "agent:id" },
  { method: "POST", pattern: "/api/agents/:id/profile/revert", access: "owner" },
  { method: "GET", pattern: "/api/agents/:id/runbooks", access: "owner", perm: "agents.view", resource: "agent:id" },
  { method: "GET", pattern: "/api/agents/:id/runbooks/:name", access: "owner", perm: "agents.view", resource: "agent:id" },
  { method: "PUT", pattern: "/api/agents/:id/runbooks/:name", access: "owner" },
  { method: "DELETE", pattern: "/api/agents/:id/runbooks/:name", access: "owner" },
  { method: "GET", pattern: "/api/agents/:id/proposals", access: "owner", perm: "agents.view", resource: "agent:id" },
  { method: "POST", pattern: "/api/agents/:id/proposals/:pid/approve", access: "owner" },
  { method: "POST", pattern: "/api/agents/:id/proposals/:pid/reject", access: "owner", perm: "agents.manage", verb: "agent.configure", resource: "agent:id" },
  /** The task queue (spec 06.3, tasks.ts): owner only, 2FA session; a member gets the same 404 as an unknown route. */
  { method: "GET", pattern: "/api/tasks", access: "owner", perm: "agents.view" },
  { method: "POST", pattern: "/api/tasks", access: "owner" },
  { method: "POST", pattern: "/api/tasks/:id/cancel", access: "owner", perm: "agents.manage", verb: "agent.run", resource: "task:id" },
  { method: "POST", pattern: "/api/tasks/:id/approve", access: "owner" },
  { method: "POST", pattern: "/api/tasks/:id/retry", access: "owner" },
  /** Per-agent CPU and memory after hire (D33). */
  { method: "PUT", pattern: "/api/agents/:id/resources", access: "owner" },
  { method: "GET", pattern: "/api/resources", access: "owner" },
  /** The install checks the running server can see (doctor.ts); owner only, no paths or addresses in the answer. */
  { method: "GET", pattern: "/api/doctor", access: "owner" },
  { method: "GET", pattern: "/api/models", access: "owner" },
  /** Direct peer pairing (C2, D44). */
  { method: "POST", pattern: "/api/peers/codes", access: "owner" },
  { method: "DELETE", pattern: "/api/peers/codes/:id", access: "owner" },
  { method: "GET", pattern: "/api/peers/codes/:id", access: "owner" },
  { method: "POST", pattern: "/api/peers/accept", access: "owner" },
  // D98: Orcie-to-Orcie invites by name (owner API; the pairing record is the PairingStore port).
  { method: "GET", pattern: "/api/peers/invites", access: "owner" },
  { method: "POST", pattern: "/api/peers/invites", access: "owner" },
  { method: "POST", pattern: "/api/peers/invites/:id/accept", access: "owner" },
  { method: "POST", pattern: "/api/peers/invites/:id/decline", access: "owner" },
  { method: "DELETE", pattern: "/api/peers/invites/:id", access: "owner" },
  { method: "POST", pattern: "/api/peers/:id/confirm", access: "owner" },
  { method: "POST", pattern: "/api/peers/:id/reject", access: "owner" },
  { method: "DELETE", pattern: "/api/peers/:id", access: "owner" },
  /** C3 shared agents (shared-agents.ts): the owner's own share screen and each agent's total peer budget. */
  { method: "GET", pattern: "/api/peers/:id/shared-agents", access: "owner" },
  { method: "PUT", pattern: "/api/peers/:id/shared-agents/:agentId", access: "owner" },
  { method: "DELETE", pattern: "/api/peers/:id/shared-agents/:agentId", access: "owner" },
  { method: "GET", pattern: "/api/peers/:id/agents", access: "owner" },
  { method: "GET", pattern: "/api/peers/:id/agents/:ref/messages", access: "owner" },
  { method: "POST", pattern: "/api/peers/:id/agents/:ref/messages", access: "owner" },
  { method: "GET", pattern: "/api/agents/:id/peer-conversations", access: "owner" },
  { method: "GET", pattern: "/api/agents/:id/peer-budget", access: "owner" },
  { method: "PUT", pattern: "/api/agents/:id/peer-budget", access: "owner" },
  /** C4 release 1 (room-views.ts): owner only; the handler also needs 2FA turned on. */
  { method: "POST", pattern: "/api/conversations/:id/peers", access: "owner" },
  { method: "DELETE", pattern: "/api/conversations/:id/peers/:peerId", access: "owner" },
  { method: "DELETE", pattern: "/api/conversations/:id/orcies/:peerId", access: "owner" },
  { method: "POST", pattern: "/api/conversations/:id/orcies", access: "owner" },
  { method: "DELETE", pattern: "/api/conversations/:id/remote-members/:peerId/:agentId", access: "owner" },
  { method: "POST", pattern: "/api/conversations/:id/mirror/agents", access: "owner" },
  { method: "DELETE", pattern: "/api/conversations/:id/mirror/agents/:agentId", access: "owner" },
  { method: "POST", pattern: "/api/conversations/:id/mirror/leave", access: "owner" },
  /** byo-agents §9.6: the host owner's consent for a bring-your-own agent another Orcie adds to a room hosted here (pending list; answer {peerId, agentRef, accept}) [automapal-orcie-be-2]. */
  { method: "GET", pattern: "/api/rooms/:id/external-agents", access: "owner" },
  { method: "POST", pattern: "/api/rooms/:id/external-agents/answer", access: "owner" },
  /** byo-agents §9.6: the agent owner's grant for one of its bring-your-own agents in one room: "discuss" (default) or "execute". Never sent to the other Orcie. */
  { method: "GET", pattern: "/api/agents/:id/rooms/:roomId/grant", access: "owner" },
  { method: "PUT", pattern: "/api/agents/:id/rooms/:roomId/grant", access: "owner" },
  /**
   * #1659 slice 1 [automapal-orcie-be-4] (docs/design/d1659-agent-sharing.md §10): agent sharing and room admins.
   * Slice 2 [automapal-orcie-be-4] adds the three sharing handlers, slice 3 [automapal-orcie-be-4] the room-admin ones
   * (d1659 §6). Bodies are in sharing.ts. shared-with-me is `viewer` because a viewer can be shared see-only.
   */
  { method: "GET", pattern: "/api/agents/:id/sharing", access: "viewer", perm: "agents.view", resource: "agent:id" },
  { method: "PUT", pattern: "/api/agents/:id/sharing", access: "member", perm: "agents.manage", verb: "agent.share", resource: "agent:id" },
  { method: "GET", pattern: "/api/agents/shared-with-me", access: "viewer", perm: "agents.view" },
  { method: "GET", pattern: "/api/rooms/:id/admins", access: "viewer", perm: "rooms.read", resource: "room:id" },
  { method: "PUT", pattern: "/api/rooms/:id/admins/:personId", access: "member", perm: "agents.manage", verb: "room.manage", resource: "room:id" },
  { method: "DELETE", pattern: "/api/rooms/:id/admins/:personId", access: "member", perm: "agents.manage", verb: "room.manage", resource: "room:id" },
  /**
   * D3667 slice 2 [automapal-orcie-be-2] (docs/design/d3667-workspace-permissions.md §1.6, §2): a room member invites
   * `{personId}` (202, waiting for a room owner; a room owner's invite adds at once, 200); room owners list, approve and
   * decline the waiting ones; the inviter may cancel their own.
   */
  { method: "GET", pattern: "/api/rooms/:id/invites", access: "member", perm: "rooms.read", resource: "room:id" },
  { method: "POST", pattern: "/api/rooms/:id/invites", access: "member", perm: "rooms.post", resource: "room:id" },
  { method: "POST", pattern: "/api/rooms/:id/invites/:inviteId/approve", access: "member", perm: "agents.manage", verb: "room.manage", resource: "room:id" },
  { method: "DELETE", pattern: "/api/rooms/:id/invites/:inviteId", access: "member", perm: "rooms.read", resource: "room:id" },
  { method: "GET", pattern: "/api/peers", access: "owner" },
  { method: "GET", pattern: "/api/peers/listener", access: "owner" },
  { method: "POST", pattern: "/api/peers/rooms/apply", access: "owner" },
  { method: "GET", pattern: "/api/peers/rooms/pending", access: "owner" },
  { method: "POST", pattern: "/api/peers/rooms/pending/:id/answer", access: "owner" },
  { method: "GET", pattern: "/api/agents/:id/browser", access: "owner", perm: "agents.view", resource: "agent:id" },
  { method: "POST", pattern: "/api/agents/:id/browser/take", access: "owner", perm: "agents.manage", verb: "agent.run", resource: "agent:id" },
  { method: "POST", pattern: "/api/agents/:id/browser/release", access: "owner", perm: "agents.manage", verb: "agent.run", resource: "agent:id" },
  { method: "POST", pattern: "/api/agents/:id/browser/decline", access: "owner", perm: "agents.manage", verb: "agent.run", resource: "agent:id" },
  { method: "POST", pattern: "/api/agents/:id/browser/type", access: "owner", perm: "agents.manage", verb: "agent.run", resource: "agent:id" },
  { method: "POST", pattern: "/api/agents/:id/browser/restart", access: "owner", perm: "agents.manage", verb: "agent.run", resource: "agent:id" },
  { method: "GET", pattern: "/api/agents/:id/browser/screenshot", access: "owner", perm: "agents.view", resource: "agent:id" },
  { method: "GET", pattern: "/api/agents/:id/browser/live", access: "owner", perm: "agents.view", resource: "agent:id" },
  { method: "GET", pattern: "/api/agents/:id/browser/downloads", access: "owner", perm: "agents.view", resource: "agent:id" },
  { method: "POST", pattern: "/api/agents/:id/browser/downloads/clear", access: "owner", perm: "agents.manage", verb: "agent.run", resource: "agent:id" },
  { method: "GET", pattern: "/api/browser/download-cap", access: "owner" },
  { method: "PUT", pattern: "/api/browser/download-cap", access: "owner" },
  /** External agents (spec 07.5, milestone X). */
  { method: "POST", pattern: "/api/agents/external", access: "owner" },
  { method: "POST", pattern: "/api/connectors", access: "owner" },
  { method: "POST", pattern: "/api/connectors/:id/signin", access: "owner" },
  { method: "POST", pattern: "/api/connectors/:id/probe", access: "owner" },
  { method: "DELETE", pattern: "/api/connectors/:id", access: "owner" },
  { method: "POST", pattern: "/api/agents/:id/token", access: "owner" },
  { method: "POST", pattern: "/api/agents/:id/link-code", access: "owner" },
  { method: "GET", pattern: "/api/agents/:id/link-code", access: "owner" },
  { method: "DELETE", pattern: "/api/agents/:id/token", access: "owner" },
  { method: "GET", pattern: "/api/agents/:id/deny", access: "owner" },
  { method: "PUT", pattern: "/api/agents/:id/deny", access: "owner" },
  { method: "GET", pattern: "/api/external", access: "owner" },
  { method: "GET", pattern: "/api/external/devices", access: "owner" },
  /** Per-agent pause and daily limits (spec 06.2). */
  { method: "GET", pattern: "/api/agents/:id/limits", access: "owner", perm: "agents.view", resource: "agent:id" },
  { method: "GET", pattern: "/api/usage", access: "owner", perm: "agents.view" }, // D120
  { method: "GET", pattern: "/api/agents/activity", access: "owner" }, // #393
  { method: "PUT", pattern: "/api/agents/:id/limits", access: "owner", perm: "agents.manage", verb: "agent.configure", resource: "agent:id" },
  { method: "PUT", pattern: "/api/agents/:id/sudo", access: "owner" },
  { method: "GET", pattern: "/api/local/skills", access: "owner" },
  { method: "PUT", pattern: "/api/agents/:id/skills", access: "owner" },
  { method: "GET", pattern: "/api/local/mcp", access: "owner" }, // #642 slice 2
  { method: "PUT", pattern: "/api/agents/:id/mcp-connectors", access: "owner" },
  { method: "POST", pattern: "/api/mcp-connectors/:name/refresh", access: "owner" },
  { method: "POST", pattern: "/api/mcp-connectors", access: "owner" }, // #1364 slice 3: add a connector by URL (workspace source)
  { method: "PATCH", pattern: "/api/mcp-connectors/:name", access: "owner" },
  { method: "GET", pattern: "/api/mcp-connectors/:name/labels", access: "owner" }, // #1364: every tool's label and who set it [automapal-orcie-be-4]
  { method: "PUT", pattern: "/api/mcp-connectors/:name/tools/:tool/label", access: "owner" }, // #1364 slice 1: the owner's read/write label for a tool
  { method: "POST", pattern: "/api/mcp-connectors/openapi/parse", access: "owner" }, // #1364 slice 5 [automapal-orcie-be-4]: read a spec, store nothing
  { method: "GET", pattern: "/api/settings/mcp-allow-private", access: "owner" }, // #1364: {allow}; PUT {allow}, second step, audited
  { method: "PUT", pattern: "/api/settings/mcp-allow-private", access: "owner" },
  { method: "DELETE", pattern: "/api/local/mcp/:server", access: "owner" }, // #642: forget a connector; 204, removes every agent's ticks
  { method: "POST", pattern: "/api/mcp-oauth/start", access: "owner" }, // #1364 slice 4: {authorizeUrl}; second step
  { method: "GET", pattern: "/api/mcp-oauth/callback", access: "public" }, // the authorization server's redirect: parks the code, 302
  { method: "POST", pattern: "/api/mcp-oauth/complete", access: "owner" }, // {state}: the owner's session finishes the sign-in
  { method: "DELETE", pattern: "/api/agents/:id/report", access: "owner" }, // D124: clear the agent's report; 204, audited
  { method: "POST", pattern: "/api/agents/:id/pause", access: "owner", perm: "agents.manage", verb: "agent.run", resource: "agent:id" },
  { method: "POST", pattern: "/api/agents/:id/resume", access: "owner", perm: "agents.manage", verb: "agent.run", resource: "agent:id" },
  { method: "GET", pattern: "/api/pause", access: "owner" },
  /** D102 relaxed mode: GET the state; PUT {on}. Turning it on needs two-step sign-in enrolled and passed (403 2fa_setup_required). Answers {relaxed: false} or {relaxed: true, since}. */
  { method: "GET", pattern: "/api/safety/relaxed", access: "owner" },
  { method: "PUT", pattern: "/api/safety/relaxed", access: "owner" },
  { method: "GET", pattern: "/api/safety/host-agents", access: "owner" },
  { method: "PUT", pattern: "/api/safety/host-agents", access: "owner" },
  /** D105: the owner's "Your name in shared rooms": GET {name: string | null}; PUT {name} (blank clears it; 400 bad_name otherwise). */
  { method: "GET", pattern: "/api/settings/room-name", access: "owner" },
  { method: "PUT", pattern: "/api/settings/room-name", access: "owner" },
  { method: "POST", pattern: "/api/pause", access: "owner" },
  { method: "POST", pattern: "/api/resume", access: "owner" },
  /** The owner's audit log (U11), newest first. */
  { method: "GET", pattern: "/api/audit", access: "owner" },
  /** Requests and approvals, Needs you (spec 05, U6): owner only. */
  { method: "GET", pattern: "/api/requests", access: "owner", perm: "agents.view" },
  { method: "POST", pattern: "/api/requests/:id/answer", access: "owner", perm: "agents.manage", verb: "agent.run", resource: "request:id" },
  { method: "POST", pattern: "/api/requests/:id/snooze", access: "owner", perm: "agents.manage", verb: "agent.run", resource: "request:id" },
  { method: "POST", pattern: "/api/requests/:id/dismiss", access: "owner", perm: "agents.manage", verb: "agent.run", resource: "request:id" },
  /** The activity feed (U11): agents' tool calls, newest first. */
  { method: "GET", pattern: "/api/activity", access: "owner", perm: "agents.view" },
  /** One tool call's redacted input and output, on demand, owner only (D77). */
  { method: "GET", pattern: "/api/activity/:id/detail", access: "owner" },
  { method: "POST", pattern: "/api/files", access: "owner" },
  // D131 slice 2: export (owner only; owner access means two-step passed when enrolled).
  { method: "GET", pattern: "/api/lan", access: "owner" },
  { method: "GET", pattern: "/api/lan-signin", access: "public" },
  { method: "GET", pattern: "/api/tailscale", access: "owner" },
  { method: "POST", pattern: "/api/exports", access: "owner" },
  { method: "GET", pattern: "/api/exports", access: "owner" },
  { method: "GET", pattern: "/api/exports/:id", access: "owner" },
  { method: "GET", pattern: "/api/exports/:id/file", access: "owner" },
  { method: "DELETE", pattern: "/api/exports/:id", access: "owner" },
  { method: "POST", pattern: "/api/imports", access: "owner" },
  { method: "POST", pattern: "/api/imports/:id/preview", access: "owner" },
  { method: "POST", pattern: "/api/imports/:id/apply", access: "owner" },
  { method: "DELETE", pattern: "/api/imports/:id", access: "owner" },
  { method: "GET", pattern: "/api/files/:id", access: "viewer", perm: "rooms.read", resource: "file:id" },
  // #1440 slice 5: the plugin host's owner actions (docs/design/plugin-host.md §7); a co-owner may; a member gets the unknown-route 404 and a scoped owner 403 full_owner_only, both audited owner.refused (lead #6439).
  // The routes as plugins-settings-ui.md §8 lists them (lead #6501). Every change but disable needs two-step passed (403 needs_2fa).
  { method: "GET", pattern: "/api/plugins", access: "owner" },
  // #1538 [automapal-orcie-be]: the plugin store's rows (docs/design/plugin-store.md §7). Before the :id routes, as "store" is a valid plugin id.
  { method: "GET", pattern: "/api/plugins/store", access: "owner" },
  // Before packages/:pendingId: a pendingId is 22 characters, so "audit" is never one, while a plugin may be called "packages".
  { method: "GET", pattern: "/api/plugins/:id/audit", access: "owner" },
  /** Multipart `file` and optional `sig`; answers {pendingId, manifest, badge, update?}. Nothing is applied until approve. */
  { method: "POST", pattern: "/api/plugins/packages", access: "owner" },
  { method: "GET", pattern: "/api/plugins/packages/:pendingId", access: "owner" },
  { method: "DELETE", pattern: "/api/plugins/packages/:pendingId", access: "owner" },
  /** Body {pendingId, grants?, secrets?, acceptUnsigned?}; 410 expired when pendingId isn't the upload waiting. */
  { method: "POST", pattern: "/api/plugins/:id/approve", access: "owner" },
  { method: "POST", pattern: "/api/plugins/:id/enable", access: "owner" },
  { method: "POST", pattern: "/api/plugins/:id/disable", access: "owner" },
  { method: "DELETE", pattern: "/api/plugins/:id", access: "owner" },
  { method: "GET", pattern: "/api/plugins/:id/settings", access: "owner" },
  { method: "PUT", pattern: "/api/plugins/:id/settings", access: "owner" },
  { method: "PUT", pattern: "/api/plugins/:id/secrets/:name", access: "owner" },
  { method: "DELETE", pattern: "/api/plugins/:id/secrets/:name", access: "owner" },
  /** #1601 §3.1 [automapal-orcie-be-2]: body {target: {conversationId, parentSeq?} | null, asMember?}; answers the PluginRow. Two-step required. */
  { method: "PUT", pattern: "/api/plugins/:id/messages/:entry/target", access: "owner" },
  // #1662 slice 2 (d1662 §3, §12.2) [automapal-orcie-be-2]: a chat-channel plugin's tenants and bindings. Owner only, two-step for every change.
  /** Answers {tenants, bindings, audit (channel.* lines, newest first, at most 100), refusesGuests}. */
  { method: "GET", pattern: "/api/plugins/:id/channels", access: "owner" },
  /** Body {tenants: string[]}; answers the view. */
  { method: "PUT", pattern: "/api/plugins/:id/channels/tenants", access: "owner" },
  /** Body {channelId, conversationId, agentId, grant? (default "discuss", #1662 §8), senders, groupLabel, secrets?, tenant?, group?}; 201 {binding, code?, expiresAt?}. */
  { method: "POST", pattern: "/api/plugins/:id/channels/bindings", access: "owner" },
  /** Body {grant?, senders?, groupLabel?, files?: ChannelBindingFilesPatch (#1794 §9), agentId? (#2035 §15.2: a paired room binding's default, an agent in its room; else 400 bad_params)}; 200 the binding view, with `files`. */
  { method: "PATCH", pattern: "/api/plugins/:id/channels/bindings/:bid", access: "owner" },
  { method: "DELETE", pattern: "/api/plugins/:id/channels/bindings/:bid", access: "owner" },
  /** A new pairing code: {code, expiresAt}. */
  { method: "POST", pattern: "/api/plugins/:id/channels/bindings/:bid/pair", access: "owner" },
  /** A new hook key (the old one stops at once): {hookAddress}, shown once. */
  { method: "POST", pattern: "/api/plugins/:id/channels/bindings/:bid/hook-key", access: "owner" },
  /** Body {rule: "allow"|"block", label, senderId? | guestId?}. */
  { method: "POST", pattern: "/api/plugins/:id/channels/bindings/:bid/senders", access: "owner" },
  { method: "DELETE", pattern: "/api/plugins/:id/channels/bindings/:bid/senders/:ruleId", access: "owner" },
  /** Body {value}; the value is sealed and never shown again. */
  { method: "PUT", pattern: "/api/plugins/:id/channels/bindings/:bid/secrets/:slot", access: "owner" },
  /** #1794 §4.3 [automapal-orcie-fe-3]: {files: ChannelHeldFile[]}, oldest first. Let in: 200 {attachment} (now `ready`), audited
   *  with who; delete: 204, the attachment becomes `blocked` with code `deleted`. `fileId` is the attachment id. Two-step for both.
   *  A file that isn't `held`: 409 {error: "not_held"}. An unknown fileId, or one of another binding: 404. Let in when the file
   *  doesn't fit the store now: 507 {error: "disk_quota"}, and it stays held (Q170 [automapal-orcie-be-2]). */
  { method: "GET", pattern: "/api/plugins/:id/channels/bindings/:bid/held-files", access: "owner" },
  { method: "POST", pattern: "/api/plugins/:id/channels/bindings/:bid/held-files/:fileId/let-in", access: "owner" },
  { method: "DELETE", pattern: "/api/plugins/:id/channels/bindings/:bid/held-files/:fileId", access: "owner" },
  /** #1538 [automapal-orcie-be-4] (plugin-store.md §5.2): body exactly {on: boolean}; answers {autoUpdate}. Two-step required. */
  { method: "PUT", pattern: "/api/plugins/store/auto-update", access: "owner" },
  /** #1538 [automapal-orcie-be-4] (plugin-store.md §5): body {version?} or none; answers an upload's {pendingId, manifest, badge,
   *  update?} plus store {version, seq}. Two-step required; approve as for an upload, which marks the install source "store". */
  { method: "POST", pattern: "/api/plugins/store/:id/install", access: "owner" },
  /** #1633 [automapal-orcie-be-4] (d1632-signin-plugins.md §5): the role→key table (permissions.ts RolesBody). Owner only. */
  { method: "GET", pattern: "/api/roles", access: "owner" },
  /** Body RolePermsUpdate, the full key set for member or viewer: removes keys or adds back ones in the role's ceiling (400
   *  outside_ceiling), owner fixed (400 fixed_role), any other role 404. Two-step required (403 2fa_setup_required), audited roles.set. Answers the role's RolePerms
   *  and sends `perms.changed` (events.ts) to the open streams of the people who hold that role. */
  { method: "PUT", pattern: "/api/roles/:role", access: "owner" },
  /** #1672 slice 4 [automapal-orcie-be-3] (d1672-policies.md §12 item 4): body exactly {name, label, base: member|viewer}; answers
   *  201 the CustomRole. 400 bad_request (name /^[a-z][a-z0-9-]{1,30}$/, label 1-60), 409 builtin_role | exists. Two-step required,
   *  audited role.create, sends `policy.changed`. */
  { method: "POST", pattern: "/api/roles", access: "owner" },
  /** #1672 slice 4: deletes a custom role and its policies; answers 204. 409 builtin_role (owner, member, viewer), 409 role_in_use
   *  {people, groups} while someone holds it or a group map names it, 409 default_role while it is the default, 404 unknown.
   *  Two-step required, audited role.delete plus policy.set for each row removed, sends `policy.changed`. */
  { method: "DELETE", pattern: "/api/roles/:role", access: "owner" },
  /** #1672 slice 4: DefaultRoleBody, the role a newly approved person gets when none is given or suggested (default viewer). */
  { method: "GET", pattern: "/api/settings/default-role", access: "owner" },
  /** #1672 slice 4: body exactly DefaultRoleBody, member, viewer or an existing custom role (else 400 unknown_role). Two-step
   *  required, audited role.default. */
  { method: "PUT", pattern: "/api/settings/default-role", access: "owner" },
  /** #1672 slice 3 [automapal-orcie-be-3] (d1672-policies.md §8): PoliciesBody, the built-in rows and the stored ones;
   *  `?principal=` and `?resource=` filter. Two-step required (403 2fa_setup_required). */
  { method: "GET", pattern: "/api/policies", access: "owner" },
  /** Body exactly PolicyInput; answers 201 the Policy. 400 bad_request | outside_ceiling | fixed_role, 409 exists. Two-step
   *  required, audited policy.set, sends `policy.changed` to the owners and to the person or role it names. The principal is
   *  person:<id>, role:<name> or group:<sourceId>:<group> of a known sign-in source (#1672 criterion 5 [automapal-orcie-be-3]). */
  { method: "POST", pattern: "/api/policies", access: "owner" },
  /** Removes a stored row (204; 404 when unknown or built-in). Two-step required, audited policy.set, sends `policy.changed`. */
  { method: "DELETE", pattern: "/api/policies/:id", access: "owner" },
  /** `?resource=agent:<id>|room:<id>`: AccessBody, who may do what there and why. An owner, or a member holding agent.configure
   *  on the agent (room.manage on the room); anyone else 404. A DM has no access table (404). */
  { method: "GET", pattern: "/api/access", access: "session" },
  /** `?resource=`: AccessMeBody, the caller's own verbs on that resource, in PERMISSION_VERBS order. */
  { method: "GET", pattern: "/api/access/me", access: "session" },
];
