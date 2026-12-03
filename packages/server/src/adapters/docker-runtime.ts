import { execFile } from "node:child_process";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isValidId } from "@orcie/contract";
import type { ContainerInfo, ContainerRuntime, ContainerSpec } from "../ports.js";

export type Exec = (argv: readonly string[]) => Promise<{ code: number; stdout: string; stderr: string }>;

/** Runs the Docker-compatible CLI without a shell: arguments are an array, never a string. */
export const cliExec = (bin = "docker"): Exec => (argv) =>
  new Promise((resolve) => {
    execFile(bin, [...argv], { maxBuffer: 16 * 1024 * 1024 }, (err, stdout, stderr) => {
      const code = err ? (typeof (err as { code?: unknown }).code === "number" ? ((err as { code: number }).code) : 1) : 0;
      resolve({ code, stdout: String(stdout), stderr: String(stderr) });
    });
  });

const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

export function createDockerRuntime(opts: { workspaceId: string; exec?: Exec }): ContainerRuntime {
  if (!isValidId(opts.workspaceId)) throw new Error("invalid workspace id");
  const exec = opts.exec ?? cliExec();
  const nameOf = (agentId: string) => {
    if (!isValidId(agentId)) throw new Error("invalid agent id");
    return `orcie-${opts.workspaceId}-${agentId}`.toLowerCase();
  };
  const must = async (argv: string[]) => {
    const r = await exec(argv);
    if (r.code !== 0) throw new Error(`container runtime failed: ${argv[0]} (${r.stderr.trim().split("\n")[0] ?? ""})`);
    return r;
  };
  const num = (n: number, what: string) => {
    if (!Number.isFinite(n) || n <= 0) throw new Error(`invalid ${what}`);
    return String(n);
  };

  async function inspect(agentId: string): Promise<ContainerInfo> {
    const r = await exec(["inspect", "--format", "{{json .}}", nameOf(agentId)]);
    if (r.code !== 0) return { state: "missing" };
    const j = JSON.parse(r.stdout) as {
      State?: { Running?: boolean }; Config?: { Image?: string };
      NetworkSettings?: { Ports?: Record<string, Array<{ HostIp?: string; HostPort?: string }> | null> };
    };
    const bind = Object.values(j.NetworkSettings?.Ports ?? {}).flat().find((b) => b?.HostPort);
    const running = j.State?.Running === true;
    return {
      state: running ? "running" : "stopped",
      ...(j.Config?.Image ? { image: j.Config.Image } : {}),
      ...(running && bind?.HostPort ? { hostPort: Number(bind.HostPort) } : {}),
    };
  }

  return {
    inspect,
    async ensure(spec: ContainerSpec) {
      const name = nameOf(spec.agentId);
      for (const k of Object.keys(spec.env)) if (!ENV_NAME.test(k)) throw new Error("invalid environment name");
      for (const v of Object.values(spec.env)) if (/[\r\n]/.test(v)) throw new Error("invalid environment value");
      const cpus = num(spec.cpus, "cpus"), mem = num(spec.memoryMb, "memory");
      const port = Number(num(spec.servicePort, "port"));
      const current = await inspect(spec.agentId);
      if (current.state === "running" && current.image === spec.image) return current;
      if (current.state !== "missing") await must(["rm", "--force", name]);
      // Secrets go through a private env file, never argv (visible in process lists).
      const dir = mkdtempSync(join(tmpdir(), "orcie-env-"));
      const envFile = join(dir, "env");
      try {
        writeFileSync(envFile, Object.entries(spec.env).map(([k, v]) => `${k}=${v}\n`).join(""), { mode: 0o600 });
        chmodSync(envFile, 0o600);
        await must([
          "run", "--detach", "--name", name, "--env-file", envFile,
          "--user", "1000:1000", "--cap-drop", "ALL", "--security-opt", "no-new-privileges",
          "--cpus", cpus, "--memory", `${mem}m`,
          "--publish", `127.0.0.1::${port}`,
          "--volume", `${spec.storageDir}:/data`,
          "--restart", "unless-stopped",
          spec.image,
        ]);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
      return inspect(spec.agentId);
    },
    async stop(agentId) { await must(["stop", nameOf(agentId)]); },
    async remove(agentId) { await exec(["rm", "--force", nameOf(agentId)]); },
    async setLimits(agentId, l) { await must(["update", "--cpus", num(l.cpus, "cpus"), "--memory", `${num(l.memoryMb, "memory")}m`, "--memory-swap", `${num(l.memoryMb, "memory")}m`, nameOf(agentId)]); },
    async logs(agentId, tail) { return (await must(["logs", "--tail", String(Math.max(1, Math.floor(tail))), nameOf(agentId)])).stdout; },
    exec: (agentId, argv) => exec(["exec", nameOf(agentId), ...argv]),
  };
}
