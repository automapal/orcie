import { ApiError } from "./api";
import type { AgentCreateRefusal, AgentProfile } from "./contract";
import { PROFILE_LIMITS } from "./contract";
import { forbiddenText } from "./notEncrypted";
import { getLocale, t, type TKey } from "./i18n";

function tooLongText(field: keyof AgentProfile | undefined): string {
  return field
    ? t("profile.err.field", { field: t(`profile.errField.${field}`), max: PROFILE_LIMITS[field].toLocaleString(getLocale()) })
    : t("profile.err.long");
}

/** Text for a failed profile save (PATCH). Written here, never taken from the server. */
export function profileErrorText(e: unknown): string {
  if (e instanceof ApiError) {
    if (e.code === "profile_too_long") return tooLongText(e.field);
    if (e.code === "browser_unavailable") return t("profile.err.browserUnavailable");
    if (e.code === "needs_web") return t("profile.err.needsWeb");
    if (e.status === 400) return t("profile.err.rejected");
    if (e.status === 404) return t("profile.err.notFound");
    if (e.status === 403 || e.status === 401) return forbiddenText(e);
  }
  return t("profile.err.save");
}

const AGENT_REFUSAL_KEY: Readonly<Record<AgentCreateRefusal, TKey>> = {
  name_taken: "createErr.name_taken",
  agent_limit: "createErr.agent_limit",
  hire_rate: "createErr.hire_rate",
};

// The server's reasons are not a stable API, so the client shows its own text by status.
export function createErrorText(e: unknown, what: "agent" | "room"): string {
  if (e instanceof ApiError) {
    // The server's code decides the message; the status alone is ambiguous (409 covers two cases).
    if (what === "agent" && e.code !== undefined && Object.prototype.hasOwnProperty.call(AGENT_REFUSAL_KEY, e.code)) {
      return t(AGENT_REFUSAL_KEY[e.code as AgentCreateRefusal]);
    }
    if (what === "agent" && e.code === "profile_too_long") return tooLongText(e.field);
    if (e.status === 400) return t(what === "agent" ? "createErr.agentRejected" : "createErr.roomRejected");
    if (e.status === 404) return t("createErr.agentMissing");
    if (what === "agent" && e.status === 429) return t("createErr.hire_rate");
    if (e.status === 403 || e.status === 401) return forbiddenText(e);
  }
  return t(what === "agent" ? "createErr.agent" : "createErr.room");
}
