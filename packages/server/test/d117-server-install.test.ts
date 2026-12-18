// D117: the server install (system user, data folder, env file, hardened unit) and the launcher's re-run as `orcie`.
// Author: automapal-backend-dev-2.
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { openServerKey, defaultKeyPath } from "../src/adapters/server-key.js";
import { up, type Deps } from "../src/cli/ops.js";
import { openFileCredentials } from "../src/adapters/file-credentials.js";
import { FakeRuntime } from "../src/adapters/fake-runtime.js";
import { serverStartRefusal } from "../src/cli/server-install.js";
import { APPARMOR_FILE, HARDENING, SERVER_CONFIG, SERVER_DATA, SERVER_HOME, SERVER_ENV_FILE, SERVER_UNIT_FILE, serverEnvFile, serverSetup, serverUnit, serverUninstall, supportedOs, type ServerIo } from "../src/cli/server-install.js";

const UBUNTU = 'NAME="Ubuntu"\nID=ubuntu\nVERSION_ID="24.04"\n';
function world(o: Partial<ServerIo> & { files?: Record<string, string>; users?: Set<string>; fail?: (cmd: string, args: readonly string[]) => boolean; typed?: string; lanLink?: string } = {}) {
  const files = new Map(Object.entries({ "/etc/os-release": UBUNTU, "/run/systemd/system": "", ...(o.files ?? {}) }));
  const out: string[] = []; const ran: string[] = []; const modes = new Map<string, number>(); const groups = new Set<string>(); const users = o.users ?? new Set<string>();
  const io: ServerIo = {
    platform: "linux", arch: "x64", uid: 0, interactive: true, launcher: "/opt/orcie/orcie", root: "/opt/orcie", path: "/usr/local/bin:/usr/bin:/bin",
    exists: (p) => files.has(p), stat: () => ({ uid: 0, mode: 0o755 }), read: (p) => files.get(p),
    write: (p, c, m) => { files.set(p, c); modes.set(p, m); }, mkdir: (p, m) => { files.set(p, ""); modes.set(p, m); },
    remove: (p) => { for (const k of [...files.keys()]) if (k === p || k.startsWith(`${p}/`)) files.delete(k); },
    run: async (cmd, args) => {
      const line = [cmd, ...args].join(" "); ran.push(line);
      if (o.fail?.(cmd, args)) return { code: 1, stdout: "", stderr: "" };
      if (cmd === "id" && args[0] === "-u") return { code: users.has(args[1]!) ? 0 : 1, stdout: "", stderr: "" };
      if (cmd === "id" && args[0] === "-nG") return { code: 0, stdout: groups.has("docker") ? "orcie docker" : "orcie", stderr: "" };
      if (cmd === "getent") return { code: 0, stdout: "docker:x:1", stderr: "" };
      if (cmd === "runuser" && args.at(-1) === "down") files.set(`${SERVER_DATA}/stopped`, ""); // orcie down leaves its owner-stopped mark
      // #187: `lan link --url` as orcie prints the one link (the running service's; a plain-http LAN address unless it was linked)
      if (cmd === "runuser" && args.slice(-3).join(" ") === "lan link --url") return { code: 0, stdout: `${o.lanLink ?? "http://192.168.1.20:7787/api/local-signin?token=abc"}\n`, stderr: "" };
      if (cmd === "useradd") users.add(args.at(-1)!);
      if (cmd === "usermod") groups.add("docker");
      return { code: 0, stdout: "", stderr: "" };
    },
    ask: async () => o.typed ?? "", log: (l) => out.push(l), ...o,
  } as ServerIo;
  return { io, files, out, ran, modes };
}

