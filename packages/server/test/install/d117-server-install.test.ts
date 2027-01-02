// D117: the server install (system user, data folder, env file, hardened unit) and the launcher's re-run as `orcie`.
// Author: automapal-backend-dev-2.
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { openServerKey, defaultKeyPath } from "../../src/adapters/server-key.js";
import { up, type Deps } from "../../src/cli/ops.js";
import { openFileCredentials } from "../../src/adapters/file-credentials.js";
import { FakeRuntime } from "../../src/adapters/fake-runtime.js";
import { REINSTALL, serverStartRefusal, systemBin, unsafeParent } from "../../src/cli/server-install.js";
import { APPARMOR_FILE, HARDENING, SERVER_CONFIG, SERVER_DATA, SERVER_ETC, SERVER_HOME, SERVER_ENV_FILE, SERVER_UNIT_FILE, serverEnvFile, serverSetup, serverUnit, serverUninstall, supportedOs, type ServerIo } from "../../src/cli/server-install.js";
import { NO_LAN_INTERFACE } from "../../src/domain/lan-net.js";
import { startServer } from "../../src/adapters/http/server.js";
import { FakeProvider } from "../../src/adapters/fake-provider.js";
import { createAgentContainers } from "../../src/domain/agent-containers.js";
import { createProviderRegistry } from "../../src/domain/provider-registry.js";
import { isSnap, unitDocker, unitPath } from "../../src/cli/server-install.js";

