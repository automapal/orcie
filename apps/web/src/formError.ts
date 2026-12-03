import { ApiError } from "./api";
import type { AgentCreateRefusal } from "./contract";

const AGENT_REFUSAL_TEXT: Readonly<Record<AgentCreateRefusal, string>> = {
  name_taken: "That name is already used by another agent. Pick a different name.",
  agent_limit: "This workspace already has the most agents it allows. Remove one before hiring another.",
  hire_rate: "Too many agents in the last hour. Try again later.",
};

// The server's reasons are not a stable API, so the client shows its own text by status.
export function createErrorText(e: unknown, what: "agent" | "room"): string {
  if (e instanceof ApiError) {
    // The server's code decides the message; the status alone is ambiguous (409 covers two cases).
    if (what === "agent" && e.code !== undefined && Object.prototype.hasOwnProperty.call(AGENT_REFUSAL_TEXT, e.code)) {
      return AGENT_REFUSAL_TEXT[e.code as AgentCreateRefusal];
    }
    if (e.status === 400) return what === "agent" ? "The server did not accept that name, provider, CPU or memory. The CPU and memory may be more than this machine can give." : "The server did not accept that title.";
    if (e.status === 404) return "One of the chosen agents was not found.";
    if (what === "agent" && e.status === 429) return "Too many agents in the last hour. Try again later.";
    if (e.status === 403 || e.status === 401) return "You are not allowed to do that.";
  }
  return `Could not create the ${what}. Try again.`;
}
