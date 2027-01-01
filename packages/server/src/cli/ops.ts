// The operator commands (spec 09.1): setup, up, down, status, provider. All side effects go through `Deps`, so the flows are
// tested with fakes and the real wiring in orcie.ts stays thin. Nothing here uses sudo. Only `uninstall` and `images prune`
// delete anything, and only after the owner says yes to each step.
import { NO_LAN_INTERFACE } from "../domain/lan-net.js";
import { mirrorBuildArgs, type mirrorsFromEnv } from "./mirrors.js";
import { createHash } from "node:crypto";
import { uptime } from "node:os";
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join, relative, isAbsolute, resolve } from "node:path";
import { ContainersLeftRunning, type ContainerRuntime, type CredentialStore } from "../ports.js";
import { ensureEngine, findCommand, offer, type EngineEnv, type EngineIo } from "./engine.js";
import { consentQuestion, currentVm, hardenVm, readConsent, readVmHardening, unloadShared, writeConsent } from "./vm-harden.js";
import { findTailscale } from "../adapters/tailscale-cli.js";
import { funnelReaches, pointsHere, proxyPort, TAILSCALE_NAME_RE } from "../domain/tailscale.js";

export interface Settings {
  readonly version: 1;
  readonly port: number;
  /** "docker": real agents in containers on the Claude provider. "fake": the scripted provider, no Docker, no token (CI, trial runs). */
  readonly mode: "docker" | "fake";
  readonly image: string;
  readonly model: string;
  /**
   * D48: this install's Docker namespace (container names, the workspace label, the browser network, stopAll's scope). A hash
   * of the data folder, kept here once made, so two installs on one machine never touch each other's containers.
   */
  readonly dockerNamespace?: string;
  /** P1: the Codex agent image, once setup has built it. Only then does the server offer OpenAI (ORCIE_CODEX_IMAGE). */
  readonly codexImage?: string;
  /** D103: the Gemini agent image, once setup has built it. Only then does the server offer Gemini (ORCIE_GEMINI_IMAGE). */
  readonly geminiImage?: string;
  /**
   * An optional image `up` tried to add for a build and could not (a setup from before that provider existed): it is not tried
   * again on every `up` of the same build. Setup always tries again.
   */
  readonly triedImages?: { readonly codex?: string; readonly gemini?: string };
  /** #385 item 1 [automapal-orcie-fe-3]: this Orcie's name, asked up front by the first setup (ORCIE_INSTANCE_NAME; the cloud link uses it). */
  readonly name?: string;
  /** L2.5: the public name (`orcie public on`) and the loopback port its tunnel points at. Both or neither. */
  readonly publicHost?: string;
  readonly publicPort?: number;
  /** D136: the home-network listener's port, once `orcie lan on` has chosen it. Absent: off. */
  readonly lanPort?: number;
  /** D107: the loopback port `tailscale serve` proxies to, and the tailnet name; both set by `orcie public tailscale on`. */
  readonly tailscalePort?: number;
  readonly tailscaleName?: string;
  /** #1470: false after `orcie disk-cleanup off`: the weekly cleanup of the agents' disks is skipped (the 85% notice stays). [automapal-orcie-be-3] */
  readonly diskCleanup?: boolean;
}

export interface Deps {
  /** The checkout this stack runs from; the server always starts from here, whatever the shell's folder is. */
  readonly root: string;
  /** An installed release package: already built, so setup builds only the agent image. */
  readonly prebuilt?: boolean;
  /**
   * #643 [automapal-orcie-be-4]: the folder images are built in (the Dockerfiles and what they COPY), when it isn't root: the
   * single binary's, which it writes from its assets (imageContextOf). Absent: root.
   */
  readonly imageContext?: string;
  /**
   * [automapal-orcie-be-3] #1188 QA note 2: ORCIE_IMAGE_CONTEXT as set, even when imageContextOf ignored it (no Dockerfile there),
   * so the single binary's "can't build" names that folder rather than root.
   */
  readonly imageContextSet?: string;
  /** A release built for tests (a TEST-BUILD file beside RELEASE, or a single binary with a `test-build` asset): only such a
   *  release may run fake mode (QA, D86). */
  readonly testBuild?: boolean;
  readonly dataDir: string;
  readonly workspaceId: string;
  /** #192: a named second stack (`--stack=<name>`); its ports come from here and `reset` removes only its own. */
  readonly stack?: { readonly name: string; readonly port: number; readonly peerPort: number };
  readonly log: (line: string) => void;
  readonly ask: (question: string, fallback: string) => Promise<string>;
  readonly confirm: (question: string, fallback: boolean) => Promise<boolean>;
  /** A person is at a terminal (stdin and stdout are TTYs). `uninstall` refuses to run without one. */
  readonly interactive?: boolean;
  /** The user's home folder (tests give a fake one); uninstall never deletes it, an ancestor of it, or `/`. */
  readonly home?: string;
  readonly run: (cmd: string, args: readonly string[], opts?: { cwd?: string; inherit?: boolean; timeoutMs?: number }) => Promise<{ code: number; stdout: string; stderr: string }>;
  readonly portFree: (port: number) => Promise<boolean>;
  /** `timeoutMs`: longer than the default 2 s (#233: the watchdog's health check gives a loaded machine more time). */
  readonly get: (url: string, headers?: Record<string, string>, o?: { timeoutMs?: number }) => Promise<{ status: number; body: unknown } | undefined>;
  /** `json`: a JSON body; `timeoutMs`: longer than the default 2 s, for a call that starts containers. */
  readonly post: (url: string, headers?: Record<string, string>, o?: { json?: unknown; timeoutMs?: number }) => Promise<{ status: number; body: unknown } | undefined>;
  readonly spawnServer: (env: Record<string, string>) => number;
  /** D117: a reason this process may not start the server (a server install lets only its system unit do it). */
  readonly mayNotStart?: () => string | undefined;
  readonly alive: (pid: number) => boolean;
  readonly signal: (pid: number, sig: "SIGTERM" | "SIGKILL") => void;
  /** Windows audit B6: starts a program detached and hidden without waiting (Docker Desktop). */
  readonly startDetached?: (cmd: string, args: readonly string[]) => void;
  /** Windows audit B3: on win32 `down` never sends SIGTERM (it would end the server at once); unset counts as POSIX. */
  readonly os?: NodeJS.Platform;
  /** D107: the `tailscale` binary (tests give a fake one); unset finds it on PATH or in the macOS app. */
  readonly tailscaleBin?: () => string | undefined;
  readonly sleep: (ms: number) => Promise<void>;
  /** D142: a server install (ORCIE_SERVER_MODE=1): the system unit starts the server, a moment after `systemctl restart` returns. */
  readonly serverMode?: boolean;
  readonly nodeVersion: string;
  /** Lead #200: the single binary (#643) carries its own Node.js, so setup and doctor don't check its version. */
  readonly ownNode?: boolean;
  /** #643 step 2: the single binary, which carries the server's scripts itself: no packages/server/dist on disk to find or build. */
  readonly bundled?: boolean;
  /** The npm next to Node.js, when known. Used by doctor for bundled Linux releases. */
  readonly npmBin?: string;
  readonly credentials: CredentialStore;
  readonly runtime: ContainerRuntime;
  /** `paste`: skip the Claude tool and ask for the token directly. */
  readonly signInClaude: (paste?: boolean) => Promise<void>;
  /** C1: this Orcie's active name at the Automapal cloud, if it holds one. Only reads: never creates a database (D97 status line). */
  readonly cloudName?: () => string | undefined;
  /** D97(a): the installed certificate for this Orcie's address, if any (read from the file beside the server key). */
  readonly cloudCert?: () => { fingerprint: string; notAfter: string } | undefined;
  /** Which Orcie this is: "<version>+<commit>" for a release (RELEASE), "dev+<commit>" for a clone. Images are labelled with it. */
  readonly buildId?: string;
  /** P1: asks for an OpenAI API key (hidden), checks it with OpenAI and stores it. API keys only (request #7). */
  /** D49: the ChatGPT sign-in by device code; `browser` (the CLI's --browser) uses the callback flow on this machine instead. */
  readonly signInOpenAI?: (browser?: boolean) => Promise<void>;
  /** D103: the Google sign-in for Gemini: shows the link, asks for the code Google displays, stores the account's tokens. */
  readonly signInGemini?: () => Promise<void>;
  /** D112: asks for the OpenRouter key (never from the command line) and stores it. */
  readonly signInOpenRouter?: () => Promise<void>;
  /** D138: asks for the DeepSeek key (never from the command line) and stores it. */
  readonly signInDeepSeek?: () => Promise<void>;
  /** D79: this machine, for starting Orcie's engine (Docker). Absent (tests): nothing is found on disk, and `docker` is run by name. */
  readonly engineEnv?: EngineEnv;
  /** D139(c): the image builds' mirrors (mirrors.ts's mirrorsFromEnv); undefined: none. A malformed one stops every build. */
  readonly mirrors?: ReturnType<typeof mirrorsFromEnv>;
  /** Milliseconds, for the times setup prints. */
  readonly now?: () => number;
  /**
   * Owner #581: where this release's prebuilt images are published (`ghcr.io/automapal`); setup pulls them instead of building.
   * Undefined: always build here (a clone, mirrors set, or ORCIE_IMAGE_REGISTRY=off).
   */
  readonly imageRegistry?: string;
  /** Why `imageRegistry` is undefined (imageRegistryOf), so the single binary can name the cause. Undefined: none is set. */
  readonly noRegistry?: NoRegistry;
}

/** [automapal-orcie-be-2] Why a release has no image registry: each says something different to the single binary's owner. */
export type NoRegistry =
  | { readonly why: "off" }
  | { readonly why: "invalid"; readonly value: string }
  | { readonly why: "test-build" }
  | { readonly why: "mirrors"; readonly vars: readonly string[] };

const MIRROR_VARS = ["ORCIE_NODE_IMAGE", "ORCIE_NPM_REGISTRY", "ORCIE_APT_MIRROR", "ORCIE_PROTOC_BASE", "ORCIE_FFMPEG_BASE", "ORCIE_WHISPER_SRC_BASE", "ORCIE_WHISPER_BASE"] as const;

/**
 * Owner #581: a release pulls its prebuilt images; ORCIE_IMAGE_REGISTRY moves it, `off` (or any mirror setting) builds here.
 * `release`: RELEASE is present; `testBuild`: TEST-BUILD is (a test build has no published images). A clone gets neither field.
 */
export function imageRegistryOf(env: NodeJS.ProcessEnv, release: boolean, testBuild: boolean): { imageRegistry?: string; noRegistry?: NoRegistry } {
  const v = env.ORCIE_IMAGE_REGISTRY?.trim();
  if (v === "off") return { noRegistry: { why: "off" } };
  if (v) return /^[a-z0-9.-]+(:[0-9]+)?(\/[a-z0-9._-]+)*$/.test(v) ? { imageRegistry: v.replace(/\/+$/, "") } : { noRegistry: { why: "invalid", value: v } };
  if (!release) return {};
  if (testBuild) return { noRegistry: { why: "test-build" } };
  const vars = MIRROR_VARS.filter((k) => env[k]);
  return vars.length > 0 ? { noRegistry: { why: "mirrors", vars } } : { imageRegistry: "ghcr.io/automapal" };
}

/** The single binary's reason, when it has no registry to pull `tag` from. */
function noRegistryText(d: Deps, tag: string): string {
  const cant = "and this install (the single binary) can't build images itself.";
  const n = d.noRegistry;
  if (d.imageRegistry && !d.buildId) return `There's no prebuilt ${tag} for this package (it has no release build id), ${cant}`; // lead #372 (#1149)'s text
  if (!n) return `Couldn't pull the prebuilt ${tag}: no image registry is set (ORCIE_IMAGE_REGISTRY), ${cant}`;
  switch (n.why) {
    case "off": return `Couldn't pull the prebuilt ${tag}: ORCIE_IMAGE_REGISTRY=off turns pulling off, ${cant} Unset ORCIE_IMAGE_REGISTRY, then run setup again.`;
    case "invalid": return `Couldn't pull the prebuilt ${tag}: ORCIE_IMAGE_REGISTRY (${JSON.stringify(n.value)}) isn't a registry address like ghcr.io/automapal, ${cant} Fix or unset it, then run setup again.`;
    case "test-build": return `Couldn't pull the prebuilt ${tag}: this is a test build (TEST-BUILD), which has no published images, ${cant} Set ORCIE_IMAGE_REGISTRY to a registry that has this build's images, or use a clone.`;
    case "mirrors": return `Couldn't pull the prebuilt ${tag}: a mirror setting (${n.vars.join(", ")}) means build here instead of pulling, ${cant} Unset it (or set ORCIE_IMAGE_REGISTRY), then run setup again.`;
  }
}

const NO_ENGINE_ENV: EngineEnv = { platform: "other", host: { cpus: 4, memGiB: 16 }, home: "/nonexistent", path: "", exists: () => false };
/** The engine step's view of `Deps`. */
export const engineIo = (d: Deps, yes: boolean): EngineIo => ({
  env: d.engineEnv ?? NO_ENGINE_ENV, cask: d.prebuilt === true, interactive: d.interactive === true, yes,
  run: d.run, log: d.log, confirm: d.confirm, sleep: d.sleep, now: d.now ?? Date.now,
  ...(d.startDetached ? { start: d.startDetached } : {}),
});

export const DEFAULT_PORT = 8088;
export const DEFAULT_IMAGE = "orcie-agent:1"; // the default agent image as settings record it (D48: the tag is by build)
/** The browser sidecar's image (agent-browser B2), built next to the agent's; used only for agents with their browser on. */
export const BROWSER_IMAGE = "orcie-browser:1";
export const CODEX_IMAGE = "orcie-agent-codex:1";
export const GEMINI_IMAGE = "orcie-agent-gemini:1";

/**
 * D48: images are tagged by build, not by install (`orcie-agent:<tag>`), so installs on one build share them and installs on
 * different builds never relabel each other's. The tag is the build id with `+` as `-` (a Docker tag can't hold `+`); the
 * full id stays in the D47 label. Without a build id, the old `:1` tags.
 */
export function imageTag(buildId: string | undefined): string {
  if (!buildId) return "1";
  const t = buildId.replace(/\+/g, "-").replace(/[^A-Za-z0-9_.-]/g, "_").slice(0, 128);
  return /^[A-Za-z0-9_]/.test(t) ? t : `b${t.slice(0, 127)}`;
}
export interface Images { readonly agent: string; readonly browser: string; readonly codex: string; readonly gemini: string; readonly connectors: string }
/** How to reinstall this install: Homebrew on a Mac, install.sh on Linux (with sudo for the system service). [automapal-orcie-be-4] */
export function reinstallLine(d: Pick<Deps, "engineEnv" | "serverMode">): string {
  if ((d.engineEnv?.platform ?? process.platform) === "darwin") return "Reinstall Orcie (brew reinstall --cask automapal/tap/orcie).";
  return `Reinstall Orcie (${d.serverMode === true ? REINSTALL : REINSTALL.replace(" | sudo sh", " | sh")}).`;
}
export const imagesFor = (buildId: string | undefined): Images => {
  const t = imageTag(buildId);
  return { agent: `orcie-agent:${t}`, browser: `orcie-browser:${t}`, codex: `orcie-agent-codex:${t}`, gemini: `orcie-agent-gemini:${t}`, connectors: `orcie-connectors:${t}` };
};
/** A settings image of ours (any `orcie-agent:` tag) means "this build's"; anything else is the owner's own image, used as is. */
const agentImageOf = (s: Settings, img: Images) => (s.image.startsWith("orcie-agent:") ? img.agent : s.image);

