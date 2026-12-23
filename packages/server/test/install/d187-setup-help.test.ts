// #187 walk: `orcie setup --help` printed nothing of the kind and ran setup. It prints the usage and exits 0, touching nothing.
// Runs the real built CLI in an empty data folder. Author: automapal-orcie-be.
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { SETUP_HELP } from "../../src/cli/ops.js";

const cli = join(resolve(__dirname, "../../../.."), "packages/server/dist/cli/orcie.js");
let tmp = "";
afterEach(() => { if (tmp) rmSync(tmp, { recursive: true, force: true }); tmp = ""; });

describe("#187: orcie setup --help", () => {
  it.skipIf(!existsSync(cli))("prints the usage and exits 0 without running setup (no settings, nothing in the data folder)", () => {
    for (const args of [["--help"], ["-h"], ["help"], ["--server", "--help"]]) {
      tmp = mkdtempSync(join(tmpdir(), "orcie-help-"));
      const out = execFileSync(process.execPath, ["--no-warnings", cli, "setup", ...args], {
        cwd: tmp, encoding: "utf8", timeout: 20_000,
        env: { PATH: process.env["PATH"], HOME: tmp, XDG_CONFIG_HOME: join(tmp, "config"), ORCIE_DATA_DIR: join(tmp, "data"), ORCIE_WORKSPACE: "default" },
      });
      expect(out.trim(), args.join(" ")).toBe(SETUP_HELP);
      expect(existsSync(join(tmp, "data")) ? readdirSync(join(tmp, "data")) : [], args.join(" ")).toEqual([]);
      rmSync(tmp, { recursive: true, force: true }); tmp = "";
    }
  });
  it.skipIf(!existsSync(cli) || process.platform === "win32")("the launcher passes it straight on: in a clone it installs and builds nothing first", () => {
    tmp = mkdtempSync(join(tmpdir(), "orcie-help-"));
    const root = resolve(__dirname, "../../../..");
    const out = execFileSync("bash", [join(root, "orcie"), "setup", "--help"], {
      cwd: tmp, encoding: "utf8", timeout: 20_000,
      env: { PATH: process.env["PATH"], HOME: tmp, ORCIE_DATA_DIR: join(tmp, "data") },
    });
    expect(out).not.toMatch(/orcie: (installing|building)/);
    expect(out.trim()).toBe(SETUP_HELP);
  });
});
