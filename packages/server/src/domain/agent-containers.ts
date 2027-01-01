/** The image label naming the build an image came from (setup and `up` set it; see cli/ops.ts). */
export const IMAGE_BUILD_LABEL = "com.automapal.orcie.version";
import { accountCredentials } from "./provider-accounts.js";
import { cleanAgentDisk } from "./disk-cleanup.js";
import { BROWSER_PROVIDERS, RELAXED_BROWSER_PROVIDERS } from "./relaxed.js";
import { randomBytes } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { BrowserOff, ContainerRuntime, CredentialStore, ContainerInfo } from "../ports.js";

/** A disk-size change refused because another one for the same agent is still running. */
export class DiskBusy extends Error {}

/**
 * The agent's provider isn't known (no stored provider, or not an agent here): it is refused, never run as Claude
 * (owner's rule: no default to Claude). `code` is what the API and the logs show. [automapal-orcie-be-4]
 */
export class ProviderUnknown extends Error {
  readonly code = "provider_unknown";
  constructor(agentId: string) { super(`the agent ${agentId.slice(0, 40)} has no known AI provider (provider_unknown)`); }
}

export interface AgentContainers {
  /** Starts the agent's container if it is not running on the current image; idempotent. Storage is kept. */
  ensure(agentId: string): Promise<ContainerInfo>;
  /** The agent's own platform token, for the provider to call its service. */
  token(agentId: string): string | undefined;
  /** Where an agent's CPU and memory come from, asked at every start so a recreated container keeps its limits (D33). */
  useLimits(limitsFor: (agentId: string) => { cpus: number; memoryMb: number } | undefined): void;
  /** #190 [automapal-orcie-be-4]: stops every agent container of this install when the server stops; storage stays. */
  stopAll?(): Promise<number>;
  /** Whether an agent of this provider can be started here at all: Claude always, any other only with its image (P1). */
  canRun?(providerId: string): boolean;
  /** The agent's provider (fixed at the hire), asked at every start: it picks the image (P1). */
  useProvider(providerFor: (agentId: string) => string | undefined): void;
  /** #474: the account an agent uses (asked at every start and model call); undefined: the provider's Default. */
  useAccount?(accountFor: (agentId: string) => string | undefined): void;
  accountOf?(agentId: string): string | undefined;
  /** Whether the agent has its browser on (agent-browser B2), asked at every start. */
  useBrowser(browserFor: (agentId: string) => boolean): void;
  /** D71: whether the agent's container gets sudo (the owner's switch). */
  useSudo?(sudoFor: (agentId: string) => boolean): void;
  /** #642: the agent's current skills snapshot (a folder Orcie wrote, and its SHA-256), asked at every start; mounted read-only for Claude Code agents. */
  useSkills?(skillsFor: (agentId: string) => { readonly dir: string; readonly hash: string } | undefined): void;
  /** D152: whether the last start of this sudo agent's container found /etc/ld.so.preload non-empty (or could not read it); the vault is refused for the turn then. */
  tampered?(agentId: string): boolean;
  /** D102: whether relaxed mode is on, asked at every start: then a Codex agent can have its browser too (RELAXED_BROWSER_PROVIDERS). */
  useRelaxed?(relaxed: () => boolean): void;
  /** Told at each start whether the agent's browser had to stay off (D58(d)), so the server can audit it and say so once. */
  /** #568: the owner's per-file download cap in MB, given to each sidecar at start (it reads it once). */
  useDownloadMaxMb?(fn: () => number): void;
  /** #633: the largest per-file download cap in MB: the browser disk, when the disk limit is on (a file is written there first). */
  downloadLimitMb?(): number | undefined;
  useBrowserOff?(fn: (agentId: string, off: BrowserOff | undefined) => void): void;
  /** Stops the agent's browser only (pause): no live Chromium with logged-in sites while paused. The next turn's ensure starts it. */
  stopBrowser(agentId: string): Promise<void>;
  /** D62: starts the agent's sidecar now (per turn); fails as runtime.startBrowser does. Not for an agent without its browser. */
  startBrowser(agentId: string): Promise<void>;
  /** D62: whether this agent can have a browser here at all (a Claude agent, with the browser image); its switch aside. */
  hasBrowser?(agentId: string): boolean;
  /** D62: removes the sidecar container only; the profile folder stays. */
  removeBrowser(agentId: string): Promise<void>;
  /** D62: the engine's memory left after the agent containers, in MB; undefined when unknown. */
  freeMemoryMb(): Promise<number | undefined>;
  /** A raw RFB stream to the agent's browser (live view); undefined when it has none running. */
  browserLive(agentId: string): Promise<import("../ports.js").BrowserLiveStream | undefined>;
  /** #642 slice 3: starts (or keeps) the agent's connector sidecar; fingerprint is the pinned servers and their env values (HMAC label only). Author: [automapal-orcie-be-2] */
  startConnectors?(agentId: string, fingerprint: Readonly<Record<string, string>>): Promise<void>;
  /** One stdio pipe to a fresh `ctl.mjs` in the connector sidecar; undefined when it isn't running. */
  connectorPipe?(agentId: string): Promise<import("../ports.js").BrowserLiveStream | undefined>;
  /** Removes the connector sidecar, its network and its cache volume. */
  removeConnectors?(agentId: string): Promise<void>;
  /** The sidecar container's own state (running, exited or missing); undefined when the runtime can't tell. */
  inspectBrowser(agentId: string): Promise<{ state: "running" | "exited" | "missing" } | undefined>;
  /** One control command to the agent's browser sidecar; undefined when it has none. */
  browserControl(agentId: string, command: Record<string, unknown>, timeoutMs?: number): Promise<Record<string, unknown> | undefined>;
  /** D69: the egress proxy's hold for the agent's sidecar; true once confirmed. A runtime without it: true (no proxy to hold). */
  egressHold(agentId: string, hosts: readonly string[] | null): Promise<boolean>;
  /** Applies new limits to the agent's container now if it exists; a container not yet made gets them at its start (useLimits). */
  setLimits(agentId: string, limits: { cpus: number; memoryMb: number }): Promise<void>;
  /** #176: the agent's container as the engine reports it (state and the loopback port the server calls); undefined when the runtime can't tell. */
  inspect?(agentId: string): Promise<ContainerInfo | undefined>;
  /** #176: containers stuck in Created that use one of this install's images (agent or browser) and aren't the container of a known agent: name and image. */
  strayCreated?(known: (name: string) => boolean): Promise<Array<{ name: string; image: string }>>;
  /** #1469: stopped containers of ours that keep an agent's host-block volume in use (the doctor's orphan row). */
  hostBlockOrphans?(): Promise<Array<{ name: string; image: string; volume: string; running?: true }>>;
  /** The engine's CPUs and memory, if the runtime can tell. */
  engine(): Promise<{ cpus: number; memoryMb: number } | undefined>;
  /** Restart: removes the container and starts a new one on the current image. Storage is kept. */
  recreate(agentId: string): Promise<ContainerInfo>;
  /** Stops the container without removing it (before packing its storage); `ensure` starts it again. */
  halt(agentId: string): Promise<void>;
  /** Lay-off: removes the container for good and drops the agent's platform token. Storage stays on disk. */
  retire(agentId: string): Promise<void>;
  /** The owner's /data size per agent (the store); undefined means the install's default. */
  useDiskSize?(fn: (agentId: string) => number | undefined): void;
  /** The disk limit's sizes for this agent; undefined when the limit is off. */
  diskInfo?(agentId: string): { diskGb: number; browserDiskGb?: number } | undefined;
  /** /data's space in use in GB (one decimal), read from the running container; undefined if it can't be read. */
  diskUsedGb?(agentId: string): Promise<number | undefined>;
  /** #1470: the weekly cleanup (disk-cleanup.ts) in the running container; undefined when it isn't running or its disk is being resized. */
  cleanDisk?(agentId: string): Promise<readonly string[] | undefined>;
  /**
   * Resizes /data to `gb`. Growing is live. Shrinking takes the container out, shrinks the disk offline, calls `saved` (the
   * caller stores the size) and starts the container again; on a failure `saved` is not called and the container is started
   * again at the old size. DiskTooSmall when the files don't fit.
   */
  resizeDisk?(agentId: string, gb: number, saved: () => void): Promise<void>;
  /** Says which ids are agents in the database (laid off included); the disk limit runs nothing privileged for any other. */
  useKnown?(known: (agentId: string) => boolean): void;
  /** The agent's storage folder on the host (with the disk limit on: its files from before the limit, kept as they were). */
  storageDir(agentId: string): string;
  /** Lay-off with the disk limit on: packs the agent's disk into outDir/name; false when it has none (pack storageDir). */
  archive?(agentId: string, outDir: string, name: string): Promise<boolean>;
}

