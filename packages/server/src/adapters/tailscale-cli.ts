// D107: running the `tailscale` CLI (design docs/design/d107-tailscale.md § 5). execFile with argument lists only, never a shell,
// with a timeout. The server only reads status here; changing serve config is the `orcie public tailscale` command's job.
// Author: automapal-backend-dev.
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { delimiter, join } from "node:path";

/** The macOS app's CLI (App Store and standalone builds), used when `tailscale` isn't on PATH. */
export const MAC_APP_CLI = "/Applications/Tailscale.app/Contents/MacOS/Tailscale";

/** The `tailscale` binary: on PATH first, then (macOS) the app's own CLI; undefined when neither exists. */
export function findTailscale(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform, exists: (p: string) => boolean = existsSync): string | undefined {
  for (const dir of (env["PATH"] ?? "").split(delimiter)) {
    if (!dir) continue;
    const p = join(dir, platform === "win32" ? "tailscale.exe" : "tailscale");
    if (exists(p)) return p;
  }
  if (platform === "darwin" && exists(MAC_APP_CLI)) return MAC_APP_CLI;
  return undefined;
}

/** Runs the CLI: stdout on exit 0, else the error (with its code and stderr). */
export function runTailscale(bin: string, args: readonly string[], timeoutMs = 5000): Promise<{ ok: true; stdout: string } | { ok: false; code: number | string | undefined; stderr: string }> {
  return new Promise((resolve) => {
    execFile(bin, [...args], { timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024, encoding: "utf8" }, (err, stdout, stderr) => {
      if (err) resolve({ ok: false, code: (err as { code?: number | string }).code, stderr: String(stderr ?? "") });
      else resolve({ ok: true, stdout: String(stdout) });
    });
  });
}

/** `tailscale serve status --json`, parsed; undefined on any failure (missing CLI, denied, timed out, bad JSON). */
export async function readServeStatus(bin: string | undefined = findTailscale()): Promise<unknown> {
  if (!bin) return undefined;
  const r = await runTailscale(bin, ["serve", "status", "--json"]);
  if (!r.ok) return undefined;
  try {
    const v: unknown = JSON.parse(r.stdout.trim() === "" ? "{}" : r.stdout);
    return v && typeof v === "object" && !Array.isArray(v) ? v : undefined;
  } catch { return undefined; }
}
