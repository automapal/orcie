// #1601 box 5 [automapal-orcie-fe-2]: the test-only ORCIE_TEST_PLUGIN_HOST switch the e2e uses to run a plugin without Docker. It
// is refused without test login and for any value but 1. When it is on, the entry runs as a host `node` child that gets only PATH,
// ORCIE_PLUGIN_ID and ORCIE_API, in the package folder. Its lines go both ways, kill ends it, and an entry path that leaves the
// package is refused.
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { PLUGIN_API_VERSION } from "@orcie/contract";
import { parseTestPluginHost, testHostPluginProcesses } from "../../src/adapters/plugin-host-test.js";

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
function pkgDir(main: string): string {
  // realpath: on macOS tmpdir() is /var/..., a link to /private/var/..., and the child reports the real cwd.
  const d = realpathSync(mkdtempSync(join(tmpdir(), "fe2-1601-host-")));
  dirs.push(d);
  mkdirSync(join(d, "dist"));
  writeFileSync(join(d, "dist/main.js"), main);
  return d;
}

describe("parseTestPluginHost", () => {
  it("is off when unset, needs test login, and takes only 1", () => {
    expect(parseTestPluginHost(undefined, false)).toBeUndefined();
    expect(parseTestPluginHost(undefined, true)).toBeUndefined();
    expect(() => parseTestPluginHost("1", false)).toThrow(/ORCIE_TEST_LOGIN/);
    expect(() => parseTestPluginHost("yes", true)).toThrow(/must be 1/);
    expect(() => parseTestPluginHost("", true)).toThrow(/must be 1/);
    expect(typeof parseTestPluginHost("1", true)).toBe("function");
  });
});

describe("testHostPluginProcesses", () => {
  it("runs the entry in the package folder with only the plugin env, echoes lines, and ends on kill", async () => {
    const SECRET = "fe2-1601-host-env-leak";
    process.env.FE2_1601_LEAK = SECRET;
    try {
      const dir = pkgDir(`process.stdin.setEncoding("utf8");
process.stdout.write(JSON.stringify({ cwd: process.cwd(), env: Object.keys(process.env).sort(), id: process.env.ORCIE_PLUGIN_ID, api: process.env.ORCIE_API }) + "\\n");
process.stdin.on("data", (c) => process.stdout.write("echo:" + c));
`);
      const p = testHostPluginProcesses()({ pluginId: "acme-chat", packageDir: dir, entry: "dist/main.js" });
      let out = "";
      const seen = (s: string) => new Promise<void>((ok) => { const t = setInterval(() => { if (out.includes(s)) { clearInterval(t); ok(); } }, 10); });
      p.onStdout((c) => { out += c; });
      p.onStderr(() => {});
      const exited = new Promise<number | null>((ok) => p.onExit(ok));
      await seen("\n");
      const first = JSON.parse(out.split("\n")[0]!) as { cwd: string; env: string[]; id: string; api: string };
      expect(first.cwd).toBe(dir);
      expect(first.id).toBe("acme-chat");
      expect(first.api).toBe(PLUGIN_API_VERSION);
      // PWD/SHLVL/_ come from a shell; macOS adds __CF_USER_TEXT_ENCODING to every process it starts.
      expect(first.env.filter((k) => !["PATH", "ORCIE_PLUGIN_ID", "ORCIE_API"].includes(k) && !/^(PWD|SHLVL|_|__CF_USER_TEXT_ENCODING)$/.test(k))).toEqual([]);
      expect(out).not.toContain(SECRET);
      p.write("hello\n");
      await seen("echo:hello");
      p.kill();
      await exited;
      p.write("after\n"); // no throw once it has gone
      p.kill();
    } finally {
      delete process.env.FE2_1601_LEAK;
    }
  });

  it("refuses an entry outside the package", () => {
    const f = testHostPluginProcesses();
    expect(() => f({ pluginId: "x", packageDir: "/data/none", entry: "../main.js" })).toThrow(/inside the package/);
    expect(() => f({ pluginId: "x", packageDir: "/data/none", entry: "/etc/main.js" })).toThrow(/inside the package/);
  });

  it("reports the exit code once when the entry ends by itself", async () => {
    const dir = pkgDir("process.exit(3);\n");
    const p = testHostPluginProcesses()({ pluginId: "x", packageDir: dir, entry: "dist/main.js" });
    const codes: Array<number | null> = [];
    await new Promise<void>((ok) => p.onExit((c) => { codes.push(c); ok(); }));
    await new Promise((r) => setTimeout(r, 50));
    expect(codes).toEqual([3]);
  });
});