/**
 * Per-agent container lifecycle: its storage folder, its own token (issued once, spec 02.5), and the image of its provider (P1).
 * No provider credential enters any container (D46): the env is the agent's own token and the service port, nothing else.
 */
export function createAgentContainers(opts: {
  runtime: ContainerRuntime; credentials: CredentialStore; dataDir: string;
  /** The Claude agent image (the default provider). */
  image: string;
  /** Other providers' images by provider id (P1: openai → the Codex image). A provider with none here can't start. */
  images?: Readonly<Record<string, string>>;
  cpus?: number; memoryMb?: number; user?: string;
  /** The browser sidecar's image and seccomp profile; without them no agent gets a browser. */
  browser?: { image: string; seccompProfile: string };
  /** #642 slice 3: the connector sidecar's image, and the egress proxy's image (the browser image runs it). */
  connectors?: { image: string; egressImage: string };
  /**
   * This server's build ("<version>+<commit>", from `orcie up`). When set, an image whose build label differs is refused:
   * an upgrade without setup must not run agents on images that lack the fixes since (lead on 0.0.37).
   */
  build?: string;
  /**
   * The disk limit (GAPS): each agent's /data and its browser profile on their own size-limited disks in `<dataDir>/disks`.
   * Absent: bind-mounted folders with no limit (as before).
   */
  disks?: { dataGb: number; browserGb: number };
  /** Hands useKnown's answer to the runtime (main.ts): the runtime is made before the store exists. */
  knownAgents?: (known: (agentId: string) => boolean) => void;
}): AgentContainers {
  const disksDir = join(opts.dataDir, "disks");
  const diskOf = (gb: number) => (opts.disks ? { disk: { dir: disksDir, gb } } : {});
  let diskSizeFor: (agentId: string) => number | undefined = () => undefined;
  /** Agents whose disk is being resized: ensure waits on the promise, and a second resize is refused (DiskBusy). */
  const shrinking = new Map<string, Promise<void>>();
  const dataGbOf = (agentId: string) => diskSizeFor(agentId) ?? opts.disks?.dataGb ?? 0;
  const current = new Set<string>(); // images already found to match this build; a rebuild means a server restart (up)
  const requireBuild = async (image: string) => {
    if (!opts.build || current.has(image) || !opts.runtime.imageLabel) return;
    const got = await opts.runtime.imageLabel(image, IMAGE_BUILD_LABEL);
    if (got !== opts.build) throw new Error(`the agent image ${image.slice(0, 80)} is not from this Orcie; run \`orcie setup\``);
    current.add(image);
  };
  const token = (agentId: string) => opts.credentials.get("agent", agentId);
  let limitsFor: (agentId: string) => { cpus: number; memoryMb: number } | undefined = () => undefined;
  let browserFor: (agentId: string) => boolean = () => false;
  let sudoFor: (agentId: string) => boolean = () => false;
  let skillsFor: (agentId: string) => { readonly dir: string; readonly hash: string } | undefined = () => undefined;
  let relaxedOn: () => boolean = () => false;
  // D152: agents whose sudo container had a non-empty /etc/ld.so.preload at its last start (a root agent could preload a library into the hook's node).
  const tamperedIds = new Set<string>();
  // Claude always; in D102 relaxed mode also the providers whose runner can drive the browser.
  // D129: Codex (openai) has its browser in any mode, the guard after vault_get being the sidecar's; the others only relaxed (D102).
  const providerBrowser = (providerId: string) => BROWSER_PROVIDERS.includes(providerId) || (relaxedOn() && RELAXED_BROWSER_PROVIDERS.includes(providerId));
  // An agent whose provider isn't known has no browser (not Claude's by default).
  const providerBrowserOf = (agentId: string) => { const p = providerFor(agentId); return !!p && providerBrowser(p); };
  let downloadMaxMbFor: () => number = () => 100;
  let browserOffFor: ((agentId: string, off: BrowserOff | undefined) => void) | undefined;
  let providerFor: (agentId: string) => string | undefined = () => undefined;
  let accountFor: (agentId: string) => string | undefined = () => undefined;
  /** The agent's stored provider, or undefined: callers refuse or skip then, never fall back to Claude. */
  const providerOf = (agentId: string): string | undefined => providerFor(agentId) || undefined;
  const imageFor = (providerId: string): string => {
    if (providerId === "claude" || providerId === "openrouter" || providerId === "deepseek" || providerId === "local") return opts.image; // D112: OpenRouter agents run Claude Code
    const img = opts.images?.[providerId];
    if (!img) throw new Error(`no agent image for provider ${providerId.slice(0, 40)}`);
    return img;
  };
  const api: AgentContainers = {
    stopAll: () => opts.runtime.stopAll(),
    token,
    useLimits(fn) { limitsFor = fn; },
    useSudo(fn) { sudoFor = fn; },
    useSkills(fn) { skillsFor = fn; },
    tampered: (agentId) => tamperedIds.has(agentId),
    useRelaxed(fn) { relaxedOn = fn; },
    useKnown(fn) { opts.knownAgents?.(fn); },
    useDiskSize(fn) { diskSizeFor = fn; },
    diskInfo(agentId) {
      if (!opts.disks) return undefined;
      const browserOn = !!opts.browser && providerBrowserOf(agentId) && browserFor(agentId);
      return { diskGb: dataGbOf(agentId), ...(browserOn ? { browserDiskGb: opts.disks.browserGb } : {}) };
    },
    async diskUsedGb(agentId) {
      if (!opts.disks) return undefined;
      try {
        if ((await opts.runtime.inspect(agentId)).state !== "running") return undefined;
        const r = await opts.runtime.exec(agentId, ["df", "-Pk", "/data"]);
        const used = Number(r.stdout.trim().split("\n").pop()?.split(/\s+/)[2]);
        return r.code === 0 && Number.isFinite(used) ? Math.round((used / 1024 / 1024) * 10) / 10 : undefined;
      } catch { return undefined; }
    },
    async cleanDisk(agentId) {
      if (shrinking.has(agentId) || (await opts.runtime.inspect(agentId)).state !== "running") return undefined;
      return cleanAgentDisk((argv) => opts.runtime.exec(agentId, argv));
    },
    resizeDisk(agentId, gb, saved) {
      // QA (1314592): one resize per agent at a time, and the lock is taken before the first await, so a turn whose start
      // comes after the caller's idle check waits in ensure instead of slipping in before the container is removed.
      if (!opts.disks || !opts.runtime.resizeDisk) return Promise.reject(new Error("the disk limit is off"));
      if (shrinking.has(agentId)) return Promise.reject(new DiskBusy("a disk change for this agent is already running"));
      // The image is found before the lock is taken, so a refusal (provider_unknown, no image) leaves no lock behind.
      const providerId = providerOf(agentId);
      if (!providerId) return Promise.reject(new ProviderUnknown(agentId));
      let image: string;
      try { image = imageFor(providerId); } catch (e) { return Promise.reject(e); }
      const user = opts.user ?? "1000:1000";
      let open!: () => void;
      shrinking.set(agentId, new Promise<void>((r) => { open = r; }));
      const unlock = () => { shrinking.delete(agentId); open(); };
      return (async () => {
        let had = false;
        try {
          if (gb >= dataGbOf(agentId)) { await opts.runtime.resizeDisk!(agentId, disksDir, gb, user, image); saved(); return; }
          had = (await opts.runtime.inspect(agentId)).state !== "missing";
          await opts.runtime.remove(agentId); // storage stays; the disk can only shrink unmounted
          await opts.runtime.resizeDisk!(agentId, disksDir, gb, user, image);
          saved();
        } finally {
          unlock();
          if (had) await api.ensure(agentId);
        }
      })();
    },
    useBrowser(fn) { browserFor = fn; },
    useBrowserOff(fn) { browserOffFor = fn; },
    useDownloadMaxMb(fn) { downloadMaxMbFor = fn; },
    downloadLimitMb: () => (opts.disks ? opts.disks.browserGb * 1024 : undefined),
    useProvider(fn) { providerFor = fn; },
    useAccount(fn) { accountFor = fn; },
    accountOf: (agentId) => accountFor(agentId),
    canRun: (providerId) => providerId === "claude" || providerId === "openrouter" || providerId === "deepseek" || providerId === "local" || !!opts.images?.[providerId],
    async startBrowser(agentId) {
      if (!opts.browser || !providerBrowserOf(agentId) || !browserFor(agentId)) throw new Error("this agent has no browser");
      if (!opts.runtime.startBrowser) throw new Error("this runtime has no browser");
      await requireBuild(opts.browser.image);
      const storageDir = join(opts.dataDir, "browser", agentId);
      mkdirSync(storageDir, { recursive: true, mode: 0o700 });
      await opts.runtime.startBrowser({ downloadMaxMb: downloadMaxMbFor(), agentId, image: opts.browser.image, seccompProfile: opts.browser.seccompProfile, storageDir, cpus: limitsFor(agentId)?.cpus ?? opts.cpus ?? 1, ...(opts.user ? { user: opts.user } : {}), ...diskOf(opts.disks?.browserGb ?? 0) });
    },
    async removeBrowser(agentId) { await opts.runtime.removeBrowser?.(agentId); },
    hasBrowser: (agentId) => !!opts.browser && providerBrowserOf(agentId),
    async freeMemoryMb() { try { return await opts.runtime.freeMemoryMb?.(); } catch { return undefined; } },
    async stopBrowser(agentId) { try { await opts.runtime.stopBrowser?.(agentId); } catch (e) { console.error("browser stop failed:", e instanceof Error ? e.message : "unknown error"); } },
    async browserLive(agentId) { return opts.runtime.browserLive?.(agentId); },
    async startConnectors(agentId, fingerprint) {
      if (!opts.connectors) throw new Error("this server has no connectors image; run setup again");
      if (!opts.runtime.startConnectors) throw new Error("this runtime can't run local connectors");
      await requireBuild(opts.connectors.image);
      await opts.runtime.startConnectors({ agentId, image: opts.connectors.image, egressImage: opts.connectors.egressImage, fingerprint, ...(opts.user ? { user: opts.user } : {}) });
    },
    async connectorPipe(agentId) { return opts.runtime.connectorPipe?.(agentId); },
    async removeConnectors(agentId) { await opts.runtime.removeConnectors?.(agentId); },
    async inspectBrowser(agentId) { try { return await opts.runtime.inspectBrowser?.(agentId); } catch { return undefined; } },
    async browserControl(agentId, command, timeoutMs) { return opts.runtime.browserControl?.(agentId, command, timeoutMs); },
    async egressHold(agentId, hosts) { return opts.runtime.egressHold ? opts.runtime.egressHold(agentId, hosts).catch(() => false) : true; },
    storageDir: (agentId) => join(opts.dataDir, "agents", agentId),
    async archive(agentId, outDir, name) {
      if (!opts.disks || !opts.runtime.archiveDisk) return false;
      // Refused, not skipped: false would pack the folder from before the disk limit instead, and the disk's files would be missing.
      const providerId = providerOf(agentId);
      if (!providerId) throw new ProviderUnknown(agentId);
      return opts.runtime.archiveDisk(agentId, disksDir, outDir, name, opts.user ?? "1000:1000", imageFor(providerId));
    },
    async recreate(agentId) {
      await opts.runtime.remove(agentId);
      return api.ensure(agentId);
    },
    async halt(agentId) {
      // Resolves only once the container is confirmed not running; a stop that fails on a live container throws (QA, 6a841b5).
      try { await opts.runtime.stop(agentId); } catch (e) {
        if ((await opts.runtime.inspect(agentId)).state === "running") throw e;
      }
      if ((await opts.runtime.inspect(agentId)).state === "running") throw new Error("the agent's container is still running");
    },
    async inspect(agentId) { try { return await opts.runtime.inspect(agentId); } catch { return undefined; } },
    async strayCreated(known) {
      try {
        const ours = new Set([opts.image, ...Object.values(opts.images ?? {}), ...(opts.browser ? [opts.browser.image] : [])]);
        return ((await opts.runtime.listCreated?.()) ?? []).filter((c) => ours.has(c.image) && !known(c.name));
      } catch { return []; }
    },
    async hostBlockOrphans() { try { return (await opts.runtime.hostBlockOrphans?.()) ?? []; } catch { return []; } },
    async engine() { try { return await opts.runtime.engine?.(); } catch { return undefined; } },
    async setLimits(agentId, l) {
      if ((await opts.runtime.inspect(agentId)).state === "missing") return;
      await opts.runtime.setLimits(agentId, l);
    },
    async retire(agentId) {
      await opts.runtime.remove(agentId);
      opts.credentials.remove("agent", agentId);
      // Its disks are detached (the image files stay, as its folder always did).
      // Without a stored provider the release is skipped (no image is guessed); its disk files stay on disk either way.
      const providerId = providerOf(agentId);
      if (opts.disks && opts.runtime.releaseDisks && !providerId) console.error("disk release skipped: provider_unknown");
      else if (opts.disks && opts.runtime.releaseDisks && providerId) {
        try { await opts.runtime.releaseDisks(agentId, disksDir, { data: imageFor(providerId), ...(opts.browser ? { browser: opts.browser.image } : {}) }); }
        catch (e) { console.error("disk release failed:", e instanceof Error ? e.message : "unknown error"); }
      }
    },
    async ensure(agentId) {
      await shrinking.get(agentId);
      const providerId = providerOf(agentId);
      // Refused before anything is made: the provider must be known (never Claude by default), be signed in, and have an image (fails closed, never another one's).
      if (!providerId) throw new ProviderUnknown(agentId);
      if (!accountCredentials(opts.credentials, accountFor(agentId)).get("provider", providerId)) throw new Error(`${providerId.slice(0, 40)} is not signed in`);
      const image = imageFor(providerId);
      await requireBuild(image);
      let t = token(agentId);
      if (!t) { t = randomBytes(32).toString("hex"); opts.credentials.put("agent", agentId, t); }
      const storageDir = join(opts.dataDir, "agents", agentId);
      mkdirSync(storageDir, { recursive: true, mode: 0o700 });
      // The browser's storage is its own folder, outside the agent's: the agent's container never has the path (B2).
      const browserDir = join(opts.dataDir, "browser", agentId);
      // The browser sidecar is a Claude agent's only, and in D102 relaxed mode a Codex agent's too.
      let browser = opts.browser && providerBrowser(providerId) && browserFor(agentId) ? (mkdirSync(browserDir, { recursive: true, mode: 0o700 }), { ...opts.browser, storageDir: browserDir, ...diskOf(opts.disks?.browserGb ?? 0) }) : undefined;
      // A browser image from another build is refused, but only the browser: the agent starts and answers without it (its
      // own start refuses the image too, so the owner sees the browser as off) until `orcie setup` rebuilds it. On the owner's
      // 0.0.69 an old browser image stopped every agent from answering.
      if (browser) {
        try { await requireBuild(browser.image); } catch (e) {
          console.error("browser left off:", e instanceof Error ? e.message : "unknown error");
          browser = undefined;
        }
      }
      const skills = skillsFor(agentId);
      const info = await opts.runtime.ensure({
        ...(browser ? { browser } : {}),
        agentId, image, storageDir, env: { AGENT_TOKEN: t, AGENT_PORT: "7000" },
        ...(limitsFor(agentId) ?? { cpus: opts.cpus ?? 1, memoryMb: opts.memoryMb ?? 2048 }), servicePort: 7000,
        ...(opts.user ? { user: opts.user } : {}),
        ...diskOf(dataGbOf(agentId)),
        ...(sudoFor(agentId) ? { sudo: true } : {}),
        // #642 slice 1: Claude Code loads the snapshot with --plugin-dir; #855: the Codex and Gemini runners copy it into their own
        // home before every turn (agent/src/skills-copy.ts), so every image gets it.
        ...(skills ? { skills } : {}),
      });
      // D152: root can write /etc/ld.so.preload (not an Orcie file, so not read-only); cleared at the start, checked at every start.
      // Exit 0 = absent or empty. Anything else, or a failed check, counts as tampered (fails closed).
      if (sudoFor(agentId)) {
        let clean = false;
        try { clean = (await opts.runtime.exec(agentId, ["sh", "-c", "test ! -s /etc/ld.so.preload"])).code === 0; } catch { clean = false; }
        if (clean) tamperedIds.delete(agentId); else tamperedIds.add(agentId);
      } else tamperedIds.delete(agentId);
      // D62: the sidecar starts per turn (browser-sidecars.ts), so a start here no longer says anything about the browser.
      if (browser && info.browserOff) browserOffFor?.(agentId, info.browserOff);
      return info;
    },
  };
  return api;
}
