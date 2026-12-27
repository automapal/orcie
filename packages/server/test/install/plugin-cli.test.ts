// #1538: `orcie plugin keygen | pack | publish` through the real built CLI and the bash launcher. The SDK's own tests cover what
// each command does; this checks the wiring: it runs with no data folder, and a relative <dir> means the folder it was typed in,
// although the launcher cds to the install folder first. [automapal-orcie-be-2]
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const root = resolve(__dirname, "../../../..");
const cli = join(root, "packages/server/dist/cli/orcie.js");
let tmp = "";
afterEach(() => { if (tmp) rmSync(tmp, { recursive: true, force: true }); tmp = ""; });
const env = (): NodeJS.ProcessEnv => ({ PATH: process.env["PATH"], HOME: tmp, XDG_CONFIG_HOME: join(tmp, "config"), ORCIE_DATA_DIR: join(tmp, "data"), ORCIE_WORKSPACE: "default" });

function plugin(dir: string): void {
  const manifest = {
    id: "acme-chat", name: "Acme Chat", version: "1.0.0", author: "Acme", orcieApi: "^1", entry: "dist/main.js", runtime: "node20",
    ports: { notify: [{ id: "dm", label: "Acme DM", link: true }] }, net: ["api.acme.example"],
    secrets: [{ name: "ACME_TOKEN", label: "Bot token", hosts: ["api.acme.example"] }],
  };
  mkdirSync(join(dir, "dist"), { recursive: true });
  writeFileSync(join(dir, "orcie-plugin.json"), JSON.stringify(manifest));
  writeFileSync(join(dir, "dist", "main.js"), "export {};\n");
}

describe("#1538: orcie plugin", () => {
  it.skipIf(!existsSync(cli))("help prints the plugin usage; keygen writes the author key and nothing in the data folder", () => {
    tmp = mkdtempSync(join(tmpdir(), "orcie-plugin-"));
    const help = execFileSync(process.execPath, ["--no-warnings", cli, "plugin", "help"], { cwd: tmp, encoding: "utf8", timeout: 20_000, env: env() });
    expect(help).toMatch(/orcie plugin keygen/);
    const out = execFileSync(process.execPath, ["--no-warnings", cli, "plugin", "keygen"], { cwd: tmp, encoding: "utf8", timeout: 20_000, env: env() });
    expect(out).toMatch(/Public key: /);
    const key = join(tmp, ".config", "orcie", "plugin-author.key");
    expect(existsSync(key)).toBe(true);
    if (process.platform !== "win32") expect(statSync(key).mode & 0o777).toBe(0o600);
    expect(existsSync(join(tmp, "data")) ? readdirSync(join(tmp, "data")) : []).toEqual([]);
  });

  it.skipIf(!existsSync(cli) || process.platform === "win32")("through the launcher, pack ./dir reads and writes where it was typed", () => {
    tmp = mkdtempSync(join(tmpdir(), "orcie-plugin-"));
    plugin(join(tmp, "rel"));
    const out = execFileSync("bash", [join(root, "orcie"), "plugin", "pack", "./rel"], { cwd: tmp, encoding: "utf8", timeout: 20_000, env: env() });
    expect(out).not.toMatch(/orcie: (installing|building)/);
    expect(existsSync(join(tmp, "acme-chat-1.0.0.orcieplugin"))).toBe(true);
    expect(existsSync(join(root, "acme-chat-1.0.0.orcieplugin"))).toBe(false);
    expect(existsSync(join(tmp, "data")) ? readdirSync(join(tmp, "data")) : []).toEqual([]);
  });
});
