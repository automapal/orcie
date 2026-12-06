// D79: Orcie's engine (Docker) on this machine. Installing Orcie with brew is the consent: `orcie setup` and `orcie up` start
// what Orcie needs without asking. A running Docker is used as it is. On a Mac, Docker Desktop or OrbStack, if installed, is
// opened; otherwise Colima runs a profile of Orcie's own ("orcie"), sized by the shared D75 function. A git clone (no cask)
// keeps one yes per install. Linux needs sudo for Docker, so the commands are printed, never run. Nothing here calls sudo,
// deletes anything, or runs a shell string: every command is an argv array through `run`.
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { recommendedVmSize, type VmSize } from "@orcie/contract";

export const COLIMA_PROFILE = "orcie";
export const DOCKER_CONTEXT = `colima-${COLIMA_PROFILE}`;
/** How long an opened Docker Desktop or OrbStack may take to answer. */
export const APP_START_MS = 120_000;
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
}

export interface EngineIo {
  readonly env: EngineEnv;
  /** Installed with `brew install --cask` (a release package): the engine came with it, so nothing is offered or asked. */
  readonly cask: boolean;
  /** A person at a terminal. Without one, and without --yes, every offer is a no and nothing waits for an answer. */
  readonly interactive: boolean;
  readonly yes: boolean;
  readonly run: (cmd: string, args: readonly string[], opts?: { cwd?: string; inherit?: boolean }) => Promise<{ code: number; stdout: string; stderr: string }>;
  readonly log: (line: string) => void;
  readonly confirm: (question: string, fallback: boolean) => Promise<boolean>;
  readonly sleep: (ms: number) => Promise<void>;
  readonly now: () => number;
}

export type EngineResult =
  | { readonly ok: true; readonly how: "running" | "docker-desktop" | "orbstack" | "colima"; readonly size?: VmSize }
  | { readonly ok: false; readonly fix: string };

/** A command by name: the PATH first, then Homebrew's folders on a Mac, then any extra folders given. */
export function findCommand(env: EngineEnv, name: string, extra: readonly string[] = []): string | undefined {
  const dirs = [...env.path.split(delimiter).filter(Boolean), ...(env.platform === "darwin" ? BREW_BIN_DIRS : []), ...extra];
  for (const d of dirs) { const p = join(d, name); if (env.exists(p)) return p; }
  return undefined;
}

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
  let docker = findCommand(env, "docker", appCliDirs(env));
  // Not found on disk, `docker` is still tried by name (the shell may know a place this list doesn't).
  const answers = async () => (await io.run(docker ?? "docker", ["version", "--format", "{{.Server.Version}}"])).code === 0;
  if (await answers()) return { ok: true, how: "running" };

  if (env.platform === "linux") return { ok: false, fix: linuxFix(env.osRelease) };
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
  if (r === "added") io.log("Orcie told Docker where Homebrew keeps its build tool (in ~/.docker/config.json).");
}

/**
 * Adds `dir` to `cliPluginsExtraDirs` in ~/.docker/config.json and changes nothing else: other keys (registry logins included)
 * and folders already listed stay. Broken JSON is left untouched. Written to a temporary file in the same folder, then renamed
 * over the original, keeping its permissions (0600 for a new file). The file's contents never go to output.
 */
export function addPluginDir(home: string, dir: string): "present" | "added" | "broken" {
  const folder = join(home, ".docker"), file = join(folder, "config.json");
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
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  const tmp = join(folder, `.config.json.orcie-${process.pid}`);
  writeFileSync(tmp, `${JSON.stringify({ ...cfg, cliPluginsExtraDirs: [...list, dir] }, null, 2)}\n`, { mode });
  chmodSync(tmp, mode);
  renameSync(tmp, file);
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