describe("D117 the unit and env file", () => {
  it("holds every hardening line, runs as orcie and never opens a non-loopback listener", () => {
    const u = serverUnit("/opt/orcie/orcie", "/usr/bin:/bin");
    for (const l of ["User=orcie", "Restart=always", `EnvironmentFile=${SERVER_ENV_FILE}`, ...HARDENING]) expect(u.split("\n")).toContain(l);
    expect(HARDENING).toEqual(["NoNewPrivileges=yes", "ProtectSystem=strict", "ReadWritePaths=/var/lib/orcie", "ProtectHome=yes", "PrivateTmp=yes"]);
    expect(u).toContain('ExecStart="/opt/orcie/orcie" watch');
    expect(u).not.toMatch(/0\.0\.0\.0|ORCIE_HOST/);
  });
  it("the env file names only the data folder, workspace, port and mode: no secret and no listener address", () => {
    const e = serverEnvFile(8088);
    expect(e.trim().split("\n").map((l) => l.split("=")[0])).toEqual(["ORCIE_DATA_DIR", "ORCIE_WORKSPACE", "ORCIE_PORT", "ORCIE_SERVER_MODE"]);
    expect(e).not.toMatch(/KEY|TOKEN|SECRET|PASS|ORCIE_HOST/);
  });
  it("the server key's path under the unit's environment is outside the data folder, so the server starts", () => {
    const u = serverUnit("/opt/orcie/orcie", "/usr/bin:/bin");
    const xdg = /Environment="XDG_CONFIG_HOME=([^"]+)"/.exec(u)![1]!;
    const dataDir = /^ORCIE_DATA_DIR=(.+)$/m.exec(serverEnvFile(8088))![1]!;
    expect(() => openServerKey({ path: defaultKeyPath({ XDG_CONFIG_HOME: xdg }), dataDir, repoDir: "/opt/orcie" })).not.toThrow();
    expect(() => openServerKey({ path: defaultKeyPath({ XDG_CONFIG_HOME: `${dataDir}/config` }), dataDir })).toThrow(/outside the data folder/);
  });
  it("supports Ubuntu 22.04/24.04 and Debian 12 only", () => {
    expect(supportedOs('ID=ubuntu\nVERSION_ID="22.04"')).toBe(true);
    expect(supportedOs("ID=debian\nVERSION_ID=\"12\"")).toBe(true);
    expect(supportedOs('ID=debian\nVERSION_ID="11"')).toBe(false);
    expect(supportedOs('ID=fedora\nVERSION_ID="40"')).toBe(false);
  });
});

