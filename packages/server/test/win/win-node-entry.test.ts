// D121 / Windows: the npm entry point (bin/orcie.cjs) and the Windows key-path default (audit N4).
import { describe, it, expect } from "vitest";
import { createRequire } from "node:module";
import { mkdirSync, writeFileSync, copyFileSync, readFileSync } from "node:fs";
import { join, resolve, win32 } from "node:path";
import { defaultKeyPath } from "../../src/adapters/server-key.js";
import { tempDir } from "../../test-support/temp-dir.js"; // removed when the test ends (lead #428)

const repo = resolve(__dirname, "../../../..");
const entry = createRequire(import.meta.url)(join(repo, "bin/orcie.cjs")) as {
  planWindows(argv: string[], env: Record<string, string>, root: string, node: string): { exit?: number; out?: string; err?: string; script?: string; args?: string[]; env?: Record<string, string>; mkdir?: boolean };
  nodeOk(v: string): boolean;
};

function release(built = true): string {
  const root = tempDir("orcie-entry-");
  copyFileSync(join(repo, "orcie"), join(root, "orcie"));
  writeFileSync(join(root, "RELEASE"), "1.2.3\nabcdef0123456\n");
  if (built) { mkdirSync(join(root, "packages/server/dist/cli"), { recursive: true }); writeFileSync(join(root, "packages/server/dist/cli/orcie.js"), ""); }
  return root;
}
const LOCAL = "C:\\Users\\u\\AppData\\Local";

describe("bin/orcie.cjs on Windows", () => {
  it("help is the bash wrapper's usage text, and version reads RELEASE", () => {
    const root = release();
    const h = entry.planWindows([], {}, root, "22.13.0");
    expect(h.exit).toBe(0);
    expect(h.out).toContain("Usage: ./orcie <command>");
    expect(h.out).toContain("update [--check]");
    expect(entry.planWindows(["--version"], {}, root, "22.13.0").out).toBe("orcie 1.2.3 (built from abcdef0)\n");
  });
  it("refuses an unknown command, an old Node and the server-only upgrade", () => {
    const root = release();
    expect(entry.planWindows(["bogus"], { LOCALAPPDATA: LOCAL }, root, "24.0.0")).toMatchObject({ exit: 2 });
    expect(entry.planWindows(["up"], { LOCALAPPDATA: LOCAL }, root, "22.12.9").err).toContain("22.13 or newer");
    expect(entry.nodeOk("22.13.0") && entry.nodeOk("23.0.0") && !entry.nodeOk("20.99.0")).toBe(true);
    expect(entry.planWindows(["upgrade"], { LOCALAPPDATA: LOCAL }, root, "24.0.0").err).toContain("orcie update");
  });
  it("defaults the data folder to %LOCALAPPDATA%\\Orcie\\data and runs the built CLI with the arguments", () => {
    const root = release();
    const p = entry.planWindows(["up", "--port=9000"], { LOCALAPPDATA: LOCAL }, root, "22.13.0");
    expect(p.env?.["ORCIE_DATA_DIR"]).toBe(win32.join(LOCAL, "Orcie", "data"));
    expect(p.env?.["ORCIE_LAUNCHER"]).toBe(join(root, "bin", "orcie.cjs"));
    expect(p.script).toBe(join(root, "packages/server/dist/cli/orcie.js"));
    expect(p.args).toEqual(["up", "--port=9000"]);
    expect(p.mkdir).toBe(true);
  });
  it("keeps a given ORCIE_DATA_DIR, never makes the folder for uninstall or reset, and refuses with no LOCALAPPDATA", () => {
    const root = release();
    expect(entry.planWindows(["status"], { ORCIE_DATA_DIR: "D:\\orcie" }, root, "22.13.0").env?.["ORCIE_DATA_DIR"]).toBe("D:\\orcie");
    expect(entry.planWindows(["uninstall"], { LOCALAPPDATA: LOCAL }, root, "22.13.0").mkdir).toBe(false);
    expect(entry.planWindows(["reset"], { LOCALAPPDATA: LOCAL }, root, "22.13.0").mkdir).toBe(false);
    expect(entry.planWindows(["plugin", "keygen"], { LOCALAPPDATA: LOCAL }, root, "22.13.0").mkdir).toBe(false); // #1538: no Orcie data
    expect(entry.planWindows(["up"], { LOCALAPPDATA: "relative" }, root, "22.13.0")).toMatchObject({ exit: 1 });
  });
  it("sends signin and the 2FA commands to their own scripts", () => {
    const root = release(); const env = { LOCALAPPDATA: LOCAL };
    expect(entry.planWindows(["signin"], env, root, "22.13.0").script).toMatch(/signin\.js$/);
    expect(entry.planWindows(["2fa", "setup-code"], env, root, "22.13.0").script).toMatch(/twofa-setup-code\.js$/);
    expect(entry.planWindows(["2fa", "enroll"], env, root, "22.13.0").script).toMatch(/twofa-enroll\.js$/);
    expect(entry.planWindows(["2fa"], env, root, "22.13.0")).toMatchObject({ exit: 2 });
    expect(entry.planWindows(["2fa-reset"], env, root, "22.13.0").script).toMatch(/twofa-reset\.js$/);
  });
  it("refuses a package with no built server", () => {
    expect(entry.planWindows(["up"], { LOCALAPPDATA: LOCAL }, release(false), "22.13.0").err).toContain("no built server");
  });
  it("knows every command the bash wrapper knows", () => {
    const wrapper = readFileSync(join(repo, "orcie"), "utf8");
    const list = /\n  (setup\|up\|[^)]*)\) ;;/.exec(wrapper)?.[1]?.split("|") ?? [];
    expect(list.length).toBeGreaterThan(10);
    for (const c of list) expect(entry.planWindows([c], { LOCALAPPDATA: LOCAL }, release(), "22.13.0").exit === 2 && c !== "2fa").toBe(false);
  });
});

describe("defaultKeyPath on Windows (N4)", () => {
  it("is %LOCALAPPDATA%\\Orcie\\config\\server.key", () => {
    expect(defaultKeyPath({ LOCALAPPDATA: LOCAL }, "win32")).toBe(win32.join(LOCAL, "Orcie", "config", "server.key"));
  });
  it("still follows XDG_CONFIG_HOME, and other systems are unchanged", () => {
    expect(defaultKeyPath({ XDG_CONFIG_HOME: "/x", LOCALAPPDATA: LOCAL }, "win32")).toBe(join("/x", "automapal-orcie", "server.key"));
    expect(defaultKeyPath({ LOCALAPPDATA: LOCAL }, "linux")).toMatch(/automapal-orcie[\\/]server\.key$/);
  });
});
