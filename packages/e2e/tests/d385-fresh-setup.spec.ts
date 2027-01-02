import { spawnSync } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { expect, test } from "@playwright/test";

// #385 done-when 1 [automapal-orcie-be-3]: a fresh docker-mode `./orcie setup` builds the agent, browser and connectors images
// and no provider image: Dockerfile.codex and Dockerfile.gemini are built only once OpenAI or Gemini is added on the page
// (Settings → AI providers, covered by provider-setup-ui.spec.ts). The real operator commands run on a throwaway data folder
// and port, with a stand-in `docker` first on PATH that logs each call and answers 0, so no image is really built and the
// suite's own server and data folder are untouched.

const ROOT = path.resolve(__dirname, "../../..");
const PROVIDER_IMAGE = /Dockerfile\.(codex|gemini)\b|orcie-agent-(codex|gemini)/;
const freePort = () => new Promise<number>((res, rej) => { const s = net.createServer(); s.once("error", rej); s.listen(0, "127.0.0.1", () => { const p = (s.address() as net.AddressInfo).port; s.close(() => res(p)); }); });

test.describe("a fresh setup builds no provider image (#385)", () => {
  test.describe.configure({ mode: "serial", timeout: 600_000 });
  let dir = ""; let env: NodeJS.ProcessEnv = {};
  const log = () => path.join(dir, "docker.log");
  const calls = () => (fs.existsSync(log()) ? fs.readFileSync(log(), "utf8").split("\n").filter(Boolean) : []);
  const settings = () => JSON.parse(fs.readFileSync(path.join(dir, "data", "settings.json"), "utf8")) as Record<string, unknown>;
  const orcie = (...args: string[]) => {
    const r = spawnSync("./orcie", args, { cwd: ROOT, env, encoding: "utf8", timeout: 540_000, stdio: ["ignore", "pipe", "pipe"] });
    return { code: r.status, out: `${r.stdout}${r.stderr}` };
  };

  test.beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "orcie-d385-"));
    const bin = path.join(dir, "bin"); fs.mkdirSync(bin);
    fs.writeFileSync(path.join(bin, "docker"), `#!/bin/sh\necho "$@" >> "${log()}"\ncase "$1" in version) echo 27.0.0 ;; info) echo "{}" ;; esac\nexit 0\n`, { mode: 0o755 });
    const port = await freePort();
    env = { PATH: `${bin}:${process.env.PATH}`, HOME: process.env.HOME, TMPDIR: process.env.TMPDIR, ORCIE_DATA_DIR: path.join(dir, "data"), ORCIE_WORKSPACE: `qa-d385-${port}`, ORCIE_PORT: String(port) };
  });
  test.afterAll(() => {
    if (!dir) return;
    orcie("down");
    fs.rmSync(dir, { recursive: true, force: true });
  });

  test("setup builds the agent, browser and connectors images, no Dockerfile.codex or Dockerfile.gemini; up adds none", () => {
    const r = orcie("setup", "--docker", "--yes", `--port=${env.ORCIE_PORT}`);
    expect(r.code, r.out).toBe(0);
    const builds = calls().filter((c) => c.startsWith("build "));
    for (const f of ["packages/agent/Dockerfile", "packages/browser/Dockerfile", "packages/connectors/Dockerfile"]) expect(builds.some((c) => c.includes(`-f ${f} `)), f).toBe(true);
    expect(calls().filter((c) => PROVIDER_IMAGE.test(c))).toEqual([]);
    const s = settings();
    expect(s.mode).toBe("docker");
    expect(s.codexImage).toBeUndefined();
    expect(s.geminiImage).toBeUndefined();

    // A restart with no provider signed in still adds no provider image.
    expect(orcie("down").code).toBe(0);
    const up = orcie("up");
    expect(up.code, up.out).toBe(0);
    expect(calls().filter((c) => PROVIDER_IMAGE.test(c))).toEqual([]);
    expect(settings().codexImage).toBeUndefined();
    expect(settings().geminiImage).toBeUndefined();
  });
});
