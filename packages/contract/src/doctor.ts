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
  "setup", "server", "server-build", "server-log", "providers", "agents", "agents-localhost", "agents-reach", "containers-stray", "containers-hostblock-orphan", "containers-hostblock-busy", "browser-sandbox", "browser-consent", "disk", "agent-disks", "lan-https", "vm",
] as const;
export type DoctorCheckId = (typeof DOCTOR_CHECK_IDS)[number];

/** A button the page may show for a check: Settings → AI providers, or restarting the agents in `agentIds`. */
export type DoctorAction = "providers" | "restart-agents";

/**
 * D140d: which sentence `detail` is, so the web can say it in the person's language. `detail` and `fix` stay English (the CLI
 * prints them). The `fix` follows from the code and `level`; `params` holds the words the sentence is built from. Server rows
 * only: the CLI-only rows (setup, server, server-build, browser-consent) have no code.
 */
export const DOCTOR_CODES = [
  "providers.none_signed_in", "providers.agents_signed_out", "providers.ok",
  "agents.start_failed", "agents.ok",
  "agents-localhost.ok", "agents-localhost.problem",
  "browser-sandbox.off", "disk.free", "agent-disks.ok", "agent-disks.full", "server-log.big",
  "lan-https.ok", "lan-https.queued", "lan-https.waiting", "lan-https.problem", "lan-https.not_linked", "lan-https.no_lan_interface",
  "vm.ok", "vm.warnings", "vm.restarting", "vm.resize_failed", "vm.unreadable",
] as const;
export type DoctorCode = (typeof DOCTOR_CODES)[number];
/** Names (agents, providers) are arrays; sizes are numbers (GB or MB as the code says). */
export type DoctorParams = Readonly<Record<string, number | readonly string[]>>;

export interface DoctorCheck {
  readonly id: DoctorCheckId;
  readonly code?: DoctorCode;
  readonly params?: DoctorParams;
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
