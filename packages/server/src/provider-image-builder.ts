// #385: the real image builder behind POST /api/providers/:id/setup. It runs the same docker build `orcie setup` does
// (Dockerfile.codex / Dockerfile.gemini, the tag `orcie up` starts the server with), records the image in settings.json, and calls
// `onBuilt` so main.ts registers the provider at once (no restart). Failures are plain words. Author: [automapal-orcie-be]
import { execFile } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { IMAGE_BUILD_LABEL } from "./domain/agent-containers.js";
import { CODEX_IMAGE, GEMINI_IMAGE, imagesFor } from "./cli/ops.js";
import { SetupError, type ProviderImageBuilder } from "./domain/provider-setup.js";

const PROVIDERS: Readonly<Record<string, { file: string; key: "codex" | "gemini" }>> = {
  openai: { file: "packages/agent/Dockerfile.codex", key: "codex" },
  gemini: { file: "packages/agent/Dockerfile.gemini", key: "gemini" },
};
export const buildableProviderIds = (): string[] => Object.keys(PROVIDERS);

const docker = (args: string[], cwd: string, timeoutMs: number) => new Promise<"ok" | "failed" | "killed">((resolve) => {
  execFile("docker", args, { cwd, timeout: timeoutMs, maxBuffer: 1 << 20 }, (e) => resolve(!e ? "ok" : (e as { killed?: boolean }).killed ? "killed" : "failed"));
});

export function createImageBuilder(o: {
  root: string; dataDir: string; buildId?: string;
  /** Called with the provider id and the image tag once the image is built, recorded and checked. */
  onBuilt: (providerId: string, image: string) => void;
}): ProviderImageBuilder {
  return async (id, report) => {
    const p = PROVIDERS[id];
    if (!p) throw new Error("This provider's image can't be built from the page.");
    report(0); // pull: Docker must answer (the build pulls the base image)
    const up = await docker(["version"], o.root, 20_000);
    if (up !== "ok") throw new SetupError("Docker isn't answering. Start Docker, then try again.", up === "killed" ? "interrupted" : "build_failed");
    report(1);
    const tag = imagesFor(o.buildId)[p.key];
    const label = o.buildId ? ["--label", `${IMAGE_BUILD_LABEL}=${o.buildId}`] : [];
    const built = await docker(["build", "-f", p.file, "-t", tag, ...label, "."], o.root, 30 * 60_000);
    if (built !== "ok") throw new SetupError(built === "killed" ? "The image build was stopped before it finished. Try again." : "The image build failed. Check the internet connection and free disk space, then try again.", built === "killed" ? "interrupted" : "build_failed");
    report(2); // bootstrap: record the image, the same record `orcie setup` writes
    try {
      const f = join(o.dataDir, "settings.json");
      const s = JSON.parse(readFileSync(f, "utf8")) as Record<string, unknown>;
      writeFileSync(f, JSON.stringify({ ...s, ...(p.key === "codex" ? { codexImage: CODEX_IMAGE } : { geminiImage: GEMINI_IMAGE }) }, null, 2) + "\n", { mode: 0o600 });
    } catch { throw new SetupError("The image was built but Orcie couldn't save it in its settings. Run setup on the computer that runs Orcie.", "verify_failed"); }
    report(3);
    if ((await docker(["image", "inspect", tag], o.root, 20_000)) !== "ok") throw new SetupError("The image was built but Docker can't find it. Try again.", "verify_failed");
    o.onBuilt(id, tag);
  };
}
