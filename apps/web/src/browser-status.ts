// D58(d) / D62: where an agent's browser stands, as the server reports it (AgentView.browserStatus and the agent event).
// Only the values the contract names are kept; anything else is dropped, so the page never shows text the server chose.
import type { AgentBrowserStatus } from "./contract";
import { t } from "./i18n";

export const AGENT_BROWSER_STATUSES: readonly AgentBrowserStatus[] = ["off", "stopped", "running", "wrong_profile", "start_failed", "no_capacity"];

export function isAgentBrowserStatus(v: unknown): v is AgentBrowserStatus {
  return typeof v === "string" && (AGENT_BROWSER_STATUSES as readonly string[]).includes(v);
}

/** The fixed words for a browser that can't be used right now; undefined when there's nothing to say. */
export function browserProblem(s: AgentBrowserStatus | undefined): string | undefined {
  switch (s) {
    case "wrong_profile": return t("browserProblem.wrong_profile");
    case "start_failed": return t("browserProblem.start_failed");
    case "no_capacity": return t("browserProblem.no_capacity");
    default: return undefined;
  }
}
