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
  /** Applies new limits to the agent's container now if it exists; a container not yet made gets them at its start (useLimits). */
  setLimits(agentId: string, limits: { cpus: number; memoryMb: number }): Promise<void>;
  /** The engine's CPUs and memory, if the runtime can tell. */
  engine(): Promise<{ cpus: number; memoryMb: number } | undefined>;
  /** Restart: removes the container and starts a new one on the current image. Storage is kept. */
  recreate(agentId: string): Promise<ContainerInfo>;
  /** Stops the container without removing it (before packing its storage); `ensure` starts it again. */
  halt(agentId: string): Promise<void>;
  /** Lay-off: removes the container for good and drops the agent's platform token. Storage stays on disk. */
  retire(agentId: string): Promise<void>;
  /** The agent's storage folder on the host. */
  storageDir(agentId: string): string;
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
  const api: AgentContainers = {
    token,
    useLimits(fn) { limitsFor = fn; },
    storageDir: (agentId) => join(opts.dataDir, "agents", agentId),
    async recreate(agentId) {
      await opts.runtime.remove(agentId);
      return api.ensure(agentId);
    },
    async halt(agentId) {
      // Resolves only once the container is confirmed not running; a stop that fails on a live container throws (QA, 6a841b5).
      try { await opts.runtime.stop(agentId); } catch (e) {
        if ((await opts.runtime.inspect(agentId)).state === "running") throw e;
      }
      if ((await opts.runtime.inspect(agentId)).state === "running") throw new Error("the agent's container is still running");
    },
    async engine() { try { return await opts.runtime.engine?.(); } catch { return undefined; } },
    async setLimits(agentId, l) {
      if ((await opts.runtime.inspect(agentId)).state === "missing") return;
      await opts.runtime.setLimits(agentId, l);
    },
    async retire(agentId) {
      await opts.runtime.remove(agentId);
      opts.credentials.remove("agent", agentId);
    },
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
  return api;
}
