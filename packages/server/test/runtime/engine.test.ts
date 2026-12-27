// D79: Orcie's engine (Docker), started by setup and up. A fake machine: which files exist, which commands answer, and a log of
// every command run (as argv). QA's cases: installed and stopped, missing, no brew, a no, no terminal, --yes, Linux, and the
// ~/.docker/config.json write. Nothing ever runs sudo or a shell string.
import { chmodSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { maxVmSize, recommendedVmSize } from "@orcie/contract";
import { addPluginDir, APP_START_MS, ensureEngine, findCommand, linuxFix, PROBE_MS, type EngineIo } from "../../src/cli/engine.js";

let home: string;
beforeEach(() => { home = mkdtempSync(join(tmpdir(), "orcie-engine-home-")); });
afterEach(() => { rmSync(home, { recursive: true, force: true }); });

interface Machine {
  files: Set<string>;
  /** Docker answers after this many more `docker version` calls (Infinity: never). */
  dockerUpAfter: number;
  profiles: string[];
  ran: string[][];
  asked: string[];
  logs: string[];
  answer: boolean;
  t: number;
  failInstall?: boolean;
}
function machine(o: Partial<Omit<Machine, "files">> & { files?: readonly string[]; platform?: string; darwinMajor?: number; cask?: boolean; interactive?: boolean; yes?: boolean; path?: string; memGiB?: number; cpus?: number; osRelease?: string } = {}) {
  const m: Machine = { files: new Set(o.files ?? []), dockerUpAfter: o.dockerUpAfter ?? Infinity, profiles: o.profiles ?? [], ran: [], asked: [], logs: [], answer: o.answer ?? true, t: 0, ...(o.failInstall ? { failInstall: true } : {}) };
  const io: EngineIo = {
    env: { platform: o.platform ?? "darwin", darwinMajor: o.darwinMajor ?? 23, host: { cpus: o.cpus ?? 10, memGiB: o.memGiB ?? 16 }, home, path: o.path ?? "/usr/bin:/bin", exists: (p) => m.files.has(p), ...(o.osRelease !== undefined ? { osRelease: o.osRelease } : {}) },
    cask: o.cask ?? true, interactive: o.interactive ?? true, yes: o.yes ?? false,
    run: async (cmd, args) => {
      m.ran.push([cmd, ...args]);
      const base = cmd.split("/").pop();
      if (base === "docker" && args[0] === "version") return { code: m.dockerUpAfter-- <= 0 ? 0 : 1, stdout: "", stderr: "" };
      if (base === "colima" && args[0] === "list") return { code: 0, stdout: m.profiles.map((n) => JSON.stringify({ name: n, status: "Stopped" })).join("\n"), stderr: "" };
      if (base === "colima" && args[0] === "start") { m.dockerUpAfter = 0; return { code: 0, stdout: "", stderr: "" }; }
      if (base === "brew" && args[0] === "install") {
        if (m.failInstall) return { code: 1, stdout: "", stderr: "" };
        for (const b of ["colima", "docker"]) m.files.add(`/opt/homebrew/bin/${b}`);
        m.files.add("/opt/homebrew/lib/docker/cli-plugins/docker-buildx");
        return { code: 0, stdout: "", stderr: "" };
      }
      return { code: 0, stdout: "", stderr: "" };
    },
    log: (l) => m.logs.push(l),
    confirm: async (q) => { m.asked.push(q); return m.answer; },
    sleep: async (ms) => { m.t += ms; },
    now: () => m.t,
  };
  return { m, io };
}
const brewBins = (...names: string[]) => names.map((n) => `/opt/homebrew/bin/${n}`);
const noSudo = (m: Machine) => { for (const c of m.ran) expect(c.join(" "), "no sudo, ever").not.toMatch(/\bsudo\b/); };

describe("the VM's size (one function for setup, the server and Settings)", () => {
  it("up to 4 CPUs and 8 GB, never more than half the memory, 60 GB disk; the maximum leaves a quarter of memory and 2 CPUs", () => {
    expect(recommendedVmSize({ cpus: 8, memGiB: 8 })).toEqual({ cpus: 4, memGiB: 4, diskGiB: 60 });
    expect(recommendedVmSize({ cpus: 10, memGiB: 16 })).toEqual({ cpus: 4, memGiB: 8, diskGiB: 60 });
    expect(recommendedVmSize({ cpus: 4, memGiB: 32 })).toEqual({ cpus: 2, memGiB: 8, diskGiB: 60 });
    expect(maxVmSize({ cpus: 10, memGiB: 16 })).toMatchObject({ cpus: 8, memGiB: 12 });
    expect(maxVmSize({ cpus: 8, memGiB: 8 })).toMatchObject({ cpus: 6, memGiB: 6 });
  });
});

describe("Orcie's engine on a Mac (D79)", () => {
  it("a running Docker is used as it is: one check, nothing else", async () => {
    const { m, io } = machine({ files: brewBins("docker"), dockerUpAfter: 0 });
    expect(await ensureEngine(io, "setup")).toEqual({ ok: true, how: "running" });
    expect(m.ran).toEqual([["/opt/homebrew/bin/docker", "version", "--format", "{{.Server.Version}}"]]);
  });
  it("finds docker in Homebrew's folder when the shell's PATH doesn't list it yet (Apple silicon, right after brew install)", async () => {
    const { m, io } = machine({ files: brewBins("docker"), dockerUpAfter: 0, path: "/usr/bin" });
    await ensureEngine(io, "setup");
    expect(m.ran[0]![0]).toBe("/opt/homebrew/bin/docker");
  });
  it("Docker Desktop installed but stopped: opened, waited for, no question", async () => {
    const { m, io } = machine({ files: ["/Applications/Docker.app", ...brewBins("docker")], dockerUpAfter: 3 });
    expect(await ensureEngine(io, "setup")).toMatchObject({ ok: true, how: "docker-desktop" });
    expect(m.ran).toContainEqual(["open", "-a", "/Applications/Docker.app"]);
    expect(m.asked).toEqual([]);
    expect(m.ran.some((c) => c[0]!.endsWith("colima"))).toBe(false); // no Colima profile when Docker Desktop is there
    expect(m.logs.join("\n")).toMatch(/Docker Desktop is running \(\d+ s\)/);
  });
  it("Docker Desktop that never answers: gives up after 2 minutes with one sentence to act on", async () => {
    const { m, io } = machine({ files: ["/Applications/Docker.app"] });
    const r = await ensureEngine(io, "setup");
    expect(r).toEqual({ ok: false, fix: "Docker Desktop didn't start within 2 minutes. Open it once yourself, then run `orcie setup` again." });
    expect(m.t).toBeGreaterThanOrEqual(APP_START_MS);
    expect(m.t).toBeLessThan(APP_START_MS + 5000);
  });
  it("OrbStack installed but stopped: opened, its own docker used", async () => {
    const { m, io } = machine({ files: ["/Applications/OrbStack.app", "/Applications/OrbStack.app/Contents/MacOS/xbin/docker"], dockerUpAfter: 2 });
    expect(await ensureEngine(io, "setup")).toMatchObject({ ok: true, how: "orbstack" });
    expect(m.ran).toContainEqual(["open", "-a", "/Applications/OrbStack.app"]);
  });
  it("a brew install with nothing running: Colima profile 'orcie', sized from the Mac, Docker pointed at it, no question", async () => {
    const { m, io } = machine({ files: brewBins("docker", "colima"), memGiB: 8, cpus: 8 });
    expect(await ensureEngine(io, "setup")).toEqual({ ok: true, how: "colima", size: { cpus: 4, memGiB: 4, diskGiB: 60 } });
    expect(m.ran).toContainEqual(["/opt/homebrew/bin/colima", "start", "orcie", "--cpu", "4", "--memory", "4", "--disk", "60", "--vm-type", "vz"]);
    expect(m.ran).toContainEqual(["/opt/homebrew/bin/docker", "context", "use", "colima-orcie"]);
    expect(m.asked).toEqual([]);
    const said = m.logs.join("\n");
    expect(said).toContain("Orcie uses 4 CPUs, 4 GB memory and 60 GB disk; change it any time in Settings → Docker VM.");
    expect(said).toMatch(/Orcie's engine is running \(\d+ s\)/);
    for (const w of ["daemon", "context", "container runtime"]) expect(said).not.toContain(w);
    noSudo(m);
  });
  it("before macOS 13 Colima gets no --vm-type (Apple's VM framework isn't there)", async () => {
    const { m, io } = machine({ files: brewBins("docker", "colima"), darwinMajor: 21 });
    await ensureEngine(io, "setup");
    const start = m.ran.find((c) => c[1] === "start")!;
    expect(start).not.toContain("--vm-type");
  });
  it("Orcie's own profile from before comes first, keeps its size, even with Docker Desktop also installed", async () => {
    const { m, io } = machine({ files: ["/Applications/Docker.app", ...brewBins("docker", "colima")], profiles: ["default", "orcie"] });
    expect(await ensureEngine(io, "up")).toEqual({ ok: true, how: "colima" });
    expect(m.ran).toContainEqual(["/opt/homebrew/bin/colima", "start", "orcie"]);
    expect(m.ran.some((c) => c[0] === "open")).toBe(false);
    expect(m.logs.join("\n")).not.toMatch(/Orcie uses/);
  });
  it("a brew install with Colima missing says to reinstall, and installs nothing", async () => {
    const { m, io } = machine({ files: [...brewBins("docker", "brew")] });
    const r = await ensureEngine(io, "setup");
    expect(r).toMatchObject({ ok: false, fix: expect.stringMatching(/brew reinstall --cask automapal\/tap\/orcie/) });
    expect(m.ran.some((c) => c[0]!.endsWith("brew"))).toBe(false);
    expect(m.asked).toEqual([]);
  });
  it("a git clone with nothing installed: one yes installs Colima and Docker with brew (argv, no sudo), then starts them", async () => {
    const { m, io } = machine({ cask: false, files: brewBins("brew") });
    expect(await ensureEngine(io, "setup")).toMatchObject({ ok: true, how: "colima" });
    expect(m.asked).toHaveLength(1);
    expect(m.asked[0]).toMatch(/no admin password/);
    expect(m.ran).toContainEqual(["/opt/homebrew/bin/brew", "install", "colima", "docker", "docker-buildx"]);
    noSudo(m);
  });
  it("a git clone, answered no: nothing installed, the command to run printed", async () => {
    const { m, io } = machine({ cask: false, files: brewBins("brew"), answer: false });
    expect(await ensureEngine(io, "setup")).toEqual({ ok: false, fix: "Orcie needs its engine. Install it with `brew install colima docker docker-buildx`, then run `./orcie setup` again." });
    expect(m.ran.some((c) => c[1] === "install")).toBe(false);
  });
  it("no terminal and no --yes is a no: nothing asked, nothing installed, nothing waits", async () => {
    const { m, io } = machine({ cask: false, files: brewBins("brew"), interactive: false });
    expect((await ensureEngine(io, "setup")).ok).toBe(false);
    expect(m.asked).toEqual([]);
    expect(m.ran.some((c) => c[1] === "install")).toBe(false);
  });
  it("--yes accepts without asking", async () => {
    const { m, io } = machine({ cask: false, files: brewBins("brew"), interactive: false, yes: true });
    expect((await ensureEngine(io, "setup")).ok).toBe(true);
    expect(m.asked).toEqual([]);
  });
  it("no Homebrew: says where to get it and stops; never runs an installer itself", async () => {
    const { m, io } = machine({ cask: false });
    const r = await ensureEngine(io, "setup");
    expect(r).toMatchObject({ ok: false, fix: expect.stringMatching(/brew\.sh/) });
    expect(m.ran.every((c) => c[0]!.endsWith("docker"))).toBe(true);
    expect(m.asked).toEqual([]);
  });
  it("a failed brew install says what to run, in one sentence", async () => {
    const { io } = machine({ cask: false, files: brewBins("brew"), failInstall: true });
    expect(await ensureEngine(io, "setup")).toEqual({ ok: false, fix: "Homebrew couldn't install Orcie's engine. Run `brew install colima docker docker-buildx` to see why." });
  });
  it("up (and the login watchdog) starts what is installed but never installs or asks", async () => {
    const { m, io } = machine({ cask: false, files: brewBins("brew") });
    expect(await ensureEngine(io, "up")).toEqual({ ok: false, fix: "Orcie's engine isn't installed. Run `./orcie setup`." });
    expect(m.asked).toEqual([]);
    expect(m.ran.some((c) => c[1] === "install")).toBe(false);
  });
  it("tells Homebrew's docker where buildx is, once", async () => {
    const { m, io } = machine({ files: [...brewBins("docker", "colima"), "/opt/homebrew/lib/docker/cli-plugins/docker-buildx"] });
    await ensureEngine(io, "setup");
    const cfg = JSON.parse(readFileSync(join(home, ".docker/config.json"), "utf8")) as { cliPluginsExtraDirs: string[] };
    expect(cfg.cliPluginsExtraDirs).toEqual(["/opt/homebrew/lib/docker/cli-plugins"]);
    expect(statSync(join(home, ".docker/config.json")).mode & 0o777).toBe(0o600);
    expect(m.logs.join("\n")).toMatch(/~\/\.docker\/config\.json/);
  });
});

describe("~/.docker/config.json (QA)", () => {
  const file = () => join(home, ".docker/config.json");
  const put = (text: string, mode = 0o644) => { mkdirSync(join(home, ".docker"), { recursive: true }); writeFileSync(file(), text); chmodSync(file(), mode); };
  it("keeps every other key (registry logins included) and the folders already listed; keeps the file's permissions", () => {
    put(JSON.stringify({ auths: { "registry.example": { auth: "c2VjcmV0" } }, credsStore: "osxkeychain", cliPluginsExtraDirs: ["/x/plugins"] }), 0o640);
    expect(addPluginDir(home, "/opt/homebrew/lib/docker/cli-plugins")).toBe("added");
    expect(JSON.parse(readFileSync(file(), "utf8"))).toEqual({ auths: { "registry.example": { auth: "c2VjcmV0" } }, credsStore: "osxkeychain", cliPluginsExtraDirs: ["/x/plugins", "/opt/homebrew/lib/docker/cli-plugins"] });
    expect(statSync(file()).mode & 0o777).toBe(0o640);
    expect(addPluginDir(home, "/opt/homebrew/lib/docker/cli-plugins")).toBe("present");
  });
  it("broken JSON, or a list that isn't one, is left exactly as it was", () => {
    for (const text of ["{ not json", "[1,2]", JSON.stringify({ cliPluginsExtraDirs: "nope" })]) {
      put(text);
      expect(addPluginDir(home, "/opt/homebrew/lib/docker/cli-plugins")).toBe("broken");
      expect(readFileSync(file(), "utf8")).toBe(text);
    }
  });
  it("a broken file is reported without its contents", async () => {
    put('{ "auths": { "r": { "auth": "c2VjcmV0" } ');
    const { m, io } = machine({ files: [...brewBins("docker", "colima"), "/opt/homebrew/lib/docker/cli-plugins/docker-buildx"] });
    await ensureEngine(io, "setup");
    const said = m.logs.join("\n");
    expect(said).toMatch(/isn't valid JSON, so Orcie left it alone/);
    expect(said).not.toContain("c2VjcmV0");
    expect(said).not.toContain("auths");
  });
  it("writes through a temporary file in the same folder and leaves none behind", () => {
    expect(addPluginDir(home, "/p")).toBe("added");
    expect(readFileSync(file(), "utf8")).toContain('"/p"');
    const left = readFileSync(file(), "utf8");
    expect(left.endsWith("\n")).toBe(true);
    expect(readdirSync(join(home, ".docker"))).toEqual(["config.json"]);
  });
});

describe("~/.docker/config.json: links and failed writes (QA)", () => {
  const dir = "/opt/homebrew/lib/docker/cli-plugins";
  it("a symlinked file (dotfiles) is written at its target; the link stays a link", () => {
    const dots = join(home, "dotfiles"); mkdirSync(dots); mkdirSync(join(home, ".docker"));
    writeFileSync(join(dots, "docker.json"), JSON.stringify({ credsStore: "osxkeychain" }));
    symlinkSync(join(dots, "docker.json"), join(home, ".docker/config.json"));
    expect(addPluginDir(home, dir)).toBe("added");
    expect(lstatSync(join(home, ".docker/config.json")).isSymbolicLink()).toBe(true);
    expect(JSON.parse(readFileSync(join(dots, "docker.json"), "utf8"))).toEqual({ credsStore: "osxkeychain", cliPluginsExtraDirs: [dir] });
    expect(readdirSync(dots)).toEqual(["docker.json"]);
  });
  it("a write that fails reports it, throws nothing, and leaves no temporary file", () => {
    // ~/.docker is a plain file: nothing can be written under it, whoever runs the test.
    writeFileSync(join(home, ".docker"), "x");
    expect(addPluginDir(home, dir)).toBe("unwritable");
    expect(readdirSync(home)).toEqual([".docker"]);
    expect(readFileSync(join(home, ".docker"), "utf8")).toBe("x");
  });
  it("setup goes on after a failed write and says in one line what to add by hand", async () => {
    writeFileSync(join(home, ".docker"), "x");
    const { m, io } = machine({ files: [...brewBins("docker", "colima"), `${dir}/docker-buildx`] });
    const r = await ensureEngine(io, "setup");
    expect(r.ok).toBe(true);
    expect(m.logs.join("\n")).toMatch(/couldn't write ~\/\.docker\/config\.json\. Add "\/opt\/homebrew\/lib\/docker\/cli-plugins" to its "cliPluginsExtraDirs" list yourself\./);
  });
});

describe("a Docker that never answers (QA: the login watchdog runs up)", () => {
  afterEach(() => { vi.useRealTimers(); });
  it("the probe is limited to PROBE_MS: a runner that never returns counts as not answering, and up ends with a fix line", async () => {
    vi.useFakeTimers();
    const { m, io } = machine({ platform: "linux", osRelease: "ID=ubuntu" });
    const limits: (number | undefined)[] = [];
    const hung: EngineIo = { ...io, run: (cmd, args, opts) => { m.ran.push([cmd, ...args]); limits.push(opts?.timeoutMs); return new Promise(() => {}); } };
    let done: Awaited<ReturnType<typeof ensureEngine>> | undefined;
    void ensureEngine(hung, "up").then((r) => { done = r; });
    await vi.advanceTimersByTimeAsync(PROBE_MS - 1);
    expect(done).toBeUndefined();
    await vi.advanceTimersByTimeAsync(2_000);
    expect(done).toMatchObject({ ok: false });
    expect(limits).toEqual([PROBE_MS]);
    expect(PROBE_MS).toBeLessThanOrEqual(10_000);
  });
});

describe("finding commands", () => {
  it("relative PATH entries are skipped, so a docker in the current folder never runs", () => {
    const env = { platform: "linux", host: { cpus: 4, memGiB: 8 }, home, path: [".", "bin", "", "/usr/bin"].join(":"), exists: () => true };
    expect(findCommand(env, "docker")).toBe("/usr/bin/docker");
    expect(findCommand({ ...env, path: ".:bin" }, "docker")).toBeUndefined();
  });
});

describe("Orcie's engine on Linux and elsewhere", () => {
  it("Linux: prints the commands for the system (they need the password), runs none of them", async () => {
    const { m, io } = machine({ platform: "linux", osRelease: 'NAME="Ubuntu"\nID=ubuntu\nID_LIKE=debian\n' });
    const r = await ensureEngine(io, "setup");
    expect(r.ok).toBe(false);
    expect(!r.ok && r.fix).toContain("sudo apt-get install -y docker.io");
    expect(m.ran).toEqual([["docker", "version", "--format", "{{.Server.Version}}"]]);
    noSudo(m);
    expect(linuxFix('ID=fedora\n')).toContain("sudo dnf install -y moby-engine");
    expect(linuxFix("")).toContain("docs.docker.com/engine/install");
    const groupFix = linuxFix("ID=ubuntu\n", true, "permission denied");
    expect(groupFix).toContain("sudo usermod -aG docker $USER");
    expect(groupFix).toContain("then log in again");
    expect(groupFix).not.toContain("apt-get install");
    const stoppedFix = linuxFix("ID=ubuntu\n", true, "Cannot connect to the Docker daemon at unix:///var/run/docker.sock");
    expect(stoppedFix).toContain("Docker is installed but not running");
    expect(stoppedFix).not.toContain("docker group");
    const { io: dockerIo } = machine({ platform: "linux", osRelease: "ID=ubuntu", files: ["/usr/bin/docker"] });
    const permissionIo: EngineIo = { ...dockerIo, run: async () => ({ code: 1, stdout: "", stderr: "permission denied while trying to connect to the Docker daemon socket" }) };
    const permissionFix = await ensureEngine(permissionIo, "setup");
    expect(permissionFix.ok).toBe(false);
    expect(!permissionFix.ok && permissionFix.fix).toContain("sudo usermod -aG docker $USER");
  });
});