/** D48: a short id for this install's Docker objects, from its data folder's real path. */
export function namespaceFor(dataDir: string, os: NodeJS.Platform | string = process.platform): string {
  // Windows paths are case-insensitive: C:\Work\Box and c:\work\box are one folder, so one namespace (audit N9).
  const p = canonicalPath(dataDir);
  return createHash("sha256").update(os === "win32" ? p.toLowerCase() : p).digest("hex").slice(0, 12);
}
/**
 * One spelling of a path whether or not it exists yet: the real path of its nearest existing folder, plus the rest as given.
 * Without it a folder not made yet hashed as typed and the same folder later as its real path; on macOS the temp and home
 * folders sit behind symlinks (/var -> /private/var), so `setup` and a later read got two namespaces for one data folder.
 */
export function canonicalPath(p: string): string {
  const rest: string[] = [];
  let cur = resolve(p);
  for (;;) {
    try { return join(realpathSync(cur), ...rest.reverse()); } catch { /* not there yet: try its parent */ }
    const up = resolve(cur, "..");
    if (up === cur) return resolve(p);
    rest.push(basename(cur));
    cur = up;
  }
}
/** The label every image setup builds carries: the build it came from. `up` and the server refuse an image from another build. */
export { IMAGE_BUILD_LABEL } from "../domain/agent-containers.js";
import { IMAGE_BUILD_LABEL } from "../domain/agent-containers.js";
import { REINSTALL } from "./server-install.js";
import { runConnect } from "./connect-core.js";

/** The build label of a local image, or undefined (no such image, no label, Docker unreachable). */
export async function imageBuild(d: Deps, image: string): Promise<string | undefined> {
  const r = await d.run("docker", ["image", "inspect", "--format", `{{ index .Config.Labels "${IMAGE_BUILD_LABEL}" }}`, image]);
  const v = r.code === 0 ? r.stdout.trim() : "";
  return v && v !== "<no value>" ? v : undefined;
}

/**
 * #643 [automapal-orcie-be-4]: where the images are built from. The single binary has no checkout beside it: it writes the build
 * files it carries to a cache folder and names it in ORCIE_IMAGE_CONTEXT (tools/sea-launcher.cjs). Anywhere else, root.
 */
export function imageContextOf(env: NodeJS.ProcessEnv, root: string, exists: (p: string) => boolean = existsSync): string {
  const c = env["ORCIE_IMAGE_CONTEXT"];
  return c && exists(join(c, "packages/agent/Dockerfile")) ? c : root;
}

/**
 * Owner #579/#581: one image for this build, the fastest way there is. An image already here with this build's label is kept
 * (a second setup, or `up` after a failed start, builds nothing). Else a release pulls its prebuilt image from `d.imageRegistry`
 * and keeps it only when its label is this build (the server refuses others anyway). Else it builds here, as before.
 * Lead #370/#375 [automapal-orcie-be-4]: the single binary (`d.bundled`) builds in `d.imageContext` when it has one (its assets,
 * ORCIE_IMAGE_CONTEXT); when that folder has no `file` either, it says plainly the prebuilt image couldn't be pulled instead of
 * running a `docker build` that fails on Docker's lstat error.
 * `how`: what happened, for the log and tests.
 */
export async function obtainImage(d: Deps, file: string, tag: string, label: readonly string[]): Promise<{ ok: boolean; how: "kept" | "pulled" | "built" | "failed" }> {
  if (d.buildId && (await imageBuild(d, tag)) === d.buildId) return { ok: true, how: "kept" };
  const cantBuild = d.bundled === true && !existsSync(join(d.imageContext ?? d.root, file));
  if (d.buildId && d.imageRegistry) {
    const remote = `${d.imageRegistry}/${tag}`;
    d.log(`Downloading ${tag} (prebuilt for this release)...`);
    const p = await d.run("docker", ["pull", remote], { inherit: true });
    if (p.code === 0 && (await imageBuild(d, remote)) === d.buildId && (await d.run("docker", ["tag", remote, tag])).code === 0) {
      await d.run("docker", ["image", "rm", remote]); // only the registry name; the image stays under `tag`
      return { ok: true, how: "pulled" };
    }
    if (!cantBuild) d.log(`The prebuilt ${tag} isn't available; building it here instead (this takes a few minutes).`);
  }
  if (cantBuild) {
    if (d.imageContextSet && !existsSync(join(d.imageContextSet, file))) {
      d.log(`ORCIE_IMAGE_CONTEXT is ${d.imageContextSet}, which has no ${file}, so there are no image build files to build ${tag} from. Unset ORCIE_IMAGE_CONTEXT (the binary then writes its own) or point it at a folder that has ${file}.`);
    }
    d.log(d.buildId && d.imageRegistry
      ? `Couldn't pull the prebuilt ${tag} from ${d.imageRegistry}, and this install (the single binary) can't build images itself. Check that this machine can reach ${d.imageRegistry}, then run setup again.`
      : noRegistryText(d, tag));
    return { ok: false, how: "failed" };
  }
  const r = await d.run("docker", ["build", "-f", file, "-t", tag, ...label, "."], { cwd: d.imageContext ?? d.root, inherit: true });
  return r.code === 0 ? { ok: true, how: "built" } : { ok: false, how: "failed" };
}

/**
 * #385 [automapal-orcie-be-3]: the provider images this install wants: one settings already records (kept up to date), or one
 * whose provider is signed in (its agents can't run without it). Any other is built on demand, when the owner adds the provider
 * on the page (Settings → AI providers), so a fresh setup builds no provider image.
 */
function wantedProviderImages(d: Deps, s: Pick<Settings, "codexImage" | "geminiImage"> | undefined): { codex: boolean; gemini: boolean } {
  const names = d.credentials.list("provider");
  // #385 review #9222 a [automapal-orcie-be-3]: any account counts: the default one is `openai`, another `openai--<account>`.
  const signedIn = (p: string) => names.some((n) => n === p || n.startsWith(`${p}--`));
  return { codex: s?.codexImage !== undefined || signedIn("openai"), gemini: s?.geminiImage !== undefined || signedIn("gemini") };
}

/**
 * Gets the agent, browser and connectors images of this build, and the Codex and Gemini images `want` names (obtainImage: kept,
 * pulled or built). The agent image must succeed; the others may fail (agents work without them). Shared by setup and by `up`
 * when the images are from another build. `codex`/`gemini` are undefined when not wanted (not tried).
 */
async function buildImages(d: Deps, want: { codex: boolean; gemini: boolean }, hadCodex: boolean, hadGemini = false): Promise<{ agent: boolean; codex?: boolean; gemini?: boolean }> {
  if (d.mirrors && !d.mirrors.ok) { d.log(`Not building the images: ${d.mirrors.error}.`); return { agent: false }; }
  const label = [...(d.buildId ? ["--label", `${IMAGE_BUILD_LABEL}=${d.buildId}`] : []), ...mirrorBuildArgs(d.mirrors?.mirrors)];
  const img = imagesFor(d.buildId);
  const r = await obtainImage(d, "packages/agent/Dockerfile", img.agent, label);
  if (!r.ok) { d.log("Building the agent image failed (see above)."); return { agent: false }; }
  // A failed browser image does not stop setup: agents work without it, and only turning a browser on needs it.
  const b = await obtainImage(d, "packages/browser/Dockerfile", img.browser, label);
  if (!b.ok) d.log("Building the browser image failed (see above). Agents work; an agent's browser will not start until setup builds it.");
  // #642 slice 3 [automapal-orcie-be-2]: the connector sidecar's image, the same way: only local MCP connectors need it.
  const k = await obtainImage(d, "packages/connectors/Dockerfile", img.connectors, label);
  if (!k.ok) d.log("Building the plugins image failed (see above). Agents work; local MCP plugins will not start until setup builds it.");
  // P1: the Codex image. A failure does not stop setup: Claude agents work, and OpenAI is simply not offered.
  // #385 [automapal-orcie-be-3]: only when wanted (wantedProviderImages); else the page builds it when the provider is added.
  const c = want.codex ? await obtainImage(d, "packages/agent/Dockerfile.codex", img.codex, label) : undefined;
  // Fails closed (lead on aa2d987): a failed rebuild drops the recorded image, so Codex agents never keep running on an older
  // image (same tag) without the hardening added since. OpenAI is offered again once a build succeeds.
  if (c && !c.ok) d.log(`Building the Codex (OpenAI) agent image failed (see above). Claude agents work; OpenAI agents are ${hadCodex ? "no longer" : "not"} offered until it is built again (add OpenAI on the page under Settings → AI providers).`);
  // D103: the Gemini image, the same way: a failure does not stop setup, and a failed rebuild drops the recorded image.
  const g = want.gemini ? await obtainImage(d, "packages/agent/Dockerfile.gemini", img.gemini, label) : undefined;
  if (g && !g.ok) d.log(`Building the Gemini agent image failed (see above). Other agents work; Gemini agents are ${hadGemini ? "no longer" : "not"} offered until it is built again (add Gemini on the page under Settings → AI providers).`);
  return { agent: true, ...(c ? { codex: c.ok } : {}), ...(g ? { gemini: g.ok } : {}) };
}
/**
 * An install set up before a provider's image existed (Gemini came in 0.1.12) never got it: `up` only rebuilt what settings
 * recorded. Builds each optional image settings lacks, once per build, and records it when it builds. `added`: the providers it added.
 * #385 [automapal-orcie-be-3]: only for a signed-in provider (wantedProviderImages); the others are added on the page.
 */
async function addMissingImages(d: Deps, s0: Settings): Promise<{ s: Settings; added: string[] }> {
  if (s0.mode !== "docker" || !d.buildId || (d.mirrors && !d.mirrors.ok)) return { s: s0, added: [] };
  let s = s0;
  const img = imagesFor(d.buildId);
  const label = ["--label", `${IMAGE_BUILD_LABEL}=${d.buildId}`, ...mirrorBuildArgs(d.mirrors?.ok ? d.mirrors.mirrors : undefined)];
  const wanted = wantedProviderImages(d, s);
  const want = [
    ...(!s.codexImage && wanted.codex ? [{ key: "codex" as const, name: "Codex (OpenAI)", file: "packages/agent/Dockerfile.codex", tag: img.codex, record: { codexImage: CODEX_IMAGE } }] : []),
    ...(!s.geminiImage && wanted.gemini ? [{ key: "gemini" as const, name: "Gemini", file: "packages/agent/Dockerfile.gemini", tag: img.gemini, record: { geminiImage: GEMINI_IMAGE } }] : []),
  ].filter((x) => s.triedImages?.[x.key] !== d.buildId);
  const added: string[] = [];
  for (const x of want) {
    d.log(`${x.name} agents aren't set up on this Orcie yet. Building the ${x.name} agent image (this can take a few minutes)...`);
    const r = await obtainImage(d, x.file, x.tag, label);
    if (r.ok) {
      s = { ...s, ...x.record };
      added.push(x.name);
      d.log(`${x.name} agents are now available.`);
    } else {
      s = { ...s, triedImages: { ...(s.triedImages ?? {}), [x.key]: d.buildId } };
      d.log(`Building the ${x.name} agent image failed (see above). Other agents work; run \`${localCmd(d, "setup")}\` to try again.`);
    }
    writeSettings(d, s);
  }
  return { s, added };
}
const settingsFile = (d: Deps) => join(d.dataDir, "settings.json");
const pidFile = (d: Deps) => join(d.dataDir, "server.pid");
const lockHolder = (d: Deps): number | undefined => {
  // A lock older than this boot is stale: its pid may belong to something else now (same rule as the server's own lock).
  try { const f = join(d.dataDir, "server.lock"); const n = Number(readFileSync(f, "utf8").trim()); return Number.isInteger(n) && n > 0 && statSync(f).mtimeMs >= Date.now() - uptime() * 1000 ? n : undefined; } catch { return undefined; }
};
export const logFile = (d: Deps) => join(d.dataDir, "server.log");
/** #192: an orcie command as a hint prints it: on a named stack it carries --stack=<name>, or following it would act on the main Orcie. */
export const orcieCmd = (d: { stack?: { name: string } }, args: string, bin = "orcie"): string => `${bin} ${args}${d.stack ? ` --stack=${d.stack.name}` : ""}`;
/** Lead #200: a hint for this Orcie: plain `orcie` for an installed release (RELEASE), `./orcie` only in a repo checkout. */
export const localCmd = (d: { stack?: { name: string }; prebuilt?: boolean }, args: string): string => orcieCmd(d, args, d.prebuilt ? "orcie" : "./orcie");

/** Written by `down`, removed by `up`: the watchdog (`orcie watch`) does not start a server the owner stopped. */
export const stoppedMark = (d: Deps) => join(d.dataDir, "stopped");
/** D142: present while `up` rebuilds the images of a new build, before the server listens (an upgrade can take minutes). Holds the start time. */
export const buildingMark = (d: Deps) => join(d.dataDir, "images-building");
const BUILDING_MAX_MS = 30 * 60_000;
/** True while a build marked by `up` is plausibly still running (younger than 30 minutes). */
export function imagesBuilding(d: Deps, now = Date.now()): boolean {
  try { const t = Date.parse(readFileSync(buildingMark(d), "utf8").trim()); return Number.isFinite(t) && now - t < BUILDING_MAX_MS; } catch { return false; }
}
const url = (port: number) => `http://127.0.0.1:${port}`;

export function readSettings(d: Deps): Settings | undefined {
  try {
    const j = JSON.parse(readFileSync(settingsFile(d), "utf8")) as Partial<Settings>;
    if (j.version === 1 && Number.isInteger(j.port) && (j.mode === "docker" || j.mode === "fake") && typeof j.image === "string" && typeof j.model === "string") return j as Settings;
  } catch { /* none yet, or unreadable: treat as not set up */ }
  return undefined;
}
function writeSettings(d: Deps, s: Settings) {
  mkdirSync(d.dataDir, { recursive: true, mode: 0o700 });
  writeFileSync(settingsFile(d), JSON.stringify(s, null, 2) + "\n", { mode: 0o600 });
}
export const readPid = (d: Deps): number | undefined => {
  try { const n = Number(readFileSync(pidFile(d), "utf8").trim()); return Number.isInteger(n) && n > 0 ? n : undefined; } catch { return undefined; }
};

/** #234: setup's one line about AI providers, at its end. */
/** #187: `orcie setup --help`. */
export const SETUP_HELP = [
  "Usage: orcie setup [--fake|--docker] [--yes] [--port=N]",
  "       sudo orcie setup [--yes] [--port=N] [--name=NAME]   (Linux: a system service; --server is optional)",
  "Checks this machine, builds the agent images and starts Orcie on 127.0.0.1. --yes asks nothing; --port picks the local web port.",
  "AI providers are signed in on the page (Settings → AI providers) or with `orcie provider signin <name>`.",
].join("\n");
export const SETUP_PROVIDER_NEXT = "Next: sign in to an AI provider on the page (Settings → AI providers).";
export const validPort = (n: number) => Number.isInteger(n) && n >= 1024 && n <= 65535;

// ---------------------------------------------------------------- prerequisites

export interface Check { readonly name: string; readonly ok: boolean; readonly detail: string; readonly fix: string; readonly required: boolean }

