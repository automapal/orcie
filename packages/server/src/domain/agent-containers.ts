import { randomBytes } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { ContainerRuntime, CredentialStore, ContainerInfo } from "../ports.js";
import { claudeContainerEnv } from "../adapters/claude-provider.js";

export interface AgentContainers {
  /** Starts the agent's container if it is not running on the current image; idempotent. Storage is kept. */
  ensure(agentId: string): Promise<ContainerInfo>;
  /** The agent's own platform token, for the provider to call its service. */
  token(agentId: string): string | undefined;
  /** Where an agent's CPU and memory come from, asked at every start so a recreated container keeps its limits (D33). */
  useLimits(limitsFor: (agentId: string) => { cpus: number; memoryMb: number } | undefined): void;
}

/**
 * Per-agent container lifecycle: its storage folder, its own token (issued once, spec 02.5) and the one provider token it is
 * allowed to see (D21, D25). Only the Claude provider exists in v1, so every container gets the Claude token.
 */
export function createAgentContainers(opts: {
  runtime: ContainerRuntime; credentials: CredentialStore; image: string; dataDir: string;
  cpus?: number; memoryMb?: number; user?: string;
}): AgentContainers {
  const token = (agentId: string) => opts.credentials.get("agent", agentId);
  let limitsFor: (agentId: string) => { cpus: number; memoryMb: number } | undefined = () => undefined;
  return {
    token,
    useLimits(fn) { limitsFor = fn; },
    async ensure(agentId) {
      let t = token(agentId);
      if (!t) { t = randomBytes(32).toString("hex"); opts.credentials.put("agent", agentId, t); }
      const storageDir = join(opts.dataDir, "agents", agentId);
      mkdirSync(storageDir, { recursive: true, mode: 0o700 });
      return opts.runtime.ensure({
        agentId, image: opts.image, storageDir, env: claudeContainerEnv(opts.credentials, t),
        ...(limitsFor(agentId) ?? { cpus: opts.cpus ?? 1, memoryMb: opts.memoryMb ?? 2048 }), servicePort: 7000,
        ...(opts.user ? { user: opts.user } : {}),
      });
    },
  };
}
