import type { RoutePolicy } from "./index.js";

/**
 * M1 route table. Anything not listed is owner-only (default deny, spec 04 section 4).
 * Access meaning:
 *   health  - data-free, the only public route
 *   local   - no sign-in only for a local request (loopback socket, local Host, no proxy
 *             headers); everyone else needs an owner session
 *   session - any signed-in session
 *   viewer  - approved person with a grant for the target (read)
 *   member  - approved person with a grant and "can send" (write)
 *   owner   - owner session that passed the second factor
 */
export const M1_ROUTES: readonly RoutePolicy[] = [
  { method: "GET", pattern: "/api/health", access: "health" },
  { method: "GET", pattern: "/api/status", access: "local" },
  { method: "GET", pattern: "/api/session", access: "session" },
  { method: "POST", pattern: "/api/session/logout", access: "session" },
  { method: "GET", pattern: "/api/events", access: "viewer" },
  { method: "GET", pattern: "/api/conversations", access: "viewer" },
  { method: "GET", pattern: "/api/conversations/:id", access: "viewer" },
  { method: "GET", pattern: "/api/conversations/:id/messages", access: "viewer" },
  { method: "POST", pattern: "/api/conversations/:id/messages", access: "member" },
  { method: "GET", pattern: "/api/search", access: "viewer" },
  { method: "POST", pattern: "/api/files", access: "owner" },
  { method: "GET", pattern: "/api/files/:id", access: "viewer" },
];
