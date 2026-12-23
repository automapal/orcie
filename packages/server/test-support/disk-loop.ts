// #194 [automapal-orcie-be]: why loop-mounted agent disks can't work on this Linux box, for the real-Docker disk tests. On
// macOS (Colima, Docker Desktop) the loop device is in the engine's VM, so this returns undefined there.
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";

/** The reason loop mounts can't work on this Linux host (no loop device, rootless Docker, no engine), or undefined. */
export function linuxLoopUnsupported(): string | undefined {
  if (process.platform !== "linux") return undefined;
  if (!existsSync("/dev/loop-control")) return "no /dev/loop-control (modprobe loop)";
  try {
    if (/rootless/.test(execFileSync("docker", ["info", "--format", "{{json .SecurityOptions}}"], { encoding: "utf8", timeout: 20_000 }))) return "Docker is rootless";
  } catch { return "docker info failed"; }
  return undefined;
}

/** Prints the skip reason (when the run opted in) where the walk can see it (vitest hides console output of a file whose tests all skip). */
export function noteSkip(name: string, why: string | undefined): void {
  if (why !== undefined && process.env["ORCIE_DISK_DOCKER"] === "1") process.stderr.write(`${name}: skipped: ${why}\n`);
}