export async function checkPrerequisites(d: Deps, mode: "docker" | "fake"): Promise<Check[]> {
  const major = Number(d.nodeVersion.replace(/^v/, "").split(".")[0]);
  const nodeFix = d.prebuilt && d.os === "linux"
    ? "Orcie's bundled Node.js is too old. Reinstall Orcie with its installer to restore the supported version."
    : "Install Node.js 22 or newer from nodejs.org (or your version manager) and open a new terminal.";
  const out: Check[] = d.ownNode ? [] : [{ name: "Node.js 22 or newer", ok: major >= 22, detail: d.nodeVersion, fix: nodeFix, required: true }];
  const probe = async (name: string, cmd: string, args: string[], fix: string, required: boolean) => {
    const r = await d.run(cmd, args).catch(() => ({ code: 127, stdout: "", stderr: "" }));
    out.push({ name, ok: r.code === 0, detail: r.code === 0 ? r.stdout.trim().split("\n")[0] ?? "" : "not found or not running", fix, required });
  };
  await probe("git", "git", ["--version"], "Install git (macOS: `xcode-select --install`; Linux: your package manager).", false);
  // Docker itself is not a check here: setup and up start Orcie's engine (engine.ts, D79). No AI provider is checked or signed in
  // here (owner 2026-12-18, #234): that is the page's Settings → AI providers, or `orcie provider signin`.
  return out;
}

/**
 * D79, a git clone only: offers Node.js 22 (Homebrew) and git (Apple's command line tools),
 * one yes each; no terminal and no --yes means no. A new Node needs a new terminal, so setup stops after installing it.
 * Returns an exit code to stop with, or undefined to go on.
 */
async function cloneOffers(d: Deps, checks: readonly Check[], mode: "docker" | "fake", yes: boolean): Promise<number | undefined> {
  const io = engineIo(d, yes);
  const mac = io.env.platform === "darwin";
  const brew = mac ? findCommand(io.env, "brew") : undefined;
  const missing = (name: string) => checks.some((c) => c.name === name && !c.ok);
  if (missing("Node.js 22 or newer") && brew && await offer(io, "Install Node.js 22 with Homebrew now? (free, no admin password)")) {
    const r = await d.run(brew, ["install", "node@22"], { inherit: true });
    d.log(r.code === 0 ? "Node.js 22 is installed. Open a new Terminal window and run `./orcie setup` again." : "Homebrew couldn't install Node.js 22. Run `brew install node@22` to see why.");
    return 1;
  }
  if (missing("git") && mac && await offer(io, "Install git (Apple's free command line tools) now? A window opens; follow it.")) {
    await d.run("xcode-select", ["--install"]);
    d.log("When that window has finished, git is ready. Setup carries on without it.");
  }
  return undefined;
}

// ---------------------------------------------------------------- status

export interface Status {
  readonly setUp: boolean;
  readonly running: boolean;
  readonly pid?: number;
  readonly port?: number;
  readonly url?: string;
  readonly mode?: "docker" | "fake";
  readonly version?: string;
  readonly build?: string;
  readonly providers: string[];
  /** [automapal-orcie-be-3] D46 betas amendment: betas the server dropped from Claude calls since it started (names cut down by the server). */
  readonly betasDropped?: string[];
  readonly betasDroppedMore?: boolean;
}

export async function status(d: Deps): Promise<Status> {
  const s = readSettings(d);
  const providers = d.credentials.list("provider");
  if (!s) return { setUp: false, running: false, providers };
  const pid = readPid(d);
  const health = await d.get(`${url(s.port)}/api/health`);
  const running = health?.status === 200 && pid !== undefined && d.alive(pid);
  let version: string | undefined, build: string | undefined, betasDropped: string[] = [], betasDroppedMore = false;
  if (running) {
    const token = (() => { try { return readFileSync(join(d.dataDir, "service-token"), "utf8").trim(); } catch { return ""; } })();
    const st = await d.get(`${url(s.port)}/api/status`, token ? { authorization: `Bearer ${token}` } : {});
    const b = st?.status === 200 ? (st.body as { version?: string; build?: string; betasDropped?: unknown; betasDroppedMore?: unknown }) : undefined;
    version = b?.version; build = b?.build;
    // Shown as they came, after the same shape check the server applied (the names came from a container).
    if (Array.isArray(b?.betasDropped)) betasDropped = b.betasDropped.filter((x): x is string => typeof x === "string" && /^[a-z0-9()-][a-z0-9 ()-]{0,59}$/.test(x)).slice(0, 16);
    betasDroppedMore = b?.betasDroppedMore === true;
  }
  return { setUp: true, running, ...(running && pid !== undefined ? { pid } : {}), port: s.port, ...(running ? { url: url(s.port) } : {}), mode: s.mode, ...(version ? { version } : {}), ...(build ? { build } : {}), providers,
    ...(betasDropped.length ? { betasDropped, betasDroppedMore } : {}) };
}

/** D97 (b): the same sentence as the web's (CloudSection), the D97 row and the docs. It comes out when TLS passthrough ships. */
export const RELAY_TRUST_LINE = "Your public address goes through the Automapal cloud, which could read or change this traffic. 127.0.0.1 does not.";

