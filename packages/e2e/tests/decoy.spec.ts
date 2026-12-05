import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { expect, test } from "@playwright/test";
import { requireEnv } from "./helpers";

// D34 decoy test against real Docker: a container with an `orcie-` name and no label must survive
// the platform's stopAll (what `./orcie down` calls), while a container carrying our label is stopped.
// Skipped where Docker is absent, where the runtime is not built or does not implement D34 yet, and
// where unlabeled `orcie-*` containers already exist (another platform lives on this machine; we
// never touch it, not even to test).

const LABEL = "com.automapal.orcie.workspace";
const repo = path.resolve(__dirname, "../../..");
const runtimeJs = path.join(repo, "packages/server/dist/adapters/docker-runtime.js");
const runtimeTs = path.join(repo, "packages/server/src/adapters/docker-runtime.ts");
const docker = (...args: string[]) => execFileSync("docker", args, { encoding: "utf8", timeout: 60_000 }).trim();

let reason = "";
try {
  docker("version", "--format", "{{.Server.Version}}");
  const foreign = docker("ps", "-a", "--filter", "name=orcie-", "--format", `{{.Names}}\t{{.Label "${LABEL}"}}`)
    .split("\n").filter(Boolean).filter((l) => l.split("\t")[1] === "");
  if (foreign.length > 0) reason = `${foreign.length} unlabeled orcie-* container(s) present: another platform lives here`;
  else if (!existsSync(runtimeJs)) reason = "server not built (packages/server/dist)";
  else if (!readFileSync(runtimeTs, "utf8").includes(LABEL)) reason = "D34 not implemented in the Docker runtime yet";
} catch {
  reason = "Docker is not reachable";
}

requireEnv("decoy", reason !== "", reason || "decoy can run");

test.describe("D34 decoy", () => {
  test.skip(reason !== "", reason);

  test("stopAll leaves an unlabeled orcie- container running and stops only ours", () => {
    const tag = Math.random().toString(36).slice(2, 8);
    const workspace = `qadecoy-${tag}`;
    const decoy = `orcie-decoy-${tag}`;
    const ours = `automapal-orcie-${workspace}-agent`;
    const image = "alpine:3.20@sha256:d9e853e87e55526f6b2917df91a2115c36dd7c696a35be12163d44e6e2a4b6bc";
    try {
      docker("run", "--detach", "--name", decoy, "--", image, "sleep", "300");
      docker("run", "--detach", "--name", ours, "--label", `${LABEL}=${workspace}`, "--", image, "sleep", "300");

      const script = `import { createDockerRuntime } from ${JSON.stringify(runtimeJs)};\n` +
        `const n = await createDockerRuntime({ workspaceId: ${JSON.stringify(workspace)} }).stopAll();\n` +
        `process.stdout.write(String(n));`;
      const stopped = execFileSync(process.execPath, ["--input-type=module", "-e", script], { encoding: "utf8", timeout: 60_000 }).trim();

      expect(stopped, "containers stopped").toBe("1");
      expect(docker("inspect", "--format", "{{.State.Running}}", decoy), "decoy still running").toBe("true");
      expect(docker("inspect", "--format", "{{.State.Running}}", ours), "ours stopped").toBe("false");
    } finally {
      for (const n of [decoy, ours]) { try { docker("rm", "--force", n); } catch { /* already gone */ } }
    }
  });
});
