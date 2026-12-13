/**
 * `orcie doctor` and GET /api/doctor share one check shape. The CLI prints every check it can make from the host; the server
 * answers only what it can see while running (no set-up or "is it running" rows), owner only.
 *
 * For the web, `detail` and `fix` never carry a path, host name, address or port: they say "the data folder" or "the agent's
 * container". `fix` is the plain sentence the CLI prints; a command in it is text, never a link.
 */
export type DoctorLevel = "ok" | "warn" | "fail";

/** Stable ids: key rows and buttons on these, never on `name` (display text). Not every id is in every answer. */
export const DOCTOR_CHECK_IDS = [
  "setup", "server", "server-build", "server-log", "providers", "agents", "agents-localhost", "browser-sandbox", "browser-consent", "disk",
] as const;
export type DoctorCheckId = (typeof DOCTOR_CHECK_IDS)[number];

/** A button the page may show for a check: Settings → AI providers, or restarting the agents in `agentIds`. */
export type DoctorAction = "providers" | "restart-agents";

export interface DoctorCheck {
  readonly id: DoctorCheckId;
  readonly name: string;
  readonly level: DoctorLevel;
  readonly detail: string;
  readonly fix?: string;
  readonly action?: DoctorAction;
  /** Only with `action: "restart-agents"`: the agents to restart (POST /api/agents/:id/restart each). */
  readonly agentIds?: readonly string[];
}

/** GET /api/doctor, owner only, in the CLI's order. */
export interface DoctorBody {
  readonly checks: readonly DoctorCheck[];
}
