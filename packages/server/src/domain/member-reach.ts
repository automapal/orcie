// The routes a signed-in member or viewer (not an owner) can get past the member gate, by "METHOD pattern".
// Moved out of server.ts for #1633 [automapal-orcie-be-4], so the gate and the route-table test read one list: every route here
// must carry a `perm` key in @orcie/contract routes.ts (d1632-signin-plugins.md §5). Each handler still filters by grant itself.

/** #1317 [automapal-orcie-be-3]: owner routes a D125 manager reaches for an agent they manage (`:id`). "read" needs only an
 * approved member; "write" also needs canSend. #1320: stop, pause and resume are write. */
export const MEMBER_AGENT_ROUTES: ReadonlyMap<string, "read" | "write"> = new Map<string, "read" | "write">([
  ["GET /api/agents/:id/limits", "read"], ["PUT /api/agents/:id/limits", "write"], ["PUT /api/agents/:id/autonomy", "write"],
  ["GET /api/agents/:id/profile/history", "read"], ["GET /api/agents/:id/runbooks", "read"], ["GET /api/agents/:id/runbooks/:name", "read"],
  ["GET /api/agents/:id/proposals", "read"], ["POST /api/agents/:id/proposals/:pid/reject", "write"],
  ["POST /api/agents/:id/stop", "write"], ["POST /api/agents/:id/pause", "write"], ["POST /api/agents/:id/resume", "write"],
]);

/** #1317 item 1 (lead #347, #349): list routes a manager reads (GET only), filtered in the handler to the agents they manage. */
export const MEMBER_READ_LISTS: ReadonlySet<string> = new Set(["/api/reminders", "/api/promises", "/api/tasks", "/api/activity", "/api/usage"]);

/** #1780: the agent browser routes; who reaches them for an agent is `browserAllowed` in server.ts. */
export const MEMBER_BROWSER_ROUTES: ReadonlySet<string> = new Set([
  "GET /api/agents/:id/browser", "GET /api/agents/:id/browser/downloads", "GET /api/agents/:id/browser/live", "GET /api/agents/:id/browser/screenshot",
  "POST /api/agents/:id/browser/decline", "POST /api/agents/:id/browser/downloads/clear", "POST /api/agents/:id/browser/release", "POST /api/agents/:id/browser/restart",
  "POST /api/agents/:id/browser/take", "POST /api/agents/:id/browser/type",
]);

/** L2.3, GAPS 149, #1317: the event stream, conversations, files, search, the org chart and a managed agent's requests and tasks. */
const MEMBER_OPEN_ROUTES: ReadonlySet<string> = new Set([
  "GET /api/org", "GET /api/events", "GET /api/conversations", "GET /api/conversations/:id", "GET /api/conversations/:id/messages",
  "GET /api/conversations/:id/threads/:seq", "GET /api/search", "GET /api/files/:id", "GET /api/requests",
  ...[...MEMBER_READ_LISTS].map((p) => `GET ${p}`),
  "POST /api/conversations/:id/messages", "POST /api/rooms/:id/agents",
  "POST /api/requests/:id/answer", "POST /api/requests/:id/snooze", "POST /api/requests/:id/dismiss",
  "POST /api/tasks/:id/cancel", "PATCH /api/org/agents/:id", "POST /api/org/agents",
  // #1669 [automapal-orcie-be]: a person's own to-dos; the handler answers only the recipient.
  "GET /api/todos", "POST /api/todos/:id/complete", "POST /api/todos/:id/rework", "POST /api/todos/:id/reject",
  // #1659 slice 2 [automapal-orcie-be-4] (d1659 §10): the handlers answer a sharer, or the caller's own shares, only.
  "GET /api/agents/:id/sharing", "PUT /api/agents/:id/sharing", "GET /api/agents/shared-with-me",
  // #1659 slice 3 [automapal-orcie-be-4] (d1659 §6, §10): the handlers answer a room admin (or an agent's sharer) only.
  "POST /api/rooms/:id/members", "DELETE /api/rooms/:id/members/:agentId",
  "GET /api/rooms/:id/admins", "PUT /api/rooms/:id/admins/:personId", "DELETE /api/rooms/:id/admins/:personId",
  // D3667 slice 2 [automapal-orcie-be-2] (§1.6, §4): a room member invites, a room owner approves or declines; the handlers check.
  "GET /api/rooms/:id/invites", "POST /api/rooms/:id/invites", "POST /api/rooms/:id/invites/:inviteId/approve", "DELETE /api/rooms/:id/invites/:inviteId",
]);

/** The gate's plain list (not the per-agent or browser routes, which have their own checks). */
export const memberOpenRoute = (method: string, pattern: string): boolean => MEMBER_OPEN_ROUTES.has(`${method} ${pattern}`);

/** Every route a member or viewer may reach past the gate, given the right grant. */
export const MEMBER_REACHABLE: ReadonlySet<string> = new Set([...MEMBER_OPEN_ROUTES, ...MEMBER_AGENT_ROUTES.keys(), ...MEMBER_BROWSER_ROUTES]);
