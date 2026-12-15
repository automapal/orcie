// D79: Orcie's engine (Docker) on this machine. Installing Orcie with brew is the consent: `orcie setup` and `orcie up` start
// what Orcie needs without asking. A running Docker is used as it is. On a Mac, Docker Desktop or OrbStack, if installed, is
// opened; otherwise Colima runs a profile of Orcie's own ("orcie"), sized by the shared D75 function. A git clone (no cask)
// keeps one yes per install. Linux needs sudo for Docker, so the commands are printed, never run. Nothing here calls sudo,
// deletes anything, or runs a shell string: every command is an argv array through `run`.
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { delimiter, dirname, isAbsolute, join, win32 } from "node:path";
import { recommendedVmSize, type VmSize } from "@orcie/contract";

export const COLIMA_PROFILE = "orcie";
export const DOCKER_CONTEXT = `colima-${COLIMA_PROFILE}`;
/** How long an opened Docker Desktop or OrbStack may take to answer. */
export const APP_START_MS = 120_000;
/** How long `docker version` may take: a half-started Docker Desktop or a stuck socket counts as not answering after this. */
export const PROBE_MS = 10_000;
/** Where Homebrew puts its commands (Apple silicon, Intel): looked at even when the shell's PATH doesn't list them yet. */
export const BREW_BIN_DIRS = ["/opt/homebrew/bin", "/usr/local/bin"] as const;
const DOCKER_APPS = [
  { name: "Docker Desktop", app: "Docker.app", cli: "Docker.app/Contents/Resources/bin" },
  { name: "OrbStack", app: "OrbStack.app", cli: "OrbStack.app/Contents/MacOS/xbin" },
] as const;

export interface EngineEnv {
  /** process.platform. */
  readonly platform: string;
  /** macOS only: the Darwin kernel's major version (22 is macOS 13, the first with Apple's own VM framework for Colima). */
  readonly darwinMajor?: number;
  /** The machine itself, for the VM's size. */
  readonly host: { readonly cpus: number; readonly memGiB: number };
  /** The user's home folder (tests give a temporary one). */
  readonly home: string;
  /** The shell's PATH. */
  readonly path: string;
  readonly exists: (p: string) => boolean;
  /** Linux: the text of /etc/os-release, to print the right commands. */
  readonly osRelease?: string;
  /** Windows (audit B6): %ProgramFiles%, where Docker Desktop installs, and %PATHEXT%. */
  readonly programFiles?: string;
  readonly pathext?: string;
}

export interface EngineIo {
  readonly env: EngineEnv;
  /** Installed with `brew install --cask` (a release package): the engine came with it, so nothing is offered or asked. */
  readonly cask: boolean;
  /** A person at a terminal. Without one, and without --yes, every offer is a no and nothing waits for an answer. */
  readonly interactive: boolean;
  readonly yes: boolean;
  /** `timeoutMs`: the command is killed after this long (and reports a failure). */
  readonly run: (cmd: string, args: readonly string[], opts?: { cwd?: string; inherit?: boolean; timeoutMs?: number }) => Promise<{ code: number; stdout: string; stderr: string }>;
  readonly log: (line: string) => void;
  readonly confirm: (question: string, fallback: boolean) => Promise<boolean>;
  readonly sleep: (ms: number) => Promise<void>;
  readonly now: () => number;
  /** Windows: starts a program detached and hidden, without waiting (Docker Desktop's app runs until the user quits it). */
  readonly start?: (cmd: string, args: readonly string[]) => void;
}

export type EngineResult =
  | { readonly ok: true; readonly how: "running" | "docker-desktop" | "orbstack" | "colima"; readonly size?: VmSize }
  | { readonly ok: false; readonly fix: string };

/**
 * A command by name: the PATH first, then Homebrew's folders on a Mac, then any extra folders given. Relative PATH entries
 * (".", "bin") are skipped, so a `docker` in whatever folder setup runs from is never run.
 */
export function findCommand(env: EngineEnv, name: string, extra: readonly string[] = []): string | undefined {
  if (env.platform === "win32") return findWindowsCommand(env, name, extra);
  const dirs = [...env.path.split(delimiter).filter((d) => d !== "" && isAbsolute(d)), ...(env.platform === "darwin" ? BREW_BIN_DIRS : []), ...extra];
  for (const d of dirs) { const p = join(d, name); if (env.exists(p)) return p; }
  return undefined;
}

