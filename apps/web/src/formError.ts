import { ApiError } from "./api";
import type { AgentCreateRefusal, AgentProfile } from "./contract";
import { PROFILE_LIMITS } from "./contract";
import { forbiddenText } from "./notEncrypted";

const FIELD_NAME: Readonly<Record<keyof AgentProfile, string>> = { role: "Role", description: "Description", instructions: "Instructions", skills: "Skills", startingMemory: "Starting memory" };

function tooLongText(field: keyof AgentProfile | undefined): string {
  return field
    ? `${FIELD_NAME[field]} is too long. The most it can be is ${PROFILE_LIMITS[field].toLocaleString("en")} characters.`
    : "The profile is too long. Role can be up to 60 characters, description 200 and instructions 4,000.";
}

/** Text for a failed profile save (PATCH). Written here, never taken from the server. */
export function profileErrorText(e: unknown): string {
  if (e instanceof ApiError) {
    if (e.code === "profile_too_long") return tooLongText(e.field);
    if (e.code === "browser_unavailable") return "The browser isn't available in this version yet.";
    if (e.code === "needs_web") return "The browser needs web access. Turn web access on first.";
    if (e.status === 400) return "The server did not accept that profile.";
    if (e.status === 404) return "That agent was not found.";
    if (e.status === 403 || e.status === 401) return forbiddenText(e);
  }
  return "Could not save the profile. Try again.";
}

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
    if (what === "agent" && e.code === "profile_too_long") return tooLongText(e.field);
    if (e.status === 400) return what === "agent" ? "The server did not accept that name, provider, CPU or memory. The CPU and memory may be more than this machine can give." : "The server did not accept that title.";
    if (e.status === 404) return "One of the chosen agents was not found.";
    if (what === "agent" && e.status === 429) return "Too many agents in the last hour. Try again later.";
    if (e.status === 403 || e.status === 401) return forbiddenText(e);
  }
  return `Could not create the ${what}. Try again.`;
}