export async function printStatus(d: Deps): Promise<number> {
  const st = await status(d);
  if (!st.setUp) { d.log(`Not set up yet in ${d.dataDir}. Run \`${localCmd(d, "setup")}\`.`); return 1; }
  d.log(`Data:      ${d.dataDir}`);
  d.log(`Stack:     ${st.running ? "running" : imagesBuilding(d) ? "starting: building the agent images (a new version; several minutes)" : "stopped"}${st.pid ? ` (pid ${st.pid})` : ""}`);
  d.log(`Address:   ${st.url ?? `http://127.0.0.1:${st.port} (not running)`}`);
  d.log(`Mode:      ${st.mode === "fake" ? "fake provider (no Docker, no AI account)" : "real agents in containers"}`);
  if (st.version) d.log(`Release:   ${st.version}${st.build ? ` (${st.build})` : ""}`);
  d.log(`Providers: ${st.providers.length ? st.providers.join(", ") : "none signed in"}`);
  // [automapal-orcie-be-3] D46 betas amendment: features the Claude app asked for that Orcie left out since the server started.
  if (st.betasDropped?.length) d.log(`Left out:  Claude features not on Orcie's list, since start: ${st.betasDropped.join(", ")}${st.betasDroppedMore ? ", and more" : ""}. Turns went on without them; update Orcie if replies look wrong.`);
  // D97 (b): only a cloud name means the public address runs through our relay. The cloudflared stopgap (`publicHost`) doesn't.
  let cloud: string | undefined;
  try { cloud = d.cloudName?.(); } catch { cloud = undefined; } // status must print even when the cloud read fails (QA on 9ff24770)
  if (cloud) {
    d.log(`Cloud:     ${cloud}`);
    let cert: { fingerprint: string; notAfter: string } | undefined; try { cert = d.cloudCert?.(); } catch { cert = undefined; }
    // D97(a): while a certificate for this address is valid, the cloud only carries encrypted traffic it cannot read; otherwise the plain warning stays.
    if (cert && Date.parse(cert.notAfter) > Date.now()) {
      d.log("           Your public address is encrypted from your browser to this Orcie; the Automapal cloud passes it on but can't read it.");
      d.log(`           Certificate until ${cert.notAfter.slice(0, 10)}`);
      d.log(`Certificate: SPKI sha256 ${cert.fingerprint}`);
    } else d.log(`           ${RELAY_TRUST_LINE}`);
  }
  const vm = readVmHardening(d.dataDir);
  if (vm?.own && vm.gateway !== "on") d.log(`Warning:   agents can reach this computer's localhost (Orcie's VM firewall rule isn't set). Run \`${orcieCmd(d, "doctor", "orcie")}\`.`);
  if (vm?.own && vm.profile !== "loaded") d.log(`Warning:   the agents' browser is off (its security profile isn't loaded in Orcie's VM). Run \`${orcieCmd(d, "doctor", "orcie")}\`.`);
  if (vm?.shared && vm.consent !== true) d.log(`Warning:   the agents' browser is off: Orcie may not load its security profile into your Colima VM. Run \`${orcieCmd(d, "browser-profile on", "orcie")}\` to allow it.`);
  if (vm?.shared && vm.consent === true && vm.profile !== "loaded") d.log(`Warning:   the agents' browser is off (its security profile isn't loaded in your Colima VM). Run \`${orcieCmd(d, "doctor", "orcie")}\`.`);
  return st.running ? 0 : 1;
}

// ---------------------------------------------------------------- up and down

/** The shell variables `orcie up` passes on to the server (an allow-list; nothing else from the shell is). ORCIE_SHARED_AGENTS only
 *  passes C3's switch through: it stays off unless the owner sets it to 1 (#2457). [automapal-orcie-be-3]
 *  #194: the disk-limit switch and sizes too, or the `ORCIE_DISK_LIMIT=0` that `setup --server` writes to the unit's env file
 *  (no loop devices, rootless Docker) never reached the server the watchdog starts. [automapal-orcie-be-4] */
export const SERVER_ENV_PASSTHROUGH: readonly string[] = ["ORCIE_DISK_LIMIT", "ORCIE_DISK_GB", "ORCIE_BROWSER_DISK_GB", "XDG_CONFIG_HOME", "ORCIE_REQUIRE_2FA", "ORCIE_SERVER_KEY", "ORCIE_OWNER_EMAIL", "ORCIE_EXTERNAL_HOST", "ORCIE_EXTERNAL_PORT", "ORCIE_PEER_HOST", "ORCIE_PEER_PORT", "ORCIE_INSTANCE_NAME", "ORCIE_SERVER_MODE", "ORCIE_SHARED_AGENTS", "ORCIE_DISK_CLEANUP"];
export const passthroughEnv = (env: Readonly<Record<string, string | undefined>>): Record<string, string> =>
  Object.fromEntries(SERVER_ENV_PASSTHROUGH.flatMap((k) => (env[k] ? [[k, env[k]!]] : [])));

/** Starts the server in the background from this checkout and waits until it answers. Idempotent. */
export async function up(d: Deps, o: { fromSetup?: boolean; drainTimeoutMs?: number } = {}): Promise<number> {
  const s0 = readSettings(d);
  if (!s0) { d.log(`Not set up yet. Run \`${localCmd(d, "setup")}\` first.`); return 1; }
  // Without a build id the image checks can't run (QA on 6c26b10): a release then refuses to start; a clone only warns.
  if (s0.mode === "docker" && !d.buildId) {
    if (d.prebuilt) { d.log(`This Orcie install is damaged: its RELEASE file doesn't name a valid version and commit, so the agent images can't be checked. ${reinstallLine(d)}`); return 1; }
    d.log("Warning: can't tell which build this checkout is (no git?), so the agent images aren't checked against it.");
  }
  const st = await status(d);
  if (st.running) {
    // After an upgrade the old server keeps running on its own build. `brew upgrade` then `orcie up` must be enough (lead on
    // f40d6cb): restart it, saying why, and go on to the image check and start below.
    // A missing build (a failed status call, or a server too old to report one) counts as another build: fails closed.
    if (!d.buildId || st.build === d.buildId) {
      // vm-hardening.md: `orcie up` is what doctor and the browser-off notice tell the owner to run, so it (re)loads even here.
      if (s0.mode === "docker") await hardenVm(engineIo(d, false), d.root, d.dataDir, { ask: true });
      // An image this install never had (set up before that provider existed): add it, and restart so the server offers it.
      const m = await addMissingImages(d, s0);
      if (m.added.length === 0) { d.log(`Already running at ${url(s0.port)}`); return 0; }
      d.log(`Restarting Orcie so it offers ${m.added.join(" and ")} agents. Running turns finish first; the agents and their storage are kept.`);
      await drainServer(d, o.drainTimeoutMs);
      const stopped0 = await down(d, undefined, { restart: true }).catch(async (e) => { await endDrain(d); throw e; });
      if (stopped0 !== 0) { await endDrain(d); return stopped0; }
      return up(d);
    }
    d.log(`Restarting Orcie because this is a new build (${d.buildId}; running ${st.build ?? "an unknown build"}). Running turns finish first; the agents and their storage are kept.`);
    await drainServer(d, o.drainTimeoutMs);
    const stopped = await down(d, undefined, { restart: true }).catch(async (e) => { await endDrain(d); throw e; });
    if (stopped !== 0) { await endDrain(d); return stopped; }
  }
  // D59: Orcie starts without a provider; its agents show "not signed in" and the owner's page asks for the sign-in.
  // #234: setup ends with its own line about providers instead.
  // #1001: only when no provider is signed in, and naming none: an OpenAI-only install was told to sign in to Claude. A provider
  // signed in without its image (a failed Codex or Gemini build) is named, since its agents, HR included, can't run on it yet.
  if (s0.mode === "docker" && !o.fromSetup) {
    const signedIn = d.credentials.list("provider");
    if (signedIn.length === 0) d.log(`No AI provider is signed in: agents wait until you sign in (on the page under Settings → AI providers, or \`${localCmd(d, "provider signin <name>")}\`).`);
    for (const [pid, name, has] of [["openai", "OpenAI", s0.codexImage !== undefined], ["gemini", "Gemini", s0.geminiImage !== undefined]] as const) {
      if (signedIn.includes(pid) && !has) d.log(`${name} is signed in but its agent image isn't set up, so nothing runs on it yet: build it on the page under Settings → AI providers, or run \`${localCmd(d, "setup")}\` again.`);
    }
  }
  // D79: after a restart or a login (the watchdog runs this), Orcie's engine is started too. Never installs, never asks.
  if (s0.mode === "docker") {
    const e = await ensureEngine(engineIo(d, false), "up");
    if (!e.ok) { d.log(e.fix); return 1; }
    // docs/design/vm-hardening.md: in Orcie's own VM only, before any agent or sidecar starts. Warns, never stops `up`.
    await hardenVm(engineIo(d, false), d.root, d.dataDir, { ask: true });
  }
  if (!(await d.portFree(s0.port))) { d.log(`Port ${s0.port} is in use by something else. Run \`${localCmd(d, "setup")}\` to choose another port.`); return 1; }
  if (!d.bundled && !existsSync(join(d.root, "packages/server/dist/main.js"))) { d.log(`The server is not built. Run \`${localCmd(d, "setup")}\`.`); return 1; }
  let s = s0;
  // D48: an install from before keeps its settings and gets its namespace now (its old containers are moved by the server).
  if (s.mode === "docker" && !s.dockerNamespace) { s = { ...s, dockerNamespace: namespaceFor(d.dataDir) }; writeSettings(d, s); }
  const img = imagesFor(d.buildId);
  // #179 listen first: the server starts on the settings as they are, and the images of this build are rebuilt after it answers
  // (below), so the page and the owner's data are up while it works. A turn that fails meanwhile says so (conversation-router).
  const offered = { codex: s.codexImage, gemini: s.geminiImage }; // what the server below is started with
  const rebuildImages = async (): Promise<number> => {
  // Images from another build (an upgrade without setup, lead on 0.0.37) lack the fixes since: rebuild them, as setup does.
  // The agent image must rebuild or nothing starts; a failed Codex rebuild drops OpenAI (fails closed, as in bdbee23).
  if (s.mode === "docker" && d.buildId) {
    try {
    const stale = [...(s.image.startsWith("orcie-agent:") ? [img.agent] : []), img.browser, img.connectors, ...(s.codexImage ? [img.codex] : []), ...(s.geminiImage ? [img.gemini] : [])];
    const old: string[] = [];
    for (const i of stale) if ((await imageBuild(d, i)) !== d.buildId) old.push(i);
    if (old.length) {
      d.log(`The agent images are not from this Orcie (${d.buildId}): ${old.join(", ")}. Rebuilding them (this can take a few minutes)...`);
      const built = await buildImages(d, wantedProviderImages(d, s), s.codexImage !== undefined, s.geminiImage !== undefined);
      if (!built.agent) { d.log(`Agents can't start on an image from another build. Run \`${localCmd(d, "setup")}\`.`); return 1; }
      if (s.codexImage && !built.codex) { const { codexImage: _dropped, ...rest } = s; s = rest; writeSettings(d, s); }
      if (s.geminiImage && !built.gemini) { const { geminiImage: _dropped, ...rest } = s; s = rest; writeSettings(d, s); }
      // What failed here was tried for this build: addMissingImages below does not build it a second time.
      if (built.codex === false || built.gemini === false) { s = { ...s, triedImages: { ...(s.triedImages ?? {}), ...(built.codex === false ? { codex: d.buildId } : {}), ...(built.gemini === false ? { gemini: d.buildId } : {}) } }; writeSettings(d, s); }
      // The rebuild builds every wanted image: one this install never recorded (a signed-in provider) is recorded now that it built.
      if (!s.codexImage && built.codex) { s = { ...s, codexImage: CODEX_IMAGE }; writeSettings(d, s); }
      if (!s.geminiImage && built.gemini) { s = { ...s, geminiImage: GEMINI_IMAGE }; writeSettings(d, s); }
    }
    s = (await addMissingImages(d, s)).s;
    } finally { rmSync(buildingMark(d), { force: true }); }
  }
    if (s.codexImage !== offered.codex || s.geminiImage !== offered.gemini) d.log(`The agent images are ready. Providers added by this build appear after the next restart (\`${orcieCmd(d, "restart", "orcie")}\`).`);
    return 0;
  };
  mkdirSync(d.dataDir, { recursive: true, mode: 0o700 });
  rmSync(stoppedMark(d), { force: true });
  // Only these settings reach the server (an allow-list, spec 09.1).
  const env: Record<string, string> = {
    ...(d.stack ? { ORCIE_PEER_PORT: String(d.stack.peerPort) } : {}),
    ORCIE_PORT: String(s.port), ORCIE_HOST: "127.0.0.1", ORCIE_DATA_DIR: d.dataDir, ORCIE_WORKSPACE: d.workspaceId,
    ORCIE_WEB_DIR: join(d.root, "apps/web/dist"), ORCIE_MODEL: s.model, ORCIE_HR: "1", ...(s.mode === "docker" ? {
      ORCIE_AGENT_IMAGE: agentImageOf(s, img), ORCIE_BROWSER_IMAGE: img.browser, ORCIE_CONNECTORS_IMAGE: img.connectors, ...(s.codexImage ? { ORCIE_CODEX_IMAGE: img.codex } : {}), ...(s.geminiImage ? { ORCIE_GEMINI_IMAGE: img.gemini } : {}),
      ...(s.dockerNamespace ? { ORCIE_DOCKER_NAMESPACE: s.dockerNamespace } : {}),
    } : {}),
    ...(s.lanPort ? { ORCIE_LAN_PORT: String(s.lanPort) } : {}),
    ...(typeof s.name === "string" && ORCIE_NAME_RE.test(s.name) ? { ORCIE_INSTANCE_NAME: s.name } : {}),
    ...(s.diskCleanup === false ? { ORCIE_DISK_CLEANUP: "off" } : {}),
    ...(s.tailscalePort && s.tailscaleName ? { ORCIE_TAILSCALE_PORT: String(s.tailscalePort), ORCIE_TAILSCALE_NAME: s.tailscaleName } : {}),
    ...(s.publicHost && s.publicPort ? { ORCIE_PUBLIC_HOST: s.publicHost, ORCIE_PUBLIC_PORT: String(s.publicPort) } : {}),
    // The server reports these in /api/status and refuses to start an agent from an image labelled with another build.
    ...(d.buildId ? { ORCIE_BUILD: d.buildId, ORCIE_VERSION: d.buildId.split("+")[0]! } : {}),
  };
  // A live server already holds this data directory: say so and leave its pid file alone (D87).
  const holder = lockHolder(d);
  if (holder !== undefined && d.alive(holder)) { d.log(`Another Orcie server (pid ${holder}) is already using ${d.dataDir}. Run "${orcieCmd(d, "down")}" first.`); return 1; }
  const refused = d.mayNotStart?.();
  if (refused !== undefined) { d.log(refused); return 1; }
  if (s.mode === "docker" && d.buildId) { try { writeFileSync(buildingMark(d), `${new Date().toISOString()}\n`, { mode: 0o600 }); } catch { /* no data folder: nothing to wait for */ } }
  const pid = d.spawnServer(env);
  writeFileSync(pidFile(d), `${pid}\n`, { mode: 0o600 });
  for (let i = 0; i < 100; i++) {
    if ((await d.get(`${url(s.port)}/api/health`))?.status === 200) {
      d.log(`Running at ${url(s.port)}`);
      const rc = await rebuildImages(); // removes the mark when done
      return rc;
    }
    if (!d.alive(pid)) { rmSync(buildingMark(d), { force: true }); d.log(`The server stopped right after starting. See ${logFile(d)}`); rmSync(pidFile(d), { force: true }); return 1; }
    await d.sleep(300);
  }
  rmSync(buildingMark(d), { force: true });
  d.log(`The server did not answer in time. See ${logFile(d)}`);
  return 1;
}

/** #453: how long an upgrade waits for running turns before it restarts anyway (`--drain-timeout` overrides, in seconds). */
export const DRAIN_TIMEOUT_MS = 10 * 60_000;

/**
 * #453: before Orcie restarts for an upgrade, asks the server to start no new turns (drain mode; new messages are stored and wait) and
 * waits until the running ones finish, or `timeoutMs`. Returns how many turns were still running when it gave up (0: all finished).
 * A server that doesn't know the route (an older build) or a failed call waits for nothing: the restart goes on as before.
 */
export async function drainServer(d: Deps, timeoutMs = DRAIN_TIMEOUT_MS, took?: { drained?: boolean }): Promise<number> {
  const s = readSettings(d);
  if (!s) return 0;
  const token = (() => { try { return readFileSync(join(d.dataDir, "service-token"), "utf8").trim(); } catch { return ""; } })();
  if (!token) return 0;
  const h = { authorization: `Bearer ${token}` };
  const api = `${url(s.port)}/api/local/drain`;
  type Drain = { draining?: boolean; running?: Array<{ name?: string }>; skip?: boolean };
  const left = (r: { status: number; body: unknown } | undefined): Drain | undefined => (r?.status === 200 ? (r.body as Drain) : undefined);
  const ttlMs = timeoutMs + 60_000; // the server ends the drain by itself if this command dies (Ctrl-C) before it can
  let st = left(await d.post(api, h, { json: { on: true, ttlMs } }).catch(() => undefined));
  if (!st) return 0;
  if (took) took.drained = st.draining === true; // #453 Q118: `orcie restart` falls back to polling the fleet when not [automapal-orcie-fe-3]
  let waited = 0, said = -1;
  while ((st.running?.length ?? 0) > 0 && waited < timeoutMs && !st.skip) {
    const n = st.running!.length;
    if (n !== said) { d.log(`Updating Orcie: waiting for ${n} running turn${n === 1 ? "" : "s"} to finish (${st.running!.map((r) => r.name ?? "an agent").join(", ")}).`); said = n; }
    await d.sleep(1000); waited += 1000;
    st = left(await d.get(api, h).catch(() => undefined));
    if (!st) return 0;
  }
  const cut = st.running?.length ?? 0;
  if (cut > 0) {
    if (st.skip) d.log(`Update now: restarting with ${cut} turn${cut === 1 ? "" : "s"} still running. Each is retried once after the restart.`);
    else d.log(`${cut} turn${cut === 1 ? " was" : "s were"} still running after ${Math.round(timeoutMs / 1000)} s; restarting anyway. Each is retried once after the restart.`);
    await d.post(api, h, { json: { on: true, cut, ttlMs } }).catch(() => undefined);
  }
  return cut;
}

/** Best effort: ends a drain this command began, when the restart did not happen (the server's own ttl is the backstop). */
export async function endDrain(d: Deps): Promise<void> {
  const s = readSettings(d);
  const token = (() => { try { return readFileSync(join(d.dataDir, "service-token"), "utf8").trim(); } catch { return ""; } })();
  if (!s || !token) return;
  await d.post(`${url(s.port)}/api/local/drain`, { authorization: `Bearer ${token}` }, { json: { on: false } }).catch(() => undefined);
}

/**
 * Stops the server and this workspace's agent containers. The server is asked first (POST /api/local/stop with the service
 * token, Windows audit B3), so it finishes its work as on SIGTERM on every OS. If it doesn't take the request: SIGTERM, except
 * on Windows, where that would end it at once. After the grace period it is ended (SIGKILL).
 * Says which data folder and port it acted on, and exits 1 when nothing was running there (D34), so a `down`
 * aimed at the wrong folder never looks like success.
 */
export async function down(d: Deps, graceMs = 15_000, o: { restart?: boolean } = {}): Promise<number> {
  const s = readSettings(d);
  const where = `${d.dataDir}${s ? `, port ${s.port}` : ""}`;
  const pid = readPid(d);
  const serverRan = pid !== undefined && d.alive(pid);
  if (serverRan) {
    const token = (() => { try { return readFileSync(join(d.dataDir, "service-token"), "utf8").trim(); } catch { return ""; } })();
    const asked = s && token ? (await d.post(`${url(s.port)}/api/local/stop`, { authorization: `Bearer ${token}` }).catch(() => undefined))?.status === 202 : false;
    if (!asked && d.os !== "win32") d.signal(pid, "SIGTERM");
    let waited = 0;
    while (d.alive(pid) && waited < graceMs) { await d.sleep(200); waited += 200; }
    if (d.alive(pid)) { d.signal(pid, "SIGKILL"); d.log("The server did not stop in time and was killed."); }
  }
  rmSync(pidFile(d), { force: true });
  if (s) { try { writeFileSync(stoppedMark(d), `${new Date().toISOString()}\n`, { mode: 0o600 }); } catch { /* no data folder: nothing to keep down */ } }
  // #351 QA [automapal-orcie-be-4]: containers left running are said, never reported as a clean stop.
  const r = s?.mode === "docker" ? await d.runtime.stopAll().catch((e: unknown) => (e instanceof ContainersLeftRunning ? e : new ContainersLeftRunning(0, undefined))) : 0;
  const left = r instanceof ContainersLeftRunning ? r : undefined;
  const stopped = left ? left.stopped : (r as number);
  if (left) {
    const part = `Stopped (${where}) only in part: ${left.message}.${stopped ? ` ${stopped} agent container${stopped === 1 ? "" : "s"} stopped.` : ""}`;
    // 1297 review: a restart goes on to up() anyway, or one failed docker call during an auto-update leaves Orcie offline.
    if (o.restart) { d.log(`${part} Starting Orcie again anyway; if agents misbehave, check that Docker is running, then run \`orcie restart\`.`); return 0; }
    d.log(`${part} Check that Docker is running, then run \`orcie down\` again.`);
    return 1;
  }
  if (!serverRan && stopped === 0) { d.log(`Nothing was running for ${where}.`); return 1; }
  d.log(`Stopped (${where}).${stopped ? ` ${stopped} agent container${stopped === 1 ? "" : "s"} stopped; their storage is kept.` : ""}`);
  return 0;
}

// ---------------------------------------------------------------- setup

/** #385 item 1: an Orcie name, as the cloud takes it: 3 to 32 characters, a-z, 0-9 and inner -. */
export const ORCIE_NAME_RE = /^[a-z0-9][a-z0-9-]{1,30}[a-z0-9]$/;

/**
 * #385 item 5 [automapal-orcie-fe-3]: setup's step list. Each step prints as "n/N name: what it does", with an estimate for the
 * long ones; the last is "N/N done". Which steps there are is known before the first one starts, so N never changes.
 */
export function setupSteps(d: Deps, all: readonly { key: string; text: string }[]): (key: string) => void {
  const total = all.length;
  return (key) => {
    const i = all.findIndex((s) => s.key === key);
    if (i >= 0) d.log(`\n${i + 1}/${total} ${all[i]!.key}: ${all[i]!.text}`);
  };
}

/** Idempotent and safe to re-run: asks its questions up front (#385), checks prerequisites, builds, starts, prints the address. */
export async function setup(d: Deps, flags: { fake?: boolean; yes?: boolean; port?: number } = {}): Promise<number> {
  const prior = readSettings(d);
  const mode: "docker" | "fake" = flags.fake === true ? "fake" : flags.fake === false ? "docker" : (prior?.mode ?? "docker"); // a re-run keeps the earlier choice unless told otherwise
  // Fake mode (no Docker, no AI account, a test login) exists for development and CI, like /api/test: a release refuses it.
  if (mode === "fake" && d.prebuilt && !d.testBuild) {
    d.log("Fake mode is for development and tests; this is a release install, so it isn't available. Run `orcie setup` without --fake. Nothing changed.");
    return 1;
  }
  d.log(mode === "fake" ? "Setup (fake mode: no Docker, no AI account; for trying things out and CI)." : "Setup: this checks your machine, builds the agent image and starts Orcie.");
  d.log("Nothing is installed with sudo and nothing is deleted.\n");

  // #385 item 1 [automapal-orcie-fe-3]: the first setup at a terminal asks everything it will ask here, before any work: the cloud
  // link (yes/no), the name, the port. After these only a missing prerequisite, the engine and a taken port can still ask, and all
  // of those come before the build; from the build on, nothing asks. --yes, no terminal, a re-run and a server install ask none of
  // these (a re-run keeps its port and name; `setup --server` gives --port and links the server itself).
  const asking = d.interactive === true && flags.yes !== true && !prior && d.serverMode !== true;
  let linked: string | undefined;
  try { linked = d.cloudName?.(); } catch { linked = undefined; }
  let wantCloud = false;
  let name: string | undefined = typeof prior?.name === "string" && ORCIE_NAME_RE.test(prior.name) ? prior.name : undefined;
  let askedPort: number | undefined;
  if (asking) {
    d.log("A few questions first; after them setup runs on its own.");
    if (mode === "docker" && !d.stack && !linked) {
      wantCloud = await d.confirm("Link this Orcie to your Automapal account when setup finishes, to reach it away from this machine? You approve the link in your browser", false);
    }
    for (let tries = 0; tries < 3 && name === undefined; tries++) {
      const n = (await d.ask(`Name for this Orcie (3 to 32 characters: a-z, 0-9 and inner -; people you pair with${wantCloud ? " and your cloud address" : ""} see it; Enter for none)`, "")).trim().toLowerCase();
      if (n === "") break;
      if (ORCIE_NAME_RE.test(n)) name = n; else d.log("Names are 3 to 32 characters: a-z, 0-9 and inner -.");
    }
    if (wantCloud && name === undefined) d.log(`No name: the cloud link is skipped. Link it later with \`${localCmd(d, "connect")}\`.`);
    if (wantCloud && name === undefined) wantCloud = false;
    if (flags.port === undefined) {
      const p = Number(await d.ask("Local web port (the interface is only reachable from this machine)", String(d.stack?.port ?? DEFAULT_PORT)));
      askedPort = p;
    }
    d.log("");
  }

  let checks = await checkPrerequisites(d, mode);
  // D79: a git clone offers to install what's missing, one yes each; a brew install brought everything with it.
  if (!d.prebuilt) {
    const r = await cloneOffers(d, checks, mode, flags.yes === true);
    if (r !== undefined) return r;
    checks = await checkPrerequisites(d, mode);
  }
  for (const c of checks) d.log(`${c.ok ? "ok     " : c.required ? "MISSING" : "missing"} ${c.name}${c.ok && c.detail ? ` (${c.detail})` : ""}`);
  const blocked = checks.filter((c) => !c.ok && c.required);
  if (blocked.length) { d.log(""); for (const c of blocked) d.log(`${c.name}: ${c.fix}`); return 1; }
  // D79: Orcie's engine (Docker): used if running, else started (and on a clone, installed with a yes). No question on a brew install.
  let vmSize: { cpus: number; memGiB: number; diskGiB: number } | undefined;
  const npmBuild = !(d.prebuilt || d.bundled);
  const step = setupSteps(d, [
    ...(mode === "docker" ? [{ key: "engine", text: "Orcie's engine (Docker)" }] : []),
    ...(npmBuild ? [{ key: "build", text: "building the server and the web page (about 2 min the first time)" }] : []),
    ...(mode === "docker" ? [{ key: "images", text: `the agent, browser and plugins images (about ${d.prebuilt ? 3 : 8} min the first time; kept after that)` }] : []),
    { key: "start", text: "starting Orcie (about 10 s)" },
    ...(wantCloud ? [{ key: "cloud", text: "the link to your Automapal account (you approve it in your browser)" }] : []),
    { key: "done", text: "Orcie is ready" },
  ]);
  if (mode === "docker") {
    step("engine");
    const e = await ensureEngine(engineIo(d, flags.yes === true), "setup");
    if (!e.ok) { d.log(""); d.log(e.fix); return 1; }
    vmSize = e.size;
    await hardenVm(engineIo(d, flags.yes === true), d.root, d.dataDir, { ask: true });
  }

  // Port: a default is offered, a busy port is refused. Always loopback; there is no way to pick another address.
  const before = prior ? await status(d) : undefined;
  const current = before?.running ?? false;
  let port = flags.port ?? prior?.port ?? askedPort ?? d.stack?.port ?? DEFAULT_PORT;
  // #192: the peer port comes from the stack's name, so --port can't move it; two names can hash to the same pair.
  if (d.stack && !current && !(await d.portFree(d.stack.peerPort))) {
    d.log(`Port ${d.stack.peerPort}, the peer port for stack "${d.stack.name}", is already in use (another stack may hash to the same ports). Use a different stack name.`);
    return 1;
  }
  for (let tries = 0; ; tries++) {
    // --yes takes the earlier (or default) port without asking; asking again after a refusal would loop in a pipe, so it stops.
    if (flags.yes && tries > 0) { d.log("Run setup with --port=N to choose a free port."); return 1; }
    // D79: no question unless the port is taken.
    if (!flags.yes && tries > 0) port = Number(await d.ask("Local web port (the interface is only reachable from this machine)", String(port)));
    if (!validPort(port)) { d.log("Choose a port from 1024 to 65535."); }
    else if (!(current && port === prior?.port) && !(await d.portFree(port))) { d.log(`Port ${port} is already in use. Choose another.`); }
    else break;
    if (tries >= 4) { d.log("No usable port chosen."); return 1; }
  }

  if (mode === "docker" && d.prebuilt && !d.buildId) { d.log(`This Orcie install is damaged: its RELEASE file doesn't name a valid version and commit. ${reinstallLine(d)}`); return 1; }
  let codexBuilt = false;
  let geminiBuilt = false;
  if (npmBuild) step("build");
  for (const w of !npmBuild ? [] : ["@orcie/contract", "@orcie/relay", "@orcie/web", "@orcie/server", ...(mode === "docker" ? ["@orcie/agent"] : [])]) {
    const r = await d.run("npm", ["run", "build", "-w", w], { cwd: d.root });
    if (r.code !== 0) { d.log(`Build failed for ${w}:\n${r.stderr.trim().split("\n").slice(-8).join("\n")}`); return 1; }
  }
  if (mode === "docker") {
    step("images");
    // #385 [automapal-orcie-be-3]: a fresh setup builds no provider image; a re-run rebuilds the ones it has (wantedProviderImages).
    const built = await buildImages(d, wantedProviderImages(d, prior), prior?.codexImage !== undefined, prior?.geminiImage !== undefined);
    if (!built.agent) return 1;
    codexBuilt = built.codex === true;
    geminiBuilt = built.gemini === true;
  }

  const next: Settings = {
    version: 1, port, mode, image: prior?.image ?? DEFAULT_IMAGE, model: prior?.model ?? "sonnet", ...(codexBuilt ? { codexImage: CODEX_IMAGE } : {}), ...(geminiBuilt ? { geminiImage: GEMINI_IMAGE } : {}),
    ...(mode === "docker" ? { dockerNamespace: prior?.dockerNamespace ?? namespaceFor(d.dataDir) } : {}),
    ...(name ? { name } : {}),
  };
  step("start");
  // A running server keeps the settings it started with: when they change (the Codex image gained or dropped, the port, the
  // mode), restart it, or a re-run of setup would report success while the server still runs on the old ones.
  const otherBuild = d.buildId !== undefined && before?.build !== d.buildId; // a missing build counts as another (fails closed)
  if (current && (JSON.stringify(next) !== JSON.stringify(prior) || otherBuild)) {
    const why = [
      otherBuild ? `this is a new build (${d.buildId}; running ${before?.build ?? "an unknown build"})` : "",
      next.codexImage !== prior?.codexImage ? (next.codexImage ? "OpenAI (Codex) agents are now available" : "OpenAI (Codex) agents are no longer available") : "",
      next.geminiImage !== prior?.geminiImage ? (next.geminiImage ? "Gemini agents are now available" : "Gemini agents are no longer available") : "",
      next.port !== prior?.port ? `the port changes to ${next.port}` : "",
      next.mode !== prior?.mode ? `the mode changes to ${next.mode}` : "",
    ].filter(Boolean).join("; ") || "the settings changed";
    d.log(`\nRestarting Orcie because ${why}. Any agent turn running now is stopped; the agents and their storage are kept.`);
    const stopped = await down(d, undefined, { restart: true });
    if (stopped !== 0) return stopped;
  }
  writeSettings(d, next);
  const code = await up(d, { fromSetup: true });
  if (code !== 0) return code;
  // #187 walk: on a server install `setup --server` stops this first-run server and starts the unit, so a link made here is dead
  // by the time it is opened; `setup --server` prints a fresh one once the service answers, with the `sudo orcie` commands.
  if (d.serverMode === true) { step("done"); d.log("First-run steps done; the system service takes over next."); return 0; }
  // #385 item 1 [automapal-orcie-fe-3]: the cloud link the owner said yes to up front, run here without a question (no terminal for
  // runConnect: the name is the one given up front and two-step is left for Settings). A failed link only says how to retry.
  if (wantCloud && name) {
    step("cloud");
    let token = "";
    try { token = readFileSync(join(d.dataDir, "service-token"), "utf8").trim(); } catch { token = ""; }
    const linkedCode = await runConnect({
      post: async (path, body) => {
        const r = await d.post(`${url(port)}${path}`, { authorization: `Bearer ${token}` }, body !== undefined ? { json: body } : {});
        return { status: r?.status ?? 0, json: r?.body };
      },
      ask: async () => undefined, log: d.log, sleep: d.sleep, now: d.now ?? Date.now, tty: false, enroll: async () => 1,
    }, { name, fromSetup: true }).catch(() => 1);
    if (linkedCode !== 0) d.log(`Not linked; Orcie runs on this machine as usual. Link it later with \`${localCmd(d, "connect")}\`.`);
  }
  step("done");
  const link = await signInLink(d);
  d.log(`Orcie is running: ${url(port)}`);
  // #193: the size a new Docker VM got (D75, no question asked: D79), in the closing summary; none when Docker Desktop,
  // OrbStack or Orcie's earlier VM is used.
  if (vmSize) d.log(`Docker VM: ${vmSize.cpus} CPUs, ${vmSize.memGiB} GB memory, ${vmSize.diskGiB} GB disk (change it in Settings → Docker VM).`);
  if (link) d.log(`Sign in with this one-time link (works once, within 10 minutes, on this machine only):\n${link}`);
  // #192: on a named stack every hint carries --stack=<name>, or following it would act on the main Orcie.
  d.log(`Later: ${["status", "down", "up", "signin"].map((c) => `\`${localCmd(d, c)}\``).join(", ")}.`);
  // #643 item 3 [automapal-orcie-be]: the optional cloud link, offered unless linked (#385: or run above when chosen up front); it comes before
  // the provider line so that one stays last (#234). A linked Orcie names its cloud address instead. A named stack gets no
  // hint: `orcie connect` takes no --stack and would link the main Orcie.
  let cloud: string | undefined;
  try { cloud = d.cloudName?.(); } catch { cloud = undefined; } // a failed read only drops the line, as in status
  if (cloud) d.log(`Cloud: linked as ${cloud} (\`${localCmd(d, "status")}\` shows it).`);
  else if (!d.stack) d.log(setupCloudNext(d));
  // #234 (owner 2026-12-18): setup never signs in to an AI provider; the page does (or `orcie provider signin <name>`).
  if (mode === "docker") d.log(SETUP_PROVIDER_NEXT);
  return 0;
}

