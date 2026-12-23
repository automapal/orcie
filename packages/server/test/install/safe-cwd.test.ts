// [automapal-orcie-be-4] Setup leaves a deleted start folder before it spawns anything, so no child `sh` prints `getcwd() failed`
// (owner's server run, 2026-12-18).
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { leaveStartFolder } from "../../src/cli/safe-cwd.js";

describe("leaveStartFolder", () => {
  it("server install: `/`; otherwise the home folder, and `/` when the home folder can't be entered", () => {
    const went: string[] = [];
    const chdir = (d: string) => { went.push(d); };
    expect(leaveStartFolder(true, "/home/me", chdir)).toBe("/");
    expect(leaveStartFolder(false, "/home/me", chdir)).toBe("/home/me");
    expect(leaveStartFolder(false, undefined, chdir)).toBe("/");
    expect(went).toEqual(["/", "/home/me", "/"]);
    const noHome = (d: string) => { if (d !== "/") throw new Error("ENOENT"); };
    expect(leaveStartFolder(false, "/gone", noHome)).toBe("/");
    expect(leaveStartFolder(false, "/gone", () => { throw new Error("EACCES"); })).toBeUndefined();
  });
  it("a process started in a deleted folder: its child sh prints getcwd() failed without it, and nothing with it (built CLI module)", () => {
    const built = join(__dirname, "../../dist/cli/safe-cwd.js");
    const run = (leave: boolean) => {
      const gone = mkdtempSync(join(tmpdir(), "orcie-gone-"));
      // The child starts in the folder and removes it, as when setup runs from a folder deleted under it.
      const code = `process.chdir(${JSON.stringify(gone)}); (await import("node:fs")).rmSync(${JSON.stringify(gone)}, { recursive: true });`
        + (leave ? `(await import(${JSON.stringify(pathToFileURL(built).href)})).leaveStartFolder(true, undefined);` : "")
        + `process.stderr.write((await import("node:child_process")).spawnSync("sh", ["-c", "true"], { encoding: "utf8" }).stderr);`;
      try { return spawnSync(process.execPath, ["--input-type=module", "-e", code], { encoding: "utf8" }).stderr; } finally { rmSync(gone, { recursive: true, force: true }); }
    };
    expect(run(false)).toMatch(/getcwd/);
    expect(run(true)).toBe("");
  }, 120_000); // two node startups; on a loaded Mac the default 20 s limit was not enough
});