/** Windows (audit N1/B6): PATH is ;-separated, absolute means a drive (or UNC) path, and a bare name needs a PATHEXT ending. */
function findWindowsCommand(env: EngineEnv, name: string, extra: readonly string[]): string | undefined {
  const exts = (env.pathext ?? ".COM;.EXE;.BAT;.CMD").split(";").filter((e) => /^\.[A-Za-z0-9]+$/.test(e));
  const names = win32.extname(name) ? [name] : exts.map((e) => name + e.toLowerCase());
  const dirs = [...env.path.split(";").filter((d) => d !== "" && win32.isAbsolute(d) && /^([A-Za-z]:\\|\\\\)/.test(d)), ...extra];
  for (const d of dirs) for (const n of names) { const p = win32.join(d, n); if (env.exists(p)) return p; }
  return undefined;
}

/** Docker Desktop on Windows: its CLI folder and its app, under %ProgramFiles%. */
const winDockerDirs = (env: EngineEnv) => env.programFiles ? [win32.join(env.programFiles, "Docker", "Docker", "resources", "bin")] : [];
const winDockerApp = (env: EngineEnv) => env.programFiles ? win32.join(env.programFiles, "Docker", "Docker", "Docker Desktop.exe") : undefined;

const secs = (ms: number) => `${Math.max(1, Math.round(ms / 1000))} s`;

/** Asks once for an install on a clone; --yes says yes; no terminal says no, without waiting. */
export async function offer(io: EngineIo, question: string): Promise<boolean> {
  if (io.yes) return true;
  if (!io.interactive) return false;
  return io.confirm(question, true);
}

/** The Docker commands' folders inside the Mac apps, so a Docker Desktop that never ran still has its `docker`. */
const appCliDirs = (env: EngineEnv) => DOCKER_APPS.flatMap((a) => [join("/Applications", a.cli), join(env.home, "Applications", a.cli)]);

/**
 * Makes sure Docker answers. `setup` may install on a clone (with a yes); `up` (and the login watchdog, which runs it) only
 * starts what is already installed and never asks. Says what it does in plain words, with how long it took.
 */