const UBUNTU = 'NAME="Ubuntu"\nID=ubuntu\nVERSION_ID="24.04"\n';
function world(o: Partial<ServerIo> & { files?: Record<string, string>; users?: Set<string>; fail?: (cmd: string, args: readonly string[]) => boolean; typed?: string; lanLink?: string; lanLinkRun?: { code: number; stdout: string } } = {}) {
  const files = new Map(Object.entries({ "/etc/os-release": UBUNTU, "/run/systemd/system": "", "/dev/loop-control": "", "/usr/bin/docker": "", ...(o.files ?? {}) }));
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
      if (cmd === "runuser" && args.slice(-3).join(" ") === "lan link --url") return o.lanLinkRun ? { ...o.lanLinkRun, stderr: "" } : { code: 0, stdout: `${o.lanLink ?? "http://192.168.1.20:7787/api/local-signin?token=abc"}\n`, stderr: "" };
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

// #213 gap 2 [automapal-orcie-be-2]: Docker installed as a snap (Ubuntu) starts through the setuid snap-confine, which the unit's
// NoNewPrivileges blocks. sudo's PATH has /snap/bin, so setup went ahead and the server's own Docker calls then failed.
describe("#213 snap Docker is refused, and the unit's PATH has no /snap/bin", () => {
  it("unitPath lists the system folders, then Orcie's Node, once each, and no /snap/bin", () => {
    expect(unitPath("/opt/orcie/node/bin")).toBe("/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin:/opt/orcie/node/bin");
    expect(unitPath("/usr/bin")).toBe("/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin");
  });
  it("setup with only the snap's docker: refuses with the packages to install, and changes nothing", async () => {
    const w = world({ path: unitPath("/opt/orcie/node/bin"), files: { "/snap/bin/docker": "" } });
    w.files.delete("/usr/bin/docker");
    expect(await serverSetup(w.io, { yes: true })).toBe(1);
    const said = w.out.join("\n");
    expect(said).toMatch(/Docker here is the snap \(\/snap\/bin\/docker\)/);
    expect(said).toMatch(/NoNewPrivileges/);
    expect(said).toMatch(/apt install docker\.io/);
    expect(said).toMatch(/docker-ce/);
    expect(said).toMatch(/Nothing changed\./);
    expect(w.ran).toEqual([]);
    expect(w.files.has(SERVER_UNIT_FILE)).toBe(false);
  });
  it("setup with the distro's docker on the unit's PATH goes ahead, even if the snap is there too", async () => {
    const w = world({ path: unitPath("/opt/orcie/node/bin"), files: { "/snap/bin/docker": "", "/usr/bin/docker": "" } });
    expect(await serverSetup(w.io, { yes: true })).toBe(0);
    expect(w.files.get(SERVER_UNIT_FILE)).toContain('Environment="PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin:/opt/orcie/node/bin"');
    expect(w.ran).toContain("/usr/bin/docker --version");
  });
  // QA-1 on #1066 (#4683): a docker only on sudo's PATH (here /opt/bin, no snap) passed `docker --version`, and the service then
  // couldn't find it. Setup now needs one in the unit's folders and checks that exact binary.
  it("setup with docker only outside the unit's PATH (no snap): refuses, names the folders, and changes nothing", async () => {
    const w = world({ path: unitPath("/opt/orcie/node/bin"), files: { "/opt/bin/docker": "" } });
    w.files.delete("/usr/bin/docker");
    expect(await serverSetup(w.io, { yes: true })).toBe(1);
    const said = w.out.join("\n");
    expect(said).toMatch(/Docker is not installed where the service looks \(\/usr\/local\/sbin:.*\/opt\/orcie\/node\/bin\)/);
    expect(said).toMatch(/Nothing changed\./);
    expect(w.ran).toEqual([]);
    expect(w.files.has(SERVER_UNIT_FILE)).toBe(false);
  });
  it("unitDocker: the first docker in an absolute folder of the PATH, never a relative one", () => {
    const has = (...ps: string[]) => (p: string) => ps.includes(p);
    expect(unitDocker({ path: "/usr/local/bin:/usr/bin", exists: has("/usr/bin/docker", "/usr/local/bin/docker") })).toBe("/usr/local/bin/docker");
    expect(unitDocker({ path: "/usr/local/bin:/usr/bin", exists: has("/usr/bin/docker") })).toBe("/usr/bin/docker");
    expect(unitDocker({ path: "bin::/usr/bin", exists: has("bin/docker", "/docker") })).toBeUndefined();
    expect(unitDocker({ path: "/usr/bin:/bin", exists: has("/snap/bin/docker") })).toBeUndefined();
  });
  // QA nit on #1080 (be #4727, be-3 #4744): a link in the unit's folders to the snap's docker passed `--version` under sudo.
  it("setup with a link on the unit's PATH to the snap's docker: refuses, names the link, and changes nothing", async () => {
    const w = world({ path: unitPath("/opt/orcie/node/bin"), files: { "/usr/local/bin/docker": "", "/snap/bin/docker": "" },
      realpath: (p) => (p === "/usr/local/bin/docker" || p === "/snap/bin/docker" ? "/usr/bin/snap" : p) });
    w.files.delete("/usr/bin/docker");
    expect(await serverSetup(w.io, { yes: true })).toBe(1);
    const said = w.out.join("\n");
    expect(said).toMatch(/Docker here is the snap \(\/usr\/local\/bin\/docker is a link to \/usr\/bin\/snap\)/);
    expect(said).toMatch(/apt install docker\.io/);
    expect(said).toMatch(/Nothing changed\./);
    expect(w.ran).toEqual([]);
    expect(w.files.has(SERVER_UNIT_FILE)).toBe(false);
  });
  it("setup with a link on the unit's PATH to a real docker goes ahead", async () => {
    const w = world({ path: unitPath("/opt/orcie/node/bin"), files: { "/usr/local/bin/docker": "" },
      realpath: (p) => (p === "/usr/local/bin/docker" ? "/usr/bin/docker" : p) });
    expect(await serverSetup(w.io, { yes: true })).toBe(0);
    expect(w.ran).toContain("/usr/local/bin/docker --version");
  });
  it("isSnap: snapd's launcher or a file in a mounted snap, nothing else", () => {
    expect(isSnap("/usr/bin/snap")).toBe(true);
    expect(isSnap("/snap/docker/2932/bin/docker")).toBe(true);
    expect(isSnap("/usr/bin/docker")).toBe(false);
    expect(isSnap("/usr/bin/snapper")).toBe(false);
    expect(isSnap("/home/snap-user/docker")).toBe(false);
    expect(isSnap(undefined)).toBe(false);
  });
  it("a docker on the unit's PATH that fails --version is refused as not installed", async () => {
    const w = world({ fail: (c, a) => c === "/usr/bin/docker" && a[0] === "--version" });
    expect(await serverSetup(w.io, { yes: true })).toBe(1);
    expect(w.out.join("\n")).toMatch(/Docker is not installed/);
    expect(w.files.has(SERVER_UNIT_FILE)).toBe(false);
  });
  it("orcie.ts gives setup and uninstall --server unitPath, not a list of its own", () => {
    const src = readFileSync(new URL("../../src/cli/orcie.ts", import.meta.url), "utf8");
    expect(src).toMatch(/path: unitPath\(dirname\(process\.execPath\)\),/);
    expect(src).not.toContain('"/usr/local/sbin"');
    expect(src).toMatch(/realpath: \(p\) => \{ try \{ return realpathSync\(p\); \} catch \{ return undefined; \} \},/);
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
    // #191 QA-1 [automapal-orcie-be]: root's unpacked UI and image folders aren't passed on to the orcie user (each runuser, lan link too);
    // [automapal-orcie-be-3] part 2: nor root's XDG cache and data folders
    const asOrcie = w.ran.filter((c) => c.startsWith("runuser"));
    expect(asOrcie.length).toBeGreaterThan(3);
    for (const c of asOrcie) expect(c).toMatch(/^runuser -u orcie -- env -u ORCIE_IMAGE_CONTEXT -u ORCIE_WEB_DIR -u XDG_CACHE_HOME -u XDG_DATA_HOME HOME=/);
    expect(asOrcie.some((c) => c.endsWith("lan link --url"))).toBe(true);
    expect(w.ran.filter((c) => !c.startsWith("runuser")).at(-1)).toBe("systemctl enable --now orcie.service"); // then wait and signin as orcie (#187)
    expect(w.out.join("\n")).toMatch(/docker group is root-equivalent/);
    expect(w.out.join("\n")).toMatch(/Open this on any device on your network: http/); // #187
  });
  it("#194: the disk limit stays on (no env line) with loop support, and is set off, with a note, without it or on rootless Docker", async () => {
    const on = world();
    await serverSetup(on.io, { yes: true });
    expect(on.files.get(SERVER_ENV_FILE)).not.toContain("ORCIE_DISK_LIMIT");
    const bare = world();
    bare.files.delete("/dev/loop-control");
    await serverSetup(bare.io, { yes: true });
    expect(bare.ran).toContain("modprobe loop");
    expect(bare.files.get(SERVER_ENV_FILE)).toBe(serverEnvFile(8088, "default", false));
    expect(bare.files.get(SERVER_ENV_FILE)).toContain("ORCIE_DISK_LIMIT=0\n");
    expect(bare.out.join("\n")).toMatch(/per-agent disk limits are off: this kernel has no loop device/);
    // The first run (setup, which ends with `up`) gets the switch too; a box with loop support doesn't. [automapal-orcie-be-4]
    expect(bare.ran.find((c) => c.endsWith("setup --docker --port=8088 --yes"))).toContain(" ORCIE_DISK_LIMIT=0 ");
    expect(on.ran.find((c) => c.endsWith("setup --docker --port=8088 --yes"))).not.toContain("ORCIE_DISK_LIMIT");
    const rootless = world();
    const run = rootless.io.run;
    (rootless.io as { run: ServerIo["run"] }).run = async (c, a) => c.endsWith("docker") && a[0] === "info" ? { code: 0, stdout: '["name=seccomp","name=rootless"]', stderr: "" } : run(c, a);
    await serverSetup(rootless.io, { yes: true });
    expect(rootless.files.get(SERVER_ENV_FILE)).toContain("ORCIE_DISK_LIMIT=0");
    expect(rootless.out.join("\n")).toMatch(/rootless/);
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
  it("#231: a home-folder install is told the exact system-wide reinstall, the one the docs and site give", async () => {
    const w = world({ root: "/home/me/orcie", launcher: "/home/me/orcie/orcie" });
    expect(await serverSetup(w.io, { yes: true })).toBe(1);
    expect(w.out.join("\n")).toContain(`Install it system-wide with ${REINSTALL} (it installs to /opt/orcie and /usr/local/bin as root), then run sudo orcie setup.`);
    expect(w.out.join("\n")).not.toContain("sudo sh install.sh"); // after `curl | sh` there is no install.sh to run
    const repo = join(dirname(fileURLToPath(import.meta.url)), "../../../..");
    for (const f of ["docs/INSTALL.md", "docs/publish/INSTALL.md", "site/index.html"]) expect(readFileSync(join(repo, f), "utf8"), f).toContain(REINSTALL);
  });
  it("refuses a program folder that isn't root's or that others can write", async () => {
    for (const st of [{ uid: 1001, mode: 0o755 }, { uid: 0, mode: 0o775 }, { uid: 0, mode: 0o757 }, undefined]) {
      const w = world({ stat: () => st });
      expect(await serverSetup(w.io, { yes: true })).toBe(1);
      expect(w.out.join("\n")).toMatch(/owned by root/);
      expect(w.out.join("\n")).toContain(REINSTALL);
      expect(w.ran.filter((c) => !c.startsWith("docker"))).toEqual([]);
    }
  });
  it("#1106 QA: refuses when /opt/orcie or /opt/orcie/releases (any folder above the program) isn't root's or others can write it", async () => {
    const root = "/opt/orcie/releases/9.9.9";
    for (const dir of ["/opt/orcie", "/opt/orcie/releases", "/opt", "/"]) {
      for (const st of [{ uid: 1001, mode: 0o755 }, { uid: 0, mode: 0o775 }, { uid: 0, mode: 0o757 }, undefined]) {
        const w = world({ root, launcher: `${root}/orcie`, stat: (p) => (p === dir ? st : { uid: 0, mode: 0o755 }) });
        expect(await serverSetup(w.io, { yes: true }), `${dir} ${JSON.stringify(st)}`).toBe(1);
        expect(w.out.join("\n")).toContain(`The folder ${dir}, above the program folder ${root}, must be owned by root`);
        expect(w.ran.filter((c) => !c.startsWith("docker"))).toEqual([]); // nothing made, the unit never enabled
        expect([...w.files.keys()].filter((f) => f === SERVER_UNIT_FILE || f === SERVER_ENV_FILE)).toEqual([]);
      }
    }
    const ok = world({ root, launcher: `${root}/orcie`, stat: (p) => (p === "/opt/orcie/releases" ? { uid: 0, mode: 0o1755 } : { uid: 0, mode: 0o755 }) });
    expect(await serverSetup(ok.io, { yes: true })).toBe(0); // root's, 755 (other bits such as sticky don't matter)
  });
  it("unsafeParent walks every folder above the program, from / down", async () => {
    const seen: string[] = [];
    expect(unsafeParent("/opt/orcie/releases/1.2.3", (p) => { seen.push(p); return { uid: 0, mode: 0o755 }; })).toBeUndefined();
    expect(seen).toEqual(["/", "/opt", "/opt/orcie", "/opt/orcie/releases"]);
    expect(unsafeParent("/opt/orcie/releases/1.2.3", (p) => (p.startsWith("/opt") ? { uid: 1001, mode: 0o777 } : { uid: 0, mode: 0o755 }))).toBe("/opt");
  });
  it("a re-run on a live install stops the unit before the first-run steps and leaves it started", async () => {
    const w = world();
    expect(await serverSetup(w.io, { yes: true })).toBe(0);
    const stop = w.ran.indexOf("systemctl stop orcie.service"), first = w.ran.findIndex((c) => c.startsWith("runuser"));
    expect(stop).toBeGreaterThan(-1); expect(stop).toBeLessThan(first);
    expect(w.ran.filter((c) => !c.startsWith("runuser")).at(-1)).toBe("systemctl enable --now orcie.service"); // then wait and signin as orcie (#187)
  });
  it("a Docker or setup failure stops before the service is started", async () => {
    const noDocker = world({ fail: (c) => c.endsWith("docker") });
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
  // #190 [automapal-orcie-be-4]: the agents' containers, networks and volumes (this install's namespace and label only) go
  // too, after the unit has stopped; before, they outlived uninstall and --purge, and an `unless-stopped` one came back.
  const withAgents = () => {
    const w = world({ files: { [SERVER_ENV_FILE]: serverEnvFile(8088), [SERVER_UNIT_FILE]: "u", [`${SERVER_DATA}/settings.json`]: JSON.stringify({ dockerNamespace: "abc123" }) } });
    const base = w.io.run;
    (w.io as { run: ServerIo["run"] }).run = async (cmd, args, opts) => {
      const r = await base(cmd, args, opts);
      if (!cmd.endsWith("/docker")) return r;
      const a = args.join(" ");
      const label = "label=com.automapal.orcie.workspace=abc123";
      if (a.startsWith("ps --all --filter") && a.includes(label)) return { ...r, stdout: "c0ffee\n" };
      if (a.startsWith("network ls") && a.includes(label)) return { ...r, stdout: "n0ffee\n" };
      if (a.startsWith("volume ls") && a.includes(label)) return { ...r, stdout: "orcie-abc123-v\n" };
      if (args.includes("inspect")) return { ...r, stdout: "abc123\n" };
      return r;
    };
    return w;
  };
  it("#190 removes this install's agent containers and networks; their volumes only with --purge", async () => {
    for (const purge of [false, true]) {
      const w = withAgents(); (w.io as { ask: ServerIo["ask"] }).ask = async () => "orcie";
      expect(await serverUninstall(w.io, { purge })).toBe(0);
      const at = (l: string) => w.ran.findIndex((c) => c.endsWith(l));
      expect(at("systemctl disable --now orcie.service")).toBeGreaterThan(-1);
      expect(at("docker rm --force c0ffee")).toBeGreaterThan(at("systemctl disable --now orcie.service"));
      expect(at("docker network rm n0ffee")).toBeGreaterThan(at("docker rm --force c0ffee"));
      expect(at("docker volume rm orcie-abc123-v") > -1).toBe(purge);
      expect(w.out.join("\n")).toMatch(purge ? /removed 1 agent container\(s\), 1 network\(s\), 1 volume\(s\)/ : /removed 1 agent container\(s\), 1 network\(s\); their volumes are kept/);
    }
  });
  // Author: automapal-orcie-be-2. #190: with Docker missing or stopped, uninstall said "removed 0 agent container(s)", and
  // --purge then deleted the namespace with the data, so nothing named the containers left behind.
  it("#190 says Docker didn't answer when it is missing or stopped, and names the label to remove them by later", async () => {
    for (const [code, purge] of [[127, false], [1, true]] as const) {
      const w = world({ files: { [SERVER_ENV_FILE]: serverEnvFile(8088), [SERVER_UNIT_FILE]: "u", [`${SERVER_DATA}/settings.json`]: JSON.stringify({ dockerNamespace: "abc123" }), [`${SERVER_DATA}/orcie.db`]: "x" } });
      (w.io as { ask: ServerIo["ask"] }).ask = async () => "orcie";
      const base = w.io.run;
      (w.io as { run: ServerIo["run"] }).run = async (cmd, args, opts) => (cmd.endsWith("/docker") ? { code, stdout: "", stderr: "" } : base(cmd, args, opts));
      expect(await serverUninstall(w.io, { purge })).toBe(0);
      const out = w.out.join("\n");
      expect(out).not.toMatch(/removed \d+ agent container/);
      expect(out).toContain("Docker didn't answer, so the agents' containers are left as they are");
      expect(out).toContain("--filter label=com.automapal.orcie.workspace=abc123");
      expect(w.files.has(`${SERVER_DATA}/orcie.db`)).toBe(purge === false); // the data stays unless --purge
    }
  });
  // 1290 follow-up [automapal-orcie-be-4]: an rm that failed read as removed-or-nothing; uninstall now names what is left,
  // with commands for the containers, networks and (with --purge) volumes.
  it("names the agent containers Docker didn't remove, and how to remove them", async () => {
    for (const purge of [false, true]) {
      const w = withAgents(); (w.io as { ask: ServerIo["ask"] }).ask = async () => "orcie";
      const base = w.io.run;
      (w.io as { run: ServerIo["run"] }).run = async (cmd, args, opts) => (cmd.endsWith("/docker") && args[0] === "rm" ? { code: 1, stdout: "", stderr: "busy" } : base(cmd, args, opts));
      expect(await serverUninstall(w.io, { purge })).toBe(0);
      const out = w.out.join("\n");
      expect(out).toMatch(/removed 0 agent container\(s\), 1 network\(s\)/);
      expect(out).toContain("Docker didn't remove everything: 1 container left");
      expect(out).toContain("docker rm --force $(docker ps --all --quiet --filter label=com.automapal.orcie.workspace=abc123)");
      expect(out).toContain("docker network rm $(docker network ls --quiet --filter label=com.automapal.orcie.workspace=abc123)");
      expect(out.includes("docker volume rm $(docker volume ls --quiet --filter label=com.automapal.orcie.workspace=abc123)")).toBe(purge);
    }
  });
  it("#190 touches no Docker object where the install never recorded a namespace", async () => {
    const w = installed();
    expect(await serverUninstall(w.io)).toBe(0);
    expect(w.ran.some((c) => /docker (rm|network|volume|ps)/.test(c))).toBe(false);
  });
  it("#190: unloads the browser's AppArmor profile and removes its file, so the next boot does not load it again [automapal-orcie-be-4]", async () => {
    const w = world({ files: { [SERVER_ENV_FILE]: serverEnvFile(8088), [SERVER_UNIT_FILE]: "u", [APPARMOR_FILE]: "profile" } });
    expect(await serverUninstall(w.io)).toBe(0);
    expect(w.ran).toContain(`apparmor_parser -R ${APPARMOR_FILE}`);
    expect(w.files.has(APPARMOR_FILE)).toBe(false);
    // a box whose setup never wrote it (no AppArmor): nothing is run
    const n = installed(); expect(await serverUninstall(n.io)).toBe(0);
    expect(n.ran.some((c) => c.startsWith("apparmor_parser"))).toBe(false);
  });
  it("is refused without root and where nothing is installed", async () => {
    expect(await serverUninstall(world({ uid: 1000 }).io)).toBe(1);
    expect(await serverUninstall(world().io)).toBe(1);
  });

  // #190 [automapal-orcie-be-4]: what uninstall --server used to leave behind: the empty /etc/orcie and the agent images.
  // rmdir and docker behave as they do: rmdir refuses a folder with files in it; image rm refuses an image a container uses.
  function withDocker(extra: Record<string, string> = {}) {
    const w = world({ files: { [SERVER_ETC]: "", [SERVER_ENV_FILE]: serverEnvFile(8088), [SERVER_UNIT_FILE]: "u", ...extra }, typed: "orcie" });
    const labels: Record<string, string> = { "orcie-agent:v1": "v1", "orcie-browser:v1": "v1", "orcie-agent-codex:v0": "v0", "orcie-agent:other": "<no value>" };
    const run = w.io.run;
    (w.io as { run: ServerIo["run"] }).run = async (cmd, args) => {
      const r = await run(cmd, args);
      if (cmd.endsWith("rmdir")) {
        if ([...w.files.keys()].some((k) => k.startsWith(`${args[0]}/`))) return { code: 1, stdout: "", stderr: "Directory not empty" };
        w.files.delete(args[0]!); return r;
      }
      if (!cmd.endsWith("/docker") || args[0] !== "image") return r;
      if (args[1] === "ls") return { code: 0, stdout: "orcie-agent:v1\norcie-browser:v1\norcie-agent-codex:v0\norcie-agent:other\nnginx:latest\norcie-agentx:1\nsomeone/orcie-agent:v1\n", stderr: "" };
      if (args[1] === "inspect") return { code: 0, stdout: `${labels[args.at(-1)!] ?? "<no value>"}\n`, stderr: "" };
      if (args[1] === "rm") return { code: args[2] === "orcie-browser:v1" ? 1 : 0, stdout: "", stderr: "" }; // in use
      return r;
    };
    return w;
  }
  it("#190 removes the empty /etc/orcie, and keeps it when other files are in it", async () => {
    const w = withDocker();
    expect(await serverUninstall(w.io)).toBe(0);
    expect(w.files.has(SERVER_ETC)).toBe(false);
    expect(w.out).toContain(`removed ${SERVER_ETC}`);
    const other = withDocker({ [`${SERVER_ETC}/mine.conf`]: "x" });
    expect(await serverUninstall(other.io)).toBe(0);
    expect(other.files.has(`${SERVER_ETC}/mine.conf`)).toBe(true);
    expect(other.out).toContain(`kept ${SERVER_ETC} (it has other files in it)`);
  });
  it("#190 --purge removes the images Orcie pulled or built (its names with its build label), never by force; without --purge none", async () => {
    const kept = withDocker();
    expect(await serverUninstall(kept.io)).toBe(0);
    expect(kept.ran.some((c) => c.includes("docker image"))).toBe(false);
    const w = withDocker();
    expect(await serverUninstall(w.io, { purge: true })).toBe(0);
    const rm = w.ran.filter((c) => c.includes("docker image rm"));
    expect(rm).toEqual(["/usr/bin/docker image rm orcie-agent:v1", "/usr/bin/docker image rm orcie-browser:v1", "/usr/bin/docker image rm orcie-agent-codex:v0"]);
    expect(w.ran.some((c) => c.includes("--force") || c.includes(" -f "))).toBe(false);
    expect(w.out).toContain("removed 2 Orcie image(s); kept 1 a container still uses");
  });
  it("#190 --purge says so and goes on when Docker doesn't answer", async () => {
    const w = withDocker();
    const run = w.io.run;
    (w.io as { run: ServerIo["run"] }).run = async (cmd, args) => cmd.endsWith("/docker") ? { code: 1, stdout: "", stderr: "" } : run(cmd, args);
    expect(await serverUninstall(w.io, { purge: true })).toBe(0);
    expect(w.out).toContain("Docker didn't answer, so Orcie's images are left as they are.");
    expect(w.ran.some((c) => c.includes("image rm"))).toBe(false);
  });
});

// #213 [automapal-orcie-be-2]: as root with a bare PATH (env -i PATH=/usr/bin:/bin) the sbin commands are run by absolute path.
describe("#213 setup and uninstall --server run system commands by their path in the unit's PATH", () => {
  const SBIN = ["useradd", "usermod", "runuser", "userdel", "modprobe"].map((c) => `/usr/sbin/${c}`);
  const path = "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin";
  it("systemBin takes the first folder that has it, keeps a path as given and a name found nowhere", () => {
    const has = new Set(["/usr/sbin/useradd", "/usr/bin/systemctl", "/bin/systemctl"]);
    expect(systemBin("useradd", path, (p) => has.has(p))).toBe("/usr/sbin/useradd");
    expect(systemBin("systemctl", path, (p) => has.has(p))).toBe("/usr/bin/systemctl");
    expect(systemBin("/opt/x/useradd", path, () => true)).toBe("/opt/x/useradd");
    expect(systemBin("tailscale", path, (p) => has.has(p))).toBe("tailscale");
    expect(systemBin("useradd", "relative/sbin:/usr/sbin", (p) => p === "relative/sbin/useradd" || p === "/usr/sbin/useradd")).toBe("/usr/sbin/useradd");
  });
  it("setup creates the user, adds it to docker and re-runs as orcie through /usr/sbin, though the shell's PATH has no sbin", async () => {
    const w = world({ path, files: Object.fromEntries(SBIN.map((f) => [f, ""])) });
    await serverSetup(w.io, { yes: true });
    expect(w.ran).toContain("/usr/sbin/useradd --system --user-group --home-dir /var/lib/orcie --no-create-home --shell /usr/sbin/nologin orcie");
    expect(w.ran).toContain("/usr/sbin/usermod -aG docker orcie");
    expect(w.ran.some((l) => l.startsWith("/usr/sbin/runuser -u orcie -- env "))).toBe(true);
    expect(w.ran.some((l) => /^(useradd|usermod|runuser) /.test(l))).toBe(false);
  });
  it("uninstall --purge removes the user through /usr/sbin/userdel", async () => {
    const w = world({ path, ask: async () => "orcie", files: { [SERVER_ENV_FILE]: serverEnvFile(8088), [SERVER_UNIT_FILE]: "u", ...Object.fromEntries(SBIN.map((f) => [f, ""])) } });
    expect(await serverUninstall(w.io, { purge: true })).toBe(0);
    expect(w.ran).toContain("/usr/sbin/userdel orcie");
  });
});

describe("D117 the launcher re-runs commands as orcie", () => {
  const launcher = join(dirname(fileURLToPath(import.meta.url)), "../../../../orcie");
  function run(o: { envFile: boolean; user: string; id: string; args: string[]; os?: string; launcherEnv?: string; installer?: boolean; nothing?: boolean; stopMark?: boolean }) {
    const d = mkdtempSync(join(tmpdir(), "d117-"));
    try {
      // a release folder of its own (releases/<v>/orcie beside install.sh), as the package lays it out
      const rel = join(d, "install", "releases", "1.0.0"); mkdirSync(rel, { recursive: true });
      writeFileSync(join(rel, "orcie"), readFileSync(launcher)); chmodSync(join(rel, "orcie"), 0o755);
      if (o.installer) writeFileSync(join(rel, "install.sh"), "");
      const bin = join(d, "bin"); mkdirSync(bin);
      const fake = (name: string, body: string) => { writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`); chmodSync(join(bin, name), 0o755); };
      fake("id", `case "$1" in -un) echo ${o.user} ;; -u) echo ${o.id} ;; esac`);
      fake("uname", `echo ${o.os ?? "Linux"}`);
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
    expect(r.out).toMatch(/^RUNUSER -u orcie -- env HOME=\/var\/lib\/orcie XDG_CONFIG_HOME=\/var\/lib\/orcie\/config PATH=\S+ ORCIE_LAUNCHER=\S+ \S+ status$/m);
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
  it("D147: root's plain `setup` on Linux stays with root (server setup), also on a rerun; not on macOS, not for other users", () => {
    expect(run({ envFile: true, user: "root", id: "0", args: ["setup"] }).out).not.toContain("RUNUSER");
    expect(run({ envFile: true, user: "root", id: "0", args: ["setup", "--yes"] }).out).not.toContain("RUNUSER");
    expect(run({ envFile: true, user: "root", id: "0", args: ["setup"], os: "Darwin" }).out).toContain("RUNUSER");
    expect(run({ envFile: true, user: "root", id: "0", args: ["status"] }).out).toContain("RUNUSER");
    expect(run({ envFile: true, user: "alex", id: "1000", args: ["setup"] }).err).toContain("use sudo orcie setup.");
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
    const wait = asOrcie(w, " wait --timeout=60"), connect = asOrcie(w, " connect --from-setup --name=alice"), on = asOrcie(w, " lan on --wait"), link = asOrcie(w, " lan link --url");
    expect(enable).toBeGreaterThan(-1);
    expect(wait).toBeGreaterThan(enable); // nothing is made before the service answers: no dead link, no "Could not reach the server"
    expect(connect).toBeGreaterThan(wait);
    expect(on).toBeGreaterThan(connect);
    expect(link).toBeGreaterThan(on);
    const out = w.out.join("\n");
    expect(w.out.filter((l) => l.includes(LINE))).toEqual([`\n${LINE}http://192.168.1.20:7787/api/local-signin?token=abc`]);
    expect(out).toMatch(/Not linked to the cloud; setup goes on with a plain-http link\./);
    expect(out).not.toMatch(/2fa enroll|no link until|\.\/orcie |this machine only/);
  });
  it("#180: option 2 with the device code expired, or with the link skipped, says the two-step line zero times (it is optional since #187), the connect hint once, and ends on the Next line", async () => {
    const expired = world({ fail: (c, a) => c === "runuser" && a.includes("connect") }); // connect-core's "The code ran out" path exits 1
    const skipped = world({});
    for (const [w, flags] of [[expired, { name: "alice" }], [skipped, { yes: true }]] as const) {
      expect(await serverSetup(w.io, flags)).toBe(0);
      const out = w.out.join("\n");
      expect(out.split("Two-step sign-in is needed").length - 1).toBe(0);
      expect(out.split("sudo orcie connect").length - 1).toBe(1);
      expect(w.out.at(-1)).toMatch(/^Next: sign in to an AI provider/);
      expect(w.out.at(-2)).toBe("Not linked to the cloud, so the link is plain http: run `sudo orcie connect` to get the https link."); // after the link, not before it
    }
  });
  it("linked: the https <name>.lan link, and no 'connect' upgrade offered", async () => {
    const w = world({ lanLink: "https://alice.lan.orcie.automapal.com:7787/api/local-signin?token=abc" });
    expect(await serverSetup(w.io, { name: "alice" })).toBe(0);
    expect(w.out.filter((l) => l.includes(LINE))).toEqual([`\n${LINE}https://alice.lan.orcie.automapal.com:7787/api/local-signin?token=abc`]);
    expect(w.out.join("\n")).not.toMatch(/sudo orcie connect/);
  });
  it("--yes or no terminal: no cloud link (only a person's typed y binds), and still the LAN link", async () => {
    for (const o of [{ flags: { yes: true }, io: {} }, { flags: { yes: true }, io: { interactive: false } }]) {
      const w = world(o.io);
      expect(await serverSetup(w.io, o.flags)).toBe(0);
      expect(w.ran.some((c) => c.includes(" connect"))).toBe(false);
      expect(w.out.some((l) => l.includes(LINE))).toBe(true);
      expect(w.out.join("\n")).toMatch(/run `sudo orcie connect` to get the https link/);
    }
  });
  it("setup asks no reach question of its own", async () => {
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
  // #187 re-walk: a cloud VM's interface is a /32, so no LAN address is bound and no LAN link is printed that can't work.
  it("a /32-only box, not linked: no LAN link, the clear message, and the local link with the SSH-tunnel line", async () => {
    const w = world({ lanLinkRun: { code: 1, stdout: `${NO_LAN_INTERFACE} On this machine, \`sudo orcie signin\` gives a sign-in link.\n` } });
    expect(await serverSetup(w.io, { yes: true })).toBe(0);
    const out = w.out.join("\n");
    expect(out).not.toMatch(/Open this on any device on your network/);
    expect(out).toContain(NO_LAN_INTERFACE);
    expect(out).toMatch(/ssh -L 8088:127\.0\.0\.1:8088/);
    expect(asOrcie(w, " signin")).toBeGreaterThan(asOrcie(w, " lan link --url"));
  });
  it("a /32-only box, linked: the cloud address instead of a LAN link", async () => {
    const w = world({ lanLinkRun: { code: 2, stdout: `${NO_LAN_INTERFACE} Open Orcie at https://alice.orcie.automapal.com instead.\nhttps://alice.orcie.automapal.com\n` } });
    expect(await serverSetup(w.io, { yes: true })).toBe(0);
    const out = w.out.join("\n");
    expect(out).not.toMatch(/Open this on any device on your network/);
    expect(out).toContain(NO_LAN_INTERFACE);
    expect(out).toMatch(/Open Orcie from anywhere: https:\/\/alice\.orcie\.automapal\.com /);
    expect(w.ran.some((c) => c.startsWith("runuser") && c.endsWith(" signin"))).toBe(false);
  });
});

describe("the browser's AppArmor profile on a Linux server", () => {
  const real = readFileSync(new URL("../../../browser/apparmor/orcie-browser", import.meta.url), "utf8");
  // Q189 [automapal-orcie-be-3]: every world here is shaped like a release since 0.1.262, the binary and RELEASE only, with no
  // packages/ folder: the profile comes from the code, never from a file under the install folder.
  const release = { "/opt/orcie/orcie": "", "/opt/orcie/RELEASE": "0.1.262\n" };
  // A host with the apparmor package: its parser in /usr/sbin, on the unit's PATH (#190: without it setup skips the profile).
  const PARSER = "/usr/sbin/apparmor_parser"; const SBIN = { path: "/usr/local/bin:/usr/bin:/bin:/usr/sbin" };
  it("with AppArmor: the shipped profile is written to /etc/apparmor.d and loaded with apparmor_parser -r, before the service starts", async () => {
    const w = world({ ...SBIN, files: { "/sys/kernel/security/apparmor": "", [PARSER]: "", ...release } });
    expect(await serverSetup(w.io, { yes: true })).toBe(0);
    expect([...w.files.keys()].some((f) => f.startsWith("/opt/orcie/packages"))).toBe(false);
    expect(w.files.get(APPARMOR_FILE)).toBe(real);
    const load = w.ran.indexOf(`${PARSER} -r ${APPARMOR_FILE}`);
    expect(load).toBeGreaterThan(-1); expect(load).toBeLessThan(w.ran.indexOf("systemctl enable --now orcie.service"));
    expect(w.out.join("\n")).not.toContain("The browser profile was not loaded");
  });
  it("a profile that differs from the shipped hash is never written or loaded", async () => {
    const w = world({ ...SBIN, profileText: real + "\n# extra", files: { "/sys/kernel/security/apparmor": "", [PARSER]: "", ...release } });
    expect(await serverSetup(w.io, { yes: true })).toBe(0);
    expect(w.files.has(APPARMOR_FILE)).toBe(false);
    expect(w.ran.some((c) => c.includes("apparmor_parser"))).toBe(false);
    expect(w.out.join("\n")).toMatch(/refused.*differs from the shipped profile/);
    expect(w.out.join("\n")).toContain("The browser profile was not loaded"); // QA-2 [automapal-orcie-be]: the closing note was never said
  });
  it("no AppArmor on the host: nothing is written or run", async () => {
    const w = world({ files: release });
    expect(await serverSetup(w.io, { yes: true })).toBe(0);
    expect(w.files.has(APPARMOR_FILE)).toBe(false);
    expect(w.ran.some((c) => c.includes("apparmor_parser"))).toBe(false);
  });
  // #190 [automapal-orcie-be]
  it("a host with AppArmor in the kernel but no apparmor package: setup says so and finishes, nothing written to a missing folder", async () => {
    const w = world({ files: { "/sys/kernel/security/apparmor": "", ...release } });
    const write = w.io.write; // the real write: no folder made for it
    w.io = { ...w.io, write: (p, c, m) => { if (p === APPARMOR_FILE && !w.files.has(dirname(p))) throw new Error(`ENOENT: no such file or directory, open '${p}'`); write(p, c, m); } };
    expect(await serverSetup(w.io, { yes: true })).toBe(0);
    expect(w.files.has(APPARMOR_FILE)).toBe(false);
    expect(w.out.join("\n")).toMatch(/skipped.*apparmor_parser is not installed/);
    expect(w.out.join("\n")).toContain("The browser profile was not loaded");
    expect(w.ran).toContain("systemctl enable --now orcie.service");
  });
  it("apparmor_parser there but no /etc/apparmor.d yet: the folder is made, then the profile written and loaded", async () => {
    const w = world({ ...SBIN, files: { "/sys/kernel/security/apparmor": "", [PARSER]: "", ...release } });
    const write = w.io.write;
    w.io = { ...w.io, write: (p, c, m) => { if (p === APPARMOR_FILE && !w.files.has(dirname(p))) throw new Error(`ENOENT: ${p}`); write(p, c, m); } };
    expect(await serverSetup(w.io, { yes: true })).toBe(0);
    expect(w.files.get(APPARMOR_FILE)).toBe(real);
    expect(w.ran).toContain(`${PARSER} -r ${APPARMOR_FILE}`);
  });
  it("the unit reloads it at every start, with full privileges and without failing the start", () => {
    expect(serverUnit("/opt/orcie/orcie", "/usr/bin:/bin").split("\n")).toContain(`ExecStartPre=-+/usr/sbin/apparmor_parser -r ${APPARMOR_FILE}`);
  });
});

// #190 [automapal-orcie-be-4]: the agents' containers stop with the server (`systemctl stop orcie`, uninstall --server), so
// none runs on without it, and their storage stays.

describe("#190 server stop stops the agents' containers", () => {
  it("calls the runtime's stopAll once as it stops, and removes nothing", async () => {
    const dir = mkdtempSync(join(tmpdir(), "orcie-190-"));
    try {
      const providers = createProviderRegistry(); providers.register(new FakeProvider("claude"));
      const runtime = new FakeRuntime();
      const calls: string[] = [];
      const stopAll = runtime.stopAll.bind(runtime); runtime.stopAll = async () => { calls.push("stopAll"); return stopAll(); };
      const remove = runtime.remove.bind(runtime); runtime.remove = async (id) => { calls.push(`remove ${id}`); return remove(id); };
      const credentials = openFileCredentials(dir, "default");
      const containers = createAgentContainers({ runtime, credentials, image: "orcie-agent:1", dataDir: dir });
      const srv = await startServer({ port: 0, dataDir: dir, testLogin: true, providers, containers, hrProviderId: "claude" });
      expect(calls).toEqual([]);
      await srv.stop();
      expect(calls).toEqual(["stopAll"]);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});
