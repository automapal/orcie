// #643 step 2 [automapal-orcie-be-4]: the single executable is a whole orcie. tools/sea-launcher.cjs (its main) picks a bundle by
// the arguments as the `orcie` wrapper picks a script, and Orcie's own self-spawns (the server from `orcie up`, the update check,
// the watchdog) pass `__entry <name>` to process.execPath when that is the binary. The binary itself is built and run by
// tools/test-build-sea.sh; this checks the pieces that decide what it runs. Step 3: the server-install part (serverPlan), the web
// UI it writes to a cache folder (webCacheDir, extractWeb) and host agents' hooks (`__hook`).
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { createRequire } from "node:module";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { launcherFrom } from "../../src/cli/autostart.js";
import { binaryIsTestBuild, entryName, runningAsBinary, selfArgs } from "../../src/cli/self-spawn.js";
import { imageContextOf, obtainImage, type Deps } from "../../src/cli/ops.js";

const root = join(__dirname, "../../../..");
type Facts = { env: Record<string, string | undefined>; uid: number; user: string; platform: string; home: string; exe: string; envFile: string | null; unitFile?: string | null; isExe?: (p: string) => boolean };
type Accounts = { user: string; group: string | null; passwd: string | null };
const sea = createRequire(__filename)(join(root, "tools/sea-launcher.cjs")) as {
  plan(argv: string[]): { exit: number; version?: true; release?: true; err?: string } | { entry: string; args: string[]; cli: boolean } | { hook: string; args: string[] };
  serverPlan(argv: string[], f: Facts): any;
  cacheDir(kind: string, env: Record<string, string | undefined>, platform: string, home: string, hash: string): string;
  webCacheDir(env: Record<string, string | undefined>, platform: string, home: string, hash: string): string;
  extractWeb(dir: string, files: string[], read: (rel: string) => Buffer, exec?: string[], intact?: (dir: string) => boolean, platform?: string, accounts?: Accounts): string;
  privateGroup(gid: number, user: string, groupText: string | null, passwdText: string | null): boolean;
  openToOthers(st: { mode: number; uid: number; gid: number }, uid: number, gid: number, privateGroup?: boolean): boolean;
  unsafeFolder(p: string, dir: string, st: { mode: number; uid: number; gid: number }, uid: number, platform: string): string;
  imageHash(dir: string, files: string[], isExec: (f: string) => boolean): string;
  imageIntact(dir: string, files: string[], hash: string): boolean;
  envLines(text: string): [string, string][];
  COMMANDS: string[];
  ENTRIES: string[];
};