export async function ensureEngine(io: EngineIo, mode: "setup" | "up"): Promise<EngineResult> {
  const { env } = io;
  let docker = findCommand(env, "docker", env.platform === "win32" ? winDockerDirs(env) : appCliDirs(env));
  // Not found on disk, `docker` is still tried by name (the shell may know a place this list doesn't).
  // At most PROBE_MS each: the login watchdog runs `up`, which must never hang on a Docker that doesn't answer.
  const answers = () => probe(io, docker ?? "docker");
  if (await answers()) return { ok: true, how: "running" };

  if (env.platform === "linux") return { ok: false, fix: linuxFix(env.osRelease) };
  if (env.platform === "win32") return windowsEngine(io, docker, answers);
  if (env.platform !== "darwin") return { ok: false, fix: "Install Docker and start it, then run `orcie setup` again." };

  const colimaAt = findCommand(env, "colima");
  // A profile of Orcie's own from an earlier setup comes first: that is the one Orcie was set up with.
  const ownProfile = colimaAt !== undefined && await hasProfile(io, colimaAt);
  if (!ownProfile) {
    for (const a of DOCKER_APPS) {
      const app = [join("/Applications", a.app), join(env.home, "Applications", a.app)].find((p) => env.exists(p));
      if (!app) continue;
      io.log(`Starting ${a.name}…`);
      const t0 = io.now();
      await io.run("open", ["-a", app]);
      docker = docker ?? findCommand(env, "docker", appCliDirs(env));
      while (io.now() - t0 < APP_START_MS) {
        if (await answers()) { io.log(`${a.name} is running (${secs(io.now() - t0)}).`); return { ok: true, how: a.app === "Docker.app" ? "docker-desktop" : "orbstack" }; }
        await io.sleep(2000);
      }
      return { ok: false, fix: `${a.name} didn't start within 2 minutes. Open it once yourself, then run \`orcie setup\` again.` };
    }
  }

  let colima = colimaAt;
  if (!colima || !docker) {
    if (io.cask) return { ok: false, fix: "Part of Orcie is missing from this install. Run `brew reinstall --cask automapal/tap/orcie`, then `orcie setup`." };
    if (mode === "up") return { ok: false, fix: "Orcie's engine isn't installed. Run `./orcie setup`." };
    const brew = findCommand(env, "brew");
    if (!brew) return { ok: false, fix: "Install Homebrew first (see brew.sh: one line in Terminal), then run `./orcie setup` again." };
    if (!(await offer(io, "Install Orcie's engine (Colima and Docker, free, from Homebrew, no admin password) now?"))) {
      return { ok: false, fix: "Orcie needs its engine. Install it with `brew install colima docker docker-buildx`, then run `./orcie setup` again." };
    }
    io.log("Installing Orcie's engine with Homebrew (this can take a few minutes)…");
    const t0 = io.now();
    const r = await io.run(brew, ["install", "colima", "docker", "docker-buildx"], { inherit: true });
    if (r.code !== 0) return { ok: false, fix: "Homebrew couldn't install Orcie's engine. Run `brew install colima docker docker-buildx` to see why." };
    io.log(`Installed (${secs(io.now() - t0)}).`);
    colima = findCommand(env, "colima"); docker = findCommand(env, "docker");
    if (!colima || !docker) return { ok: false, fix: "Homebrew finished, but Orcie can't find its engine. Open a new Terminal window and run `./orcie setup` again." };
  }

  const size = recommendedVmSize(env.host);
  const args = ownProfile ? ["start", COLIMA_PROFILE]
    : ["start", COLIMA_PROFILE, "--cpu", String(size.cpus), "--memory", String(size.memGiB), "--disk", String(size.diskGiB), ...((env.darwinMajor ?? 0) >= 22 ? ["--vm-type", "vz"] : [])];
  if (!ownProfile) io.log(`Orcie uses ${size.cpus} CPUs, ${size.memGiB} GB memory and ${size.diskGiB} GB disk; change it any time in Settings → Docker VM.`);
  io.log("Starting Orcie's engine…");
  const t0 = io.now();
  const r = await io.run(colima, args);
  if (r.code !== 0) return { ok: false, fix: "Orcie's engine didn't start. Run `colima start orcie` to see why, then run setup again." };
  await io.run(docker, ["context", "use", DOCKER_CONTEXT]);
  pluginFolder(io);
  for (let i = 0; i < 30 && !(await answers()); i++) await io.sleep(2000);
  if (!(await answers())) return { ok: false, fix: "Orcie's engine started but doesn't answer. Run `colima restart orcie`, then run setup again." };
  io.log(`Orcie's engine is running (${secs(io.now() - t0)}).`);
  return { ok: true, how: "colima", ...(ownProfile ? {} : { size }) };
}

/** Does Docker answer within PROBE_MS? The command is killed at the limit; a runner that never returns counts as no too. */
async function probe(io: EngineIo, docker: string): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<false>((res) => { timer = setTimeout(() => res(false), PROBE_MS + 1_000); timer.unref?.(); });
  try {
    return await Promise.race([io.run(docker, ["version", "--format", "{{.Server.Version}}"], { timeoutMs: PROBE_MS }).then((r) => r.code === 0, () => false), late]);
  } finally { clearTimeout(timer); }
}

async function hasProfile(io: EngineIo, colima: string): Promise<boolean> {
  const r = await io.run(colima, ["list", "--json"]);
  if (r.code !== 0) return false;
  // One JSON object per line, one per profile.
  return r.stdout.split("\n").some((l) => { try { return (JSON.parse(l) as { name?: unknown }).name === COLIMA_PROFILE; } catch { return false; } });
}

/** Homebrew's docker finds Homebrew's buildx only through this setting; without buildx, image builds fail. */
function pluginFolder(io: EngineIo): void {
  const dir = BREW_BIN_DIRS.map((b) => join(b, "..", "lib/docker/cli-plugins")).find((d) => io.env.exists(join(d, "docker-buildx")));
  if (!dir) return;
  const r = addPluginDir(io.env.home, dir);
  if (r === "broken") io.log(`~/.docker/config.json isn't valid JSON, so Orcie left it alone. Add "${dir}" to its "cliPluginsExtraDirs" list yourself.`);
  if (r === "unwritable") io.log(`Orcie couldn't write ~/.docker/config.json. Add "${dir}" to its "cliPluginsExtraDirs" list yourself.`);
  if (r === "added") io.log("Orcie told Docker where Homebrew keeps its build tool (in ~/.docker/config.json).");
}

