// #643 step 2 [automapal-orcie-be-4]: the single executable is a whole orcie. tools/sea-launcher.cjs (its main) picks a bundle by
// the arguments as the `orcie` wrapper picks a script, and Orcie's own self-spawns (the server from `orcie up`, the update check,
// the watchdog) pass `__entry <name>` to process.execPath when that is the binary. The binary itself is built and run by
// tools/test-build-sea.sh; this checks the pieces that decide what it runs.
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { launcherFrom } from "../../src/cli/autostart.js";
import { entryName, runningAsBinary, selfArgs } from "../../src/cli/self-spawn.js";

const root = join(__dirname, "../../../..");
const sea = createRequire(__filename)(join(root, "tools/sea-launcher.cjs")) as {
  plan(argv: string[]): { exit: number; version?: true; err?: string } | { entry: string; args: string[]; cli: boolean };
  COMMANDS: string[];
  ENTRIES: string[];
};

describe("self-spawn: how Orcie starts its own scripts", () => {
  it("is not the binary under vitest", () => expect(runningAsBinary()).toBe(false));
  it("names a dist script by its path under dist, without .js", () => {
    expect(entryName("/r/packages/server/dist/main.js")).toBe("main");
    expect(entryName("/r/packages/server/dist/cli/orcie.js")).toBe("cli/orcie");
    expect(entryName("C:\\r\\packages\\server\\dist\\cli\\update-check.js")).toBe("cli/update-check");
  });
  it("runs a script under Node, or the named bundle in the binary", () => {
    expect(selfArgs("/r/packages/server/dist/main.js", [], false)).toEqual(["--no-warnings", "/r/packages/server/dist/main.js"]);
    expect(selfArgs("/r/packages/server/dist/cli/update-check.js", ["/d"], false)).toEqual(["--no-warnings", "/r/packages/server/dist/cli/update-check.js", "/d"]);
    expect(selfArgs("/r/packages/server/dist/main.js", [], true)).toEqual(["__entry", "main"]);
    expect(selfArgs("/r/packages/server/dist/cli/orcie.js", ["watch"], true)).toEqual(["__entry", "cli/orcie", "watch"]);
    expect(selfArgs("/r/packages/server/dist/main.js")).toEqual(["--no-warnings", "/r/packages/server/dist/main.js"]);
  });
  it("every bundle the binary can be asked for is a script it carries", () => {
    for (const e of sea.ENTRIES) expect(existsSync(join(root, "packages/server/src", `${e}.ts`)), e).toBe(true);
    for (const s of ["main", "cli/orcie", "cli/update-check", "cli/login-start"]) expect(sea.ENTRIES).toContain(s);
  });
});

describe("autostart's launcher in the binary", () => {
  it("is the binary itself (its units run `<binary> watch`), whatever ORCIE_LAUNCHER says", () => {
    expect(launcherFrom({}, "/r", "linux", "/opt/orcie/orcie-server-linux-x64")).toBe("/opt/orcie/orcie-server-linux-x64");
    expect(launcherFrom({ ORCIE_LAUNCHER: "/x/orcie" }, "/r", "darwin", "/opt/orcie/orcie")).toBe("/opt/orcie/orcie");
  });
  it("is unchanged out of the binary", () => {
    expect(launcherFrom({}, "/r", "linux", undefined)).toBe(join("/r", "orcie"));
    expect(launcherFrom({}, "/r", "linux")).toBe(join("/r", "orcie"));
  });
});

describe("the binary's arguments (tools/sea-launcher.cjs plan)", () => {
  const { plan } = sea;
  it("runs the server with no arguments or `serve`, and refuses arguments to it", () => {
    expect(plan([])).toEqual({ entry: "main", args: [], cli: false });
    expect(plan(["serve"])).toEqual({ entry: "main", args: [], cli: false });
    expect(plan(["serve", "--port", "1"])).toMatchObject({ exit: 2 });
  });
  it("prints the version", () => {
    for (const a of ["--version", "-v", "version"]) expect(plan([a])).toEqual({ exit: 0, version: true });
  });
  it("runs the CLI for its commands, from the binary's folder, with the whole argv", () => {
    expect(plan(["up"])).toEqual({ entry: "cli/orcie", args: ["up"], cli: true });
    expect(plan(["public", "on"])).toEqual({ entry: "cli/orcie", args: ["public", "on"], cli: true });
    expect(plan(["watch"])).toEqual({ entry: "cli/orcie", args: ["watch"], cli: true });
    for (const h of ["help", "-h", "--help"]) expect(plan([h])).toEqual({ entry: "cli/orcie", args: ["help"], cli: true });
  });
  it("runs the commands with their own scripts as the wrapper does", () => {
    expect(plan(["signin"])).toEqual({ entry: "cli/signin", args: [], cli: true });
    expect(plan(["connect", "https://x.example", "code"])).toEqual({ entry: "cli/connect", args: ["https://x.example", "code"], cli: true });
    expect(plan(["2fa-reset"])).toEqual({ entry: "cli/twofa-reset", args: [], cli: true });
    expect(plan(["2fa", "enroll"])).toEqual({ entry: "cli/twofa-enroll", args: [], cli: true });
    expect(plan(["2fa", "setup-code"])).toEqual({ entry: "cli/twofa-setup-code", args: [], cli: true });
    expect(plan(["2fa"])).toMatchObject({ exit: 2 });
    expect(plan(["2fa", "nope"])).toMatchObject({ exit: 2 });
  });
  it("runs a bundle by name for a self-spawn, and refuses one it does not carry", () => {
    expect(plan(["__entry", "main"])).toEqual({ entry: "main", args: [], cli: false });
    expect(plan(["__entry", "cli/update-check", "/d"])).toEqual({ entry: "cli/update-check", args: ["/d"], cli: false });
    expect(plan(["__entry", "nope"])).toMatchObject({ exit: 2, err: expect.stringContaining("no bundle 'nope'") });
    expect(plan(["__entry", "../main"])).toMatchObject({ exit: 2 });
    expect(plan(["__entry"])).toMatchObject({ exit: 2 });
  });
  it("refuses an unknown command and upgrade (no self-upgrade yet)", () => {
    expect(plan(["--serve"])).toMatchObject({ exit: 2, err: expect.stringContaining("unknown command '--serve'") });
    expect(plan(["frobnicate"])).toMatchObject({ exit: 2 });
    expect(plan(["upgrade"])).toMatchObject({ exit: 1 });
  });
  it("knows the same commands as the orcie wrapper and bin/orcie.cjs", () => {
    const wrapper = readFileSync(join(root, "orcie"), "utf8").split("\n").find((l) => /^\s+setup\|up\|/.test(l)) ?? "";
    expect(sea.COMMANDS).toEqual(wrapper.trim().replace(/\)\s*;;\s*$/, "").split("|"));
    const cjs = readFileSync(join(root, "bin/orcie.cjs"), "utf8").match(/const COMMANDS = (\[[^\]]*\])/)?.[1] ?? "[]";
    expect(sea.COMMANDS).toEqual(JSON.parse(cjs));
  });
});
