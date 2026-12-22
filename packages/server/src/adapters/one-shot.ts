// #176: one-shot `docker run --rm` containers (the doctor's probes, the disk helpers) get a name and a label, and are removed
// when their run fails. `--rm` removes a container only after it has started and exited; one whose start fails (or whose
// client is killed by a timeout) stays in Created with a random name, and nothing could find it again. [automapal-orcie-be-4]
import { randomBytes } from "node:crypto";
import type { Exec } from "./docker-runtime.js";

/** Set on every one-shot container, so a left-over one can be listed with `docker ps -a --filter label=orcie.probe=1`. */
export const PROBE_LABEL = "orcie.probe=1";
const NAME = /^orcie-probe-[a-f0-9]{16}$/;
export const oneShotName = () => `orcie-probe-${randomBytes(8).toString("hex")}`;

/**
 * Runs `docker run --rm --name <orcie-probe-…> --label orcie.probe=1 <args>`. `args` is everything after `run`, so the image and
 * its command stay where the caller put them. On a nonzero code or a thrown run, `docker rm -f <name>` removes whatever is left;
 * that removal's own result is ignored (the container is usually gone already) and the run's result or error is passed on.
 */
export const runOneShot = async (exec: Exec, args: readonly string[], input?: string, timeoutMs?: number, name = oneShotName()) => {
  if (!NAME.test(name)) throw new Error("bad one-shot container name");
  const cleanup = () => exec(["rm", "-f", name]).then(() => undefined, () => undefined);
  let r: Awaited<ReturnType<Exec>>;
  try {
    r = await exec(["run", "--rm", "--name", name, "--label", PROBE_LABEL, ...args], input, timeoutMs);
  } catch (e) {
    await cleanup();
    throw e;
  }
  if (r.code !== 0) await cleanup();
  return r;
};
