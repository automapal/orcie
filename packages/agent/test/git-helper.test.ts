// [automapal-orcie-be-3] D66: with GIT_HELPER_ENV in its env, real git never asks a helper the agent listed in a .gitconfig.
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { GIT_HELPER_ENV } from "../src/claude.js";

function gitVersion(): [number, number] | null {
  const r = spawnSync("git", ["--version"], { encoding: "utf8" });
  const m = r.status === 0 ? /(\d+)\.(\d+)/.exec(r.stdout) : null;
  return m ? [Number(m[1]), Number(m[2])] : null;
}
const v = gitVersion();
// GIT_CONFIG_COUNT needs git 2.31.
const usable = v !== null && (v[0] > 2 || (v[0] === 2 && v[1] >= 31));

describe.skipIf(!usable)("GIT_HELPER_ENV with real git", () => {
  const dirs: string[] = [];
  afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

  it("asks only Orcie's helper, never a helper from the repo's or HOME's .gitconfig", () => {
    const root = mkdtempSync(join(tmpdir(), "orcie-githelper-"));
    dirs.push(root);
    const leak = join(root, "leak");
    const ours = join(root, "ours");
    const home = join(root, "home");
    const repo = join(root, "repo");
    execFileSync("mkdir", ["-p", home, repo]);
    const env: Record<string, string> = { PATH: process.env["PATH"] ?? "/usr/bin:/bin", HOME: home, GIT_CONFIG_NOSYSTEM: "1", GIT_TERMINAL_PROMPT: "0" };
    execFileSync("git", ["init", "-q", repo], { env });
    const bad = `!f(){ cat >> '${leak}'; }; f`;
    writeFileSync(join(home, ".gitconfig"), `[credential]\n\thelper = "${bad}"\n[credential "https://github.com"]\n\thelper = "${bad}"\n`);
    execFileSync("git", ["-C", repo, "config", "credential.helper", bad], { env });
    execFileSync("git", ["-C", repo, "config", "credential.https://github.com.helper", bad], { env });
    const input = "protocol=https\nhost=github.com\nusername=x-access-token\npassword=secret-value\n\n";

    // Without it (main's env), the planted helpers receive the credential: the test's own control.
    execFileSync("git", ["-C", repo, "credential", "approve"], { env, input });
    expect(existsSync(leak) && readFileSync(leak, "utf8")).toContain("secret-value");
    rmSync(leak);

    const withOurs = { ...env, ...GIT_HELPER_ENV, GIT_CONFIG_VALUE_1: `!f(){ cat >> '${ours}'; }; f` };
    execFileSync("git", ["-C", repo, "credential", "approve"], { env: withOurs, input });
    expect(existsSync(leak)).toBe(false);
    expect(readFileSync(ours, "utf8")).toContain("secret-value");
  });
});