describe("self-spawn: how Orcie starts its own scripts", () => {
  it("is not the binary under vitest", () => expect(runningAsBinary()).toBe(false));
  // #643 step 5 [automapal-orcie-be-4]: a binary is a test build only if it carries the test-build asset; nothing else says so.
  it("a binary is a test build only when it carries the test-build asset, and never outside one", () => {
    expect(binaryIsTestBuild()).toBe(false);
    process.env["ORCIE_TEST_BUILD"] = "1"; process.env["ORCIE_SEA_TEST_BUILD"] = "1";
    try { expect(binaryIsTestBuild()).toBe(false); } finally { delete process.env["ORCIE_TEST_BUILD"]; delete process.env["ORCIE_SEA_TEST_BUILD"]; }
    expect(binaryIsTestBuild((n) => { if (n === "test-build") return new ArrayBuffer(10); throw new Error("no asset"); })).toBe(true);
    expect(binaryIsTestBuild(() => { throw new Error("no asset"); })).toBe(false);
  });
  it("orcie.ts takes a test build from a TEST-BUILD file or the binary's asset, for fake mode and the image registry", () => {
    const src = readFileSync(join(root, "packages/server/src/cli/orcie.ts"), "utf8");
    expect(src).toContain('const testBuild = existsSync(join(root, "TEST-BUILD")) || binaryIsTestBuild();');
    expect(src).toContain('imageRegistryOf(process.env, existsSync(join(root, "RELEASE")), testBuild)');
    expect(src).toMatch(/prebuilt: existsSync\(join\(root, "RELEASE"\)\), testBuild,/);
    expect(src).not.toMatch(/ORCIE_(SEA_)?TEST_BUILD/);
  });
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
  it("is the binary itself (its units run `<binary> watch`) when no wrapper of install.sh runs it", () => {
    expect(launcherFrom({}, "/r", "linux", "/opt/orcie/orcie-server-linux-x64")).toBe("/opt/orcie/orcie-server-linux-x64");
    expect(launcherFrom({ ORCIE_LAUNCHER: "/x/orcie" }, "/r", "darwin", "/opt/orcie/orcie")).toBe("/opt/orcie/orcie");
  });
  // Commander's --server run on dbd276b0: the unit ran `<releases/9.9.9/orcie> watch`, so after `orcie upgrade --version 9.9.10`
  // its restart started 9.9.9 again. The wrapper (/usr/local/bin/orcie) is what an upgrade repoints. [automapal-orcie-be-4]
  it("is install.sh's wrapper when it runs this binary, so a restart after an upgrade runs the new release", () => {
    const d = mkdtempSync(join(tmpdir(), "orcie-launcher-"));
    try {
      const bin = join(d, "releases/9.9.9/orcie"), wrapper = join(d, "orcie");
      const write = (target: string) => writeFileSync(wrapper, `#!/bin/sh\nORCIE_LAUNCHER="${wrapper}"; export ORCIE_LAUNCHER\nexec "${target}" "$@"\n`);
      write(bin);
      expect(launcherFrom({ ORCIE_LAUNCHER: wrapper }, "/r", "linux", bin)).toBe(wrapper);
      // A wrapper of another install, or one that is not a script, is not this binary's: the binary.
      write(join(d, "releases/1.0.0/orcie"));
      expect(launcherFrom({ ORCIE_LAUNCHER: wrapper }, "/r", "linux", bin)).toBe(bin);
      writeFileSync(wrapper, `exec "${bin}" "$@"\n`);
      expect(launcherFrom({ ORCIE_LAUNCHER: wrapper }, "/r", "linux", bin)).toBe(bin);
      expect(launcherFrom({ ORCIE_LAUNCHER: join(d, "missing") }, "/r", "linux", bin)).toBe(bin);
    } finally { rmSync(d, { recursive: true, force: true }); }
  });
  it("finds the wrapper through a symlink in the install path, since process.execPath is resolved", () => {
    const d = mkdtempSync(join(tmpdir(), "orcie-launcher-"));
    try {
      const real = join(d, "real"), link = join(d, "link");
      mkdirSync(join(real, "releases/9.9.9"), { recursive: true });
      writeFileSync(join(real, "releases/9.9.9/orcie"), "");
      symlinkSync(real, link);
      // install.sh writes $dest as given (through the link); the running binary is the resolved path.
      const wrapper = join(link, "orcie"), bin = realpathSync(join(real, "releases/9.9.9/orcie"));
      writeFileSync(wrapper, `#!/bin/sh\nexec "${join(link, "releases/9.9.9/orcie")}" "$@"\n`);
      expect(launcherFrom({ ORCIE_LAUNCHER: wrapper }, "/r", "linux", bin)).toBe(wrapper);
      // Another release through the same link is still not this binary.
      writeFileSync(wrapper, `#!/bin/sh\nexec "${join(link, "releases/1.0.0/orcie")}" "$@"\n`);
      expect(launcherFrom({ ORCIE_LAUNCHER: wrapper }, "/r", "linux", bin)).toBe(bin);
    } finally { rmSync(d, { recursive: true, force: true }); }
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
  it("prints its RELEASE for --release, alone (#4857: install.sh writes it beside the binary) [automapal-orcie-be-4]", () => {
    expect(plan(["--release"])).toEqual({ exit: 0, release: true });
    expect(plan(["--release", "x"])).toMatchObject({ exit: 2 });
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
  it("refuses an unknown command, and runs upgrade as the CLI (serverPlan decides)", () => {
    expect(plan(["--serve"])).toMatchObject({ exit: 2, err: expect.stringContaining("unknown command '--serve'") });
    expect(plan(["frobnicate"])).toMatchObject({ exit: 2 });
    expect(plan(["upgrade", "--version", "1.2.3"])).toEqual({ entry: "cli/orcie", args: ["upgrade", "--version", "1.2.3"], cli: true });
  });
  it("runs a hook script by its absolute path, and refuses any other", () => {
    expect(plan(["__hook", "/d/pre.cjs"])).toEqual({ hook: "/d/pre.cjs", args: [] });
    expect(plan(["__hook", "/d/post.cjs", "a"])).toEqual({ hook: "/d/post.cjs", args: ["a"] });
    expect(plan(["__hook", "pre.cjs"])).toMatchObject({ exit: 2, err: expect.stringContaining("absolute path") });
    expect(plan(["__hook"])).toMatchObject({ exit: 2 });
  });
  it("knows the same commands as the orcie wrapper and bin/orcie.cjs", () => {
    const wrapper = readFileSync(join(root, "orcie"), "utf8").split("\n").find((l) => /^\s+setup\|up\|/.test(l)) ?? "";
    expect(sea.COMMANDS).toEqual(wrapper.trim().replace(/\)\s*;;\s*$/, "").split("|"));
    const cjs = readFileSync(join(root, "bin/orcie.cjs"), "utf8").match(/const COMMANDS = (\[[^\]]*\])/)?.[1] ?? "[]";
    expect(sea.COMMANDS).toEqual(JSON.parse(cjs));
  });
});

describe("the binary's server-install part (tools/sea-launcher.cjs serverPlan)", () => {
  const { serverPlan, envLines } = sea;
  const exe = "/opt/orcie/releases/1.2.3/orcie";
  const envFile = "ORCIE_DATA_DIR=/var/lib/orcie/data\nORCIE_WORKSPACE=main\r\nORCIE_PORT=8080\nORCIE_SERVER_MODE=docker\nOTHER=x\nORCIE_PORT=9\n";
  const owner: Facts = { env: {}, uid: 1000, user: "ann", platform: "linux", home: "/home/ann", exe, envFile: null };
  const server = (o: Partial<Facts> = {}): Facts => ({ ...owner, envFile, ...o });
  const svc = (L: string, ...args: string[]) => ["runuser", "-u", "orcie", "--", "env", "-u", "ORCIE_IMAGE_CONTEXT", "-u", "ORCIE_WEB_DIR", "-u", "XDG_CACHE_HOME", "-u", "XDG_DATA_HOME", "HOME=/var/lib/orcie", "XDG_CONFIG_HOME=/var/lib/orcie/config", `ORCIE_LAUNCHER=${L}`, L, ...args];

  // [automapal-orcie-be-3] #191 QA-1 part 2: runuser keeps root's XDG_CACHE_HOME (sudo -E, a root shell); the orcie user's launcher
  // would unpack the web UI and image files into root's cache, which it can't write.
  it("drops root's XDG cache and data folders when it runs a command as the service user", () => {
    const argv = serverPlan(["status"], server({ uid: 0, user: "root", env: { XDG_CACHE_HOME: "/root/.cache", XDG_DATA_HOME: "/root/.local/share" } })).exec;
    expect(argv.slice(0, argv.indexOf("HOME=/var/lib/orcie")).join(" ")).toContain("-u XDG_CACHE_HOME -u XDG_DATA_HOME");
    expect(argv.some((a: string) => a.startsWith("XDG_CACHE_HOME=") || a.startsWith("XDG_DATA_HOME="))).toBe(false);
  });
  it("reads an env file's KEY=value lines in order", () => {
    expect(envLines("A=1\r\n# c\nB=x=y\n\nC=\n")).toEqual([["A", "1"], ["B", "x=y"], ["C", ""]]);
  });
  it("not a server install: the CLI with its data folder outside the binary's", () => {
    expect(serverPlan(["up"], owner)).toEqual({ env: { ORCIE_DATA_DIR: "/home/ann/.local/share/automapal-orcie/default" }, mkdir: "/home/ann/.local/share/automapal-orcie/default" });
    expect(serverPlan(["up"], { ...owner, env: { XDG_DATA_HOME: "/x" } }).env.ORCIE_DATA_DIR).toBe("/x/automapal-orcie/default");
    expect(serverPlan(["up"], { ...owner, platform: "darwin", home: "/Users/ann" }).env.ORCIE_DATA_DIR).toBe("/Users/ann/Library/Application Support/automapal-orcie/default");
    expect(serverPlan(["status"], { ...owner, env: { ORCIE_DATA_DIR: "/d" } })).toEqual({ env: {}, mkdir: "/d" });
    for (const c of ["uninstall", "reset"]) expect(serverPlan([c], owner).mkdir).toBeUndefined();
  });
  // #1538 [automapal-orcie-be-2]: the plugin author tools touch no Orcie data, so they run as whoever typed them, even on a server box.
  it("plugin: no data folder and no service user, on a server install too", () => {
    for (const f of [owner, server(), server({ uid: 0, user: "root" }), server({ user: "orcie", home: "/var/lib/orcie" })]) {
      expect(serverPlan(["plugin", "keygen"], f)).toEqual({ env: {} });
    }
  });
  it("refuses upgrade where there is no server install", () => {
    expect(serverPlan(["upgrade"], owner)).toMatchObject({ exit: 1, err: expect.stringContaining("is for a server install") });
    expect(serverPlan(["upgrade"], { ...owner, uid: 0, user: "root" })).toMatchObject({ exit: 1 });
  });
  it("the service user: the env file's service settings, the first line of each, never over the environment's", () => {
    expect(serverPlan(["status"], server({ user: "orcie", home: "/var/lib/orcie" }))).toEqual({
      env: { ORCIE_DATA_DIR: "/var/lib/orcie/data", ORCIE_WORKSPACE: "main", ORCIE_PORT: "8080", ORCIE_SERVER_MODE: "docker" }, mkdir: "/var/lib/orcie/data",
    });
    expect(serverPlan(["status"], server({ user: "orcie", env: { ORCIE_PORT: "1" } })).env).not.toHaveProperty("ORCIE_PORT");
    expect(serverPlan(["status"], server({ user: "svc", env: { ORCIE_SERVER_USER: "svc" } })).env.ORCIE_WORKSPACE).toBe("main");
  });
  it("root runs a command again as the service user; anyone else is sent to sudo", () => {
    expect(serverPlan(["status"], server({ uid: 0, user: "root" }))).toEqual({ exec: svc(exe, "status") });
    expect(serverPlan(["logs", "-f"], server({ uid: 0, user: "root", env: { ORCIE_LAUNCHER: "/usr/local/bin/orcie" } }))).toEqual({ exec: svc("/usr/local/bin/orcie", "logs", "-f") });
    expect(serverPlan(["status"], server())).toMatchObject({ exit: 1, err: "This Orcie runs as a system service; use sudo orcie status.\n" });
  });
  it("#213 [automapal-orcie-be-2]: the re-run as the service user carries the unit's PATH, not sudo's /snap/bin one", () => {
    const sudo = "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin:/snap/bin";
    const unitPath = "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin:/opt/node/bin";
    const unitFile = `[Service]\nEnvironment="HOME=/var/lib/orcie"\nEnvironment="PATH=${unitPath}"\nExecStart=/x watch\n`;
    const root = server({ uid: 0, user: "root", env: { PATH: sudo }, unitFile });
    const argv = (p: { exec?: string[]; steps?: Array<{ argv?: string[] }> }) => p.exec ?? p.steps?.find((s) => s.argv?.[0] === "runuser")?.argv ?? [];
    for (const cmd of ["status", "doctor", "restart", "up", "down"]) {
      const a = argv(serverPlan([cmd], root));
      expect(a.filter((x) => x.startsWith("PATH="))).toEqual([`PATH=${unitPath}`]);
      expect(a.indexOf(`PATH=${unitPath}`)).toBeLessThan(a.indexOf(exe)); // an env assignment, before the command
    }
    // no unit yet: the caller's PATH
    expect(argv(serverPlan(["status"], { ...root, unitFile: null }))).toContain(`PATH=${sudo}`);
  });
  it("#213 gap 3 [automapal-orcie-be-2]: with a bare root PATH, runuser runs by its full path (this PATH, the unit's, /usr/sbin, /sbin)", () => {
    const unitFile = `[Service]\nEnvironment="PATH=/opt/sbin:/usr/bin"\n`;
    const root = (PATH: string, have: string[], u: string | null = unitFile) => server({ uid: 0, user: "root", env: { PATH }, unitFile: u, isExe: (p) => have.includes(p) });
    expect(serverPlan(["status"], root("/usr/bin:/bin", ["/usr/sbin/runuser"])).exec[0]).toBe("/usr/sbin/runuser");
    expect(serverPlan(["status"], root("/usr/bin:/bin", ["/usr/sbin/runuser", "/opt/sbin/runuser"])).exec[0]).toBe("/opt/sbin/runuser"); // the unit's first
    expect(serverPlan(["status"], root("/x/bin:/bin", ["/x/bin/runuser", "/opt/sbin/runuser"])).exec[0]).toBe("/x/bin/runuser"); // this PATH first
    expect(serverPlan(["status"], root("/usr/bin:/bin", ["/sbin/runuser"], null)).exec[0]).toBe("/sbin/runuser"); // no unit yet
    expect(serverPlan(["restart"], root("/usr/bin:/bin", ["/sbin/runuser"])).steps[1].argv[0]).toBe("/sbin/runuser");
    expect(serverPlan(["status"], root("/usr/bin:/bin", [])).exec[0]).toBe("runuser"); // nowhere: the bare name
  });
  it("down, up and restart go through systemd, as root", () => {
    const root = server({ uid: 0, user: "root" });
    expect(serverPlan(["down"], root)).toEqual({ steps: [{ argv: ["systemctl", "stop", "orcie.service"] }, { argv: svc(exe, "down"), okIfOutput: "Nothing was running" }] });
    const restart = { argv: ["systemctl", "restart", "orcie.service"] };
    expect(serverPlan(["restart"], root)).toEqual({ steps: [restart, { argv: svc(exe, "wait") }] });
    expect(serverPlan(["up"], root)).toEqual({ steps: [{ rm: "/var/lib/orcie/data/stopped" }, restart, { argv: svc(exe, "wait") }] });
    expect(serverPlan(["up"], server({ uid: 0, user: "root", envFile: "ORCIE_PORT=1\n" }))).toEqual({ steps: [restart, { argv: svc(exe, "wait") }] });
    for (const c of ["down", "up", "restart", "upgrade"]) expect(serverPlan([c], server())).toMatchObject({ exit: 1, err: expect.stringContaining(`use sudo orcie ${c}`) });
    // the service user's own down/up/restart are the CLI's
    expect(serverPlan(["down"], server({ user: "orcie" }))).toHaveProperty("env");
  });
  it("upgrade runs the installer the binary carries over its release folder, as root, then restarts the unit", () => {
    const L = "/usr/local/bin/orcie";
    expect(serverPlan(["upgrade", "--version", "1.3.0"], server({ uid: 0, user: "root", env: { ORCIE_LAUNCHER: L } }))).toEqual({
      steps: [
        { install: ["--yes", "--dir", "/opt/orcie", "--version", "1.3.0"], env: { ORCIE_BIN_DIR: "/usr/local/bin" } },
        { argv: ["systemctl", "restart", "orcie.service"] },
        { argv: svc(L, "wait") },
      ],
    });
    // even for the service user, which can't write the program folder
    expect(serverPlan(["upgrade"], server({ user: "orcie" }))).toMatchObject({ exit: 1 });
  });
  it("server setup and uninstall (sudo, or --server) are the CLI's own, with no service user's re-run", () => {
    const root = server({ uid: 0, user: "root" });
    expect(serverPlan(["setup", "--headless"], root)).toHaveProperty("env");
    expect(serverPlan(["uninstall", "--server"], root)).toEqual({ env: { ORCIE_DATA_DIR: "/home/ann/.local/share/automapal-orcie/default" } });
    expect(serverPlan(["setup", "--headless"], server({ uid: 0, user: "root", platform: "darwin" }))).toHaveProperty("exec");
    expect(serverPlan(["status", "--server"], root)).toHaveProperty("exec");
  });
});

describe("the web UI the binary carries (tools/sea-launcher.cjs webCacheDir, extractWeb)", () => {
  const dirs: string[] = [];
  afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
  const tmp = () => { const d = mkdtempSync(join(process.env["TMPDIR"] || tmpdir(), "p643-web-")); dirs.push(d); return d; };
  const files: Record<string, string> = { "index.html": "<html>", "assets/app.js": "js", "third-party/a/b.txt": "b" };
  const read = (rel: string) => Buffer.from(files[rel] ?? "");

  it("is one folder per build of the UI in the owner's cache folder", () => {
    expect(sea.webCacheDir({}, "linux", "/home/ann", "abc")).toBe("/home/ann/.cache/automapal-orcie/web/abc");
    expect(sea.webCacheDir({ XDG_CACHE_HOME: "/c" }, "linux", "/home/ann", "abc")).toBe("/c/automapal-orcie/web/abc");
    expect(sea.webCacheDir({ XDG_CACHE_HOME: "/c" }, "darwin", "/Users/ann", "abc")).toBe("/Users/ann/Library/Caches/automapal-orcie/web/abc");
  });
  it("writes the files once, whole, and then uses them as they are", () => {
    const dir = join(tmp(), "web", "h1");
    expect(sea.extractWeb(dir, Object.keys(files), read)).toBe(dir);
    expect(readFileSync(join(dir, "assets/app.js"), "utf8")).toBe("js");
    expect(readFileSync(join(dir, "third-party/a/b.txt"), "utf8")).toBe("b");
    expect(existsSync(join(dir, ".complete"))).toBe(true);
    let reads = 0;
    expect(sea.extractWeb(dir, Object.keys(files), (r) => { reads++; return read(r); })).toBe(dir);
    expect(reads).toBe(0);
    expect(readdirSync(join(dir, ".."))).toEqual(["h1"]); // no temporary folder left
  });
  it("replaces a folder left half written (no mark)", () => {
    const dir = join(tmp(), "h2");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "index.html"), "half");
    writeFileSync(join(dir, "stale.js"), "x");
    sea.extractWeb(dir, Object.keys(files), read);
    expect(readFileSync(join(dir, "index.html"), "utf8")).toBe("<html>");
    expect(existsSync(join(dir, "stale.js"))).toBe(false);
  });
  it("ends with the other's folder when another server wrote it first", () => {
    const dir = join(tmp(), "h3");
    // the other server finishes while this one writes its last file
    const racing = (rel: string) => {
      if (rel === "third-party/a/b.txt" && !existsSync(dir)) { mkdirSync(dir); writeFileSync(join(dir, "index.html"), "other"); writeFileSync(join(dir, ".complete"), ""); }
      return read(rel);
    };
    expect(sea.extractWeb(dir, Object.keys(files), racing)).toBe(dir);
    expect(readFileSync(join(dir, "index.html"), "utf8")).toBe("other");
    expect(readdirSync(join(dir, "..")).filter((n) => n.startsWith(".new-"))).toEqual([]);
  });
  it("refuses a file name out of its folder, and leaves nothing", () => {
    const base = tmp();
    for (const bad of ["../x", "/etc/x", "a/../../x"]) {
      expect(() => sea.extractWeb(join(base, "h4"), ["index.html", bad], read)).toThrow(/bad web file name/);
      expect(existsSync(join(base, "h4"))).toBe(false);
    }
    expect(existsSync(join(base, "x"))).toBe(false);
    expect(readdirSync(base)).toEqual([]);
  });
  // #191 QA-1 [automapal-orcie-be]: another user's folder, through a link or a folder anyone may write, is never served.
  it("refuses a folder that is a link, complete or not, and leaves what it points at", () => {
    const base = tmp(), theirs = join(base, "theirs");
    mkdirSync(theirs); writeFileSync(join(theirs, "index.html"), "theirs"); writeFileSync(join(theirs, ".complete"), "");
    symlinkSync(theirs, join(base, "h5"));
    expect(() => sea.extractWeb(join(base, "h5"), Object.keys(files), read)).toThrow(/h5 is a link/);
    rmSync(join(theirs, ".complete"));
    expect(() => sea.extractWeb(join(base, "h5"), Object.keys(files), read)).toThrow(/h5 is a link/);
    expect(readFileSync(join(theirs, "index.html"), "utf8")).toBe("theirs");
    expect(readdirSync(base).sort()).toEqual(["h5", "theirs"]);
  });
  it("refuses a folder anywhere on its path that others may write, unless it is sticky (as /tmp is)", () => {
    const base = tmp(), open = join(base, "open"), dir = join(open, "web", "h6");
    mkdirSync(open);
    for (const mode of [0o777, 0o757]) {
      chmodSync(open, mode);
      expect(() => sea.extractWeb(dir, Object.keys(files), read)).toThrow(new RegExp(`${open} is writable by other users`));
      expect(existsSync(join(open, "web"))).toBe(false);
    }
    chmodSync(open, 0o1777); // sticky: others can't rename or remove what this user made there
    expect(sea.extractWeb(dir, Object.keys(files), read)).toBe(dir);
    // complete already, but its own folder or one above was opened up since: refused too
    chmodSync(join(open, "web"), 0o777);
    expect(() => sea.extractWeb(dir, Object.keys(files), read)).toThrow(/web is writable by other users/);
    chmodSync(join(open, "web"), 0o700); chmodSync(dir, 0o722);
    expect(() => sea.extractWeb(dir, Object.keys(files), read)).toThrow(/h6 is writable by other users/);
    chmodSync(dir, 0o700);
    expect(sea.extractWeb(dir, Object.keys(files), read)).toBe(dir);
  });
  // [automapal-orcie-be-3] #191 QA-1 part 3: the account files as a user private group (useradd --user-group) has them, for this
  // test's user and group, and as a shared primary group (users, docker) has them.
  const me = { user: "me", gid: typeof process.getgid === "function" ? process.getgid() : 1000 };
  const upg: Accounts = { user: me.user, group: `me:x:${me.gid}:\n`, passwd: `me:x:1000:${me.gid}::/home/me:/bin/sh\n` };
  const shared: Accounts = { user: me.user, group: `users:x:${me.gid}:\n`, passwd: `me:x:1000:${me.gid}::/home/me:/bin/sh\nbob:x:1001:${me.gid}::/home/bob:/bin/sh\n` };
  // #191 QA-1 [automapal-orcie-be]: with umask 002 (a user's own group), ~/.cache is 775; orcie must still start there.
  it("allows a folder its group may write when it is this user's, in this user's own group (~/.cache at 775)", () => {
    const home = tmp(), cache = join(home, ".cache"), dir = join(cache, "orcie", "web", "h7");
    mkdirSync(cache); chmodSync(home, 0o775); chmodSync(cache, 0o775);
    // the Linux rule, whatever this test runs on: on a Mac the same folder is refused (the test below) [automapal-orcie-be]
    expect(sea.extractWeb(dir, Object.keys(files), read, [], undefined, "linux", upg)).toBe(dir);
    expect(readFileSync(join(dir, "index.html"), "utf8")).toBe(files["index.html"]);
    expect(sea.extractWeb(dir, Object.keys(files), read, [], undefined, "linux", upg)).toBe(dir);
  });
  // [automapal-orcie-be-3] #191 QA-1 part 3: when the user's group is shared (Debian's users, a CI runner's docker), the same
  // 775 ~/.cache lets every member of it swap the web UI or image build files, so it is refused until chmod g-w.
  it("refuses a folder its group may write when this user's group is shared with other users", () => {
    const home = tmp(), cache = join(home, ".cache"), dir = join(cache, "orcie", "web", "h7b");
    mkdirSync(cache); chmodSync(home, 0o755); chmodSync(cache, 0o775);
    expect(() => sea.extractWeb(dir, Object.keys(files), read, [], undefined, "linux", shared)).toThrow(new RegExp(`${cache} is writable by other users.*chmod go-w`));
    expect(existsSync(join(cache, "orcie"))).toBe(false);
    // unreadable account files (or a group only LDAP knows) are not proof the group is the user's alone
    expect(() => sea.extractWeb(dir, Object.keys(files), read, [], undefined, "linux", { user: "me", group: null, passwd: null })).toThrow(/writable by other users/);
    chmodSync(cache, 0o755);
    expect(sea.extractWeb(dir, Object.keys(files), read, [], undefined, "linux", shared)).toBe(dir);
  });
  it("counts a group as the user's own only when the account files show no one else in it (privateGroup)", () => {
    const pw = "me:x:1000:1000::/home/me:/bin/sh\nbob:x:1001:1001::/home/bob:/bin/sh\n";
    expect(sea.privateGroup(1000, "me", "# comment\nme:x:1000:\nbob:x:1001:\n", pw)).toBe(true);
    expect(sea.privateGroup(1000, "me", "me:x:1000:me\r\n", pw)).toBe(true); // listing only the user, CRLF
    expect(sea.privateGroup(0, "root", "root:x:0:\n", "root:x:0:0::/root:/bin/sh\n")).toBe(true);
    expect(sea.privateGroup(1000, "me", "me:x:1000:bob\n", pw)).toBe(false); // another member
    expect(sea.privateGroup(1000, "me", "me:x:1000:\n", pw + "eve:x:1002:1000::/home/eve:/bin/sh\n")).toBe(false); // another user's primary
    expect(sea.privateGroup(100, "me", "users:x:100:\n", "me:x:1000:100::/home/me:/bin/sh\n")).toBe(false); // named otherwise
    expect(sea.privateGroup(1000, "me", "me:x:1000:\nalias:x:1000:\n", pw)).toBe(false); // a second name for the gid
    expect(sea.privateGroup(1000, "me", "bob:x:1001:\n", pw)).toBe(false); // not in /etc/group (LDAP)
    expect(sea.privateGroup(1000, "me", null, pw)).toBe(false);
    expect(sea.privateGroup(1000, "me", "me:x:1000:\n", null)).toBe(false);
    expect(sea.privateGroup(-1, "me", "me:x:1000:\n", pw)).toBe(false);
  });
  // #5279 [automapal-orcie-be]: a link above the folder (~/.cache into a folder anyone may write) is followed, and the folders on
  // its real path are checked too.
  it("refuses a folder whose path goes, through a link above it, into a folder others may write", () => {
    const base = tmp(), shared = join(base, "shared"), home = join(base, "home"), dir = join(home, ".cache", "orcie", "web", "h8");
    mkdirSync(join(shared, "cache"), { recursive: true }); mkdirSync(home);
    chmodSync(shared, 0o777); chmodSync(join(shared, "cache"), 0o700);
    symlinkSync(join(shared, "cache"), join(home, ".cache"));
    expect(() => sea.extractWeb(dir, Object.keys(files), read)).toThrow(new RegExp(`${shared} is writable by other users`));
    expect(readdirSync(join(shared, "cache"))).toEqual([]);
    chmodSync(shared, 0o755); // the same link into a folder only this user may write is fine
    expect(sea.extractWeb(dir, Object.keys(files), read)).toBe(dir);
  });
  // #5279 [automapal-orcie-be]: on a Mac the user's group is staff, every user's, so a 775 ~/.cache is open to all of them.
  it("refuses any group-writable folder on a Mac, where the user's group (staff) is every user's", () => {
    const home = tmp(), cache = join(home, ".cache"), dir = join(cache, "orcie", "web", "h9");
    mkdirSync(cache); chmodSync(cache, 0o775);
    expect(() => sea.extractWeb(dir, Object.keys(files), read, [], undefined, "darwin")).toThrow(new RegExp(`${cache} is writable by other users`));
    expect(existsSync(join(cache, "orcie"))).toBe(false);
    expect(sea.extractWeb(dir, Object.keys(files), read, [], undefined, "linux", upg)).toBe(dir);
    expect(sea.openToOthers({ mode: 0o40775, uid: 501, gid: 20 }, 501, 20, false)).toBe(true);
    expect(sea.openToOthers({ mode: 0o40755, uid: 501, gid: 20 }, 501, 20, false)).toBe(false);
    expect(sea.openToOthers({ mode: 0o41777, uid: 0, gid: 0 }, 501, 20, false)).toBe(false);
  });
  it("still refuses a group-writable folder of another owner or another group (openToOthers)", () => {
    const me = 501, mine = 20;
    expect(sea.openToOthers({ mode: 0o40775, uid: me, gid: mine }, me, mine)).toBe(false);
    expect(sea.openToOthers({ mode: 0o40775, uid: me, gid: 100 }, me, mine)).toBe(true); // a shared group (users)
    expect(sea.openToOthers({ mode: 0o40775, uid: 0, gid: mine }, me, mine)).toBe(true); // someone else's folder
    expect(sea.openToOthers({ mode: 0o40777, uid: me, gid: mine }, me, mine)).toBe(true); // others may write
    expect(sea.openToOthers({ mode: 0o40757, uid: me, gid: mine }, me, mine)).toBe(true);
    expect(sea.openToOthers({ mode: 0o41777, uid: 0, gid: 0 }, me, mine)).toBe(false); // sticky, as /tmp
    expect(sea.openToOthers({ mode: 0o40755, uid: 0, gid: 0 }, me, mine)).toBe(false);
  });
  // [automapal-orcie-be-3] #191 QA-1 part 2: another user's folder above the cache is theirs to rename, whatever its mode; sticky
  // guards nothing from the sticky folder's own owner.
  it("refuses a folder another (non-root) user owns, even read-only to them or sticky (openToOthers)", () => {
    const me = 501, mine = 20, alice = 1000;
    expect(sea.openToOthers({ mode: 0o40755, uid: alice, gid: alice }, me, mine)).toBe(true);
    expect(sea.openToOthers({ mode: 0o40700, uid: alice, gid: mine }, me, mine)).toBe(true);
    expect(sea.openToOthers({ mode: 0o41777, uid: alice, gid: alice }, me, mine)).toBe(true); // alice's sticky folder: alice may swap
    expect(sea.openToOthers({ mode: 0o41777, uid: me, gid: mine }, me, mine)).toBe(false); // this user's own sticky folder
    expect(sea.openToOthers({ mode: 0o40755, uid: me, gid: 100 }, me, mine)).toBe(false);
    expect(sea.openToOthers({ mode: 0o40755, uid: alice, gid: alice }, -1, -1)).toBe(false); // no uids (Windows): mode bits only
  });
  // [automapal-orcie-be-3] #191 QA-1 part 2 (lead's 1278 review): chmod can't fix another user's folder; say whose it is and what helps.
  it("says a folder above belongs to another user, with advice for the platform, and keeps chmod for an open one (unsafeFolder)", () => {
    const me = 501, alice = 1000, dir = "/Users/ann/Library/Caches/automapal-orcie/web/h1";
    const theirs = { mode: 0o40755, uid: alice, gid: alice };
    expect(sea.unsafeFolder("/Users/ann", dir, theirs, me, "darwin")).toBe(`/Users/ann belongs to another user, so ${dir} can't be trusted; run Orcie as that user, or with sudo -H`);
    const linux = sea.unsafeFolder("/home/ann", "/home/ann/.cache/automapal-orcie/web/h1", theirs, me, "linux");
    expect(linux).toMatch(/^\/home\/ann belongs to another user, .* run Orcie as that user, or with XDG_CACHE_HOME set to a folder of your own$/);
    expect(linux).not.toMatch(/chmod/);
    expect(sea.unsafeFolder("/srv/c", "/srv/c/x", { mode: 0o40777, uid: me, gid: 20 }, me, "linux")).toBe("/srv/c is writable by other users, so /srv/c/x can't be trusted; run chmod go-w /srv/c");
    expect(sea.unsafeFolder("/srv/c", "/srv/c/x", { mode: 0o40777, uid: 0, gid: 0 }, me, "darwin")).toMatch(/writable by other users.*chmod go-w/); // root's: chmod helps
  });
});

