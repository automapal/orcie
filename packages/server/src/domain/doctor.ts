// GET /api/doctor: the install checks the running server can see, in the shape `orcie doctor` prints (contract doctor.ts).
// Pure: the server gathers the facts, this turns them into checks. No path, host name, address or port goes into the words.
import type { DoctorCheck } from "@orcie/contract";

export interface DoctorFacts {
  /** False with the fake provider (tests, `--fake`): provider and container rows don't apply. */
  readonly containers: boolean;
  /** Providers signed in on this server, by display name. */
  readonly signedIn: readonly string[];
  /** Container agents whose provider isn't signed in, by name, with that provider's display name. */
  readonly signedOutAgents: readonly { readonly name: string; readonly provider: string }[];
  /** Container agents whose last container start or restart failed (cleared by a later success). */
  readonly startFailed: readonly { readonly id: string; readonly name: string }[];
  /** How many container agents there are. */
  readonly agentCount: number;
  /** D58(d): agents whose browser had to stay off at their last start, and why. */
  readonly browserOff: readonly { readonly name: string; readonly why: "wrong_profile" | "start_failed" }[];
  /** Free space for the data folder in bytes; undefined when it can't be read. */
  readonly diskFreeBytes: number | undefined;
  /** The server log's size in bytes; undefined when there is none. */
  readonly logBytes: number | undefined;
}

const GB = 1024 ** 3, MB = 1024 ** 2;
const list = (names: readonly string[]) => names.join(", ");

export function doctorChecks(f: DoctorFacts): DoctorCheck[] {
  const out: DoctorCheck[] = [];
  if (f.containers) {
    if (f.signedIn.length === 0) {
      out.push({ id: "providers", name: "AI providers", level: "fail", detail: "none signed in, so no agent can answer", fix: "Sign in under Settings → AI providers.", action: "providers" });
    } else if (f.signedOutAgents.length > 0) {
      const providers = [...new Set(f.signedOutAgents.map((a) => a.provider))];
      out.push({ id: "providers", name: "AI providers", level: "fail",
        detail: `${list(providers)} ${providers.length === 1 ? "is" : "are"} not signed in, so ${list(f.signedOutAgents.map((a) => a.name))} can't answer`,
        fix: "Sign in under Settings → AI providers.", action: "providers" });
    } else {
      out.push({ id: "providers", name: "AI providers", level: "ok", detail: list(f.signedIn) });
    }
    out.push(f.startFailed.length > 0
      ? { id: "agents", name: "Agents", level: "fail", detail: `the agent's container didn't start for ${list(f.startFailed.map((a) => a.name))}`,
          fix: "Restart the agent. If it still doesn't start, see `orcie logs`.", action: "restart-agents", agentIds: f.startFailed.map((a) => a.id) }
      : { id: "agents", name: "Agents", level: "ok", detail: `${f.agentCount} agent${f.agentCount === 1 ? "" : "s"}, none stuck` });
    if (f.browserOff.length > 0) {
      const profile = f.browserOff.filter((b) => b.why === "wrong_profile").map((b) => b.name);
      const failed = f.browserOff.filter((b) => b.why === "start_failed").map((b) => b.name);
      const parts = [...(profile.length ? [`the browser sandbox isn't loaded, so ${list(profile)} work${profile.length === 1 ? "s" : ""} without a browser`] : []),
        ...(failed.length ? [`the browser didn't start for ${list(failed)}`] : [])];
      out.push({ id: "browser-sandbox", name: "Browser sandbox", level: "warn", detail: parts.join("; "),
        fix: "Agents still answer, with their browser off. Run `orcie doctor` on this computer for the exact fix." });
    }
  }
  if (f.diskFreeBytes !== undefined) {
    const gb = f.diskFreeBytes / GB;
    out.push({ id: "disk", name: "Disk", level: gb < 2 ? "fail" : gb < 10 ? "warn" : "ok", detail: `${gb.toFixed(1)} GB free for the data folder`,
      ...(gb < 10 ? { fix: "Free some disk space; agents and their browsers write under the data folder." } : {}) });
  }
  if (f.logBytes !== undefined && f.logBytes > 200 * MB) {
    out.push({ id: "server-log", name: "Server log", level: "warn", detail: `${Math.round(f.logBytes / MB)} MB`, fix: "It is safe to empty the server log in the data folder while Orcie is stopped." });
  }
  return out;
}
