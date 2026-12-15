// Windows audit N1 (one PATH lookup, PATHEXT) and N2 (a .cmd such as npm.cmd runs through cmd.exe only with plain arguments).
import { describe, it, expect } from "vitest";
import { findOnPath, spawnPlan } from "../src/adapters/platform.js";

const has = (...files: string[]) => (p: string) => files.includes(p);

describe("findOnPath (N1)", () => {
  it("POSIX: the first executable on the PATH, skipping relative entries, then the extra folders", () => {
    const l = { os: "linux", path: ".:bin:/usr/bin:/opt/x/bin", exists: has("bin/tmux", "/opt/x/bin/tmux", "/usr/local/bin/claude") };
    expect(findOnPath("tmux", l)).toBe("/opt/x/bin/tmux");
    expect(findOnPath("claude", l)).toBeUndefined();
    expect(findOnPath("claude", l, ["/usr/local/bin"])).toBe("/usr/local/bin/claude");
  });
  it("Windows: ;-separated PATH, drive and UNC folders only, each PATHEXT ending in order", () => {
    const l = { os: "win32", path: "relative;C:\\Windows\\System32;\\\\srv\\tools;D:\\node", pathext: ".COM;.EXE;.BAT;.CMD",
      exists: has("relative\\npm.cmd", "D:\\node\\npm.cmd", "D:\\node\\node.exe", "\\\\srv\\tools\\tailscale.exe") };
    expect(findOnPath("npm", l)).toBe("D:\\node\\npm.cmd");
    expect(findOnPath("node", l)).toBe("D:\\node\\node.exe");
    expect(findOnPath("tailscale", l)).toBe("\\\\srv\\tools\\tailscale.exe");
    expect(findOnPath("npm.cmd", l)).toBe("D:\\node\\npm.cmd");
    expect(findOnPath("git", l)).toBeUndefined();
  });
  it("Windows: a PATHEXT entry that isn't a plain .ext is ignored, and the default list applies when there is none", () => {
    expect(findOnPath("x", { os: "win32", path: "C:\\t", pathext: ".EXE;& calc;.CMD", exists: has("C:\\t\\x& calc") })).toBeUndefined();
    expect(findOnPath("x", { os: "win32", path: "C:\\t", exists: has("C:\\t\\x.bat") })).toBe("C:\\t\\x.bat");
  });
});

describe("spawnPlan (N2)", () => {
  const resolve = (n: string) => ({ npm: "C:\\Program Files\\nodejs\\npm.cmd", docker: "C:\\D\\docker.exe" } as Record<string, string>)[n];
  it("POSIX runs everything directly", () => {
    expect(spawnPlan("npm", ["run", "build"], "linux", resolve)).toEqual({ cmd: "npm", args: ["run", "build"], shell: false });
  });
  it("Windows: an .exe runs directly by its full path, never through the shell", () => {
    expect(spawnPlan("docker", ["ps", "a&b"], "win32", resolve)).toEqual({ cmd: "C:\\D\\docker.exe", args: ["ps", "a&b"], shell: false });
  });
  it("Windows: npm.cmd goes through cmd.exe, quoted, with its fixed arguments", () => {
    expect(spawnPlan("npm", ["install", "-g", "@anthropic-ai/claude-code"], "win32", resolve))
      .toEqual({ cmd: "\"C:\\Program Files\\nodejs\\npm.cmd\"", args: ["install", "-g", "@anthropic-ai/claude-code"], shell: true });
  });
  it("Windows: a .cmd with an argument cmd.exe would read as syntax is refused, not escaped", () => {
    for (const bad of ["a&calc", "%PATH%", "x|y", "a b", "\"q\"", "a^b", "!x!", "a>b", "a\r\nb"]) expect(spawnPlan("npm", ["run", bad], "win32", resolve)).toBeUndefined();
    expect(spawnPlan("C:\\a&b\\x.cmd", [], "win32", resolve)).toBeUndefined();
  });
});
