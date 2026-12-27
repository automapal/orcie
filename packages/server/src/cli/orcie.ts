// `./orcie setup | up | down | status | signin | provider`: the operator entry point. Thin wiring over ops.ts.
import { mirrorsFromEnv } from "./mirrors.js";
import { createDeviceSignIns, startChatGPTLogin } from "../adapters/chatgpt-login.js";
import { createGeminiSignIns } from "../adapters/gemini-login.js";
import { cleanDeepSeekKey } from "../adapters/deepseek-provider.js";
import { cleanOpenRouterKey } from "../adapters/openrouter-provider.js";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { accessSync, closeSync, constants as fsConstants, existsSync, mkdirSync, openSync, readFileSync } from "node:fs";
import { createServer } from "node:net";
import { dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { fileURLToPath } from "node:url";
import { Writable } from "node:stream";
import { createClaudeProvider, locateBin, claudeSignInPlan, signInImage } from "../adapters/claude-provider.js";
import { createDockerRuntime } from "../adapters/docker-runtime.js";
import { openFileCredentials } from "../adapters/file-credentials.js";
import { readSettings, imageContextOf, imagesFor, browserProfileCommand, diskCleanupCommand, status as statusOf, down, imagesCommand, logFile, namespaceFor, printStatus, lanCommand, ownerPasswordCommand, waitCommand, providerCommand, publicCommand, reset, setup, SETUP_HELP, uninstall, up, validPort, passthroughEnv, imageRegistryOf, type Deps } from "./ops.js";
import { createPrivateKey } from "node:crypto";
import { openSqliteCloud, readCloudName } from "../adapters/sqlite-cloud.js";
import { loadPeerIdentity } from "../adapters/peer-identity.js";
import { readInstanceCert } from "../adapters/instance-tls-order.js";
import { createCloudSignIn, pinnedCloudRoot } from "../adapters/cloud-client.js";
import { parseCloudProfile } from "../adapters/cloud-profile.js";
import { COLIMA_PROFILE, findCommand } from "./engine.js";
import { defaultKeyPath } from "../adapters/server-key.js";
import { vaultLeaks } from "./vault-leaks.js";
import { disconnect, doctor, logs, recreate, restart } from "./fleet.js";
import { doctorReport } from "./doctor-report.js";
import { leaveStartFolder } from "./safe-cwd.js";
import { autostart, launcherFrom, watch } from "./autostart.js";
import { binaryIsTestBuild, runningAsBinary, selfArgs } from "./self-spawn.js";
import { rootMeansServer, serverSetup, serverStartRefusal, serverUninstall, unitPath, type ServerIo } from "./server-install.js";
import { chmodSync, rmSync as rmSyncFs, realpathSync, statSync, writeFileSync } from "node:fs";
import { runPluginCli } from "@orcie/plugin-sdk";
import { cpus, homedir, release, tmpdir, totalmem, userInfo } from "node:os";
import { childEnv, findOnPath, hostPlatform, launcherSpawn, openUrlCommand, spawnPlan, userSid } from "../adapters/platform.js";
import { delimiter } from "node:path";
import { BREW_BIN_DIRS } from "./engine.js";
import { stackLayout, stackOf, stackRefusal, withoutStack } from "./stack.js";
import { currentVersion, installKind, parseCache, update, updateNotice, waitHealthy } from "./update.js";
import { npmInstall, npmLatest, readCacheText, refreshInBackground, writeCache } from "./update-npm.js";

// The server always starts from this checkout, whatever folder the shell is in (spec 09.1).
const root = resolve(dirname(fileURLToPath(import.meta.url)), "../../../..");
// D79: right after `brew install`, Homebrew's folder may not be on this shell's PATH yet. Orcie, the server it starts and the
// login watchdog look there too, so `docker` and `colima` are found.
if (process.platform === "darwin") {
  const have = (process.env["PATH"] ?? "").split(delimiter);
  process.env["PATH"] = [...have, ...BREW_BIN_DIRS.filter((d) => !have.includes(d))].filter(Boolean).join(delimiter);
}
const testBuild = existsSync(join(root, "TEST-BUILD")) || binaryIsTestBuild();
const workspaceId = process.env["ORCIE_WORKSPACE"] ?? "default";
const mainDataDir = resolve(process.env["ORCIE_DATA_DIR"] ?? join(root, ".data/local"));
// #192: a named stack has its own data folder (so its own Docker namespace, D48), port and peer port; nothing of the main one.
const stack = (() => {
  try { const n = stackOf(process.env, process.argv.slice(2)); return n ? stackLayout(n, mainDataDir) : undefined; }
  catch (e) { console.error(e instanceof Error ? e.message : String(e)); process.exit(1); }
})();
const dataDir = stack?.dataDir ?? mainDataDir;
if (stack) process.env["ORCIE_DATA_DIR"] = dataDir;

const credentials = openFileCredentials(dataDir, workspaceId);
// D48: this install's Docker namespace, never the shared workspace id, so `down` (stopAll) can't reach another install's
// containers, not even on the first run after an upgrade (before `up` has written the namespace into the settings).
const dockerNamespace = (() => {
  try { const j = JSON.parse(readFileSync(join(dataDir, "settings.json"), "utf8")) as { dockerNamespace?: unknown }; if (typeof j.dockerNamespace === "string" && /^[a-z0-9]{1,40}$/.test(j.dockerNamespace)) return j.dockerNamespace; } catch { /* none yet */ }
  return namespaceFor(dataDir);
})();
const runtime = createDockerRuntime({ workspaceId: dockerNamespace });

async function http(method: "GET" | "POST", url: string, headers: Record<string, string> = {}, o: { json?: unknown; timeoutMs?: number } = {}) {
  try {
    const body = o.json === undefined ? {} : { body: JSON.stringify(o.json), headers: { ...headers, "content-type": "application/json" } };
    const r = await fetch(url, { method, headers, ...body, signal: AbortSignal.timeout(o.timeoutMs ?? 2000) });
    return { status: r.status, body: await r.json().catch(() => undefined) as unknown };
  } catch { return undefined; }
}

/** Reads one line without echoing it (a token is typed or pasted here). */
async function askHidden(prompt = "Paste the token printed by the Claude tool, then press Enter (it is not shown): "): Promise<string | undefined> {
  if (!process.stdin.isTTY) return undefined; // nothing to ask in a pipe or CI
  const muted = new Writable({ write(_c, _e, cb) { cb(); } });
  process.stdout.write(prompt);
  const rl = createInterface({ input: process.stdin, output: muted, terminal: true });
  try { return (await rl.question("")).trim() || undefined; } finally { rl.close(); process.stdout.write("\n"); }
}

/** "<version>+<commit>" from a release's RELEASE file, or "dev+<commit>" in a clone; images are labelled with it. */
function buildIdOf(dir: string): string | undefined {
  const rel = join(dir, "RELEASE");
  if (existsSync(rel)) {
    const [v, c] = readFileSync(rel, "utf8").split("\n").map((x) => x.trim());
    // Both lines must be valid: a missing or bad commit would let two releases share one id (QA on 6c26b10), so none is given
    // and `up` refuses to start a release without one.
    return /^[0-9A-Za-z.-]{1,40}$/.test(v ?? "") && /^[0-9a-f]{7,40}$/.test(c ?? "") ? `${v}+${c}` : undefined;
  }
  try {
    const c = execFileSync("git", ["rev-parse", "HEAD"], { cwd: dir, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
    return /^[0-9a-f]{40}$/.test(c) ? `dev+${c}` : undefined;
  } catch { return undefined; }
}

const deps: Deps = {
  buildId: buildIdOf(root),
  // D139(c): ORCIE_NODE_IMAGE, ORCIE_NPM_REGISTRY, ORCIE_APT_MIRROR, ORCIE_PROTOC_BASE, ORCIE_FFMPEG_BASE, ORCIE_WHISPER_SRC_BASE,
  // ORCIE_WHISPER_BASE for the image builds.
  ...(stack ? { stack: { name: stack.name, port: stack.port, peerPort: stack.peerPort } } : {}),
  mirrors: mirrorsFromEnv(process.env),
  // Owner #581: a release pulls its prebuilt images; ORCIE_IMAGE_REGISTRY moves it, `off` (or any mirror setting) builds here.
  // #643 step 5: a test build is a package with a TEST-BUILD file, or a single binary with a test-build asset.
  ...imageRegistryOf(process.env, existsSync(join(root, "RELEASE")), testBuild),
  // #643 [automapal-orcie-be-4]: the single binary's image build files (it has no checkout).
  imageContext: imageContextOf(process.env, root),
  ...(process.env["ORCIE_IMAGE_CONTEXT"] ? { imageContextSet: process.env["ORCIE_IMAGE_CONTEXT"] } : {}),
  root, prebuilt: existsSync(join(root, "RELEASE")), testBuild, dataDir, workspaceId, credentials, runtime,
  log: (l) => console.log(l),
  cloudName: () => readCloudName(dataDir),
  cloudCert: () => readInstanceCert(),
  interactive: process.stdin.isTTY === true && process.stdout.isTTY === true,
  ask: async (q, fallback) => { const rl = createInterface({ input: process.stdin, output: process.stdout }); try { return (await rl.question(`${q} [${fallback}]: `)).trim() || fallback; } finally { rl.close(); } },
  confirm: async (q, fallback) => { const rl = createInterface({ input: process.stdin, output: process.stdout }); try { const a = (await rl.question(`${q} [${fallback ? "Y/n" : "y/N"}]: `)).trim().toLowerCase(); return a === "" ? fallback : a.startsWith("y"); } finally { rl.close(); } },
  run: (cmd, args, opts = {}) => new Promise((res) => {
    // Windows (audit N2): `npm` is npm.cmd, which runs only through cmd.exe, and only with plain fixed arguments (spawnPlan).
    const plan = spawnPlan(cmd, args, process.platform, (n) => findOnPath(n, { os: process.platform, path: process.env["PATH"] ?? "", pathext: process.env["PATHEXT"], exists: existsSync }));
    if (!plan) { res({ code: 126, stdout: "", stderr: `${cmd}: refused, an argument has characters the Windows command shell would read\n` }); return; }
    const child = spawn(plan.cmd, [...plan.args], { cwd: opts.cwd, shell: plan.shell, windowsHide: true, stdio: opts.inherit ? "inherit" : ["ignore", "pipe", "pipe"] });
    let stdout = "", stderr = "";
    child.stdout?.on("data", (d: Buffer) => { stdout = (stdout + d.toString()).slice(-20_000); });
    child.stderr?.on("data", (d: Buffer) => { stderr = (stderr + d.toString()).slice(-20_000); });
    // A time limit kills the command; it then reports a failure (124, as timeout(1) does).
    const timer = opts.timeoutMs !== undefined ? setTimeout(() => { child.kill("SIGKILL"); res({ code: 124, stdout, stderr }); }, opts.timeoutMs) : undefined;
    child.on("error", () => { clearTimeout(timer); res({ code: 127, stdout, stderr }); });
    child.on("close", (code) => { clearTimeout(timer); res({ code: code ?? 1, stdout, stderr }); });
  }),
  portFree: (port) => new Promise((res) => { const s = createServer(); s.once("error", () => res(false)); s.listen(port, "127.0.0.1", () => s.close(() => res(true))); }),
  get: (url, headers, o) => http("GET", url, headers, o),
  post: (url, headers, o) => http("POST", url, headers, o),
  mayNotStart: () => serverStartRefusal(process.env),
  spawnServer: (env) => {
    mkdirSync(dataDir, { recursive: true, mode: 0o700 });
    const fd = openSync(logFile(deps), "a", 0o600);
    const child = spawn(process.execPath, selfArgs(join(root, "packages/server/dist/main.js")), {
      // windowsHide: a detached child gets its own console window on Windows otherwise (Windows audit B4).
      cwd: root, detached: true, windowsHide: true, stdio: ["ignore", fd, fd],
      // Nothing else from this shell is passed on; the 2FA settings, the config folder (where the server key lives) and the
      // external agents' listener address (07.5: an IP on loopback or a private network, checked by the server) are.
      env: {
        // PATH and HOME, and on Windows what a child needs to run at all (SystemRoot, USERPROFILE, TEMP, ...: audit N3).
        ...childEnv(process.env),
        ...passthroughEnv(process.env), // ops.ts SERVER_ENV_PASSTHROUGH
        ...(stack ? { ORCIE_PEER_PORT: String(stack.peerPort) } : {}),
        ...env,
      },
    });
    child.unref(); closeSync(fd);
    return child.pid ?? -1;
  },
  alive: (pid) => {
    try { process.kill(pid, 0); } catch { return false; }
    // A process that has exited but was never reaped (no init to collect it) still answers signal 0: count it as gone.
    try { return !/^\d+ \(.*\) Z/.test(readFileSync(`/proc/${pid}/stat`, "utf8")); } catch { return true; }
  },
  signal: (pid, sig) => { try { process.kill(pid, sig); } catch { /* already gone */ } },
  os: process.platform,
  sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
  serverMode: process.env["ORCIE_SERVER_MODE"] === "1",
  nodeVersion: process.version,
  // Lead #200: the single binary (#643, Node's single executable application, or Bun) checks no Node.js version: it carries its own.
  ownNode: typeof process.versions["bun"] === "string" || runningAsBinary(),
  bundled: runningAsBinary(),
  npmBin: join(dirname(process.execPath), "npm"),
  now: () => Date.now(),
  engineEnv: {
    platform: process.platform,
    ...(process.platform === "darwin" ? { darwinMajor: Number(release().split(".")[0]) } : {}),
    host: { cpus: cpus().length, memGiB: totalmem() / 1024 ** 3 },
    home: homedir(), path: process.env["PATH"] ?? "", exists: existsSync,
    ...(process.platform === "linux" ? { osRelease: (() => { try { return readFileSync("/etc/os-release", "utf8"); } catch { return ""; } })() } : {}),
    ...(process.platform === "win32" ? { ...(process.env["ProgramFiles"] ? { programFiles: process.env["ProgramFiles"] } : {}), ...(process.env["PATHEXT"] ? { pathext: process.env["PATHEXT"] } : {}) } : {}),
  },
  startDetached: (cmd, args) => { try { spawn(cmd, [...args], { detached: true, windowsHide: true, stdio: "ignore" }).on("error", () => undefined).unref(); } catch { /* the wait below reports it */ } },
  // Request #7, D49: the owner's ChatGPT account, by device code (any browser). The code goes only to this terminal.
  // --browser: the callback flow, in a browser on this machine (for when OpenAI has turned sign-in by code off).
  signInOpenAI: async (browser) => {
    if (browser) {
      const l = await startChatGPTLogin({ credentials });
      console.log(`Sign in with your ChatGPT account in a browser on this computer (the link works for 10 minutes):\n${l.url}`);
      // N7: the browser on macOS, Windows and Linux (no shell; without a desktop the printed link is enough).
      const o = openUrlCommand(l.url);
      if (o) { try { spawn(o.cmd, o.args, { stdio: "ignore", detached: true, windowsHide: true }).on("error", () => undefined).unref(); } catch { /* the link is printed */ } }
      console.log("Waiting for the sign-in to finish (Ctrl-C to stop)...");
      await l.done;
      return;
    }
    let result: "done" | "expired" | "denied" | undefined;
    const signIns = createDeviceSignIns({ credentials, onEvent: (k) => { if (k === "provider.signed_in") result = "done"; else if (k === "provider.signin_expired") result = "expired"; else if (k === "provider.signin_denied") result = "denied"; } });
    const r = await signIns.start("cli");
    if (!r.ok) throw new Error(r.code === "device_code_unavailable" ? "OpenAI has turned sign-in by code off; run `orcie provider signin openai --browser` instead" : "OpenAI could not be reached; nothing was saved");
    console.log(`Sign in with your ChatGPT account, in any browser (a phone works too):\n  1. Open ${r.value.verificationUrl}\n  2. Enter this one-time code: ${r.value.userCode}  (it expires in 15 minutes)`);
    console.log("Waiting for the sign-in to finish (Ctrl-C to stop)...");
    while (result === undefined) { await new Promise((res) => setTimeout(res, 1000)); if (signIns.status(r.value.id, "cli") === "expired") result = "expired"; }
    signIns.close();
    if (result !== "done") throw new Error(result === "expired" ? "the code expired; run the sign-in again" : "OpenAI did not complete the sign-in; nothing was saved");
  },
  // D103: the owner's Google account for Gemini, by pasting the code Google shows (the Gemini CLI's own manual flow).
  signInGemini: async () => {
    const signIns = createGeminiSignIns({ credentials });
    const { url } = signIns.start("cli");
    console.log(`Sign in with your Google account, in any browser (the link works for 10 minutes):\n${url}\nGoogle then shows a code. Paste it here.`);
    const code = await askHidden("Code: ");
    const r = await signIns.complete("cli", code ?? "");
    if (!r.ok) throw new Error(r.code === "bad_code" ? "that is not a code from Google; run the sign-in again" : r.code === "no_project" ? "Google gave this account no Gemini project; nothing was saved" : "Google did not accept the code; nothing was saved");
  },
  // D112: the key is asked for with echo off, never taken from the command line (it would sit in the shell history and the process list).
  signInOpenRouter: async () => {
    const key = cleanOpenRouterKey((await askHidden("OpenRouter API key (starts with sk-or-v1-): ")) ?? "");
    if (!key) throw new Error("that is not an OpenRouter key; nothing was saved");
    credentials.put("provider", "openrouter", key);
  },
  signInDeepSeek: async () => {
    const key = cleanDeepSeekKey((await askHidden("DeepSeek API key (starts with sk-): ")) ?? "");
    if (!key) throw new Error("that is not a DeepSeek key; nothing was saved");
    credentials.put("provider", "deepseek", key);
  },
  signInClaude: (paste) => {
    // A machine without the Claude CLI (a server install: Orcie's Node is private, no npm): run it in the agent image instead.
    // Absolute paths (#213): under `sudo` the PATH is root's, with neither Orcie's Node nor the user's ~/.local/bin.
    const found = { env: process.env, nodeDir: dirname(process.execPath), exists: (f: string) => { try { accessSync(f, fsConstants.X_OK); return true; } catch { return false; } } };
    const claudeBin = locateBin("claude", { ...found, ...(process.env["ORCIE_CLAUDE_BIN"] ? { override: process.env["ORCIE_CLAUDE_BIN"] } : {}) });
    const dockerBin = locateBin("docker", found);
    const st = readSettings(deps);
    const image = signInImage(st, imagesFor(deps.buildId).agent);
    const sp = claudeSignInPlan({ paste: !!paste, ...(claudeBin ? { claudeBin } : {}), ...(dockerBin ? { dockerBin } : {}), ...(image ? { image } : {}) });
    if (sp.notice) console.log(sp.notice);
    return createClaudeProvider({
    runtime, credentials, agentToken: () => undefined,
    askToken: () => askHidden(),
    ...(sp.signInCmd ? { signInCmd: sp.signInCmd } : {}),
    ...(sp.skipRun ? { runSignIn: async () => "" } : {}), // --paste, or no CLI and no image: straight to the paste prompt
    }).signIn();
  },
};

const [cmd, ...rest] = withoutStack(process.argv.slice(2));
const flag = (f: string) => rest.includes(f);
const portFlag = rest.find((a) => a.startsWith("--port="));
const portValue = portFlag ? Number(portFlag.slice(7)) : undefined;
if (portValue !== undefined && !validPort(portValue)) { console.error("--port must be 1024 to 65535"); process.exit(1); }

/** D117: the system install's side effects, for `setup --server` and `uninstall --server`. */
const serverIo = (): ServerIo => ({
  platform: process.platform, arch: process.arch, uid: process.getuid?.(), interactive: process.stdin.isTTY === true,
  launcher: launcherFrom(process.env, root), root,
  path: unitPath(dirname(process.execPath)),
  exists: (p) => existsSync(p), stat: (p) => { try { const st = statSync(p); return { uid: st.uid, mode: st.mode }; } catch { return undefined; } }, realpath: (p) => { try { return realpathSync(p); } catch { return undefined; } }, read: (p) => { try { return readFileSync(p, "utf8"); } catch { return undefined; } },
  write: (p, c, m) => { writeFileSync(p, c, { mode: m }); chmodSync(p, m); },
  mkdir: (p, m) => { mkdirSync(p, { recursive: true, mode: m }); },
  remove: (p, rec) => rmSyncFs(p, { recursive: rec === true, force: true }),
  run: (c, a, o) => deps.run(c, a, o), log: (l) => console.log(l),
  ask: async (q) => { const rl = createInterface({ input: process.stdin, output: process.stdout }); try { return await rl.question(`${q}: `); } finally { rl.close(); } },
});
const serverFlags = () => { const n = rest.find((a) => a.startsWith("--name=")); return { yes: flag("--yes"), purge: flag("--purge"), ...(n ? { name: n.slice(7) } : {}), ...(portValue !== undefined ? { port: portValue } : {}) }; };

// D121: what kind of install this is, for `orcie update` and the daily update line under `up` and `status`.
const readText = (p: string) => { try { return readFileSync(p, "utf8"); } catch { return undefined; } };
const kind = installKind({ root, exists: existsSync, read: readText, serverEnv: process.env["ORCIE_SERVER_ENV_FILE"] ?? "/etc/orcie/orcie.env" });
const version = currentVersion(readText, root);
const notice = () => updateNotice({
  kind, current: version, disabled: process.env["ORCIE_NO_UPDATE_CHECK"] === "1", cache: parseCache(readCacheText(dataDir)), now: Date.now,
  refresh: () => refreshInBackground(dataDir), log: (l) => console.log(l),
});
const withNotice = async (rc: Promise<number>) => { const r = await rc; notice(); return r; };

const run = async (): Promise<number> => {
  // #192: these act on the machine's one login item, update or system install, which belong to the main Orcie.
  const refused = stackRefusal(stack, cmd, rest);
  if (refused) { console.error(refused); return 1; }
  switch (cmd) {
    case "update": return update({
      kind, root, platform: process.platform, current: version, latest: () => npmLatest(), install: npmInstall,
      running: async () => (await statusOf(deps)).running,
      restart: () => new Promise((done) => {
        // Windows: the launcher is bin/orcie.cjs, run by Node (launcherSpawn); macOS and Linux run it directly.
        const l = launcherSpawn(launcherFrom(process.env, root, process.platform), ["restart"]);
        const p = spawn(l.cmd, l.args, { stdio: "inherit" });
        p.on("error", () => done(1)); p.on("exit", (c) => done(c ?? 1));
      }),
      // status() is running only when /api/health answers 200 and the server's pid is alive; three answers in a row.
      healthy: () => waitHealthy(async () => (await statusOf(deps)).running, (ms) => new Promise((r) => setTimeout(r, ms))),
      brewUpgrade: () => new Promise((done) => {
        const brew = (deps.engineEnv ? findCommand(deps.engineEnv, "brew") : undefined) ?? "brew";
        const p = spawn(brew, ["upgrade", "--cask", "orcie"], { stdio: "inherit" });
        p.on("error", () => { console.log("Homebrew was not found. Update with: brew upgrade --cask orcie"); done(1); }); p.on("exit", (c) => done(c ?? 1));
      }),
      writeCache: (c) => writeCache(dataDir, c), now: Date.now, log: (l) => console.log(l),
    }, { check: flag("--check") });
    case "setup": {
      if (flag("--help") || flag("-h") || rest[0] === "help") { console.log(SETUP_HELP); return 0; } // #187: never runs setup
      // Before anything is spawned: a deleted start folder makes every child `sh` print `getcwd() failed` (owner's server run, 2026-12-18).
      const server = flag("--server") || rootMeansServer(process.platform, process.getuid?.()); // `sudo orcie setup` on Linux
      leaveStartFolder(server, homedir());
      if (server) return serverSetup(serverIo(), serverFlags());
      return setup(deps, { ...(flag("--fake") ? { fake: true } : flag("--docker") ? { fake: false } : {}), yes: flag("--yes"), ...(portValue !== undefined ? { port: portValue } : {}) });
    }
    case "up": {
      const t = rest.find((a) => a.startsWith("--drain-timeout="));
      const secs = t ? Number(t.slice(16)) : undefined;
      if (secs !== undefined && !(Number.isInteger(secs) && secs >= 0 && secs <= 86_400)) { console.error("--drain-timeout must be 0 to 86400 seconds"); return 1; }
      return withNotice(up(deps, secs !== undefined ? { drainTimeoutMs: secs * 1000 } : {}));
    }
    case "wait": return waitCommand(deps, rest);
    case "down": return down(deps);
    case "status": return withNotice(printStatus(deps));
    case "restart": {
      const w = rest.find((a) => a.startsWith("--wait="));
      const secs = w ? Number(w.slice(7)) : undefined;
      if (secs !== undefined && !(Number.isInteger(secs) && secs >= 0 && secs <= 86_400)) { console.error("--wait must be 0 to 86400 seconds"); return 1; }
      return restart(deps, { now: flag("--now"), ...(secs !== undefined ? { waitMs: secs * 1000 } : {}) });
    }
    case "logs": {
      const i = rest.indexOf("-n");
      const n = i >= 0 ? Number(rest[i + 1]) : undefined;
      if (n !== undefined && !(Number.isInteger(n) && n > 0)) { console.error("-n needs a number of lines"); return 1; }
      return logs(deps, { ...(n !== undefined ? { lines: n } : {}), follow: flag("-f") || flag("--follow") });
    }
    case "doctor": return flag("--vault-leaks") ? vaultLeaks(deps) : flag("--report") ? doctorReport(deps) : doctor(deps);
    case "watch": {
      { const no = serverStartRefusal(process.env); if (no !== undefined) { console.log(no); return 1; } }
      let stop = false;
      for (const sig of ["SIGTERM", "SIGINT"] as const) process.on(sig, () => { stop = true; });
      return watch(deps, { stopped: () => stop, ownFile: runningAsBinary() ? process.execPath : join(root, "packages/server/dist/cli/orcie.js") });
    }
    case "autostart": {
      const binDirs = ["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin", "/usr/sbin", "/sbin", dirname(process.execPath)];
      return autostart(deps, {
        platform: process.platform, home: homedir(), uid: process.getuid?.(), user: userInfo().username, tty: process.stdin.isTTY === true, launcher: launcherFrom(process.env, root),
        path: [...new Set(binDirs)].join(":"),
        ...(process.platform === "win32" ? { win: { sid: userSid(hostPlatform), node: process.execPath, root, tmp: tmpdir() } } : {}),
      }, rest);
    }
    case "recreate": {
      const name = rest.find((a) => !a.startsWith("-"));
      return recreate(deps, { ...(name !== undefined ? { agent: name } : {}), all: flag("--all"), now: flag("--now") });
    }
    case "provider": return providerCommand(deps, rest);
    case "public": return publicCommand(deps, rest);
    case "lan": return lanCommand(deps, rest);
    case "disconnect": return disconnect(deps);
    case "owner-password": return ownerPasswordCommand(deps, rest);
    case "images": return imagesCommand(deps, rest);
    case "browser-profile": return browserProfileCommand(deps, rest);
    case "disk-cleanup": return diskCleanupCommand(deps, rest);
    // #1538: the plugin author tools (plugin-store.md §4.1). They touch no Orcie data: only the author key and a plugin folder.
    case "plugin": return runPluginCli(rest, {
      // the launchers cd to the install folder first, and pass on where the command was typed
      home: homedir(), cwd: process.env["ORCIE_START_DIR"] || process.cwd(), out: (l) => console.log(l), err: (l) => console.error(l),
      run: (c, a, cwd) => { const r = spawnSync(c, a, { cwd, stdio: "inherit" }); return { status: r.error ? null : r.status }; },
    });
    // ORCIE_SERVER_KEY given: there is no key file of ours to offer.
    case "reset": {
      const binDirs = ["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin", "/usr/sbin", "/sbin", dirname(process.execPath)];
      return reset(deps, {
        // The cloud release, signed with this Orcie's own key, as Disconnect does (C1). Only reads what is there: never makes a
        // database or a key.
        deregister: async () => {
          if (!existsSync(join(dataDir, "orcie.db")) || !existsSync(join(dataDir, "peer-key.pem"))) return "none";
          const store = openSqliteCloud(dataDir);
          try {
            const id = store.registration()?.instanceId ?? store.pendingDelete();
            if (!id) return "none";
            const me = loadPeerIdentity(dataDir);
            const profile = parseCloudProfile(process.env); // D92: a self-hosted cloud's own URL, root and issuer
            const c = createCloudSignIn({ store, root: profile?.root ?? pinnedCloudRoot(), instanceKey: createPrivateKey(me.keyPem), instancePublic: me.publicKey,
              nowS: () => Math.floor(Date.now() / 1000), nowMs: () => Date.now(), ...(profile ? { base: profile.cloud, issuer: profile.cloud } : {}) });
            const r = await c.deregister(id, { freeName: true }); // the key goes with the data, so the name is freed, not held for it
            return r.result === "retry" ? { retry: r.reason } : r.result;
          } finally { store.close(); }
        },
        autostartOff: async () => {
          if ((process.platform !== "darwin" && process.platform !== "linux") || !existsSync(join(dataDir, "settings.json"))) return;
          await autostart(deps, { platform: process.platform, home: homedir(), uid: process.getuid?.(), user: userInfo().username, tty: process.stdin.isTTY === true, launcher: launcherFrom(process.env, root),
            path: [...new Set(binDirs)].join(":") }, ["off"]);
        },
        // Only the VM setup made (profile "orcie"); a default profile or Docker Desktop is never touched.
        deleteVm: async () => {
          const colima = deps.engineEnv ? findCommand(deps.engineEnv, "colima") : undefined;
          if (!colima) return "none";
          const l = await deps.run(colima, ["list", "--json"]);
          if (!l.stdout.split("\n").some((x) => { try { return (JSON.parse(x) as { name?: unknown }).name === COLIMA_PROFILE; } catch { return false; } })) return "none";
          return (await deps.run(colima, ["delete", COLIMA_PROFILE, "--force"])).code === 0 ? "deleted" : "failed";
        },
        ...(process.env["ORCIE_SERVER_KEY"] ? {} : { keyPath: defaultKeyPath() }),
      }, { yes: flag("--yes"), offline: flag("--offline") });
    }
    case "uninstall": if (flag("--server")) return serverUninstall(serverIo(), serverFlags()); return uninstall(deps, process.env["ORCIE_SERVER_KEY"] ? {} : { keyPath: defaultKeyPath() });
    default:
      console.log("Usage: setup [--fake|--docker] [--yes] [--port=N] | up | browser-profile [on|off|status] | disk-cleanup [on|off|status] | down | restart [--now] [--wait=SECONDS] | status | logs [-n N] [-f] | doctor [--report] | recreate <agent>|--all [--now] | public on <name> [--port=N]|off|status|link | lan on [--port=N] [--wait]|off|status|link | owner-password reset | autostart on|off|status | watch | provider list|signin claude [--paste]|signin openai [--browser]|signin openrouter|signin deepseek|remove claude|openai|openrouter|deepseek | images [list|prune] | plugin keygen|pack|publish | uninstall | reset [--offline]");
      return cmd === undefined || cmd === "help" ? 0 : 1;
  }
};
process.exit(await run());