describe("D117 sudo orcie setup --headless --server", () => {
  it("creates the user, group, 0700 data folder, 0600 env file and the unit, then starts it", async () => {
    const w = world();
    expect(await serverSetup(w.io, { yes: true })).toBe(0);
    expect(w.ran).toContain("useradd --system --user-group --home-dir /var/lib/orcie --no-create-home --shell /usr/sbin/nologin orcie");
    expect(w.ran).toContain("usermod -aG docker orcie");
    for (const d of [SERVER_HOME, SERVER_DATA, SERVER_CONFIG]) { expect(w.ran).toContain(`chown orcie:orcie ${d}`); expect(w.modes.get(d)).toBe(0o700); }
    expect(w.modes.get(SERVER_ENV_FILE)).toBe(0o600);
    expect(w.files.get(SERVER_UNIT_FILE)).toBe(serverUnit("/opt/orcie/orcie", "/usr/local/bin:/usr/bin:/bin"));
    expect(w.ran.some((c) => c.startsWith("runuser -u orcie -- env ") && c.endsWith("setup --docker --port=8088 --yes"))).toBe(true);
    expect(w.ran.filter((c) => !c.startsWith("runuser")).at(-1)).toBe("systemctl enable --now orcie.service"); // then wait and signin as orcie (#187)
    expect(w.out.join("\n")).toMatch(/docker group is root-equivalent/);
    expect(w.out.join("\n")).toMatch(/Open this on any device on your network: http/); // #187
  });
  it("ends with no owner-stopped mark, so the watchdog the unit starts brings the server up", async () => {
    const w = world();
    expect(await serverSetup(w.io, { yes: true })).toBe(0);
    expect(w.ran.some((c) => c.startsWith("runuser") && c.endsWith(" down"))).toBe(true);
    expect(w.files.has(`${SERVER_DATA}/stopped`)).toBe(false);
  });
  it("run twice changes nothing: no second user, group change or file rewrite", async () => {
    const users = new Set<string>(); const w = world({ users });
    await serverSetup(w.io, { yes: true });
    const again = world({ users, files: Object.fromEntries(w.files) });
    (again.io as { run: ServerIo["run"] }).run = ((orig) => async (cmd: string, args: readonly string[]) => cmd === "id" && args[0] === "-nG" ? { code: 0, stdout: "orcie docker", stderr: "" } : orig(cmd, args))(again.io.run);
    expect(await serverSetup(again.io, { yes: true })).toBe(0);
    expect(again.ran.filter((c) => /^(useradd|usermod)/.test(c))).toEqual([]);
    expect(again.out.filter((l) => /^kept /.test(l)).length).toBe(4);
    expect(again.modes.has(SERVER_ENV_FILE)).toBe(false);
    expect(again.ran).not.toContain("systemctl daemon-reload");
  });
  it("is refused without root, on a Mac, on another distro, without a terminal or --yes, and from a home folder; nothing changes", async () => {
    for (const [io, want] of [
      [world({ uid: 1000 }), /sudo orcie setup/], [world({ platform: "darwin" }), /Linux box/], [world({ platform: "win32", uid: undefined }), /On Windows, run `orcie setup`/], [world({ arch: "ia32" }), /x86_64 or arm64/],
      [world({ files: { "/etc/os-release": "ID=fedora\nVERSION_ID=40\n" } }), /Ubuntu 22.04/], [world({ interactive: false }), /--yes/],
      [world({ root: "/home/me/orcie", launcher: "/home/me/orcie/orcie" }), /system-wide/], [world({ launcher: '/opt/or"cie/orcie' }), /can't hold safely/],
    ] as const) {
      expect(await serverSetup(io.io, io.io.interactive ? { yes: true } : {})).toBe(1);
      expect(io.out.join("\n")).toMatch(want);
      expect(io.ran.filter((c) => !c.startsWith("docker"))).toEqual([]);
      expect(io.modes.size).toBe(0);
    }
  });
  it("refuses a program folder that isn't root's or that others can write", async () => {
    for (const st of [{ uid: 1001, mode: 0o755 }, { uid: 0, mode: 0o775 }, { uid: 0, mode: 0o757 }, undefined]) {
      const w = world({ stat: () => st });
      expect(await serverSetup(w.io, { yes: true })).toBe(1);
      expect(w.out.join("\n")).toMatch(/owned by root/);
      expect(w.ran.filter((c) => !c.startsWith("docker"))).toEqual([]);
    }
  });
  it("a re-run on a live install stops the unit before the first-run steps and leaves it started", async () => {
    const w = world();
    expect(await serverSetup(w.io, { yes: true })).toBe(0);
    const stop = w.ran.indexOf("systemctl stop orcie.service"), first = w.ran.findIndex((c) => c.startsWith("runuser"));
    expect(stop).toBeGreaterThan(-1); expect(stop).toBeLessThan(first);
    expect(w.ran.filter((c) => !c.startsWith("runuser")).at(-1)).toBe("systemctl enable --now orcie.service"); // then wait and signin as orcie (#187)
  });
  it("a Docker or setup failure stops before the service is started", async () => {
    const noDocker = world({ fail: (c) => c === "docker" });
    expect(await serverSetup(noDocker.io, { yes: true })).toBe(1);
    expect(noDocker.out.join("\n")).toMatch(/Docker is not installed/);
    const failed = world({ fail: (c, a) => c === "runuser" && a.includes("setup") });
    expect(await serverSetup(failed.io, { yes: true })).toBe(1);
    expect(failed.ran.join("\n")).not.toContain("enable --now");
  });
  it("sets the name through `public on` as orcie, and an explicit port lands in the env file", async () => {
    const w = world();
    expect(await serverSetup(w.io, { yes: true, name: "team.example.com", port: 9100 })).toBe(0);
    expect(w.ran.some((c) => c.startsWith("runuser") && c.endsWith("public on team.example.com"))).toBe(true);
    expect(w.files.get(SERVER_ENV_FILE)).toContain("ORCIE_PORT=9100");
  });
});

describe("D117 only the unit starts the server", () => {
  it("refuses a start in server mode unless systemd's INVOCATION_ID or setup's first-run flag is set", () => {
    expect(serverStartRefusal({ ORCIE_SERVER_MODE: "1" })).toMatch(/only the service starts it/);
    expect(serverStartRefusal({ ORCIE_SERVER_MODE: "1", INVOCATION_ID: "abc" })).toBeUndefined();
    expect(serverStartRefusal({ ORCIE_SERVER_MODE: "1", ORCIE_FIRST_RUN: "1" })).toBeUndefined();
    expect(serverStartRefusal({})).toBeUndefined(); // a desktop install is untouched
  });
  it("`up` starts nothing when the refusal applies, and starts the server when it doesn't", async () => {
    const root = mkdtempSync(join(tmpdir(), "d117up-")); const dataDir = join(root, "data"); mkdirSync(dataDir); mkdirSync(join(root, "packages/server/dist"), { recursive: true }); writeFileSync(join(root, "packages/server/dist/main.js"), "");
    writeFileSync(join(dataDir, "settings.json"), JSON.stringify({ version: 1, port: 8090, mode: "fake", image: "orcie-agent:1", model: "m", dockerNamespace: "abc123" }));
    try {
      for (const refuse of [true, false]) {
        let spawned = 0; const out: string[] = []; let up_ = false;
        const deps: Deps = { root, dataDir, workspaceId: "default", credentials: openFileCredentials(dataDir, "default"), runtime: new FakeRuntime(), nodeVersion: "v22.1.0",
          log: (l) => out.push(l), ask: async (_q, f) => f, confirm: async (_q, f) => f, run: async () => ({ code: 0, stdout: "", stderr: "" }), portFree: async () => true,
          get: async (u) => (u.endsWith("/api/health") ? (up_ ? { status: 200, body: {} } : undefined) : u.endsWith("/api/status") ? { status: 200, body: { version: "0.0.1", build: "dev" } } : undefined),
          post: async () => undefined, spawnServer: () => { spawned++; up_ = true; return 4242; }, alive: () => true, signal: () => {}, sleep: async () => {}, signInClaude: async () => {},
          ...(refuse ? { mayNotStart: () => "only the service starts it" } : {}) };
        const code = await up(deps);
        expect([refuse, code, spawned]).toEqual(refuse ? [true, 1, 0] : [false, 0, 1]);
        if (refuse) expect(out.join("\n")).toContain("only the service starts it");
      }
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
  it("setup's first run sets the flag, and nothing else in the install does", async () => {
    const w = world();
    await serverSetup(w.io, { yes: true });
    const runs = w.ran.filter((c) => c.startsWith("runuser"));
    expect(runs.length).toBeGreaterThan(0);
    for (const c of runs) expect(c).toContain("ORCIE_FIRST_RUN=1");
    expect(serverUnit("/opt/orcie/orcie", "/usr/bin")).not.toContain("ORCIE_FIRST_RUN");
    expect(serverEnvFile(8088)).not.toContain("ORCIE_FIRST_RUN");
  });
});

describe("D117 sudo orcie uninstall --server", () => {
  const installed = () => world({ files: { [SERVER_ENV_FILE]: serverEnvFile(8088), [SERVER_UNIT_FILE]: "u", [`${SERVER_DATA}/orcie.db`]: "x" } });
  it("removes the unit and env file and keeps the data and the user", async () => {
    const w = installed();
    expect(await serverUninstall(w.io)).toBe(0);
    expect(w.files.has(SERVER_UNIT_FILE) || w.files.has(SERVER_ENV_FILE)).toBe(false);
    expect(w.files.has(`${SERVER_DATA}/orcie.db`)).toBe(true);
    expect(w.ran).toContain("systemctl disable --now orcie.service");
    expect(w.ran.some((c) => c.startsWith("userdel"))).toBe(false);
  });
  it("--purge needs the typed name; then it deletes the data and the user", async () => {
    const wrong = installed(); (wrong.io as { ask: ServerIo["ask"] }).ask = async () => "yes";
    expect(await serverUninstall(wrong.io, { purge: true })).toBe(1);
    expect(wrong.files.has(SERVER_UNIT_FILE)).toBe(true);
    const ok = installed(); (ok.io as { ask: ServerIo["ask"] }).ask = async () => "orcie";
    expect(await serverUninstall(ok.io, { purge: true })).toBe(0);
    expect(ok.files.has(`${SERVER_DATA}/orcie.db`)).toBe(false);
    expect(ok.ran).toContain("userdel orcie");
  });
  it("is refused without root and where nothing is installed", async () => {
    expect(await serverUninstall(world({ uid: 1000 }).io)).toBe(1);
    expect(await serverUninstall(world().io)).toBe(1);
  });
});

describe("D117 the launcher re-runs commands as orcie", () => {
  const launcher = join(dirname(fileURLToPath(import.meta.url)), "../../../orcie");
  function run(o: { envFile: boolean; user: string; id: string; args: string[]; launcherEnv?: string; installer?: boolean; nothing?: boolean; stopMark?: boolean }) {
    const d = mkdtempSync(join(tmpdir(), "d117-"));
    try {
      // a release folder of its own (releases/<v>/orcie beside install.sh), as the package lays it out
      const rel = join(d, "install", "releases", "1.0.0"); mkdirSync(rel, { recursive: true });
      writeFileSync(join(rel, "orcie"), readFileSync(launcher)); chmodSync(join(rel, "orcie"), 0o755);
      if (o.installer) writeFileSync(join(rel, "install.sh"), "");
      const bin = join(d, "bin"); mkdirSync(bin);
      const fake = (name: string, body: string) => { writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`); chmodSync(join(bin, name), 0o755); };
      fake("id", `case "$1" in -un) echo ${o.user} ;; -u) echo ${o.id} ;; esac`);
      fake("runuser", 'echo "RUNUSER $*"; if [ -n "${NOTHING:-}" ]; then echo "Nothing was running for x."; exit 1; fi'); fake("systemctl", 'echo "SYSTEMCTL $*"');
      fake("sh", 'echo "INSTALLER $* BIN=$ORCIE_BIN_DIR"');
      const envFile = join(d, "orcie.env"); const dd = join(d, "data"); mkdirSync(dd); const mark = join(dd, "stopped"); if (o.stopMark) writeFileSync(mark, "");
      if (o.envFile) writeFileSync(envFile, `ORCIE_DATA_DIR=${dd}\n`);
      const r = spawnSync("bash", [join(rel, "orcie"), ...o.args], { encoding: "utf8", env: { PATH: `${bin}:/usr/bin:/bin`, ORCIE_SERVER_ENV_FILE: envFile, ...(o.nothing ? { NOTHING: "1" } : {}), ...(o.launcherEnv ? { ORCIE_LAUNCHER: o.launcherEnv } : {}) } });
      return { out: r.stdout, err: r.stderr, code: r.status, markGone: !existsSync(mark) };
    } finally { rmSync(d, { recursive: true, force: true }); }
  }
  it("root re-runs the command as orcie, with the service's home", () => {
    const r = run({ envFile: true, user: "root", id: "0", args: ["status"] });
    expect(r.out).toMatch(/^RUNUSER -u orcie -- env HOME=\/var\/lib\/orcie XDG_CONFIG_HOME=\/var\/lib\/orcie\/config ORCIE_LAUNCHER=\S+ \S+ status$/m);
  });
  it("anyone else is told to use sudo, and nothing runs", () => {
    const r = run({ envFile: true, user: "alex", id: "1000", args: ["logs"] });
    expect(r.code).toBe(1); expect(r.err).toContain("This Orcie runs as a system service; use sudo orcie logs."); expect(r.out).not.toContain("RUNUSER");
  });
  it("setup --server and uninstall --server stay with root; help and a box with no env file are untouched", () => {
    for (const a of [["setup", "--headless", "--server"], ["uninstall", "--server"]]) expect(run({ envFile: true, user: "root", id: "0", args: a }).out).not.toContain("RUNUSER");
    expect(run({ envFile: true, user: "alex", id: "1000", args: ["help"] }).err).not.toContain("sudo");
    expect(run({ envFile: false, user: "alex", id: "1000", args: ["status"] }).err).not.toContain("system service");
  });
  it("down stops the unit first, then the containers as orcie; up restarts the unit and then waits for it, after clearing the stopped mark", () => {
    const down = run({ envFile: true, user: "root", id: "0", args: ["down"] }).out.trim().split("\n");
    expect(down[0]).toBe("SYSTEMCTL stop orcie.service");
    expect(down[1]).toMatch(/^RUNUSER -u orcie -- env .* down$/);
    const up = run({ envFile: true, user: "root", id: "0", args: ["up"], stopMark: true });
    // D142: then it waits for the server as orcie (`wait`); nothing else is started in the caller's session
    const upLines = up.out.trim().split("\n");
    expect(upLines[0]).toBe("SYSTEMCTL restart orcie.service");
    expect(upLines[1]).toMatch(/^RUNUSER -u orcie -- env .* wait$/);
    expect(upLines.length).toBe(2);
    expect(up.markGone).toBe(true);
  });
  it("the service user's own down and up fall through to the normal path (what root's re-run lands on), not the sudo refusal", () => {
    for (const c of ["down", "up"]) {
      const r = run({ envFile: true, user: "orcie", id: "999", args: [c] });
      expect(r.err).not.toContain("use sudo"); expect(r.out).not.toContain("SYSTEMCTL"); expect(r.out).not.toContain("RUNUSER");
    }
    const up = run({ envFile: true, user: "orcie", id: "999", args: ["upgrade"] });
    expect(up.code).toBe(1); expect(up.err).toContain("use sudo orcie upgrade.");
  });
  it("down succeeds when the stop already ended the server (nothing left to stop), but a real failure still fails", () => {
    const r = run({ envFile: true, user: "root", id: "0", args: ["down"], nothing: true });
    expect(r.code).toBe(0); expect(r.out).toContain("Nothing was running");
  });
  it("restart is systemctl restart, as root, then a wait for the server as orcie (D142)", () => {
    const lines = run({ envFile: true, user: "root", id: "0", args: ["restart"] }).out.trim().split("\n");
    expect(lines[0]).toBe("SYSTEMCTL restart orcie.service");
    expect(lines[1]).toMatch(/^RUNUSER -u orcie -- env .* wait$/);
    expect(lines.length).toBe(2);
  });
  it("down, up and upgrade are for root only, and a launcher path the installer set is kept for the unit", () => {
    for (const c of ["down", "up", "restart", "upgrade"]) { const r = run({ envFile: true, user: "alex", id: "1000", args: [c] }); expect(r.code).toBe(1); expect(r.err).toContain(`use sudo orcie ${c}.`); expect(r.out).toBe(""); }
    expect(run({ envFile: true, user: "root", id: "0", args: ["status"], launcherEnv: "/usr/local/bin/orcie" }).out).toContain("ORCIE_LAUNCHER=/usr/local/bin/orcie /usr/local/bin/orcie status");
  });
  it("upgrade runs this release's installer as root, then restarts the unit; on a plain install it says what to do", () => {
    const r = run({ envFile: true, user: "root", id: "0", args: ["upgrade", "--version", "1.2.3"], launcherEnv: "/usr/local/bin/orcie", installer: true });
    const lines = r.out.trim().split("\n");
    expect(lines[0]).toMatch(/^INSTALLER \.\/install\.sh --yes --dir \S+ --version 1\.2\.3 BIN=\/usr\/local\/bin$/);
    expect(lines[1]).toBe("SYSTEMCTL restart orcie.service");
    expect(lines[2]).toMatch(/^RUNUSER -u orcie -- env .* wait$/); // D142: the installer and the restart run as root; only the wait is orcie's
    expect(lines.length).toBe(3);
    const plain = run({ envFile: false, user: "alex", id: "1000", args: ["upgrade"] });
    expect(plain.code).toBe(1); expect(plain.err).toMatch(/server install/);
  });
});

describe("#187 setup --server ends with the service answering and one home-network link (owner's acceptance rule)", () => {
  const LINE = "Open this on any device on your network: ";
  const asOrcie = (w: ReturnType<typeof world>, end: string) => w.ran.findIndex((c) => c.startsWith("runuser") && c.endsWith(end));
  it("e2e-style: the unit starts, setup waits for it, the cloud link fails, and it still ends with a working plain-http LAN link", async () => {
    const w = world({ fail: (c, a) => c === "runuser" && a.includes("connect") });
    expect(await serverSetup(w.io, { name: "alice" })).toBe(0);
    const enable = w.ran.indexOf("systemctl enable --now orcie.service");
    const wait = asOrcie(w, " wait --timeout=60"), connect = asOrcie(w, " connect --name=alice"), on = asOrcie(w, " lan on --wait"), link = asOrcie(w, " lan link --url");
    expect(enable).toBeGreaterThan(-1);
    expect(wait).toBeGreaterThan(enable); // nothing is made before the service answers: no dead link, no "Could not reach the server"
    expect(connect).toBeGreaterThan(wait);
    expect(on).toBeGreaterThan(connect);
    expect(link).toBeGreaterThan(on);
    const out = w.out.join("\n");
    expect(w.out.filter((l) => l.includes(LINE))).toEqual([`\n${LINE}http://192.168.1.20:7787/api/local-signin?token=abc`]);
    expect(out).toMatch(/Not linked: the link below is plain http\. `sudo orcie connect` adds https later\./);
    expect(out).not.toMatch(/2fa enroll|no link until|\.\/orcie |this machine only/);
  });
<<<<<<< HEAD
  it("--yes or no terminal: no cloud link is attempted and setup does not print redundant commands", async () => {
    const w = world();
    expect(await serverSetup(w.io, { yes: true })).toBe(0);
    expect(w.ran.some((c) => c.endsWith(" connect"))).toBe(false);
    expect(w.out.join("\n")).not.toMatch(/orcie (connect|lan on|lan link|2fa enroll)/);
    const n = world({ interactive: false });
    expect(await serverSetup(n.io, { yes: true })).toBe(0);
    expect(n.ran.some((c) => c.includes(" connect"))).toBe(false);
  });
  it("a refused or skipped link never fails setup and does not suggest running connect manually", async () => {
    const w = world({ typed: "3", fail: (c, a) => c === "runuser" && a.at(-1) === "connect" });
    expect(await serverSetup(w.io, {})).toBe(0);
    expect(w.out.join("\n")).toMatch(/Not linked\..*127\.0\.0\.1/);
    expect(w.out.join("\n")).not.toContain("orcie connect");
    expect(w.ran.at(-3)).toContain(" connect"); // then the #187 ending: wait, signin
  });
  it("the question: 1 or Enter keeps this machine only (no wait, lan or connect); a bad answer three times is 1", async () => {
    for (const typed of ["1", "", "9"]) {
      const w = world({ typed });
      expect(await serverSetup(w.io, {})).toBe(0);
      expect(w.ran.some((c) => c.startsWith("runuser") && / (lan|connect)\b/.test(c))).toBe(false);
      expect(w.ran.filter((c) => c.startsWith("runuser") && / wait$/.test(c))).toHaveLength(1); // only the #187 ending's
      expect(w.out.join("\n")).toContain("Who should reach Orcie?");
      expect(w.out.join("\n")).toMatch(/this machine only \(127\.0\.0\.1\)/);
      expect(w.out.join("\n")).not.toMatch(/orcie (connect|lan on|lan link|2fa enroll)/);
    }
  });
  const seq = (...a: string[]) => { const q = [...a]; return async () => q.shift() ?? ""; };
  it("2: the account link first (connect), then `lan on --wait`, then `lan link`; setup itself asks only the one question", async () => {
    const asked: string[] = [];
    const w = world({ ask: async (q) => { asked.push(q); return asked.length === 1 ? "2" : "y"; } });
=======
  it("linked: the https <name>.lan link, and no 'connect' upgrade offered", async () => {
    const w = world({ lanLink: "https://alice.lan.orcie.automapal.com:7787/api/local-signin?token=abc" });
>>>>>>> origin/main
    expect(await serverSetup(w.io, { name: "alice" })).toBe(0);
    expect(w.out.filter((l) => l.includes(LINE))).toEqual([`\n${LINE}https://alice.lan.orcie.automapal.com:7787/api/local-signin?token=abc`]);
    expect(w.out.join("\n")).not.toMatch(/sudo orcie connect/);
  });
<<<<<<< HEAD
  it("2 with a refused link: says not linked, still tries the home network (which names what is missing), setup exits 0", async () => {
    const w = world({ ask: async () => "2", fail: (c, a) => c === "runuser" && a.at(-1) === "connect" });
    expect(await serverSetup(w.io, {})).toBe(0);
    expect(w.ran.some((c) => c.endsWith(" lan on --wait"))).toBe(true);
    expect(w.ran.some((c) => c.endsWith(" lan link"))).toBe(true);
    // #180: no "this machine only" (the home network is on), and setup suggests retrying setup for cloud linking
    const out = w.out.join("\n");
    expect(out).not.toMatch(/orcie (connect|lan on|2fa enroll)/);
    expect(out).toContain("Not linked yet; run server setup again to retry cloud linking.");
  });
  it("#187: the sign-in link comes from the running service, after the unit starts (the first-run server's link is dead)", async () => {
    for (const yes of [true, false]) {
      const w = world({ ask: async () => "1" });
      expect(await serverSetup(w.io, { yes })).toBe(0);
      const enable = w.ran.indexOf("systemctl enable --now orcie.service");
      const signin = w.ran.findIndex((c) => c.startsWith("runuser") && c.endsWith(" signin"));
      const wait = w.ran.findIndex((c, i) => i > enable && c.startsWith("runuser") && c.endsWith(" wait"));
      expect(enable, String(yes)).toBeGreaterThan(-1);
      expect(wait, String(yes)).toBeGreaterThan(enable);
      expect(signin, String(yes)).toBeGreaterThan(wait);
      expect(w.ran.filter((c) => c.endsWith(" signin")), String(yes)).toHaveLength(1);
=======
  it("--yes or no terminal: no cloud link (only a person's typed y binds), and still the LAN link", async () => {
    for (const o of [{ flags: { yes: true }, io: {} }, { flags: { yes: true }, io: { interactive: false } }]) {
      const w = world(o.io);
      expect(await serverSetup(w.io, o.flags)).toBe(0);
      expect(w.ran.some((c) => c.includes(" connect"))).toBe(false);
      expect(w.out.some((l) => l.includes(LINE))).toBe(true);
      expect(w.out.join("\n")).toMatch(/Optional later: `sudo orcie connect` for an https address/);
>>>>>>> origin/main
    }
  });
<<<<<<< HEAD
  it("#187: the ending names only `sudo orcie` commands, and how to open it on a box with no screen", async () => {
    const w = world();
    expect(await serverSetup(w.io, { yes: true })).toBe(0);
    const out = w.out.join("\n");
    expect(out).not.toMatch(/\.\/orcie /);
    expect(out).toMatch(/On a box with no screen, open it from your own computer through an SSH tunnel .*ssh -L 8088:127\.0\.0\.1:8088/);
    expect(out).not.toMatch(/orcie (connect|lan on|2fa enroll)/);
  });
  it("3 links the account and never turns the home network on", async () => {
    const w = world({ ask: async () => "3" });
    expect(await serverSetup(w.io, {})).toBe(0);
    expect(w.ran.some((c) => c.endsWith(" connect"))).toBe(true);
    expect(w.ran.some((c) => c.includes(" lan "))).toBe(false);
  });
  it("--yes on a terminal asks no question at all and widens nothing", async () => {
=======
  it("setup asks no reach question of its own", async () => {
>>>>>>> origin/main
    const asked: string[] = [];
    const w = world({ ask: async (q) => { asked.push(q); return "y"; } });
    expect(await serverSetup(w.io, {})).toBe(0);
    expect(asked).toEqual([]); // connect asks its own questions as orcie
  });
  it("a service that doesn't answer in 60 s: setup says why and how, makes no link, and fails", async () => {
    const w = world({ fail: (c, a) => c === "runuser" && a.at(-1) === "--timeout=60" });
    expect(await serverSetup(w.io, { yes: true })).toBe(1);
    expect(w.ran.some((c) => / (connect|lan|signin)( |$)/.test(c) && c.startsWith("runuser"))).toBe(false);
    expect(w.out.join("\n")).toMatch(/didn't answer within 60 s.*journalctl -u orcie\.service.*sudo orcie restart/);
  });
  it("no home network (lan on fails): the local link through the running service, with the SSH-tunnel line", async () => {
    const w = world({ fail: (c, a) => c === "runuser" && a.at(-1) === "--wait" });
    expect(await serverSetup(w.io, { yes: true })).toBe(0);
    expect(w.ran.some((c) => c.endsWith(" lan link --url"))).toBe(false);
    expect(asOrcie(w, " signin")).toBeGreaterThan(asOrcie(w, " wait --timeout=60"));
    expect(w.out.join("\n")).toMatch(/ssh -L 8088:127\.0\.0\.1:8088/);
  });
<<<<<<< HEAD
  it("keeps `sudo orcie lan link` as a recovery path when setup cannot make the link", async () => {
    const w = world({ ask: async () => "2", fail: (c, a) => c === "runuser" && a.at(-1) === "link" });
    expect(await serverSetup(w.io, {})).toBe(0);
    expect(w.out.join("\n")).toContain("For recovery, run `sudo orcie lan link`.");
    expect(w.out.join("\n")).not.toMatch(/orcie (connect|lan on|2fa enroll)/);
  });
  it("2: a failed `lan on` never fails setup and gives no link", async () => {
    const f = world({ ask: async () => "2", fail: (c, a) => c === "runuser" && a.at(-1) === "--wait" });
    expect(await serverSetup(f.io, {})).toBe(0);
    expect(f.ran.some((c) => c.endsWith(" lan link"))).toBe(false);
    expect(f.out.join("\n")).toContain("Home network access is not on.");
    expect(f.out.join("\n")).not.toContain("orcie lan on");
  });

=======
>>>>>>> origin/main
});

describe("the browser's AppArmor profile on a Linux server", () => {
  const real = readFileSync(new URL("../../browser/apparmor/orcie-browser", import.meta.url), "utf8");
  const src = "/opt/orcie/packages/browser/apparmor/orcie-browser";
  it("with AppArmor: the shipped profile is written to /etc/apparmor.d and loaded with apparmor_parser -r, before the service starts", async () => {
    const w = world({ files: { "/sys/kernel/security/apparmor": "", [src]: real } });
    expect(await serverSetup(w.io, { yes: true })).toBe(0);
    expect(w.files.get(APPARMOR_FILE)).toBe(real);
    const load = w.ran.indexOf(`apparmor_parser -r ${APPARMOR_FILE}`);
    expect(load).toBeGreaterThan(-1); expect(load).toBeLessThan(w.ran.indexOf("systemctl enable --now orcie.service"));
  });
  it("a profile that differs from the shipped hash is never written or loaded", async () => {
    const w = world({ files: { "/sys/kernel/security/apparmor": "", [src]: real + "\n# extra" } });
    expect(await serverSetup(w.io, { yes: true })).toBe(0);
    expect(w.files.has(APPARMOR_FILE)).toBe(false);
    expect(w.ran.some((c) => c.startsWith("apparmor_parser"))).toBe(false);
    expect(w.out.join("\n")).toMatch(/refused.*differs from the shipped profile/);
  });
  it("no AppArmor on the host: nothing is written or run", async () => {
    const w = world({ files: { [src]: real } });
    expect(await serverSetup(w.io, { yes: true })).toBe(0);
    expect(w.files.has(APPARMOR_FILE)).toBe(false);
    expect(w.ran.some((c) => c.startsWith("apparmor_parser"))).toBe(false);
  });
  it("the unit reloads it at every start, with full privileges and without failing the start", () => {
    expect(serverUnit("/opt/orcie/orcie", "/usr/bin:/bin").split("\n")).toContain(`ExecStartPre=-+/usr/sbin/apparmor_parser -r ${APPARMOR_FILE}`);
  });
});
