// D121, Docker Desktop (Windows and macOS): the agent must never reach the host, where Orcie listens on 127.0.0.1. Orcie's
// server runs a short-lived helper in this container's network namespace that adds the drop rules (this container has no
// NET_ADMIN, so it can't remove them), then writes this run's stamp to a volume mounted here read-only. With
// ORCIE_HOST_BLOCK=1 the service waits, with no time limit, until that marker names this very run (runStamp); then it
// starts. A restart or a recreate is a new run, so an old marker never counts. Imported first by each entry point: the top-level await
// holds the service until then.
import { readFileSync, readlinkSync } from "node:fs";

export const HOST_BLOCK_MARKER = "/run/orcie-hostblock/ready";

/**
 * This container run, as the marker must name it: the network namespace, the kernel's boot id and the start time of the
 * container's PID 1 (clock ticks since boot, field 22 of /proc/1/stat). The namespace id alone isn't enough (QA on 93ebb907):
 * the kernel reuses a freed inode number, so a new namespace with no rules often gets the old one's id. A new run always
 * has a new PID 1 start time.
 */
export function runStamp(read: (p: string) => string = (p) => readFileSync(p, "utf8"), ns: () => string = () => readlinkSync("/proc/self/ns/net")): string | undefined {
  try {
    const n = ns(), boot = read("/proc/sys/kernel/random/boot_id").trim(), stat = read("/proc/1/stat");
    const start = stat.slice(stat.lastIndexOf(")") + 2).split(" ")[19];
    if (!/^net:\[\d+\]$/.test(n) || !/^[0-9a-f-]{36}$/.test(boot) || !start || !/^\d{1,20}$/.test(start)) return undefined;
    return `${n} ${boot} ${start}`;
  } catch { return undefined; }
}

/** True once the marker names exactly this run (runStamp). */
export function hostBlocked(read: (p: string) => string = (p) => readFileSync(p, "utf8"), ns: () => string = () => readlinkSync("/proc/self/ns/net")): boolean {
  const own = runStamp(read, ns);
  if (!own) return false;
  try { return read(HOST_BLOCK_MARKER).trim() === own; } catch { return false; }
}

export async function waitForHostBlock(env: NodeJS.ProcessEnv = process.env, check: () => boolean = () => hostBlocked(), sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))): Promise<void> {
  if (env["ORCIE_HOST_BLOCK"] !== "1") return;
  let said = false;
  while (!check()) {
    if (!said) { console.error("waiting for Orcie's host block before starting (D121)"); said = true; }
    await sleep(200);
  }
}

await waitForHostBlock();