/** #643 item 3: setup's closing hint for the optional cloud link (D86 `orcie connect`, or Settings → Connections). */
export const setupCloudNext = (d: { prebuilt?: boolean }): string =>
  `Optional: to reach Orcie away from this machine, link it to your Automapal account with \`${d.prebuilt ? "orcie" : "./orcie"} connect\` (or in Settings → Connections).`;

/** D142: polls /api/health until the server answers (up to `ms`). The settings port is the one `up` started it on. */
export async function awaitServer(d: Deps, ms = 60_000): Promise<boolean> {
  const s = readSettings(d);
  if (!s) return false;
  let told = false;
  for (let waited = 0; ; waited += 1000) {
    if ((await d.get(`${url(s.port)}/api/health`))?.status === 200) return true;
    if (waited >= ms) {
      // The unit is rebuilding the images of a new build before it listens: keep waiting (up to 30 minutes) and say why.
      if (waited >= BUILDING_MAX_MS || !imagesBuilding(d)) return false;
      if (!told) { told = true; d.log("Orcie is building its agent images before it starts (a new version; this can take several minutes). Waiting..."); }
    }
    await d.sleep(1000);
  }
}

/** D142: `orcie wait [--timeout=SECONDS]`: waits until the server answers and prints its address (the launcher runs it after `systemctl restart`). */
export async function waitCommand(d: Deps, args: readonly string[]): Promise<number> {
  const s = readSettings(d);
  if (!s) { d.log("Not set up yet. Run `orcie setup` first."); return 1; }
  const t = args.find((a) => a.startsWith("--timeout="));
  const secs = t ? Number(t.slice(10)) : 60;
  if (!Number.isInteger(secs) || secs < 1 || secs > 600) { d.log("--timeout must be 1 to 600 seconds."); return 1; }
  if (!(await awaitServer(d, secs * 1000))) {
    d.log(`Orcie did not answer within ${secs} seconds. See why with: journalctl -u orcie.service -n 50 --no-pager`);
    return 1;
  }
  d.log(`Orcie is running: ${url(s.port)}`);
  return 0;
}

/** A fresh one-time sign-in link from the running server (the service token never leaves this machine). */
export async function signInLink(d: Deps): Promise<string | undefined> {
  const s = readSettings(d);
  if (!s) return undefined;
  let token = "";
  try { token = readFileSync(join(d.dataDir, "service-token"), "utf8").trim(); } catch { return undefined; }
  const r = await d.post(`${url(s.port)}/api/local-signin/new`, { authorization: `Bearer ${token}` });
  const link = r?.status === 200 ? (r.body as { link?: string }).link : undefined;
  return typeof link === "string" ? link : undefined;
}

// ---------------------------------------------------------------- images

/**
 * D48: `images prune` removes Orcie image tags of other builds (orcie-agent, orcie-agent-codex, orcie-agent-gemini, orcie-browser, orcie-connectors), and keeps this
 * build's. It never forces: Docker refuses to remove an image a container (of any install) still uses, and that is reported.
 * Only the owner runs it; nothing else in Orcie removes images.
 */
export async function imagesCommand(d: Deps, args: readonly string[]): Promise<number> {
  const sub = args.find((a) => !a.startsWith("--"));
  const keep = new Set(Object.values(imagesFor(d.buildId)));
  const ls = await d.run("docker", ["image", "ls", "--format", "{{.Repository}}:{{.Tag}}"]);
  if (ls.code !== 0) { d.log("Docker isn't reachable."); return 1; }
  const ours = ls.stdout.split("\n").map((x) => x.trim()).filter((x) => /^orcie-(agent|agent-codex|agent-gemini|browser|connectors):[A-Za-z0-9_.-]+$/.test(x));
  if (sub === "list" || sub === undefined) {
    for (const i of ours) d.log(`${keep.has(i) ? "this build " : "other      "} ${i}`);
    if (!ours.length) d.log("No Orcie images.");
    return 0;
  }
  if (sub !== "prune") { d.log("Usage: images [list] | images prune"); return 1; }
  const others = ours.filter((i) => !keep.has(i));
  if (!others.length) { d.log("Nothing to remove: only this build's images are here."); return 0; }
  if (!(await d.confirm(`Remove ${others.length} Orcie image tag(s) of other builds? Images a container still uses are kept.`, false))) { d.log("Nothing changed."); return 0; }
  let removed = 0;
  for (const i of others) {
    const r = await d.run("docker", ["image", "rm", i]); // never --force
    if (r.code === 0) { removed++; d.log(`removed  ${i}`); } else d.log(`kept     ${i} (in use by a container, or Docker refused)`);
  }
  d.log(`${removed} removed, ${others.length - removed} kept.`);
  return 0;
}

// ---------------------------------------------------------------- uninstall

/**
 * `orcie uninstall` (owner's request, 2026-12-05): removes this install from the machine, one step at a time, each asked
 * first with "no" as the default, and only in a terminal. Deleting the data folder needs its name typed. The server key is
 * shared by every Orcie on the machine and we can't see every data folder that uses it, so it is never deleted here: the last
 * step only says where it is and what deleting it would break (lead's ruling). The command itself is left for the
 * package manager (or the clone folder) to remove, as its last line says: removing it from inside would delete what is
 * running, and Homebrew may remove other formulae with it.
 */
/** Files only an Orcie data folder has; uninstall deletes a folder only when it holds one of them (QA, backend). */
// Not settings.json alone: many apps keep one (backend). A folder Orcie never started in has neither, and is left to the owner.
const DATA_MARKERS = ["orcie.db", "service-token"];
const within = (child: string, parent: string) => { const r = relative(parent, child); return r === "" || (!r.startsWith("..") && !isAbsolute(r)); };
const real = (p: string) => { try { return realpathSync(p); } catch { return resolve(p); } };

/**
 * Why a data folder must not be deleted, or undefined when it may be: never `/`, the home folder or anything above it, the
 * install folder or anything holding it, and only a folder with an Orcie marker file. Judged on the real path (a symlink's
 * target), which is also what gets deleted.
 */
export function dataFolderRefusal(dataDir: string, o: { home: string; root: string }): string | undefined {
  const p = real(dataDir), home = real(o.home), root = real(o.root);
  if (p === "/" || p === resolve("/")) return "it is the root of the disk";
  if (within(home, p)) return p === home ? "it is your home folder" : "it holds your home folder";
  if (within(root, p)) return "it holds this Orcie install";
  if (!DATA_MARKERS.some((f) => existsSync(join(p, f)))) return `it has none of Orcie's files (${DATA_MARKERS.join(", ")})`;
  return undefined;
}

