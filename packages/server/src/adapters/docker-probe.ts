// #176: one-shot `docker run --rm` containers (doctor's sandbox probes, the disk helpers, the read-only volume copy) are named
// and labelled, so one that fails to start is removed instead of staying behind as a `Created` container with a random name.
// The leftovers of an earlier run (a server killed mid-probe, or an engine that kept a failed one) are swept at startup.
// [automapal-orcie-be-4]
import { randomBytes } from "node:crypto";

export const PROBE_LABEL_KEY = "orcie.probe";
export const PROBE_LABEL = `${PROBE_LABEL_KEY}=1`;

export type ProbeRun = (argv: readonly string[]) => Promise<{ code: number; stdout: string; stderr: string }>;

/** A fresh name for one probe container: `orcie-probe-<12 hex>`. */
export function probeName(): string {
  return `orcie-probe-${randomBytes(6).toString("hex")}`;
}

/** The argv of a one-shot probe: `run --rm --name <name> --label orcie.probe=1`, then `rest` (options, image, command). */
export function probeArgs(name: string, rest: readonly string[]): string[] {
  return ["run", "--rm", "--name", name, "--label", PROBE_LABEL, ...rest];
}

/**
 * Runs `rest` as a named, labelled one-shot container. When the run fails (the start refused, a timeout, a non-zero exit),
 * `docker rm -f <name>` removes whatever is left; its own failure is ignored (usually there is nothing left to remove).
 */
export async function runProbe<R extends { code: number }>(run: (argv: readonly string[]) => Promise<R>, rest: readonly string[], rm: (argv: readonly string[]) => Promise<unknown> = run): Promise<R> {
  const name = probeName();
  let r: R;
  try {
    r = await run(probeArgs(name, rest));
  } catch (e) {
    await rm(["rm", "-f", name]).catch(() => undefined);
    throw e;
  }
  if (r.code !== 0) await rm(["rm", "-f", name]).catch(() => undefined);
  return r;
}

/** Removes probe containers that never started (`status=created`); returns how many were removed. Never throws. */
export async function sweepProbes(run: ProbeRun): Promise<number> {
  try {
    const ls = await run(["ps", "-a", "--quiet", "--filter", `label=${PROBE_LABEL}`, "--filter", "status=created"]);
    if (ls.code !== 0) return 0;
    const ids = ls.stdout.split("\n").map((s) => s.trim()).filter((s) => /^[a-f0-9]{6,64}$/.test(s));
    if (!ids.length) return 0;
    const rm = await run(["rm", "-f", ...ids]);
    return rm.code === 0 ? ids.length : 0;
  } catch {
    return 0;
  }
}
