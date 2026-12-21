// #385: the real setup runner: builds a provider's agent image with docker and records it in settings.json, so the next start of
// the server offers the provider (the same record `orcie setup` writes). Author: [automapal-orcie-be]
import { execFile } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { IMAGE_BUILD_LABEL } from "./domain/agent-containers.js";
import { CODEX_IMAGE, GEMINI_IMAGE, imagesFor } from "./cli/ops.js";
import type { SetupRunner } from "./domain/provider-setup.js";

const PROVIDERS: Readonly<Record<string, { file: string; key: "codex" | "gemini" }>> = {
  openai: { file: "packages/agent/Dockerfile.codex", key: "codex" },
  gemini: { file: "packages/agent/Dockerfile.gemini", key: "gemini" },
};

const docker = (args: string[], cwd: string, timeoutMs: number) => new Promise<boolean>((resolve) => {
  execFile("docker", args, { cwd, timeout: timeoutMs, maxBuffer: 1 << 20 }, (e) => resolve(!e));
});

export function createSetupRunner(o: { root: string; dataDir: string; buildId?: string }): SetupRunner {
  return async (id, step) => {
    const p = PROVIDERS[id];
    if (!p) return { ok: false, error: "build_failed" };
    step(0); // pull: Docker must be reachable (the base image is pulled by the build)
    if (!(await docker(["version"], o.root, 20_000))) return { ok: false, error: "build_failed" };
    step(1);
    const tag = imagesFor(o.buildId)[p.key]; // the tag `up` starts the server with (ORCIE_CODEX_IMAGE / ORCIE_GEMINI_IMAGE)
    const label = o.buildId ? ["--label", `${IMAGE_BUILD_LABEL}=${o.buildId}`] : [];
    if (!(await docker(["build", "-f", p.file, "-t", tag, ...label, "."], o.root, 30 * 60_000))) return { ok: false, error: "build_failed" };
    step(2); // bootstrap: record the image so the next start registers the provider
    try {
      const f = join(o.dataDir, "settings.json");
      const s = JSON.parse(readFileSync(f, "utf8")) as Record<string, unknown>;
      writeFileSync(f, JSON.stringify({ ...s, ...(p.key === "codex" ? { codexImage: CODEX_IMAGE } : { geminiImage: GEMINI_IMAGE }) }, null, 2) + "\n", { mode: 0o600 });
    } catch { return { ok: false, error: "build_failed" }; }
    step(3);
    return (await docker(["image", "inspect", tag], o.root, 20_000)) ? { ok: true } : { ok: false, error: "verify_failed" };
  };
}