export async function uninstall(d: Deps, o: { keyPath?: string } = {}): Promise<number> {
  if (!d.interactive) { d.log("orcie uninstall asks before every step, so it only runs in a terminal. Nothing changed."); return 1; }
  const s = readSettings(d);
  const done: string[] = []; const kept: string[] = [];
  d.log("This removes Orcie from this machine, one step at a time. Each step asks first; answer no to keep that part.");
  d.log(`  install: ${d.root}`);
  d.log(`  data folder: ${d.dataDir}${s ? ` (port ${s.port})` : ""}`);

  // 1. The server and this install's containers (their files stay in the data folder until step 3).
  if (await d.confirm("1/4 Stop Orcie and remove this install's agent containers, with their networks and volumes? Other Orcie installs and other containers are not touched.", false)) {
    await down(d).catch(() => 1);
    const r = await d.runtime.removeWorkspace?.().catch(() => undefined);
    // Containers from before D48, under the workspace id: only those whose every mount is in this data folder (backend).
    const legacy = await d.runtime.removeLegacy?.(d.workspaceId, d.dataDir).catch(() => undefined);
    for (const l of legacy?.left ?? []) d.log(`  left ${l.name} in place: ${l.reason}`);
    // The lead: uninstall unloads the browser's profile from a shared Colima VM the owner allowed it in (only that profile).
    if ((await unloadShared(engineIo(d, false), d.dataDir)) === "unloaded") done.push("the browser's profile removed from your Colima VM");
    done.push(`${r ? `server stopped; ${r.containers} container(s), ${r.networks} network(s), ${r.volumes} volume(s) removed${r.left ? ` (${r.left.join(", ")} left: Docker didn't remove them)` : ""}` : "server stopped"}${legacy?.removed.length ? `; ${legacy.removed.length} older container(s) removed` : ""}`);
  } else kept.push("the server and its containers");
  const pid = readPid(d);
  // A server started by hand has no pid file: anything answering on the saved port counts as running (backend).
  const running = (pid !== undefined && d.alive(pid)) || (s !== undefined && (await d.get(`http://127.0.0.1:${s.port}/api/health`))?.status === 200);

  // 2. Images: every Orcie image, whatever build; Docker keeps any a container still uses (never --force).
  const ls = await d.run("docker", ["image", "ls", "--format", "{{.Repository}}:{{.Tag}}\t{{.Size}}"]);
  const images = ls.code === 0 ? ls.stdout.split("\n").map((x) => x.trim().split("\t")).filter(([n]) => /^orcie-(agent|agent-codex|agent-gemini|browser|connectors):[A-Za-z0-9_.-]+$/.test(n ?? "")) : [];
  if (images.length) {
    // Each image's build (D47 label), so the owner sees when they remove more than this install's: another install's images
    // that no container uses right now go too, and that install rebuilds them on its next `up`.
    d.log("2/4 Orcie images on this machine:");
    for (const [n, size] of images) {
      const b = await imageBuild(d, n!);
      d.log(`  ${n}  ${size ?? ""}  ${b === undefined ? "build unknown" : b === d.buildId ? `this install (${b})` : `other build (${b})`}`);
    }
    if (await d.confirm(`2/4 Remove all ${images.length} Orcie image(s) above, other builds' included? Docker keeps any image a container still uses; another install rebuilds what it needs on its next up.`, false)) {
      let removed = 0;
      for (const [n] of images) if ((await d.run("docker", ["image", "rm", n!])).code === 0) removed++; else d.log(`  kept ${n} (in use, or Docker refused)`);
      done.push(`${removed} image(s) removed`); if (removed < images.length) kept.push(`${images.length - removed} image(s) still in use`);
    } else kept.push("the images");
  } else d.log(ls.code === 0 ? "2/4 No Orcie images here." : "2/4 Docker isn't reachable, so images are left as they are.");

  // 3. The data folder: conversations, agents' files and memory, sign-ins, 2FA. Gone for good, so its name must be typed.
  if (existsSync(d.dataDir)) {
    const refusal = dataFolderRefusal(d.dataDir, { home: d.home ?? homedir(), root: d.root });
    const target = real(d.dataDir);
    const link = lstatSync(d.dataDir).isSymbolicLink();
    if (refusal) { d.log(`3/4 Not offered: ${d.dataDir} won't be deleted, because ${refusal}. Delete Orcie's files there yourself if you mean to.`); kept.push(`the data folder (${d.dataDir})`); }
    else if (running) { d.log(`3/4 Skipped: Orcie is still running${s ? ` (something answers on port ${s.port})` : ""}, so its data folder stays. Stop it (step 1) first.`); kept.push("the data folder"); }
    else {
      d.log(`3/4 The data folder ${target}${link ? ` (linked from ${d.dataDir})` : ""} holds every conversation, the agents' files and memory, your AI sign-ins and two-step sign-in. Deleting it can't be undone.`);
      const name = basename(target);
      const typed = (await d.ask(`    To delete it, type its name (${name}); anything else keeps it`, "")).trim();
      if (typed === name) {
        // The real folder, not just a link to it: otherwise the secrets would stay on disk (QA).
        rmSync(target, { recursive: true, force: true });
        if (link) rmSync(d.dataDir, { force: true });
        done.push(`data folder deleted (${target}${link ? `, and the link ${d.dataDir}` : ""})`);
      } else { kept.push(`the data folder (${target})`); d.log("    Kept."); }
    }
  }

  // 4. The server key: shared by every Orcie on this machine. Never deleted here (we can't see every data folder that uses it).
  if (o.keyPath && existsSync(o.keyPath)) {
    d.log(`4/4 Kept the server key: ${o.keyPath}. Every Orcie on this machine shares it (a clone, a second install, a test stack),`);
    d.log("    and deleting it would sign each of them out of two-step sign-in (orcie 2fa-reset). If no other Orcie is left here,");
    d.log("    you can delete that file yourself.");
    kept.push(`the server key (${o.keyPath})`);
  }

  d.log("");
  d.log(done.length ? `Removed: ${done.join("; ")}.` : "Nothing was removed.");
  if (kept.length) d.log(`Kept: ${kept.join("; ")}.`);
  d.log(d.prebuilt ? "To remove the orcie command itself: brew uninstall --cask automapal/tap/orcie" : `To remove the orcie command itself, delete this folder: ${d.root}`);
  return 0;
}

// ---------------------------------------------------------------- reset

/** What `orcie reset` reaches outside this module (wired in orcie.ts; fakes in tests). */
export interface ResetDeps {
  /** The signed delete to the cloud with this Orcie's own key: "none" when it never registered. */
  deregister(): Promise<"deleted" | "unknown" | "none" | { retry: string }>;
  /** Turns the login item off (macOS); nothing when there is none. */
  autostartOff(): Promise<void>;
  /** Deletes the Colima VM setup made for Orcie (profile "orcie"), never another profile; false when there is none. */
  deleteVm(): Promise<"deleted" | "none" | "failed">;
  keyPath?: string;
}

/**
 * `orcie reset` (owner, 2026-12-06: "nuke the whole local Orcie: every agent, the passwords, deregister, 2FA, everything, so the
 * user can install again"). One question, answered by typing `reset`, then all of it, in an order that never strands the
 * cloud name: stop and remove the containers, release the name with this Orcie's own key, then the images, the login item,
 * the data folder (conversations, agents' files, vault, AI sign-ins, two-step, sign-ins), the server key and Orcie's VM.
 * If the cloud can't be told, it stops before deleting anything it would need to try again (`--offline` goes on anyway).
 * The orcie command itself stays, so `orcie setup` starts again.
 */
