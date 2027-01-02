import { execFile } from "node:child_process";
import { findOnPath } from "./adapters/platform.js";
import { collapsingAudit } from "./adapters/audit-repeat.js";
import { openSqliteAudit } from "./adapters/sqlite-audit.js";
import { accessSync, constants as fsConstants, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { claudeProviderKeys, createClaudeProvider } from "./adapters/claude-provider.js";
import { createProviderCooldown, type ProviderCooldown } from "./adapters/model-proxy.js";
import { createLocalProvider } from "./adapters/local-provider.js";
import { createOpenAIProvider, openaiProviderKeys } from "./adapters/openai-provider.js";
import { createGeminiProvider, geminiProviderKeys } from "./adapters/gemini-provider.js";
import { hrProviderFor, registeredSignIn } from "./domain/hr-provider.js";
import { createDeepSeekProvider, deepseekProviderKeys } from "./adapters/deepseek-provider.js";
import { createOpenRouterProvider, openrouterProviderKeys } from "./adapters/openrouter-provider.js";
import { testOpenAIIssuer } from "./adapters/chatgpt-login.js";
import { FakeRuntime } from "./adapters/fake-runtime.js";
import { openFileCredentials } from "./adapters/file-credentials.js";
import { createImageBuilder } from "./provider-image-builder.js";
import type { ProviderImageBuilder } from "./domain/provider-setup.js";
import { cliExec, createDockerRuntime, enginePlan, loadEnvLabelKey } from "./adapters/docker-runtime.js";
import { sweepProbes } from "./adapters/docker-probe.js";
import { createVmHostBlock } from "./adapters/host-block-vm.js";
import { homedir, cpus, totalmem, networkInterfaces } from "node:os";
import { defaultPeerHost, type Ifaces } from "./domain/lan-net.js";
import { createAgentContainers } from "./domain/agent-containers.js";
import { createProviderRegistry } from "./domain/provider-registry.js";
import { createBetaDrops, type BetaDrops } from "./domain/beta-drops.js";
import { startServer, type ProviderKeys } from "./adapters/http/server.js";
import { HIRE_CAPS } from "./domain/hiring.js";
import { parseGitlabPaths } from "./domain/gitlab-token-check.js";
import { isCodeHost } from "@orcie/contract";
import { openColimaVm } from "./adapters/colima-vm.js";
import { acquireDataDirLock, DataDirLockedError, type DataDirLock } from "./adapters/data-dir-lock.js";
import { parseLocalCloud } from "./adapters/local-cloud.js";
import { parseTestMcpEgress } from "./adapters/test-mcp-egress.js";
import { parseTestPluginStore } from "./adapters/test-plugin-store.js";
import { parseCloudProfile } from "./adapters/cloud-profile.js";
import { currentVersion, installKind, parseCache, startUpdateChecks, updateInfo } from "./cli/update.js";
import { readCacheText, refreshInBackground } from "./cli/update-npm.js";
import { runningAsBinary } from "./cli/self-spawn.js";
import { imageContextOf } from "./cli/ops.js";
import { dockerPluginProcesses } from "./adapters/plugin-docker.js";
import { parseTestPluginHost } from "./adapters/plugin-host-test.js";

const env = process.env;
// A packaged release (RELEASE at the package root, written by scripts/package-release.sh) never runs with a test switch: test
// login, the test clock and the test hire caps stay development-only, however the server is started (QA, commander). By prefix,
// so a switch added later is covered too.
const releaseRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const testSwitches = Object.keys(env).filter((k) => k.startsWith("ORCIE_TEST_")).sort();
if (testSwitches.length > 0 && existsSync(join(releaseRoot, "RELEASE"))) {
  console.error(`orcie: not starting: ${testSwitches.join(", ")} ${testSwitches.length === 1 ? "is a test-only setting" : "are test-only settings"}, and this is a release build. Unset ${testSwitches.length === 1 ? "it" : "them"} and start again.`);
  process.exit(1);
}
const dataDir = resolve(env["ORCIE_DATA_DIR"] ?? ".data/local");
const workspaceId = env["ORCIE_WORKSPACE"] ?? "default";
// One server per data directory, taken before any database opens (D87).
mkdirSync(dataDir, { recursive: true });
let dataLock: DataDirLock;
try { dataLock = acquireDataDirLock(dataDir); } catch (e) {
  if (e instanceof DataDirLockedError) { console.error(`orcie: not starting: ${e.message}`); process.exit(1); }
  throw e;
}
process.on("exit", () => dataLock.release());

// ORCIE_AGENT_IMAGE turns on real agents: one container per agent on the Docker CLI, the Claude provider with the
// owner's subscription token. Without it the server keeps the fake provider (no Docker, no token), as CI does.
const image = env["ORCIE_AGENT_IMAGE"];
/** D121 head 4: the engine's own name (`docker info`), only to tell Docker Desktop on a Mac; undefined when Docker doesn't answer. */
const dockerOperatingSystemOnce = (): Promise<string | undefined> => new Promise((done) => {
  execFile("docker", ["info", "--format", "{{.OperatingSystem}}"], { timeout: 20_000, env: process.env }, (err, stdout) => done(err ? undefined : String(stdout).trim()));
});
/** QA on e4ed0592: asked a few times (Docker Desktop may still be starting at login); still nothing: undefined (enginePlan's safe side). */
const dockerOperatingSystem = async (): Promise<string | undefined> => {
  for (let i = 0; i < 6; i++) {
    const a = await dockerOperatingSystemOnce();
    if (a !== undefined && a !== "") return a;
    await new Promise((r) => setTimeout(r, 5_000));
  }
  return undefined;
};
/** Set below once the engine is known (only with real agents): whether every agent gets the host block. */
let hostBlockOn = false;
// e2e only (D49): ORCIE_TEST_OPENAI_ISSUER moves the ChatGPT sign-in's calls and refresh to a local fake issuer; ignored
// without test login. The link the owner is shown stays OpenAI's own.
const openaiIssuer = testOpenAIIssuer(env);
const issuerOpt = openaiIssuer ? { issuer: openaiIssuer } : {};
/** A disk size in whole GB from the environment (1 to 2000); anything else keeps the default. */
const diskGb = (v: string | undefined, dflt: number) => (v !== undefined && /^[0-9]{1,4}$/.test(v) && Number(v) >= 1 && Number(v) <= 2000 ? Number(v) : dflt);
let real: { providers: ReturnType<typeof createProviderRegistry>; containers: ReturnType<typeof createAgentContainers>; providerKeys: Record<string, ProviderKeys>; notSetUp?: string[]; buildProviderImage?: ProviderImageBuilder; localProvider: NonNullable<Parameters<typeof startServer>[0]["localProvider"]>; hostCooldown: ProviderCooldown; hostModelAudit: (agentId: string, detail: string, repeatKey?: string) => void; betaDrops: BetaDrops; plugins: { processes: ReturnType<typeof dockerPluginProcesses> } } | undefined;
if (image) {
  const credentials = openFileCredentials(dataDir, workspaceId);
  const uid = typeof process.getuid === "function" ? process.getuid() : undefined;
  const gid = typeof process.getgid === "function" ? process.getgid() : undefined;
  if (uid === 0 || gid === 0) {
    console.error("orcie: refusing to start agent containers as root. Run the server as a normal user (no sudo): agent containers run as the server's own user.");
    process.exit(1);
  }
  // The env label key stays in the data folder, never in a container: a restart reuses containers whose env is unchanged.
  // D48: Docker objects are named and labelled by this install's namespace (set by `orcie up`), not by the shared workspace
  // id, so two installs on one machine never touch each other's containers. Data stays keyed by the workspace id.
  const dockerNamespace = env["ORCIE_DOCKER_NAMESPACE"] ?? workspaceId;
  // The disk limit's attach, growth and copy-in are audited with the agent id only (lead); the audit handle comes below.
  let diskAudit: (e: { kind: string; agentId: string }) => void = () => undefined;
  // Lead: nothing privileged runs for an id that isn't an agent in the database; the store is the server's, so it is set there.
  let agentKnown: (agentId: string) => boolean = () => false;
  // D121: Docker Desktop (Windows, and head 4: macOS when `docker info` says so) has no AppArmor; there the browser sidecar is
  // held to the other checks alone. Fixed arguments, no shell; a Docker that doesn't answer counts as not Docker Desktop on a Mac
  // (then the AppArmor profile is still required, so the browser stays off rather than running with less).
  const plan = enginePlan(process.platform, process.platform === "darwin" ? await dockerOperatingSystem() : undefined);
  // Lead ruling 2026-12-17: on a Mac the host block runs for every agent unless Orcie's own Colima VM has its gateway rule, read
  // back from the VM at each agent start (never from a file written on an earlier boot). Docker Desktop, a shared Colima profile,
  // OrbStack and an engine that didn't answer have no such rule, so they are blocked per agent.
  const vmBlock = process.platform === "darwin" ? createVmHostBlock({
    env: { platform: "darwin", host: { cpus: cpus().length, memGiB: totalmem() / 1024 ** 3 }, home: homedir(), path: env["PATH"] ?? "", exists: existsSync },
    cask: false, interactive: false, yes: false, log: () => undefined, confirm: async () => false, sleep: (ms) => new Promise((r) => setTimeout(r, ms)), now: Date.now,
    run: (cmd, args, o) => new Promise((done) => { execFile(cmd, [...args], { timeout: o?.timeoutMs ?? 20_000, env: process.env }, (err, stdout, stderr) => done({ code: err ? (typeof (err as { code?: unknown }).code === "number" ? (err as { code: number }).code : 1) : 0, stdout: String(stdout), stderr: String(stderr) })); }),
  }) : undefined;
  const ownRule = vmBlock ? await vmBlock.skip() : false;
  const useBlock = plan.hostBlock || (process.platform === "darwin" && !ownRule);
  hostBlockOn = useBlock;
  if (process.platform === "darwin" && plan.unknown) console.log("orcie: Docker didn't say which engine it is; every agent is blocked from this computer before it starts, and agents' browsers need the AppArmor profile");
  else if (process.platform === "darwin" && plan.hostBlock) console.log("orcie: Docker Desktop: agents' browsers run without AppArmor, and every agent is blocked from this computer before it starts");
  const runtime = createDockerRuntime({ workspaceId: dockerNamespace, envKey: loadEnvLabelKey(dataDir), waitReady: {}, onDisk: (e) => diskAudit(e), agentKnown: (id) => agentKnown(id), browserAppArmor: plan.browserAppArmor,
    // D121: on Docker Desktop, every agent is blocked from the host (its 127.0.0.1 is where Orcie listens).
    // Head 3: after the rules, the helper checks that none of Orcie's ports answers from the agent's network.
    ...(plan.hostBlock || vmBlock ? { hostBlock: { image, ports: [env["ORCIE_PORT"] ?? 8088, env["ORCIE_PUBLIC_PORT"], env["ORCIE_PEER_PORT"] ?? 7792, env["ORCIE_EXTERNAL_PORT"] ?? 7790].filter((p) => p !== undefined).map(Number), ...(vmBlock ? vmBlock : {}) } } : {}) });
  // #176: one-shot probes that never started (a refused start, a server stopped mid-probe) are removed, not left `Created`.
  const swept = await sweepProbes(cliExec());
  if (swept) console.log(`orcie: removed ${swept} probe container${swept === 1 ? "" : "s"} that never started`);
  if (dockerNamespace !== workspaceId && runtime.removeLegacy) {
    const { removed, left } = await runtime.removeLegacy(workspaceId, dataDir);
    if (removed.length) console.log(`orcie: moved to this install's own container names (D48); removed old containers ${removed.join(", ")} (storage kept)`);
    for (const l of left) console.log(`orcie: left old container ${l.name} in place (D48): ${l.reason}. Check it, and remove it yourself if it is this install's.`);
  }
  // P1: OpenAI agents run the Codex image. Without ORCIE_CODEX_IMAGE (set by setup once it has built that image) the OpenAI
  // provider is not registered at all, so it is never offered.
  const codexImage = env["ORCIE_CODEX_IMAGE"];
  // D103: the same for Gemini: without ORCIE_GEMINI_IMAGE (set by setup once it has built the Gemini image) it is not registered.
  const geminiImage = env["ORCIE_GEMINI_IMAGE"];
  // Read at each start, so a provider whose image the page builds (#385) is added here without a restart.
  const images: Record<string, string> = { ...(codexImage ? { openai: codexImage } : {}), ...(geminiImage ? { gemini: geminiImage } : {}) };
  const containers = createAgentContainers({
    runtime, credentials, image, dataDir, images,
    // The browser sidecar (agent-browser B2): its image is built by setup next to the agent's; the seccomp profile ships here.
    browser: { image: env["ORCIE_BROWSER_IMAGE"] ?? "orcie-browser:1", seccompProfile: fileURLToPath(new URL("../../browser/seccomp/chromium.json", import.meta.url)) },
    // #642 slice 3: the connector sidecar's image; its egress proxy is the browser's (same image, one proxy per workspace).
    connectors: { image: env["ORCIE_CONNECTORS_IMAGE"] ?? "orcie-connectors:1", egressImage: env["ORCIE_BROWSER_IMAGE"] ?? "orcie-browser:1" },
    ...(uid !== undefined && gid !== undefined ? { user: `${uid}:${gid}` } : {}),
    // Set by `orcie up`: images labelled with another build are refused (an upgrade without setup).
    ...(env["ORCIE_BUILD"] ? { build: env["ORCIE_BUILD"] } : {}),
    // The disk limit (GAPS): on unless ORCIE_DISK_LIMIT=0; 40 GB for /data (owner 2027-01-02; was 20) and 2 GB for the browser profile (lead).
    knownAgents: (fn) => { agentKnown = fn; },
    ...(env["ORCIE_DISK_LIMIT"] === "0" ? {} : { disks: { dataGb: diskGb(env["ORCIE_DISK_GB"], 40), browserGb: diskGb(env["ORCIE_BROWSER_DISK_GB"], 2) } }),
  });
  const providers = createProviderRegistry();
  // D46: model calls go through the server, which audits each one (its own handle on the audit log; WAL, so it can share).
  const modelAudit = openSqliteAudit(dataDir, workspaceId);
  // #1007: a provider's 429s during one cooldown are one row with a count.
  const modelRows = collapsingAudit(modelAudit);
  const audited = (agentId: string, detail: string, repeatKey?: string) => modelRows({ kind: "model.call", agentId, detail }, repeatKey);
  diskAudit = (e) => modelAudit.record({ kind: e.kind, agentId: e.agentId, detail: "" }, new Date());
  // #1007 follow-up: one Claude cooldown per account, shared by the container agents and the host tunnel (the owner's sign-in, "").
  const claudeCooldown = createProviderCooldown();
  // [automapal-orcie-be-3] D46 betas amendment: an unknown beta is dropped, audited and told to the owner once per name per run (shown in `orcie status`).
  const betaDrops = createBetaDrops((agentId, detail) => modelAudit.record({ kind: "model.beta_dropped", agentId, detail }, new Date()));
  providers.register(createClaudeProvider({ runtime, credentials, accountOf: (id) => containers.accountOf?.(id), agentToken: containers.token, modelAudit: audited, betaDropped: betaDrops.dropped, cooldown: claudeCooldown, modelLog: (line) => console.log(line) }));
  // D59: the page's pasted-token sign-in for Claude (owner, CSRF and two-step gated in the server).
  const providerKeys: Record<string, ProviderKeys> = { claude: claudeProviderKeys(credentials) };
  // D112: OpenRouter agents run Claude Code in the Claude image, so it needs no image of its own; the owner's key is the sign-in.
  providers.register(createOpenRouterProvider({ runtime, credentials, accountOf: (id) => containers.accountOf?.(id), agentToken: containers.token, modelAudit: audited, modelLog: (line) => console.log(line) }));
  providerKeys["openrouter"] = openrouterProviderKeys(credentials);
  // D138: DeepSeek, the same way (the owner's own key, Claude Code in the Claude image).
  providers.register(createDeepSeekProvider({ runtime, credentials, accountOf: (id) => containers.accountOf?.(id), agentToken: containers.token, modelAudit: audited, modelLog: (line) => console.log(line) }));
  providerKeys["deepseek"] = deepseekProviderKeys(credentials);
  const addOpenAI = () => {
    // ChatGPT sign-in only, no API key (owner, request #7).
    providers.register(createOpenAIProvider({ runtime, credentials, accountOf: (id) => containers.accountOf?.(id), agentToken: containers.token, modelAudit: audited, modelLog: (line) => console.log(line), ...(openaiIssuer ? { modelUpstream: issuerOpt } : {}) }));
    providerKeys["openai"] = openaiProviderKeys(credentials, issuerOpt);
  };
  const addGemini = () => {
    // Google account sign-in only, no API key (owner, D103).
    providers.register(createGeminiProvider({ runtime, credentials, accountOf: (id) => containers.accountOf?.(id), agentToken: containers.token, modelAudit: audited, modelLog: (line) => console.log(line) }));
    providerKeys["gemini"] = geminiProviderKeys(credentials);
  };
  if (codexImage) addOpenAI();
  if (geminiImage) addGemini();
  // An install set up before Gemini (or with a failed Codex build) has no image for it: Settings says how to add it.
  const notSetUp = [...(codexImage ? [] : ["openai"]), ...(geminiImage ? [] : ["gemini"])];
  // #385: the page builds a missing provider's image; when it is built the provider is registered and its image added, live.
  const buildProviderImage = createImageBuilder({
    // #643 [automapal-orcie-be-4]: the single binary builds from the files it carries (it has no checkout).
    root: imageContextOf(env, resolve(dirname(fileURLToPath(import.meta.url)), "../../..")), dataDir, ...(env["ORCIE_BUILD"] ? { buildId: env["ORCIE_BUILD"] } : {}),
    onBuilt: (pid, img) => { if (providers.ids().includes(pid)) return; images[pid] = img; if (pid === "openai") addOpenAI(); else if (pid === "gemini") addGemini(); },
  });
  // #558: the local provider needs the store (accounts and endpoints), so the server builds it once that is open.
  const localProvider: NonNullable<Parameters<typeof startServer>[0]["localProvider"]> = (d) => createLocalProvider({ runtime, credentials, accountOf: d.accountOf, endpointOf: d.endpointOf, resolve: d.resolve, allModels: d.allModels, agentToken: containers.token, modelAudit: audited, modelLog: (line) => console.log(line) });
  // #1440 slice 6 [automapal-orcie-be-2]: plugins run as containers too, named by the same namespace; the server derives the
  // routes' hooks from this, so an approved, enabled plugin starts.
  real = { providers, containers, providerKeys, localProvider, hostCooldown: claudeCooldown, hostModelAudit: audited, betaDrops,
    plugins: { processes: dockerPluginProcesses({ workspaceId: dockerNamespace }) }, ...(notSetUp.length ? { notSetUp, buildProviderImage } : {}) };
}
// Without Docker (the e2e server), the test issuer adds OpenAI next to the fake provider so the Settings sign-in can be run
// end to end. Its turns never run there (no containers); only sign-in, refresh and sign-out are exercised.
const testOpenAI = !real && openaiIssuer ? (() => {
  const credentials = openFileCredentials(dataDir, workspaceId);
  return { provider: createOpenAIProvider({ runtime: new FakeRuntime(), credentials, agentToken: () => "", modelUpstream: issuerOpt }), keys: openaiProviderKeys(credentials, issuerOpt) };
})() : undefined;
// D59 on the e2e server (test login, no Docker): Claude is registered so the page's pasted-token sign-in and sign-out run end to
// end, with the token stored in this data folder's credentials like a real setup. No turn can run: the runtime is a fake with
// no containers and no agent ever has a token here, so a Claude turn fails closed with a notice instead of reaching anything.
// #1364 OAuth e2e: ORCIE_TEST_FAKE_CLAUDE=1 makes the scripted fake answer as Claude instead, so a turn can call connector tools.
const testFakeClaude = env["ORCIE_TEST_FAKE_CLAUDE"] === undefined ? false : (() => {
  if (env["ORCIE_TEST_LOGIN"] !== "1") throw new Error("ORCIE_TEST_FAKE_CLAUDE is a test-only setting and needs ORCIE_TEST_LOGIN=1");
  if (env["ORCIE_TEST_FAKE_CLAUDE"] !== "1") throw new Error("ORCIE_TEST_FAKE_CLAUDE must be 1");
  return true;
})();
const testClaude = !real && !testFakeClaude && env["ORCIE_TEST_LOGIN"] === "1" ? (() => {
  const credentials = openFileCredentials(dataDir, workspaceId);
  return { provider: createClaudeProvider({ runtime: new FakeRuntime(), credentials, agentToken: () => undefined }), keys: claudeProviderKeys(credentials) };
})() : undefined;
// Test-only hiring caps (ORCIE_TEST_MAX_AGENTS, ORCIE_TEST_HIRES_PER_HOUR): honoured only with ORCIE_TEST_LOGIN=1, so the shared e2e
// server is not capped by the sum of every spec's hires. Set without test login, start-up stops rather than run uncapped.
const testCap = (k: string) => {
  const v = env[k];
  if (v === undefined) return undefined;
  if (env["ORCIE_TEST_LOGIN"] !== "1") throw new Error(`${k} is a test-only setting and needs ORCIE_TEST_LOGIN=1`);
  if (!/^[1-9][0-9]{0,4}$/.test(v)) throw new Error(`${k} must be a whole number from 1 to 99999`);
  return Number(v);
};
// D101 gate e2e: ORCIE_TEST_LOCAL_CLOUD points this instance at a cloud and relay the test runs on loopback. Test login only;
// set without it, start-up stops (parseLocalCloud), as with the caps below.
const cloudProfile = parseCloudProfile(env);
const localCloud = parseLocalCloud(env["ORCIE_TEST_LOCAL_CLOUD"], env["ORCIE_TEST_LOGIN"] === "1");
// #1364 OAuth e2e: ORCIE_TEST_MCP_EGRESS sends the test's own .test hosts to its fake servers on loopback. Test login only.
const testMcpEgress = parseTestMcpEgress(env["ORCIE_TEST_MCP_EGRESS"], env["ORCIE_TEST_LOGIN"] === "1");
// #1538 e2e [automapal-orcie-be]: the plugin store's loopback mirror and Orcie counter-sign key, test login only.
const testPluginStore = parseTestPluginStore(env, env["ORCIE_TEST_LOGIN"] === "1");
// #1601 box 5 e2e [automapal-orcie-fe-2]: without Docker, plugin entries run as host `node` children (no sandbox). Test login only.
const testPluginHost = real ? undefined : parseTestPluginHost(env["ORCIE_TEST_PLUGIN_HOST"], env["ORCIE_TEST_LOGIN"] === "1");
const testMaxAgents = testCap("ORCIE_TEST_MAX_AGENTS"), testPerHour = testCap("ORCIE_TEST_HIRES_PER_HOUR");
// D98: ORCIE_TEST_PAIRING_POLL_MS (50-5000) speeds up the invite mailbox poll for the gate e2e. Test login only, like the caps above.
const testPairingPoll = (() => {
  const v = env["ORCIE_TEST_PAIRING_POLL_MS"];
  if (v === undefined) return undefined;
  if (env["ORCIE_TEST_LOGIN"] !== "1") throw new Error("ORCIE_TEST_PAIRING_POLL_MS is a test-only setting and needs ORCIE_TEST_LOGIN=1");
  if (!/^[0-9]{2,4}$/.test(v) || Number(v) < 50 || Number(v) > 5000) throw new Error("ORCIE_TEST_PAIRING_POLL_MS must be a whole number of milliseconds from 50 to 5000");
  return Number(v);
})();
// D128 slow-host e2e: ORCIE_TEST_ROOM_POST_DELAY_MS (1-120000) makes this host hold each room.post_result. Test login only.
const testRoomPostDelay = (() => {
  const v = env["ORCIE_TEST_ROOM_POST_DELAY_MS"];
  if (v === undefined) return undefined;
  if (env["ORCIE_TEST_LOGIN"] !== "1") throw new Error("ORCIE_TEST_ROOM_POST_DELAY_MS is a test-only setting and needs ORCIE_TEST_LOGIN=1");
  if (!/^[0-9]{1,6}$/.test(v) || Number(v) < 1 || Number(v) > 120000) throw new Error("ORCIE_TEST_ROOM_POST_DELAY_MS must be a whole number of milliseconds from 1 to 120000");
  return Number(v);
})();
// ORCIE_TEST_ROOM_POST_WINDOW_MS (1000-120000): how long this guest keeps its owner's post pending before it fails. Test login only.
const testRoomPostWindow = (() => {
  const v = env["ORCIE_TEST_ROOM_POST_WINDOW_MS"];
  if (v === undefined) return undefined;
  if (env["ORCIE_TEST_LOGIN"] !== "1") throw new Error("ORCIE_TEST_ROOM_POST_WINDOW_MS is a test-only setting and needs ORCIE_TEST_LOGIN=1");
  if (!/^[0-9]{4,6}$/.test(v) || Number(v) < 1000 || Number(v) > 120000) throw new Error("ORCIE_TEST_ROOM_POST_WINDOW_MS must be a whole number of milliseconds from 1000 to 120000");
  return Number(v);
})();
// ORCIE_TEST_BLOCK_FIRST_TURN=1 (G4's retry e2e): the fake provider's first turn after start-up waits for /api/test/release, so a
// spec can kill the server again during a retry. Test login only, like the caps above.
if (env["ORCIE_TEST_BLOCK_FIRST_TURN"] !== undefined && (env["ORCIE_TEST_LOGIN"] !== "1" || env["ORCIE_TEST_BLOCK_FIRST_TURN"] !== "1")) {
  throw new Error("ORCIE_TEST_BLOCK_FIRST_TURN is a test-only setting: it must be 1 and needs ORCIE_TEST_LOGIN=1");
}
// D62: the browser sidecars' idle stop (minutes) and how many may run at once; a bad value keeps the default.
const posInt = (v: string | undefined, max: number) => (v !== undefined && /^[0-9]{1,4}$/.test(v) && Number(v) >= 1 && Number(v) <= max ? Number(v) : undefined);
const browserIdleMin = posInt(env["ORCIE_BROWSER_IDLE_MIN"], 1440), browserMax = posInt(env["ORCIE_BROWSER_MAX"], 64);
// D114: host agents need tmux and Claude Code on this Mac. Found on the PATH (or ORCIE_TMUX / ORCIE_CLAUDE_BIN); absent, the
// switch still shows, and a host agent's turn says its session can't start. Never in server mode (D117) or without Docker agents.
// (audit N1: the one PATH lookup, so a ;-separated Windows PATH and PATHEXT endings are read right too)
const onPath = (name: string): string | undefined => findOnPath(name, { os: process.platform, path: env["PATH"] ?? "", pathext: env["PATHEXT"],
  exists: (p) => { try { accessSync(p, process.platform === "win32" ? fsConstants.F_OK : fsConstants.X_OK); return true; } catch { return false; } } });
const hostTmux = env["ORCIE_TMUX"] ?? onPath("tmux"), hostClaude = env["ORCIE_CLAUDE_BIN"] ?? onPath("claude");
const hostAgents = real && process.platform === "darwin" && env["ORCIE_SERVER_MODE"] !== "1" && hostTmux && hostClaude ? { tmux: hostTmux, claude: hostClaude, node: process.execPath, ...(runningAsBinary() ? { nodeArgs: ["__hook"] } : {}) } : undefined;
// D121: the daily update check, for npm and brew installs (cli/update.ts). The server reads the cache the CLI also uses and,
// when it is a day old, starts the same detached refresh; `GET /api/update` tells the owner. ORCIE_NO_UPDATE_CHECK=1: off.
const updateKind = installKind({ root: releaseRoot, exists: existsSync, read: (p) => { try { return readFileSync(p, "utf8"); } catch { return undefined; } }, serverEnv: env["ORCIE_SERVER_ENV_FILE"] ?? "/etc/orcie/orcie.env" });
const updateCurrent = currentVersion((p) => { try { return readFileSync(p, "utf8"); } catch { return undefined; } }, releaseRoot);
const updateOff = env["ORCIE_NO_UPDATE_CHECK"] === "1";
const stopUpdateChecks = startUpdateChecks({
  kind: updateKind, disabled: updateOff, cache: () => parseCache(readCacheText(dataDir)), now: Date.now,
  refresh: () => refreshInBackground(dataDir, join(releaseRoot, "packages/server/dist/cli/update-check.js")),
  every: (fn, ms) => { const t = setInterval(fn, ms); t.unref(); return () => clearInterval(t); },
});
// D138c: HR is first created on the first signed-in provider (Claude, then DeepSeek); an HR that already exists keeps its own.
// #1001: only registered providers count (a stored OpenAI sign-in without the Codex image would stop the server starting).
const hrStart = real ? hrProviderFor(registeredSignIn(real.providers.ids(), (id) => openFileCredentials(dataDir, workspaceId).get("provider", id) !== undefined), env["ORCIE_MODEL"] ?? "sonnet") : { providerId: "fake", model: "fake" };
// Owner #1674: a self-hosted GitLab under a sub-path (https://host/gitlab), as host=/path pairs. A bad value stops the start.
const gitlabPaths = parseGitlabPaths(env["ORCIE_GITLAB_PATHS"], isCodeHost);
const server = await startServer({
  ...(gitlabPaths.size ? { gitlabPaths } : {}),
  ...(real ? { localProvider: real.localProvider, betaDrops: real.betaDrops } : {}),
  onStopRequest: () => stop(),
  // D121 head 4: the same condition that turns the runtime's host block on, so doctor reports it.
  ...(hostBlockOn && image ? { hostBlock: true } : {}),
  updateInfo: () => updateInfo(updateKind, updateCurrent, parseCache(readCacheText(dataDir)), updateOff),
  ...(hostAgents ? { hostAgents } : {}),
  ...(env["ORCIE_SERVER_MODE"] === "1" ? { serverMode: true } : {}),
  ...(browserIdleMin !== undefined ? { browserIdleMs: browserIdleMin * 60_000 } : {}),
  ...(browserMax !== undefined ? { browserMax } : {}),
  port: Number(env["ORCIE_PORT"] ?? 8088),
  host: env["ORCIE_HOST"] ?? "127.0.0.1",
  workspaceId,
  dataDir,
  ...(real ?? {}),
  // D75/D79: Settings -> Docker VM reads and resizes Orcie's own Colima profile; on a Mac with agents in Docker only.
  ...(real && process.platform === "darwin" ? { vm: openColimaVm() } : {}),
  ...(testOpenAI || testClaude ? {
    testProviders: [...(testClaude ? [testClaude.provider] : []), ...(testOpenAI ? [testOpenAI.provider] : [])],
    providerKeys: { ...(testClaude ? { claude: testClaude.keys } : {}), ...(testOpenAI ? { openai: testOpenAI.keys } : {}) },
  } : {}),
  // ORCIE_HR=1 (set by `orcie up`): the platform starts with its HR agent, on Claude in Docker mode and on the fake provider otherwise (D33).
  // Docker mode starts with HR only (lead's decision); the owner hires everyone else through HR or the form.
  ...(env["ORCIE_HR"] === "1" ? { hrProviderId: hrStart.providerId, ...(real ? { hrModel: hrStart.model } : {}) } : {}),
  ...(env["ORCIE_WEB_DIR"] ? { webDir: resolve(env["ORCIE_WEB_DIR"]) } : {}),
  testLogin: env["ORCIE_TEST_LOGIN"] === "1",
  ...(localCloud ? { localCloud } : {}),
  ...(testMcpEgress ? { testMcpEgress } : {}),
  ...(testPluginStore ? { testPluginStore } : {}),
  ...(testPluginHost ? { plugins: { processes: testPluginHost } } : {}),
  ...(testFakeClaude ? { testFakeClaude } : {}),
  ...(cloudProfile ? { cloudProfile } : {}),
  ...(testPairingPoll !== undefined ? { pairingPollMs: testPairingPoll } : {}),
  ...(testRoomPostWindow !== undefined ? { roomPostTimeoutMs: () => testRoomPostWindow } : {}),
  ...(testRoomPostDelay !== undefined ? { roomPostAnswerDelayMs: testRoomPostDelay } : {}),
  ...(env["ORCIE_TEST_BLOCK_FIRST_TURN"] === "1" ? { fakeBlockFirstTurn: true } : {}),
  ...(testMaxAgents !== undefined || testPerHour !== undefined ? { hireCaps: { ...HIRE_CAPS, ...(testMaxAgents !== undefined ? { maxAgents: testMaxAgents } : {}), ...(testPerHour !== undefined ? { perHour: testPerHour } : {}) } } : {}),
  publicMode: env["ORCIE_PUBLIC_MODE"] === "1",
  // #1470: `orcie disk-cleanup off` (or ORCIE_DISK_CLEANUP=off in a server install's env file) skips the agents' weekly disk cleanup.
  ...(env["ORCIE_DISK_CLEANUP"] === "off" ? { diskCleanup: false } : {}),
  // L2.5: the public name and the loopback port a tunnel points at; both or neither (the server refuses one without the other).
  ...(env["ORCIE_PUBLIC_HOST"] ? { publicHost: env["ORCIE_PUBLIC_HOST"] } : {}),
  ...(env["ORCIE_PUBLIC_PORT"] ? { publicPort: Number(env["ORCIE_PUBLIC_PORT"]) } : {}),
  // D136: home-network access, only with the port `orcie lan on` saved.
  ...(env["ORCIE_LAN_PORT"] && Number.isInteger(Number(env["ORCIE_LAN_PORT"])) ? { lan: { on: true, port: Number(env["ORCIE_LAN_PORT"]) } } : {}),
  // D144: TLS on the home network's port once the cloud has issued the certificate for `<cloud name>.lan.…`; the server's own key and the chain live in <data>/lan-tls.
  lanTls: { dir: join(dataDir, "lan-tls"), twoStep: env["ORCIE_LAN_TLS_TWOSTEP"] === "required" ? "required" as const : "skip" as const },
  // D107: the Tailscale listener, only with the port and tailnet name `orcie public tailscale on` saved (the server refuses a bad name).
  ...(env["ORCIE_TAILSCALE_PORT"] && Number.isInteger(Number(env["ORCIE_TAILSCALE_PORT"])) && env["ORCIE_TAILSCALE_NAME"]
    ? { tailscale: { on: true, port: Number(env["ORCIE_TAILSCALE_PORT"]), name: env["ORCIE_TAILSCALE_NAME"] } } : {}),
  // L2.3: member posting is off unless this is 1; each person also needs the owner's can-send grant.
  // Owner 2FA (spec 04 section 2): required once enrolled, or from the start with ORCIE_REQUIRE_2FA=1.
  require2fa: env["ORCIE_REQUIRE_2FA"] === "1",
  // Optional pre-seed for setups without a screen: the first Google sign-in with this verified email becomes the owner (L2.2).
  ...(env["ORCIE_OWNER_EMAIL"] ? { ownerEmail: env["ORCIE_OWNER_EMAIL"] } : {}),
  ...(env["ORCIE_SERVER_KEY"] ? { serverKey: env["ORCIE_SERVER_KEY"] } : {}),
  repoDir: resolve(dirname(fileURLToPath(import.meta.url)), "../../.."),
  // External agents' listener (spec 07.5): loopback by default; a private-network address to reach it from other machines. "off" disables it.
  // Peer listener for direct pairing (C2, D44): same rules; "off" disables it. It opens only while a code waits or a pairing exists.
  ...(env["ORCIE_PEER_HOST"] === "off" ? {} : { peer: { host: defaultPeerHost(env, networkInterfaces() as Ifaces), port: Number(env["ORCIE_PEER_PORT"] ?? 7792) } }),
  ...(env["ORCIE_INSTANCE_NAME"] ? { instanceName: env["ORCIE_INSTANCE_NAME"] } : {}),
  ...(env["ORCIE_EXTERNAL_HOST"] === "off" ? {} : { external: { host: env["ORCIE_EXTERNAL_HOST"] ?? "127.0.0.1", port: Number(env["ORCIE_EXTERNAL_PORT"] ?? 7790) } }),
});
console.log(`orcie listening on ${server.url}`);
if (server.externalUrl) console.log(`external agents connect to ${server.externalUrl}`);
// A usable sign-in link goes only to a terminal that started the server itself. When stdout is a file (`orcie up` writes
// server.log), anyone who can read that file within 10 minutes could sign in as the owner (QA, 2026-12-05): the log gets the
// event only, and `orcie up` / `orcie signin` fetch a link of their own with the service token and print it to their terminal.
if (process.stdout.isTTY) console.log(`Open this one-time sign-in link in your browser (valid for 10 minutes, works once, this machine only):\n${server.newSignInLink()}`);
else console.log("sign-in: no link written to this log; run `orcie signin` for a one-time link");
const stop = () => { stopUpdateChecks(); void server.stop().then(() => process.exit(0)); };
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