/**
 * Adds `dir` to `cliPluginsExtraDirs` in ~/.docker/config.json and changes nothing else: other keys (registry logins included)
 * and folders already listed stay. Broken JSON is left untouched. Written to a temporary file in the same folder, then renamed
 * over the original, keeping its permissions (0600 for a new file). A symlinked file (dotfiles) is written at its target, so
 * the link stays. A failed write (read-only home, full disk, a folder owned by root) removes the temporary file and reports
 * "unwritable"; nothing throws. The file's contents never go to output.
 */
export function addPluginDir(home: string, dir: string): "present" | "added" | "broken" | "unwritable" {
  let file = join(home, ".docker", "config.json");
  try { file = realpathSync(file); } catch { /* no file yet (or a dangling link): written where it is named */ }
  const folder = dirname(file);
  let cfg: Record<string, unknown> = {};
  let mode = 0o600;
  if (existsSync(file)) {
    let parsed: unknown;
    try { parsed = JSON.parse(readFileSync(file, "utf8")); } catch { return "broken"; }
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return "broken";
    cfg = parsed as Record<string, unknown>;
    mode = statSync(file).mode & 0o777;
  }
  const had = cfg["cliPluginsExtraDirs"];
  if (had !== undefined && !(Array.isArray(had) && had.every((x) => typeof x === "string"))) return "broken";
  const list = (had as string[] | undefined) ?? [];
  if (list.includes(dir)) return "present";
  const tmp = join(folder, `.config.json.orcie-${process.pid}`);
  try {
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    writeFileSync(tmp, `${JSON.stringify({ ...cfg, cliPluginsExtraDirs: [...list, dir] }, null, 2)}\n`, { mode });
    chmodSync(tmp, mode);
    renameSync(tmp, file);
  } catch {
    try { rmSync(tmp, { force: true }); } catch { /* the folder itself may be unwritable */ }
    return "unwritable";
  }
  return "added";
}

/** Linux: Docker needs an administrator, so Orcie prints the commands for this system and runs none of them. */
export function linuxFix(osRelease = ""): string {
  const id = (osRelease.match(/^ID="?([a-z0-9._-]+)"?$/m)?.[1] ?? "").toLowerCase();
  const like = (osRelease.match(/^ID_LIKE="?([^"\n]+)"?$/m)?.[1] ?? "").toLowerCase();
  const is = (x: string) => id === x || like.split(/\s+/).includes(x);
  const after = "Then log out and back in, and run `./orcie setup` again.";
  if (is("debian") || is("ubuntu")) return `Orcie needs Docker. Run these yourself (they need your password):\n  sudo apt-get update\n  sudo apt-get install -y docker.io\n  sudo usermod -aG docker "$USER"\n${after}`;
  if (is("fedora") || is("rhel") || is("centos")) return `Orcie needs Docker. Run these yourself (they need your password):\n  sudo dnf install -y moby-engine\n  sudo systemctl enable --now docker\n  sudo usermod -aG docker "$USER"\n${after}`;
  if (is("arch")) return `Orcie needs Docker. Run these yourself (they need your password):\n  sudo pacman -S --needed docker\n  sudo systemctl enable --now docker\n  sudo usermod -aG docker "$USER"\n${after}`;
  return `Orcie needs Docker. Install Docker Engine for your system (see docs.docker.com/engine/install), start it, and add yourself to the docker group. ${after}`;
}

/**
 * Windows (audit B6): Docker Desktop with its WSL 2 engine. When it doesn't answer and is installed, it is started (detached,
 * hidden) and waited for as on a Mac. Not installed: the fix says where to get it. Nothing is installed or asked.
 */
async function windowsEngine(io: EngineIo, docker: string | undefined, answers: () => Promise<boolean>): Promise<EngineResult> {
  const app = winDockerApp(io.env);
  if (!app || !io.env.exists(app) || !io.start) {
    return { ok: false, fix: docker
      ? "Docker isn't answering. Start Docker Desktop, wait until it says it is running, then run `orcie setup` again."
      : "Orcie needs Docker Desktop on Windows (with the WSL 2 engine). Install it from docker.com, start it once, then run `orcie setup` again." };
  }
  io.log("Starting Docker Desktop…");
  const t0 = io.now();
  io.start(app, []);
  while (io.now() - t0 < APP_START_MS) {
    if (await answers()) { io.log(`Docker Desktop is running (${secs(io.now() - t0)}).`); return { ok: true, how: "docker-desktop" }; }
    await io.sleep(2000);
  }
  return { ok: false, fix: "Docker Desktop didn't start within 2 minutes. Open it once yourself, then run `orcie setup` again." };
}