export async function reset(d: Deps, r: ResetDeps, o: { yes?: boolean; offline?: boolean } = {}): Promise<number> {
  const s = readSettings(d);
  // #192: a named stack's reset removes only that stack: its containers, networks, volumes and data folder. Never the shared
  // images, the login item, the server key or the Docker VM, which the main Orcie uses.
  const own = d.stack !== undefined;
  if (own) d.log(`orcie reset --stack=${d.stack!.name} removes only the "${d.stack!.name}" stack: its agents, containers, vault and data folder. The main Orcie, the images and the Docker VM stay.`);
  else d.log("orcie reset removes this Orcie from this machine completely, so you can install it again from the start:");
  if (!own) {
    d.log("  - every agent, with its container, files and memory, and every conversation");
    d.log("  - the vault (passwords), your AI sign-ins, two-step sign-in and every browser sign-in");
    d.log("  - its cloud name and registration (the name is released), and the login item");
    d.log(`  - Orcie's images, the server key${d.prebuilt ? ", and Orcie's Docker VM (Colima profile \"orcie\")" : ""}`);
  }
  d.log(`  data folder: ${d.dataDir}${s ? ` (port ${s.port})` : ""}`);
  const refusal = existsSync(d.dataDir) ? dataFolderRefusal(d.dataDir, { home: d.home ?? homedir(), root: d.root }) : undefined;
  if (refusal) { d.log(`Not resetting: ${d.dataDir} won't be deleted, because ${refusal}. Nothing changed.`); return 1; }
  if (!o.yes) {
    if (!d.interactive) { d.log("orcie reset asks you to type `reset` first, so it only runs in a terminal (or with --yes). Nothing changed."); return 1; }
    const typed = (await d.ask("This can't be undone. Type reset to go on; anything else stops", "")).trim();
    if (typed !== "reset") { d.log("Stopped. Nothing changed."); return 1; }
  }
  // QA: the two checks that can stop the run come before anything is removed, so a stopped run has removed nothing and can
  // simply be run again. Only the login item is unloaded and the server stopped first (containers, volumes and data stay).
  const done: string[] = [];
  // The login item first (it only unloads it; nothing is removed): its watchdog (launchd KeepAlive) can then never start the
  // server again between the stop and the checks below (QA).
  if (!own) await r.autostartOff().catch(() => undefined);
  await down(d).catch(() => 1);
  const pid = readPid(d);
  if ((pid !== undefined && d.alive(pid)) || (s !== undefined && (await d.get(`http://127.0.0.1:${s.port}/api/health`))?.status === 200)) {
    d.log(`Orcie is still running${s ? ` on port ${s.port}` : ""}, so nothing was removed (the login item was turned off; orcie autostart on turns it back on). Stop it, then run orcie reset again.`);
    return 1;
  }
  const cloud = existsSync(d.dataDir) ? await r.deregister().catch((e: unknown) => ({ retry: String(e) })) : "none";
  if (typeof cloud === "object") {
    if (!o.offline) {
      d.log(`The cloud didn't confirm the release of this Orcie's name (${cloud.retry}). The server was stopped (and the login item turned off) and nothing was removed:`);
      d.log("run orcie reset again when this machine is online. Or run orcie reset --offline to delete everything anyway; the name is then NOT released.");
      return 1;
    }
    // #386 (5) [automapal-orcie-be-4]: the cloud was never told, so the name stays this old instance's with no expiry (cloud audit (4)).
    done.push("cloud not reached (--offline): the name was NOT released; it stays linked to this old Orcie until you unlink it on your account page");
  } else if (cloud !== "none") done.push(cloud === "deleted" ? "cloud name released" : "the cloud had no record of it");
  const ws = await d.runtime.removeWorkspace?.().catch(() => undefined);
  await unloadShared(engineIo(d, false), d.dataDir).catch(() => "failed"); // before the data folder (and its consent record) goes
  await d.runtime.removeLegacy?.(d.workspaceId, d.dataDir).catch(() => undefined);
  done.unshift(ws ? `server stopped; ${ws.containers} container(s), ${ws.networks} network(s), ${ws.volumes} volume(s) removed${ws.left ? ` (${ws.left.join(", ")} left: Docker didn't remove them)` : ""}` : "server stopped");
  const ls = own ? { code: 1, stdout: "", stderr: "" } : await d.run("docker", ["image", "ls", "--format", "{{.Repository}}:{{.Tag}}"]);
  const images = ls.code === 0 ? ls.stdout.split("\n").map((x) => x.trim()).filter((n) => /^orcie-(agent|agent-codex|agent-gemini|browser|connectors)[^\s]*:/.test(n)) : [];
  let removed = 0;
  for (const n of images) if ((await d.run("docker", ["image", "rm", n])).code === 0) removed++;
  if (images.length) done.push(`${removed} of ${images.length} image(s) removed`);
  if (existsSync(d.dataDir)) {
    const target = real(d.dataDir); const link = lstatSync(d.dataDir).isSymbolicLink();
    rmSync(target, { recursive: true, force: true }); if (link) rmSync(d.dataDir, { force: true });
    done.push("data folder deleted (agents, conversations, vault, sign-ins, two-step)");
  }
  if (!own && r.keyPath && existsSync(r.keyPath)) { rmSync(r.keyPath, { force: true }); done.push("server key deleted"); }
  if (d.prebuilt && !own) {
    const vm = await r.deleteVm().catch(() => "failed" as const);
    if (vm === "deleted") done.push("Orcie's Docker VM deleted"); else if (vm === "failed") done.push("Orcie's Docker VM could not be deleted (run: colima delete orcie)");
  }
  d.log("");
  d.log(`Reset: ${done.join("; ")}.`);
  d.log(own ? `To start again: orcie setup --stack=${d.stack!.name}` : "To start again: orcie setup");
  return 0;
}

// ---------------------------------------------------------------- providers

export async function providerCommand(d: Deps, args: readonly string[]): Promise<number> {
  const [sub, name] = args.filter((a) => !a.startsWith("--"));
  if (sub === "list" || sub === undefined) {
    const have = d.credentials.list("provider");
    d.log(have.length ? `Signed in: ${have.join(", ")}` : "No provider is signed in.");
    return 0;
  }
  if (name === "openai") {
    if (sub === "signin") {
      if (!d.signInOpenAI) { d.log("OpenAI sign-in is not available here."); return 1; }
      try { await d.signInOpenAI(args.includes("--browser")); } catch (e) { d.log(`Sign-in failed: ${e instanceof Error ? e.message : "unknown error"}`); return 1; }
      d.log("OpenAI is signed in. Agents can use it once setup has built the Codex image."); return 0;
    }
    if (sub === "remove") {
      if (!(await d.confirm("Sign out of ChatGPT? Agents on OpenAI will stop answering until you sign in again.", false))) { d.log("Nothing changed."); return 0; }
      d.credentials.remove("provider", "openai"); d.log("Removed."); return 0;
    }
  }
  if (name === "gemini") {
    if (sub === "signin") {
      if (!d.signInGemini) { d.log("Gemini sign-in is not available here."); return 1; }
      try { await d.signInGemini(); } catch (e) { d.log(`Sign-in failed: ${e instanceof Error ? e.message : "unknown error"}`); return 1; }
      d.log("Gemini is signed in with your Google account. Agents can use it once setup has built the Gemini image."); return 0;
    }
    if (sub === "remove") {
      if (!(await d.confirm("Sign out of Google for Gemini? Agents on Gemini will stop answering until you sign in again.", false))) { d.log("Nothing changed."); return 0; }
      d.credentials.remove("provider", "gemini"); d.log("Removed."); return 0;
    }
  }
  if (name === "openrouter") {
    if (sub === "signin") {
      if (!d.signInOpenRouter) { d.log("OpenRouter sign-in is not available here."); return 1; }
      try { await d.signInOpenRouter(); } catch (e) { d.log(`Sign-in failed: ${e instanceof Error ? e.message : "unknown error"}`); return 1; }
      d.log("OpenRouter is signed in. Agents can use it now (they run Claude Code in the Claude image)."); return 0;
    }
    if (sub === "remove") {
      if (!(await d.confirm("Remove the OpenRouter key? Agents on OpenRouter will stop answering until you add one again.", false))) { d.log("Nothing changed."); return 0; }
      d.credentials.remove("provider", "openrouter"); d.log("Removed."); return 0;
    }
  }
  if (name === "deepseek") {
    if (sub === "signin") {
      if (!d.signInDeepSeek) { d.log("DeepSeek sign-in is not available here."); return 1; }
      try { await d.signInDeepSeek(); } catch (e) { d.log(`Sign-in failed: ${e instanceof Error ? e.message : "unknown error"}`); return 1; }
      d.log("DeepSeek is signed in. Agents can use it now (they run Claude Code in the Claude image)."); return 0;
    }
    if (sub === "remove") {
      if (!(await d.confirm("Remove the DeepSeek key? Agents on DeepSeek will stop answering until you add one again.", false))) { d.log("Nothing changed."); return 0; }
      d.credentials.remove("provider", "deepseek"); d.log("Removed."); return 0;
    }
  }
  if (name !== "claude" && name !== "openai" && name !== "gemini") { d.log("Known providers: claude, openai, gemini, openrouter, deepseek."); return 1; }
  if (sub === "signin") {
    try { await d.signInClaude(args.includes("--paste")); } catch (e) { d.log(`Sign-in failed: ${e instanceof Error ? e.message : "unknown error"}`); return 1; }
    d.log("Claude is signed in."); return 0;
  }
  if (sub === "remove") {
    if (!(await d.confirm("Remove the Claude login? Agents on Claude will stop answering until you sign in again.", false))) { d.log("Nothing changed."); return 0; }
    d.credentials.remove("provider", "claude"); d.log("Removed."); return 0;
  }
  d.log("Usage: provider list | provider signin claude [--paste] | provider signin openai | provider signin gemini | provider signin openrouter | provider signin deepseek | provider remove claude|openai|gemini|openrouter|deepseek");
  return 1;
}

// ---------------------------------------------------------------- public address (L2.5)

/** The same rule as the server's: one lower-case DNS name with a dot; never an IP literal or a loopback name. */
export const PUBLIC_HOST_PATTERN = /^(?=.{4,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

/**
 * `orcie public on <host> [--port=N] | off | status | link`. On: the server opens a second, loopback-only listener for a tunnel
 * (cloudflared) to point at, answering only to <host>, with two-step sign-in required. Takes effect at the next `orcie restart`.
 */
export async function publicCommand(d: Deps, args: readonly string[]): Promise<number> {
  const s = readSettings(d);
  if (!s) { d.log("Not set up yet. Run `orcie setup` first."); return 1; }
  const sub = args[0] ?? "status";
  if (sub === "tailscale") return tailscaleCommand(d, s, args.slice(1));
  switch (sub) {
    case "on": {
      const host = (args[1] ?? "").toLowerCase();
      if (!PUBLIC_HOST_PATTERN.test(host)) { d.log("Usage: orcie public on <name> [--port=N], with one DNS name such as app.example.com."); return 1; }
      const pf = args.find((a) => a.startsWith("--port="));
      const port = pf ? Number(pf.slice(7)) : s.port + 1;
      if (!Number.isInteger(port) || port < 1024 || port > 65535 || port === s.port) { d.log("--port must be 1024 to 65535 and not Orcie's own port."); return 1; }
      writeSettings(d, { ...s, publicHost: host, publicPort: port });
      d.log(`Public address set: https://${host}, served on 127.0.0.1:${port} for the tunnel (point it there and nowhere else).`);
      d.log("Two-step sign-in is required there: set it up on this computer's page first. Run `orcie restart` to apply it.");
      return 0;
    }
    case "off": {
      const { publicHost: _h, publicPort: _p, ...rest } = s;
      writeSettings(d, rest);
      d.log(s.publicHost ? "Public address removed. Run `orcie restart` to close it." : "The public address was not on.");
      return 0;
    }
    case "status":
      d.log(s.publicHost ? `Public address: https://${s.publicHost} (tunnel target 127.0.0.1:${s.publicPort}).` : "Public address: off. `orcie public on <name>` turns it on.");
      return 0;
    case "link": {
      if (!s.publicHost) { d.log("The public address is off."); return 1; }
      let token = "";
      try { token = readFileSync(join(d.dataDir, "service-token"), "utf8").trim(); } catch { d.log("No service token: is Orcie set up here?"); return 1; }
      const r = await d.post(`${url(s.port)}/api/local-signin/new?public=1`, { authorization: `Bearer ${token}` });
      const link = r?.status === 200 ? (r.body as { link?: string }).link : undefined;
      if (typeof link !== "string") { d.log(r?.status === 409 ? "The running server has no public address yet: run `orcie restart`." : "Could not get a link: is Orcie running? (`orcie up`)"); return 1; }
      d.log(`One-time link for the public address (10 minutes, works once; your two-step code is asked next):\n${link}`);
      return 0;
    }
    default:
      d.log("Usage: orcie public on <name> [--port=N] | off | status | link, or orcie public tailscale on [--port=N] | off | status | link");
      return 1;
  }
}

/**
 * D107: `orcie public tailscale on [--port=N] | off | status | link` (design docs/design/d107-tailscale.md § 5). Only `tailscale serve`,
 * never `funnel`. Each tailscale call runs first as this user (macOS, or Linux with `tailscale set --operator=$USER`); only after an
 * access-denied answer does it rerun that one call as `sudo tailscale …`, with the terminal attached. Applied to the running Orcie at once (applyListener).
 */
export const TAILSCALE_DEFAULT_PORT = 7797;
const TS_DENIED = /access denied|permission denied|--operator|run.*sudo|must be root/i;
type TsOut = { code: number; stdout: string; stderr: string };
/** The CLI's own message, without the version-skew warning a Homebrew CLI beside the macOS app's daemon prints on every call. */
const tsText = (r: TsOut) => `${r.stderr}\n${r.stdout}`.split("\n").map((l) => l.trim()).filter((l) => l !== "" && !/^Warning: client version /i.test(l)).join("\n");
async function tsCall(d: Deps, bin: string, args: readonly string[], change: boolean): Promise<TsOut> {
  if (args.includes("funnel")) throw new Error("orcie never runs tailscale funnel");
  const r = await d.run(bin, args, { timeoutMs: 15_000 });
  if (r.code === 0 || !change || !TS_DENIED.test(tsText(r))) return r;
  d.log(`Tailscale needs administrator rights for this step: running \`sudo tailscale ${args.join(" ")}\`.`);
  return d.run("sudo", [bin, ...args], { inherit: true, timeoutMs: 120_000 });
}
const tsJson = (r: TsOut): Record<string, unknown> | undefined => {
  if (r.code !== 0) return undefined;
  try { const v: unknown = JSON.parse(r.stdout.trim() === "" ? "{}" : r.stdout); return v && typeof v === "object" && !Array.isArray(v) ? v as Record<string, unknown> : undefined; } catch { return undefined; }
};
/** What else `serve` already does on `<name>:443`: another target there, or a raw TCP forward of 443. */
function tsBusy(status: Record<string, unknown>, name: string, port: number): boolean {
  const web = (status["Web"] ?? {}) as Record<string, { Handlers?: Record<string, { Proxy?: unknown }> }>;
  const here = web[`${name}:443`]?.Handlers;
  if (here && Object.values(here).some((h) => proxyPort(h?.Proxy) !== port)) return true;
  const tcp = ((status["TCP"] ?? {}) as Record<string, { TCPForward?: unknown }>)["443"];
  return tcp?.TCPForward !== undefined;
}
async function tailscaleCommand(d: Deps, s: Settings, args: readonly string[]): Promise<number> {
  const sub = args[0] ?? "status";
  const bin = (d.tailscaleBin ?? findTailscale)();
  switch (sub) {
    case "on": {
      if (!bin) { d.log("tailscale_missing: the Tailscale CLI isn't installed here (https://tailscale.com/download)."); return 1; }
      const self = tsJson(await d.run(bin, ["status", "--json"], { timeoutMs: 15_000 }));
      if (!self || self["BackendState"] !== "Running") { d.log("tailscale_logged_out: Tailscale isn't running or signed in on this machine. Run `tailscale up`, then try again."); return 1; }
      const name = String((self["Self"] as { DNSName?: unknown } | undefined)?.DNSName ?? "").replace(/\.$/, "").toLowerCase();
      if (!TAILSCALE_NAME_RE.test(name)) { d.log("tailscale_no_name: this machine has no tailnet name; turn on MagicDNS in the Tailscale admin console."); return 1; }
      const pf = args.find((a) => a.startsWith("--port="));
      let port = pf ? Number(pf.slice(7)) : s.tailscalePort ?? 0;
      if (!pf && !port) { for (let p = TAILSCALE_DEFAULT_PORT; p < TAILSCALE_DEFAULT_PORT + 20; p++) if (await d.portFree(p)) { port = p; break; } }
      if (!Number.isInteger(port) || port < 1024 || port > 65535 || port === s.port || port === s.publicPort || port === s.lanPort) { d.log(pf ? "--port must be 1024 to 65535 and not one of Orcie's own ports." : `No free port from ${TAILSCALE_DEFAULT_PORT} to ${TAILSCALE_DEFAULT_PORT + 19}: pass --port=N.`); return 1; }
      const serve = tsJson(await d.run(bin, ["serve", "status", "--json"], { timeoutMs: 15_000 }));
      if (!serve) { d.log("tailscale_status_unknown: could not read `tailscale serve status`; nothing was changed."); return 1; }
      const allow = (serve["AllowFunnel"] ?? {}) as Record<string, unknown>;
      if (allow[`${name}:443`] === true || funnelReaches(serve, port)) { d.log("tailscale_funnel_on: Tailscale Funnel is on for this address, which would put Orcie on the public internet. Turn it off (`tailscale funnel --https=443 off`), then try again. Nothing was changed."); return 1; }
      if (tsBusy(serve, name, port)) { d.log(`tailscale_port_busy: \`tailscale serve\` already serves something else on https://${name}. Remove it first (\`tailscale serve status\`). Nothing was changed.`); return 1; }
      if (!pointsHere(serve, name, port)) {
        const r = await tsCall(d, bin, ["serve", "--bg", "--https=443", `http://127.0.0.1:${port}`], true);
        // Decided by the serve config afterwards, not by the call's output: warnings go to stderr, and sudo's output isn't captured.
        const after = tsJson(await d.run(bin, ["serve", "status", "--json"], { timeoutMs: 15_000 }));
        if (!after || !pointsHere(after, name, port) || funnelReaches(after, port)) {
          // Serve is off for the tailnet until an admin enables it: pass on Tailscale's own enable link (only a login.tailscale.com one).
          const link = /https:\/\/login\.tailscale\.com\/f\/serve\?[A-Za-z0-9=&._~%-]+/.exec(tsText(r))?.[0];
          if (/serve is not enabled on your tailnet/i.test(tsText(r))) {
            d.log(`tailscale_serve_disabled: Serve is not enabled on your tailnet. ${link ? `Enable it here: ${link}` : "Enable it in the Tailscale admin console (Settings, Serve)."}\nThen run \`orcie public tailscale on\` again. Nothing was saved.`);
            return 1;
          }
          const why = tsText(r) || (r.code === 124 ? "it did not finish within 15 seconds" : `exit code ${r.code}`);
          d.log(`Tailscale did not set up serve for Orcie (exit ${r.code}): ${why}\nNothing was saved.`);
          return 1;
        }
      }
      writeSettings(d, { ...s, tailscalePort: port, tailscaleName: name });
      d.log(`Tailscale access set: https://${name}, served by \`tailscale serve\` (inside your tailnet only, never Funnel) to 127.0.0.1:${port}.`);
      await applyListener(d, s, "tailscale", { port, name });
      d.log("Next, `orcie public tailscale link` for a sign-in link. Two-step sign-in is required there.");
      return 0;
    }
    case "off": {
      if (!s.tailscalePort) { d.log("Tailscale access was not on."); return 0; }
      const { tailscalePort: _p, tailscaleName: _n, ...rest } = s;
      writeSettings(d, rest);
      const r = bin ? await tsCall(d, bin, ["serve", "--https=443", "off"], true) : undefined;
      d.log(r?.code === 0 ? "Tailscale access removed and its serve entry deleted." : "Tailscale access removed from Orcie, but the serve entry could not be deleted: run `tailscale serve --https=443 off`.");
      await applyListener(d, s, "tailscale", null);
      return 0;
    }
    case "status": {
      if (!s.tailscalePort || !s.tailscaleName) { d.log("Tailscale access: off. `orcie public tailscale on` turns it on."); return 0; }
      const serve = bin ? tsJson(await d.run(bin, ["serve", "status", "--json"], { timeoutMs: 15_000 })) : undefined;
      d.log(`Tailscale access: on, https://${s.tailscaleName} -> 127.0.0.1:${s.tailscalePort}.`);
      if (!serve) d.log("Could not read `tailscale serve status`: the listener refuses requests until it can (tailscale_status_unknown).");
      else {
        if (funnelReaches(serve, s.tailscalePort)) d.log("Funnel is on for it: the listener refuses every request (tailscale_funnel_on) until Funnel is off.");
        if (!pointsHere(serve, s.tailscaleName, s.tailscalePort)) d.log("`tailscale serve` no longer points at Orcie: run `orcie public tailscale on` again.");
      }
      let token = "";
      try { token = readFileSync(join(d.dataDir, "service-token"), "utf8").trim(); } catch { /* not running */ }
      const v = token ? await d.get(`${url(s.port)}/api/tailscale`, { authorization: `Bearer ${token}` }) : undefined;
      const until = v?.status === 200 ? (v.body as { lockedUntil?: unknown }).lockedUntil : undefined;
      if (typeof until === "string") d.log(`Sign-in over Tailscale is locked until ${until} after too many failed attempts. This computer and your cloud address still work.`);
      return 0;
    }
    case "link": {
      if (!s.tailscalePort) { d.log("Tailscale access is off."); return 1; }
      let token = "";
      try { token = readFileSync(join(d.dataDir, "service-token"), "utf8").trim(); } catch { d.log("No service token: is Orcie set up here?"); return 1; }
      const r = await d.post(`${url(s.port)}/api/local-signin/new?tailscale=1`, { authorization: `Bearer ${token}` });
      const link = r?.status === 200 ? (r.body as { link?: string }).link : undefined;
      if (typeof link !== "string") { d.log(r?.status === 409 ? "The running Orcie has no Tailscale address open: run `orcie public tailscale on` again." : r?.status === 429 ? "Sign-in over Tailscale is locked after too many failed attempts: see `orcie public tailscale status`." : "Could not get a link: is Orcie running? (`orcie up`)"); return 1; }
      d.log(`One-time link for your tailnet address (10 minutes, works once, only there; your two-step code is asked next):\n${link}`);
      return 0;
    }
    default:
      d.log("Usage: orcie public tailscale on [--port=N] | off | status | link");
      return 1;
  }
}

/** D137: `orcie owner-password reset`: removes the owner's password and login name (a forgotten password is reset only here, on this machine). */
export async function ownerPasswordCommand(d: Deps, args: readonly string[]): Promise<number> {
  const s = readSettings(d);
  if (!s) { d.log("Not set up yet. Run `orcie setup` first."); return 1; }
  if ((args[0] ?? "") !== "reset") { d.log("Usage: orcie owner-password reset"); return 1; }
  let token = "";
  try { token = readFileSync(join(d.dataDir, "service-token"), "utf8").trim(); } catch { d.log("No service token: is Orcie set up here?"); return 1; }
  const r = await d.post(`${url(s.port)}/api/owner/password/reset`, { authorization: `Bearer ${token}` });
  if (r?.status !== 200) { d.log("Could not reset: is Orcie running? (`orcie up`)"); return 1; }
  const removed = (r.body as { removed?: boolean }).removed === true;
  d.log(removed ? "The owner's password and login name are removed and every owner session is signed out. Sign in with Google or `orcie signin`, then set a new password in Settings." : "No owner password was set. Every owner session is signed out.");
  return 0;
}

/**
 * Asks the running Orcie to open or close a listener now (POST /api/listeners, service token), so `on`/`off` need no restart.
 * Says what happened: applied, nothing running (the next start reads the settings), or the restart still needed and why.
 */
/** Returns "no_lan" when the running server has the home network on but every interface is point-to-point (#187), having said nothing. */
async function applyListener(d: Deps, s: Settings, what: "lan" | "tailscale", want: { port: number; name?: string } | null): Promise<"no_lan" | void> {
  const readToken = () => { try { return readFileSync(join(d.dataDir, "service-token"), "utf8").trim(); } catch { return ""; /* not set up to run: the next start reads the settings */ } };
  const post = async (token: string) => token ? await d.post(`${url(s.port)}/api/listeners`, { authorization: `Bearer ${token}` }, { json: { [what]: want } }) : undefined;
  let r = await post(readToken());
  // D142: on a server install the unit may still be starting (`sudo orcie up` returns before the server answers): wait for it and apply live.
  if (!r && d.serverMode === true && !existsSync(stoppedMark(d)) && await awaitServer(d)) r = await post(readToken());
  if (!r) { d.log("Orcie isn't running: it applies this at the next start (`orcie up`)."); return; }
  if (r.status === 200 && what === "lan" && want && (r.body as { lan?: { noLanInterface?: boolean } } | undefined)?.lan?.noLanInterface === true) return "no_lan";
  if (r.status === 200) { d.log(want ? "Applied now: the running Orcie opened it (no restart needed)." : "Applied now: the running Orcie closed it and signed out its sessions there (no restart needed)."); return; }
  if (r.status === 409) {
    const why = String(((r.body as { failed?: Record<string, unknown> } | undefined)?.failed ?? {})[what] ?? "unknown error");
    d.log(`The running Orcie could not open it (${why}). The setting is saved: fix that, then run \`orcie restart\`.`);
    return;
  }
  d.log("This Orcie is older than this command: run `orcie restart` to apply it.");
}

/** D144: what the server says about the HTTPS name of the home network (a read; it also starts a step of the order). */
async function lanTlsState(d: Deps, s: { port: number }): Promise<{ on: boolean; https: boolean; port?: number; tls: { state: string; name?: string; readyBy?: number; error?: string; notAfter?: string }; linked?: boolean } | undefined> {
  let token = "";
  try { token = readFileSync(join(d.dataDir, "service-token"), "utf8").trim(); } catch { return undefined; }
  const r = await d.post(`${url(s.port)}/api/local-signin/new?lan-tls=1`, { authorization: `Bearer ${token}` });
  return r?.status === 200 ? r.body as never : undefined;
}
/**
 * D144: after the home network is on, wait (about 90 s) for its HTTPS name and say how it went. The server reports the addresses, orders the
 * certificate and installs it by itself; this only watches. Returns true when HTTPS is serving. Never fails setup: when it isn't ready the
 * plain-http link keeps working and the order goes on in the background.
 */
export async function ensureLanTls(d: Deps, o: { timeoutS?: number; quietUnlinked?: boolean } = {}): Promise<boolean> {
  const s = readSettings(d);
  if (!s?.lanPort) return false;
  for (let waited = 0; ; waited += 3) {
    const st = await lanTlsState(d, s);
    if (st?.https) { d.log(`HTTPS is ready on the home network: https://${st.tls.name ?? "your name"}:${st.port ?? s.lanPort}`); return true; }
    if (st?.tls.state === "queued") {
      const t = st.tls.readyBy !== undefined ? new Date(st.tls.readyBy * 1000).toISOString().replace("T", " ").slice(0, 16) + " UTC" : "soon";
      d.log(`Your HTTPS name is queued; it's ready by ${t}; the http link works meanwhile.`);
      return false;
    }
    // The certificate is in; the listener picks it up within a minute: keep looking, but only as long as the wait (QA-1: it must never hang setup).
    if (st?.tls.state === "active" && waited < (o.timeoutS ?? 90)) { await d.sleep(3000); continue; }
    if (st?.tls.state === "error" || st?.tls.state === "waiting") { d.log(`HTTPS for the home network isn't ready (${st.tls.error ?? st.tls.state}); the http link works meanwhile, and it retries by itself. \`orcie lan status\` shows when it is.`); return false; }
    // Right after a link the name is still being claimed ("none" for a few seconds): keep looking for the wait, then say what is missing.
    // A box that is not linked at all says so at once (older servers send no `linked`: they get the wait).
    // #180: setup (`--wait`) says it once itself, after the link.
    // QA-2 [automapal-orcie-be]: a linked box still at "none" when the wait ends is not told to link: it gets "isn't ready yet" below.
    if (st?.tls.state === "none" && (st.linked === false || (st.linked === undefined && waited >= (o.timeoutS ?? 90)))) { if (!o.quietUnlinked) d.log("HTTPS for the home network needs this server linked to the Automapal cloud (`sudo orcie connect`); the http link works meanwhile."); return false; }
    if (waited >= (o.timeoutS ?? 90)) { d.log("HTTPS for the home network isn't ready yet; the http link works meanwhile, and it goes on in the background. `orcie lan status` shows when it is."); return false; }
    await d.sleep(3000);
  }
}

/** D136: `orcie lan on [--port=N] | off | status | link`. Plain http on private addresses only; owners only; no secrets over it. */
export const LAN_DEFAULT_PORT = 7787;
export async function lanCommand(d: Deps, args: readonly string[]): Promise<number> {
  const s = readSettings(d);
  if (!s) { d.log("Not set up yet. Run `orcie setup` first."); return 1; }
  const sub = args[0] ?? "status";
  switch (sub) {
    case "on": {
      const pf = args.find((a) => a.startsWith("--port="));
      let port = pf ? Number(pf.slice(7)) : s.lanPort ?? 0;
      if (!pf && !port) { for (let p = LAN_DEFAULT_PORT; p < LAN_DEFAULT_PORT + 20; p++) if (await d.portFree(p)) { port = p; break; } }
      if (!Number.isInteger(port) || port < 1024 || port > 65535 || port === s.port || port === s.publicPort) { d.log(pf ? "--port must be 1024 to 65535 and not one of Orcie's own ports." : `No free port from ${LAN_DEFAULT_PORT} to ${LAN_DEFAULT_PORT + 19}: pass --port=N.`); return 1; }
      writeSettings(d, { ...s, lanPort: port });
      // #187 walk on 0.1.150: on a cloud VM (point-to-point only) nothing opens, so none of the plain-http or HTTPS lines apply.
      // Setup prints the reason and the way in next; by hand, `lan link` does.
      const said: string[] = [];
      if (await applyListener({ ...d, log: (l) => said.push(l) }, s, "lan", { port }) === "no_lan") {
        d.log(`Home-network access is saved on port ${port}, but nothing is open on it: this machine has no home-network interface.`);
        if (!args.includes("--wait")) d.log("`orcie lan link` says how to open Orcie instead.");
        return 0;
      }
      d.log(`Home-network access set on port ${port}.`);
      for (const l of said) d.log(l);
      let tok = "";
      try { tok = readFileSync(join(d.dataDir, "service-token"), "utf8").trim(); } catch { /* unknown below */ }
      const st = tok ? await d.post(`${url(s.port)}/api/2fa/local-status`, { authorization: `Bearer ${tok}` }) : undefined;
      const enrolled = st?.status === 200 ? (st.body as { enrolled?: boolean }).enrolled : undefined;
      d.log("It is plain http: anyone on your network can read what you see and type there, so passwords, tokens and owner-power actions are refused over it. Owners only.");
      // D144: `--wait` (setup uses it) then waits up to 90 s for the HTTPS name; the link it leads to needs no two-step. Never fails: without HTTPS the lines below stand.
      if (args.includes("--wait") && await ensureLanTls(d, { quietUnlinked: true })) { d.log("Next, `orcie lan link` for an encrypted sign-in link."); return 0; }
      // #180: setup (the only `--wait` caller) prints the link itself next.
      if (args.includes("--wait")) return 0;
      void enrolled; // #187 walk: two-step isn't forced on the home network (D144), so the link is the next step either way
      d.log("Next, `orcie lan link` for a sign-in link.");
      return 0;
    }
    case "off": {
      const { lanPort: _l, ...rest } = s;
      writeSettings(d, rest);
      if (!s.lanPort) { d.log("Home-network access was not on."); return 0; }
      d.log("Home-network access removed.");
      await applyListener(d, s, "lan", null);
      return 0;
    }
    case "status": {
      if (!s.lanPort) { d.log("Home-network access: off. `orcie lan on` turns it on."); return 0; }
      let token = "";
      try { token = readFileSync(join(d.dataDir, "service-token"), "utf8").trim(); } catch { /* shown as not running below */ }
      d.log(`Home-network access: on, port ${s.lanPort}. See Settings -> Connections for the addresses.`);
      void token;
      const st = await lanTlsState(d, s);
      if (st?.https) d.log(`HTTPS: on, https://${st.tls.name}:${st.port ?? s.lanPort} (certificate until ${st.tls.notAfter ?? "?"}).`);
      else if (st) d.log(st.tls.state === "queued" ? "HTTPS: your name is queued; the http link works meanwhile." : st.tls.state === "none" ? "HTTPS: not yet (link this server with `sudo orcie connect` first)." : `HTTPS: not ready (${st.tls.error ?? st.tls.state}).`);
      return 0;
    }
    case "link": {
      if (!s.lanPort) { d.log("Home-network access is off."); return 1; }
      let token = "";
      try { token = readFileSync(join(d.dataDir, "service-token"), "utf8").trim(); } catch { d.log("No service token: is Orcie set up here?"); return 1; }
      const r = await d.post(`${url(s.port)}/api/local-signin/new?lan=1`, { authorization: `Bearer ${token}` });
      const link = r?.status === 200 ? (r.body as { link?: string }).link : undefined;
      const twofa = r?.status === 200 ? (r.body as { twofa?: boolean }).twofa : undefined;
      if (typeof link !== "string" && r?.status === 409 && (r.body as { code?: string } | undefined)?.code === "no_lan_interface") {
        const cloudAt = (r.body as { cloud?: string }).cloud;
        d.log(NO_LAN_INTERFACE + (cloudAt ? ` Open Orcie at ${cloudAt} instead (you sign in with your Automapal account).` : ` On this machine, \`sudo orcie signin\` gives a sign-in link.`));
        if (cloudAt && args.includes("--url")) d.log(cloudAt);
        return cloudAt && args.includes("--url") ? 2 : 1;
      }
      if (typeof link !== "string") { d.log(r?.status === 409 ? "The running Orcie has no home-network address open: run `orcie lan on` again, and check you are on a private network." : "Could not get a link: is Orcie running? (`orcie up`)"); return 1; }
      // D136/D144 (owner, #187 walk): two-step isn't forced on the home network: while it isn't set up the link alone signs the owner in
      // (the server's lanLinkOnly), so a link is always given; once it is, the page asks for the code.
      const https = r?.status === 200 && (r.body as { https?: boolean }).https === true;
      if (args.includes("--url")) { d.log(link); return 0; } // setup prints it in its own closing line
      d.log(`One-time link for the home network (10 minutes, works once; ${https ? "encrypted" : "plain http"}${twofa === true ? "; your two-step code is asked next" : ""}; open it on your own device):\n${link}`);
      return 0;
    }
    default:
      d.log("Usage: orcie lan on [--port=N] [--wait] | off | status | link [--url]");
      return 1;
  }
}

// ---------------------------------------------------------------- the weekly cleanup of the agents' disks (#1470)

/** `orcie disk-cleanup on | off | status`: the owner's switch for the weekly cleanup of the agents' caches and build output. [automapal-orcie-be-3] */
export function diskCleanupCommand(d: Deps, args: readonly string[]): number {
  const s = readSettings(d);
  if (!s) { d.log("Not set up yet. Run `orcie setup` first."); return 1; }
  const on = s.diskCleanup !== false;
  switch (args[0] ?? "status") {
    case "on": case "off": {
      const want = args[0] === "on";
      if (want === on) { d.log(`The weekly disk cleanup is already ${want ? "on" : "off"}.`); return 0; }
      const { diskCleanup: _, ...rest } = s;
      writeSettings(d, want ? rest : { ...rest, diskCleanup: false });
      d.log(`The weekly disk cleanup is ${want ? "on" : "off"} after \`${orcieCmd(d, "restart")}\`.${want ? "" : " Orcie still tells you when an agent's disk passes 85%."}`);
      return 0;
    }
    case "status":
      d.log(on ? "The weekly disk cleanup is on: each week Orcie removes the agents' npm and pip caches and the build and test output git ignores in checkouts with no uncommitted work. It never touches memory."
        : `The weekly disk cleanup is off. Run \`${orcieCmd(d, "disk-cleanup on")}\` to turn it on.`);
      return 0;
    default:
      d.log("Usage: orcie disk-cleanup on | off | status");
      return 1;
  }
}

// ---------------------------------------------------------------- the browser's profile in a shared Colima VM (vm-hardening.md)

/** `orcie browser-profile on | off | status`: the owner's yes for loading the browser's profile into a Colima VM Orcie didn't create. */
export async function browserProfileCommand(d: Deps, args: readonly string[]): Promise<number> {
  const sub = args[0] ?? "status", io = engineIo(d, false);
  const vm = await currentVm(io);
  if (vm.kind === "own") { d.log("Docker here is Orcie's own VM: the browser's profile is loaded at every `orcie up`, nothing to allow."); return 0; }
  if (vm.kind === "other") { d.log("The agents' browser needs Colima. Docker Desktop and OrbStack can't run it safely, so it stays off there."); return sub === "status" ? 0 : 1; }
  const was = readConsent(d.dataDir)[vm.profile];
  switch (sub) {
    case "on": {
      if (was !== true && !(await d.confirm(consentQuestion(vm.profile), true))) { d.log("Nothing changed."); return 1; }
      writeConsent(d.dataDir, vm.profile, true);
      const r = await hardenVm(io, d.root, d.dataDir);
      d.log(r.profile === "loaded" ? `Allowed for your Colima VM "${vm.profile}", and loaded. Agents get their browser at their next start.` : "Allowed, but the profile didn't load. Run `orcie doctor`.");
      return r.profile === "loaded" ? 0 : 1;
    }
    case "off":
      writeConsent(d.dataDir, vm.profile, false);
      d.log(`Orcie won't load its browser's profile into your Colima VM "${vm.profile}" any more; agents' browsers stay off. A profile already loaded stays until the VM restarts.`);
      return 0;
    case "status":
      d.log(was === true ? `Allowed for your Colima VM "${vm.profile}".` : was === false ? `Not allowed for your Colima VM "${vm.profile}" (agents' browsers are off). Run \`orcie browser-profile on\` to allow it.` : `Not asked yet for your Colima VM "${vm.profile}". Run \`orcie browser-profile on\`.`);
      return 0;
    default:
      d.log("Usage: orcie browser-profile on | off | status");
      return 1;
  }
}