// #643 [automapal-orcie-be-4]: a binary install has no checkout, so `docker build -f packages/agent/Dockerfile .` had no packages/
// to build from (commander's #1128 run). The binary carries the build files (tools/sea-image-context.cjs) and builds there.
describe("the image build files the binary carries (tools/sea-image-context.cjs)", () => {
  const ctx = createRequire(__filename)(join(root, "tools/sea-image-context.cjs")) as {
    DOCKERFILES: string[];
    copySources(text: string): string[];
    ignoredBy(text: string): (rel: string) => boolean;
    imageContextFiles(root: string): { files: string[]; exec: string[] };
  };
  const { files, exec } = ctx.imageContextFiles(root);
  const dirs: string[] = [];
  afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
  const tmp = () => { const d = mkdtempSync(join(process.env["TMPDIR"] || tmpdir(), "p643-img-")); dirs.push(d); return d; };

  it("reads a Dockerfile's context sources, not a stage's", () => {
    expect(ctx.copySources("FROM x AS b\nCOPY --chown=a:b ./tools/a.sh tools/b.sh /opt/\nCOPY --from=b /x /y\nADD pkg/ \\\n  /p\nRUN cp a b\n")).toEqual(["tools/a.sh", "tools/b.sh", "pkg"]);
    expect(() => ctx.copySources('COPY ["a", "/b"]\n')).toThrow(/JSON form/);
    expect(() => ctx.copySources("COPY src/*.ts /b\n")).toThrow(/pattern/);
  });
  it("leaves out what .dockerignore does", () => {
    const ig = ctx.ignoredBy("**/node_modules\n# c\n.git\napps/\n");
    expect(ig("packages/agent/node_modules/x")).toBe(true);
    expect(ig(".git/HEAD")).toBe(true);
    expect(ig("apps/web/x")).toBe(true);
    expect(ig("packages/agent/src/a.ts")).toBe(false);
    expect(() => ctx.ignoredBy("!keep\n")).toThrow();
  });
  it("carries every file each Dockerfile copies from the context, and the Dockerfiles", () => {
    for (const f of ctx.DOCKERFILES) {
      expect(files).toContain(f);
      for (const s of ctx.copySources(readFileSync(join(root, f), "utf8"))) expect(files.some((x) => x === s || x.startsWith(`${s}/`)), `${f}: ${s}`).toBe(true);
    }
    for (const f of ["tsconfig.base.json", "tools/versions.env", "packages/agent/package.json", "packages/agent/bin/watch-video", "packages/browser/chromium-policy.json", ".dockerignore"]) expect(files).toContain(f);
    expect(files.some((f) => f.includes("node_modules/") || f.startsWith("apps/") || f.includes("/dist/"))).toBe(false);
    expect(files).toEqual([...files].sort());
  });
  it("keeps the exec bits a COPY keeps (watch-video runs as it is copied)", () => {
    expect(exec).toContain("packages/agent/bin/watch-video");
    for (const f of exec) expect(statSync(join(root, f)).mode & 0o111, f).not.toBe(0);
    expect(exec).not.toContain("packages/agent/Dockerfile");
  });
  it("is written to its own cache folder, runnable files runnable", () => {
    expect(sea.cacheDir("image", {}, "linux", "/home/ann", "h")).toBe("/home/ann/.cache/automapal-orcie/image/h");
    expect(sea.webCacheDir({}, "linux", "/home/ann", "h")).toBe(sea.cacheDir("web", {}, "linux", "/home/ann", "h"));
    const dir = join(tmp(), "image", "h");
    sea.extractWeb(dir, files, (rel) => readFileSync(join(root, rel)), exec);
    expect(statSync(join(dir, "packages/agent/bin/watch-video")).mode & 0o777).toBe(0o755);
    expect(statSync(join(dir, "packages/agent/Dockerfile")).mode & 0o111).toBe(0);
    expect(readFileSync(join(dir, "packages/agent/Dockerfile"), "utf8")).toBe(readFileSync(join(root, "packages/agent/Dockerfile"), "utf8"));
  });
  // [automapal-orcie-be-3] #1188 QA note 1: a cached copy is re-hashed against this build's before it is built from.
  it("is written again when the cached copy is no longer this build's (edited, a file added or made runnable, a link)", () => {
    // [automapal-orcie-be-4] #7069: four tampers, each writing and re-hashing all ~124 build files, took 93s under whole-suite load
    // (0.6s alone). The tests above cover the full list; this one checks that a changed copy is caught, which a few files show:
    // a plain file to tamper with, a runnable one, and the bin/ folder a file is added to.
    const files = ["packages/agent/Dockerfile", "packages/agent/bin/watch-video", "tsconfig.base.json"];
    const exec = ["packages/agent/bin/watch-video"];
    expect(ctx.imageContextFiles(root)).toMatchObject({ files: expect.arrayContaining(files), exec: expect.arrayContaining(exec) });
    const hash = sea.imageHash(root, files, (f) => exec.includes(f));
    const fromRoot = (rel: string) => readFileSync(join(root, rel));
    const intact = (d: string) => sea.imageIntact(d, files, hash);
    const dockerfile = "packages/agent/Dockerfile";
    const tampers: [string, (d: string) => void, (d: string) => void][] = [
      ["edited", (d) => writeFileSync(join(d, dockerfile), "FROM evil\n"), (d) => expect(readFileSync(join(d, dockerfile), "utf8")).toBe(fromRoot(dockerfile).toString("utf8"))],
      ["a file added", (d) => writeFileSync(join(d, "packages/agent/bin/extra"), "x"), (d) => expect(existsSync(join(d, "packages/agent/bin/extra"))).toBe(false)],
      ["made runnable", (d) => chmodSync(join(d, dockerfile), 0o755), (d) => expect(statSync(join(d, dockerfile)).mode & 0o111).toBe(0)],
      ["a link", (d) => { rmSync(join(d, dockerfile)); symlinkSync(join(root, dockerfile), join(d, dockerfile)); }, (d) => expect(lstatSync(join(d, dockerfile)).isSymbolicLink()).toBe(false)],
    ];
    for (const [what, tamper, check] of tampers) {
      const dir = join(tmp(), "image", hash);
      sea.extractWeb(dir, files, fromRoot, exec, intact);
      expect(intact(dir), what).toBe(true);
      let reads = 0;
      sea.extractWeb(dir, files, (r) => { reads++; return fromRoot(r); }, exec, intact);
      expect(reads, `${what}: an intact copy is used as it is`).toBe(0);
      tamper(dir);
      expect(intact(dir), what).toBe(false);
      expect(sea.extractWeb(dir, files, fromRoot, exec, intact)).toBe(dir);
      check(dir);
      expect(intact(dir), `${what}: written again`).toBe(true);
    }
  });
  it("hashes as tools/build-sea.sh's image-index.json does (it calls imageHash)", () => {
    expect(readFileSync(join(root, "tools/build-sea.sh"), "utf8")).toContain('require(path.resolve("tools/sea-launcher.cjs")).imageHash(".", files, (f) => exec.includes(f))');
    expect(sea.imageHash(root, ["tsconfig.base.json"], () => false)).toMatch(/^[0-9a-f]{16}$/);
    expect(sea.imageHash(root, ["tsconfig.base.json"], () => true)).not.toBe(sea.imageHash(root, ["tsconfig.base.json"], () => false));
  });
  it("is where setup and the server build, when the binary names it", () => {
    const has = (p: string) => p === "/c/packages/agent/Dockerfile";
    expect(imageContextOf({ ORCIE_IMAGE_CONTEXT: "/c" }, "/r", has)).toBe("/c");
    expect(imageContextOf({ ORCIE_IMAGE_CONTEXT: "/gone" }, "/r", has)).toBe("/r");
    expect(imageContextOf({}, "/r", has)).toBe("/r");
  });
  // [automapal-orcie-be-3] #1188 QA note 2: an ORCIE_IMAGE_CONTEXT without the Dockerfile is named, not root.
  it("obtainImage, in the binary, names an ORCIE_IMAGE_CONTEXT that has no Dockerfile", async () => {
    const logs: string[] = [];
    const set = join(tmp(), "no-dockerfile");
    mkdirSync(set);
    const d = { root: set + "-root", bundled: true, imageContext: set + "-root", imageContextSet: set, log: (l: string) => logs.push(l), run: async () => ({ code: 1, stdout: "", stderr: "" }) } as unknown as Deps;
    expect(await obtainImage(d, "packages/agent/Dockerfile", "t", [])).toEqual({ ok: false, how: "failed" });
    expect(logs[0]).toContain(`ORCIE_IMAGE_CONTEXT is ${set}, which has no packages/agent/Dockerfile`);
    logs.length = 0;
    await obtainImage({ ...d, imageContextSet: undefined } as unknown as Deps, "packages/agent/Dockerfile", "t", []);
    expect(logs.join("\n")).not.toContain("ORCIE_IMAGE_CONTEXT is");
  });
  it("obtainImage builds in it, and in root without one", async () => {
    const cwds: (string | undefined)[] = [];
    const d = (o: Partial<Deps>) => ({ root: "/r", log: () => {}, run: async (_c: string, _a: readonly string[], opt?: { cwd?: string }) => { cwds.push(opt?.cwd); return { code: 0, stdout: "", stderr: "" }; }, ...o }) as unknown as Deps;
    expect(await obtainImage(d({ imageContext: "/c" }), "packages/agent/Dockerfile", "t", [])).toEqual({ ok: true, how: "built" });
    await obtainImage(d({}), "packages/agent/Dockerfile", "t", []);
    expect(cwds).toEqual(["/c", "/r"]);
  });
});
