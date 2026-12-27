// Windows audit, the minor list (m1, m5, m7). Author: automapal-backend-dev-2.
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { builtinSummary } from "../../src/domain/activity.js";
import { precompressed } from "../../src/adapters/http/static-files.js";
import { autostart, type AutostartDeps } from "../../src/cli/autostart.js";

describe("m7: the path shown for a tool call", () => {
  it("keeps the last three parts of a POSIX path", () => {
    expect(builtinSummary("Read", "/work/app/src/deep/a.ts")).toContain("…/src/deep/a.ts");
  });
  it("splits a Windows drive path on its backslashes too", () => {
    expect(builtinSummary("Read", "C:\\Users\\ann\\work\\src\\a.ts")).toContain("…/work/src/a.ts");
  });
  it("leaves a backslash in a POSIX file name alone", () => {
    expect(builtinSummary("Read", "/work/a\\b/c.ts")).toContain("work/a\\b/c.ts");
  });
});

describe("m1: no user id (Windows) is explicit", () => {
  it("a Mac LaunchAgent is refused, not run with gui/undefined", async () => {
    const out: string[] = [];
    const ran: string[] = [];
    const deps = { log: (l: string) => out.push(l), run: async (c: string) => { ran.push(c); return { code: 0, stdout: "", stderr: "" }; } } as unknown as Parameters<typeof autostart>[0];
    const a: AutostartDeps = { platform: "darwin", home: "/tmp/h", launcher: "/opt/homebrew/bin/orcie", path: "/usr/bin" };
    expect(await autostart(deps, a, ["on"])).toBe(1);
    expect(out.join("\n")).toMatch(/needs the user id/);
    expect(ran).toEqual([]);
  });
});

describe("m5: the web folder is compared in its on-disk form", () => {
  const dir = mkdtempSync(join(tmpdir(), "orcie-m5-"));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  it("serves a precompressed file inside the root, and refuses a symlink out of it", () => {
    const root = realpathSync.native(dir);
    writeFileSync(join(root, "a.js"), "x"); writeFileSync(join(root, "a.js.br"), "x");
    expect(precompressed(root, join(root, "a.js"), "br")).toBe(join(root, "a.js.br"));
    const out = mkdtempSync(join(tmpdir(), "orcie-m5o-")); writeFileSync(join(out, "b.js.br"), "x");
    mkdirSync(join(root, "sub")); writeFileSync(join(root, "sub", "b.js"), "x");
    symlinkSync(join(out, "b.js.br"), join(root, "sub", "b.js.br"));
    expect(precompressed(root, join(root, "sub", "b.js"), "br")).toBeUndefined();
    rmSync(out, { recursive: true, force: true });
  });
});
