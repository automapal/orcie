// Windows audit B5: `orcie autostart` on Windows is a Task Scheduler task at this user's logon, least privilege, made from a
// UTF-16 XML file that is removed afterwards. The task runs login-start.js, which starts `orcie watch` hidden.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { autostart, taskNameFor, taskXml, type AutostartDeps } from "../../src/cli/autostart.js";
import type { Deps } from "../../src/cli/ops.js";
import { openFileCredentials } from "../../src/adapters/file-credentials.js";
import { FakeRuntime } from "../../src/adapters/fake-runtime.js";

let root = "", dataDir = "", tmp = "";
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "orcie-wauto-")); dataDir = join(root, "data & <x>"); tmp = join(root, "tmp");
  mkdirSync(dataDir, { recursive: true }); mkdirSync(tmp);
  writeFileSync(join(dataDir, "settings.json"), JSON.stringify({ version: 1, port: 8090, mode: "fake", image: "orcie-agent:1", model: "m", dockerNamespace: "abc123" }));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const SID = "S-1-5-21-1-2-3-1001";
function world(code: (args: readonly string[]) => number = () => 0) {
  const out: string[] = [], ran: string[][] = [], xmls: string[] = [];
  const deps = {
    root, dataDir, workspaceId: "default", credentials: openFileCredentials(dataDir, "default"), runtime: new FakeRuntime(), nodeVersion: "v22.13.0",
    log: (l: string) => out.push(l), ask: async (_q: string, f: string) => f, confirm: async (_q: string, f: boolean) => f,
    run: async (cmd: string, args: readonly string[]) => {
      ran.push([cmd, ...args]);
      const x = args.indexOf("/XML"); if (x >= 0) { const b = readFileSync(args[x + 1]!); xmls.push(b.subarray(0, 2).toString("hex") + "|" + b.subarray(2).toString("utf16le")); }
      return { code: code(args), stdout: "", stderr: code(args) ? "ERROR: access denied" : "" };
    },
    portFree: async () => true, get: async () => undefined, post: async () => undefined, spawnServer: () => 1, alive: () => false, signal: () => {}, sleep: async () => {}, signInClaude: async () => {},
  } as unknown as Deps;
  const a: AutostartDeps = { platform: "win32", home: root, launcher: "orcie", path: "", win: { sid: SID, node: "C:\\Program Files\\nodejs\\node.exe", root: "C:\\Users\\ann\\AppData\\Roaming\\npm\\node_modules\\orcie", tmp } };
  return { deps, a, out, ran, xmls };
}

describe("B5 autostart on Windows", () => {
  it("on: one schtasks /Create from a UTF-16 XML (BOM), the file removed afterwards", async () => {
    const w = world();
    expect(await autostart(w.deps, w.a, ["on"])).toBe(0);
    expect(w.ran).toEqual([["schtasks", "/Create", "/TN", "Orcie-abc123", "/XML", join(tmp, "Orcie-abc123.xml"), "/F"]]);
    expect(w.xmls[0]!.startsWith("fffe|")).toBe(true);
    expect(existsSync(join(tmp, "Orcie-abc123.xml"))).toBe(false);
    expect(taskNameFor(w.deps)).toBe("Orcie-abc123");
  });
  it("the task: this user's logon, least privilege, interactive, node running login-start.js with this data folder (escaped)", async () => {
    const w = world();
    const x = taskXml(w.deps, w.a.win!);
    expect(x).toContain(`<LogonTrigger><Enabled>true</Enabled><UserId>${SID}</UserId></LogonTrigger>`);
    expect(x).toContain("<RunLevel>LeastPrivilege</RunLevel>");
    expect(x).toContain("<LogonType>InteractiveToken</LogonType>");
    expect(x).toContain("<Command>C:\\Program Files\\nodejs\\node.exe</Command>");
    expect(x).toContain(`<Arguments>&quot;${join("C:\\Users\\ann\\AppData\\Roaming\\npm\\node_modules\\orcie", "packages", "server", "dist", "cli", "login-start.js")}&quot; &quot;${dataDir.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")}&quot; &quot;default&quot;</Arguments>`);
    expect(x).not.toMatch(/HighestAvailable|Password|TOKEN/);
  });
  it("refuses a path with a quote and changes nothing", async () => {
    const w = world();
    expect(await autostart(w.deps, { ...w.a, win: { ...w.a.win!, root: 'C:\\a"b' } }, ["on"])).toBe(1);
    expect(w.ran).toEqual([]);
  });
  it("a refused /Create says so and leaves no XML behind", async () => {
    const w = world((args) => (args[0] === "/Create" ? 1 : 0));
    expect(await autostart(w.deps, w.a, ["on"])).toBe(1);
    expect(w.out.join("\n")).toContain("Windows refused the logon task");
    expect(existsSync(join(tmp, "Orcie-abc123.xml"))).toBe(false);
  });
  it("off deletes the task when there is one; status reads it", async () => {
    const on = world();
    expect(await autostart(on.deps, on.a, ["off"])).toBe(0);
    expect(on.ran).toEqual([["schtasks", "/Query", "/TN", "Orcie-abc123"], ["schtasks", "/Delete", "/TN", "Orcie-abc123", "/F"]]);
    expect(await autostart(on.deps, on.a, ["status"])).toBe(0);
    expect(on.out.at(-1)).toContain("Autostart: on");
    const off = world((args) => (args[0] === "/Query" ? 1 : 0));
    expect(await autostart(off.deps, off.a, ["off"])).toBe(0);
    expect(off.ran).toEqual([["schtasks", "/Query", "/TN", "Orcie-abc123"]]);
    expect(off.out.at(-1)).toBe("Autostart was not on.");
  });
});
