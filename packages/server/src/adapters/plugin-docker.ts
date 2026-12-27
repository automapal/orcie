// #1440 slice 2 [automapal-orcie-be]: each enabled plugin as one `docker run -i` container (docs/design/plugin-host.md §3). No
// network, no capabilities, a read-only root, a small /tmp, a non-root user, pid, memory and cpu caps (the flags of the egress
// sidecar in docker-runtime.ts), the package read-only at /plugin, and no env but ORCIE_PLUGIN_ID and ORCIE_API. No data volume,
// vault, Docker socket or host path. Secrets are never passed in the environment (§6).
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { PLUGIN_API_VERSION } from "@orcie/contract";
import { LOG_LIMIT, WORKSPACE_LABEL } from "./docker-runtime.js";
import type { PluginProcess, PluginProcessFactory, PluginProcessSpec } from "../ports.js";

export const PLUGIN_CONTAINER_PREFIX = "orcie-plugin-";
/** node20 is the only runtime in v1 (contract PLUGIN_RUNTIMES). */
export const PLUGIN_NODE20_IMAGE = "node:20-bookworm-slim";
/** The image's own unprivileged user. */
export const PLUGIN_USER = "1000:1000";

export interface PluginDockerOptions {
  readonly workspaceId: string;
  readonly image?: string;
  readonly docker?: string;
}

/** How long a kill waits for `docker rm --force` before it reports the exit anyway. */
export const PLUGIN_RM_WAIT_MS = 10_000;

/** One container name per run (`orcie-plugin-<id>-<run>`), so a restart never collides with, and a late `docker rm` of the
 *  old run never removes, the new run's container. */
export function pluginContainerName(pluginId: string, runId: string): string {
  return `${PLUGIN_CONTAINER_PREFIX}${pluginId}-${runId}`;
}

/** The whole `docker` argument list for one plugin run. Exported for the flag test. */
export function pluginDockerArgs(spec: PluginProcessSpec, o: PluginDockerOptions, runId: string): string[] {
  if (spec.entry.startsWith("/") || spec.entry.split("/").includes("..")) throw new Error("plugin entry must stay inside the package");
  return [
    "run", "-i", "--rm", "--init", ...LOG_LIMIT,
    "--name", pluginContainerName(spec.pluginId, runId),
    "--label", `${WORKSPACE_LABEL}=${o.workspaceId}`, "--label", `com.automapal.orcie.plugin=${spec.pluginId}`,
    "--network", "none",
    "--user", PLUGIN_USER, "--cap-drop", "ALL", "--security-opt", "no-new-privileges", "--read-only",
    "--tmpfs", "/tmp:rw,nosuid,nodev,size=16m",
    "--cpus", "1", "--memory", "256m", "--memory-swap", "256m", "--pids-limit", "64",
    "--mount", `type=bind,source=${spec.packageDir},target=/plugin,readonly`,
    "--workdir", "/plugin",
    "--env", `ORCIE_PLUGIN_ID=${spec.pluginId}`, "--env", `ORCIE_API=${PLUGIN_API_VERSION}`,
    "--", o.image ?? PLUGIN_NODE20_IMAGE, "node", `/plugin/${spec.entry}`,
  ];
}

export function dockerPluginProcesses(o: PluginDockerOptions): PluginProcessFactory {
  return (spec): PluginProcess => {
    // The child gets only PATH and the Docker client's own settings: none of the server's environment reaches the plugin.
    const env: NodeJS.ProcessEnv = { PATH: process.env.PATH };
    for (const k of ["DOCKER_HOST", "DOCKER_CONTEXT", "DOCKER_CONFIG", "HOME"]) if (process.env[k]) env[k] = process.env[k];
    const runId = randomBytes(4).toString("hex");
    const name = pluginContainerName(spec.pluginId, runId);
    const child = spawn(o.docker ?? "docker", pluginDockerArgs(spec, o, runId), { stdio: ["pipe", "pipe", "pipe"], env });
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdin.on("error", () => {}); // a closed pipe shows up as the exit
    let exited = false, killed = false;
    let removed: Promise<void> | undefined;
    const exitCbs: Array<(c: number | null) => void> = [];
    const report = (c: number | null) => { if (exited) return; exited = true; for (const cb of exitCbs) cb(c); };
    // After a kill, the exit is reported only once this run's container is removed (or the wait ran out), so the supervisor's
    // restart starts after the old container is gone.
    const done = (c: number | null) => { if (removed) void removed.then(() => report(c)); else report(c); };
    child.on("exit", (code) => done(code));
    child.on("error", () => done(null));
    return {
      write: (line) => { if (!exited) child.stdin.write(line); },
      onStdout: (cb) => { child.stdout.on("data", cb); },
      onStderr: (cb) => { child.stderr.on("data", cb); },
      onExit: (cb) => { exitCbs.push(cb); },
      kill: () => {
        if (exited || killed) return;
        killed = true;
        // `docker run --rm` killed from outside can leave the container; remove this run's container by its own name.
        removed = new Promise<void>((res) => {
          const t = setTimeout(res, PLUGIN_RM_WAIT_MS);
          const end = () => { clearTimeout(t); res(); };
          spawn(o.docker ?? "docker", ["rm", "--force", name], { stdio: "ignore", env }).on("exit", end).on("error", end);
        });
        child.kill("SIGKILL");
      },
    };
  };
}
