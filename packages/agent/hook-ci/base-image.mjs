// orcie-agent:hookci-base for the D39 hook test (#3848, automapal-orcie-be-4): reused while its label holds the hash of the
// Dockerfile and its context (tools/hookci-base-hash.sh), built (with that label) otherwise. tools/local-ci-docker.sh builds and
// keeps the image on this machine's Docker and loads it into the job's engine, so a release run no longer builds it from cold.
import { execFileSync } from "node:child_process";
import { join } from "node:path";

export const BASE_IMAGE = "orcie-agent:hookci-base";
export const HASH_LABEL = "orcie.hookci-base";

/** The cache key of the image for the files under `root`. */
export const baseHash = (root) => execFileSync("sh", [join(root, "tools", "hookci-base-hash.sh"), root], { encoding: "utf8" }).trim();

/**
 * Makes sure BASE_IMAGE is the image of the files under `root`. `docker(...args)` runs a docker command and returns its output;
 * `tryDocker` does the same but returns "" on failure. Returns what it did and the hash, so the run's log can say it.
 */
export function ensureBase(root, docker, tryDocker, hash = baseHash(root)) {
  if (!/^[0-9a-f]{64}$/.test(hash)) throw new Error(`hookci-base-hash.sh gave no hash: ${JSON.stringify(hash)}`);
  const have = tryDocker("image", "inspect", "--format", `{{index .Config.Labels "${HASH_LABEL}"}}`, BASE_IMAGE);
  if (have === hash) return { built: false, hash };
  docker("build", "-f", join(root, "packages", "agent", "Dockerfile"), "--label", `${HASH_LABEL}=${hash}`, "-t", BASE_IMAGE, root);
  return { built: true, hash };
}
