// D121, Docker Desktop (Windows and macOS): the agent must never reach the host, where Orcie listens on 127.0.0.1. Orcie's
// server runs a short-lived helper in this container's network namespace that adds the drop rules (this container has no
// NET_ADMIN, so it can't remove them), then writes this namespace's id to a volume mounted here read-only. With
// ORCIE_HOST_BLOCK=1 the service waits, with no time limit, until that marker names its own namespace; then it starts.
// A restart gets a fresh namespace, so an old marker never counts. Imported first by each entry point: the top-level await
// holds the service until then.
import { readFileSync, readlinkSync } from "node:fs";

export const HOST_BLOCK_MARKER = "/run/orcie-hostblock/ready";

/** True once the marker names exactly this network namespace (`net:[<inode>]`). */
export function hostBlocked(read: (p: string) => string = (p) => readFileSync(p, "utf8"), ns: () => string = () => readlinkSync("/proc/self/ns/net")): boolean {
  let own: string, marker: string;
  try { own = ns(); marker = read(HOST_BLOCK_MARKER).trim(); } catch { return false; }
  return /^net:\[\d+\]$/.test(own) && marker === own;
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
