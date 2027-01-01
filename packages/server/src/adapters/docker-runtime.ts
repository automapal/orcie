import { realpathSync } from "node:fs";
import { execFile, spawn as nodeSpawn } from "node:child_process";
import { createHash, createHmac, randomBytes } from "node:crypto";
import { chmodSync, existsSync, statSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SUDO_CAPS, SUDO_LABEL } from "./sudo-policy.js";
import { isValidId } from "@orcie/contract";
import { ContainersLeftRunning, type BrowserOff, type BrowserLiveStream, type ConnectorStartSpec, type ContainerInfo, type ContainerRuntime, type ContainerSpec } from "../ports.js";
import { createDisks, type DiskEvent } from "./agent-disks.js";
import { runProbe } from "./docker-probe.js";
import { dockerMountKey, hostPathOk, hostPlatform, type Platform } from "./platform.js";

// Every container we start gets a capped json-file log (QA, 2026-12-05): Docker keeps all output by default, so
// an agent stuck in a noisy loop would fill the host disk. 3 files of 10 MB at most per container.
export const LOG_LIMIT = ["--log-driver", "json-file", "--log-opt", "max-size=10m", "--log-opt", "max-file=3"] as const;

/** Starts a long-running docker command with stdin and stdout as streams (the live view); injectable for tests. */
export type Spawn = (argv: readonly string[]) => { stdin: NodeJS.WritableStream; stdout: NodeJS.ReadableStream; kill(): void; on(ev: "exit", fn: () => void): void };
const cliSpawn: Spawn = (argv) => nodeSpawn("docker", [...argv], { stdio: ["pipe", "pipe", "ignore"] }) as unknown as ReturnType<Spawn>;

export type Exec = (argv: readonly string[], input?: string, timeoutMs?: number) => Promise<{ code: number; stdout: string; stderr: string }>;

/** Runs the Docker-compatible CLI without a shell: arguments are an array, never a string. `input` goes to its stdin. */
export const cliExec = (bin = "docker"): Exec => (argv, input, timeoutMs) =>
  new Promise((resolve) => {
    const child = execFile(bin, [...argv], { maxBuffer: 32 * 1024 * 1024, ...(timeoutMs ? { timeout: timeoutMs } : {}) }, (err, stdout, stderr) => {
      const code = err ? (typeof (err as { code?: unknown }).code === "number" ? ((err as { code: number }).code) : 1) : 0;
      resolve({ code, stdout: String(stdout), stderr: String(stderr) });
    });
    if (input !== undefined) child.stdin?.end(input); else child.stdin?.end();
  });

// Registry/name[:tag][@digest]; never starts with "-" so it cannot be read as a flag.
const IMAGE_REF = /^[a-z0-9][a-z0-9._\-/:@]{0,254}$/i;
// Host paths for mounts: platform.ts hostPathOk (absolute; ":" and "," would change a mount option; no control characters or
// ".."; on Windows also C:\... for Docker Desktop, Windows audit B2).
/** #635: how long `docker stop` lets the browser sidecar close Chromium (and write its cookies) before it is killed. */
export const SIDECAR_STOP_S = 10;
const PIDS_LIMIT = 256; // processes per container (D31); a fork bomb stops here
const USER_SPEC = /^\d{1,10}:\d{1,10}$/;
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

/**
 * D34: a container is ours only if it carries this label with our workspace id. Names can collide with
 * other software on the same machine (another product's `orcie-*` containers), so no call ever selects a
 * container by name prefix, and every call on a single container checks the label first.
 */
export const WORKSPACE_LABEL = "com.automapal.orcie.workspace";
export const containerName = (workspaceId: string, agentId: string) => `automapal-orcie-${workspaceId}-${agentId}`.toLowerCase();
/** Set on an agent container that has its browser socket mounted, so turning the browser on or off recreates it. */
export const BROWSER_LABEL = "com.automapal.orcie.browser";
/** #642: the hash of the skills snapshot mounted at SKILLS_MOUNT ("none" without one), so a new snapshot recreates the container. */
export const SKILLS_LABEL = "com.automapal.orcie.skills";
export const SKILLS_MOUNT = "/opt/orcie-skills";
/**
 * #642 slice 3 (Author: [automapal-orcie-be-2]): set on the connector sidecar. Its ENV_LABEL is the HMAC of the image id, the
 * owner's pins and the vault values the servers get, so a change to any of them recreates it; the values themselves never
 * reach its args, env or labels (they go to each server on its stdin).
 */
export const CONNECTORS_LABEL = "com.automapal.orcie.connectors";
const CONNECTORS_PIDS_LIMIT = 256;
const SKILLS_HASH = /^[0-9a-f]{64}$/;
export { SUDO_LABEL, SUDO_CAPS } from "./sudo-policy.js";
/**
 * D71: the security flags of an agent container. Without sudo: no capabilities, no-new-privileges, a read-only root. With sudo
 * (the owner's switch): only the capabilities passwordless sudo and package installs need, without no-new-privileges (sudo is
 * setuid) and with a writable root. NET_ADMIN and NET_RAW stay dropped; the default seccomp profile, the limits, the network and
 * the mounts are the same either way; never --privileged and never the Docker socket.
 */
export function agentSecurityFlags(sudo: boolean): string[] {
  if (!sudo) return ["--cap-drop", "ALL", "--security-opt", "no-new-privileges", "--read-only"];
  return ["--cap-drop", "ALL", ...SUDO_CAPS.flatMap((c) => ["--cap-add", c])];
}
/** The disk limit a container was made with ("none", or its size in GB): a change recreates it. */
export const DISK_LABEL = "com.automapal.orcie.disk";
/**
 * What the container was made from (lead, after D46): HMAC-SHA256 over the image id and the sorted name=value pairs of its
 * environment, keyed with a secret the server keeps in its data folder and never gives to a container. A container with no
 * label or another value is recreated, so a removed secret or a rotated value never lingers in a running container's env.
 */
export const ENV_LABEL = "com.automapal.orcie.env-hmac";
/**
 * The ENV_LABEL key: 32 random bytes in `<dataDir>/env-label.key` (mode 0600), made on first use and kept across restarts,
 * so a restart doesn't recreate every container. A file that isn't 32 bytes is replaced (containers are recreated once).
 */
export function loadEnvLabelKey(dataDir: string): Buffer {
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const file = join(dataDir, "env-label.key");
  try { const k = readFileSync(file); if (k.length === 32) return k; } catch { /* first start */ }
  const k = randomBytes(32);
  writeFileSync(file, k, { mode: 0o600 });
  chmodSync(file, 0o600);
  return k;
}
export function envLabel(key: Buffer, imageId: string, env: Readonly<Record<string, string>>): string {
  const h = createHmac("sha256", key).update(`image\0${imageId}\0`);
  for (const k of Object.keys(env).sort()) h.update(`${k}=${env[k]}\0`);
  return h.digest("hex");
}
const BROWSER_PIDS_LIMIT = 512; // Chromium runs a process per tab and per helper
/**
 * D69 (QA's rule 3): each sidecar network gets its own /28 from this pool, so the sidecar can sit at a fixed address (--ip needs
 * a user subnet) that the egress proxy knows it by. The first try is picked by a hash of the network's name; one that overlaps
 * another network is skipped.
 */
export const SIDECAR_POOL = { a: 10, b: 213 } as const;
const SIDECAR_SUBNETS = 4096; // /28s in 10.213.0.0/16
/** The n-th /28 of the pool, and the sidecar's fixed address in it (.10; the gateway is .1, the proxy takes a free one). */
export function sidecarSubnet(n: number): { subnet: string; addr: string } {
  const i = ((n % SIDECAR_SUBNETS) + SIDECAR_SUBNETS) % SIDECAR_SUBNETS;
  const c = i >> 4, d = (i & 15) << 4;
  return { subnet: `${SIDECAR_POOL.a}.${SIDECAR_POOL.b}.${c}.${d}/28`, addr: `${SIDECAR_POOL.a}.${SIDECAR_POOL.b}.${c}.${d + 10}` };
}
/** The sidecar address for a pool subnet as Docker reports it, or undefined for any other subnet (a network from before D69). */
export function addrOfSubnet(subnet: string): string | undefined {
  for (let n = 0; n < SIDECAR_SUBNETS; n++) if (sidecarSubnet(n).subnet === subnet) return sidecarSubnet(n).addr;
  return undefined;
}
/** The egress proxy's name on each sidecar's network. */
const EGRESS_ALIAS = "orcie-egress";
/** D58: the AppArmor profile the browser sidecar runs under (`packages/browser/apparmor/orcie-browser`, loaded once by the owner). */
export const BROWSER_APPARMOR = "orcie-browser";
/**
 * D58(d): what `/proc/1/attr/current` in the sidecar must read, exactly. A Docker engine can drop `--security-opt apparmor=`
 * silently (docker-in-docker starts it `unconfined`), so Docker accepting the flag proves nothing; anything else is `wrong_profile`.
 */
export const BROWSER_APPARMOR_CURRENT = `${BROWSER_APPARMOR} (enforce)`;
/**
 * How a sidecar that had to go went: removed; not removable but killed and kept from restarting; or not even that (the per-call
 * profile checks then still stand in the way). Fixed words only, nothing the sidecar wrote.
 */
export type SidecarRemoval = "removed" | "killed" | "kill_failed";
/** D58(d): the browser sidecar is not under its AppArmor profile; the sidecar is removed and the browser and its view stay off. */
/** The exit code of the sidecar's entrypoint when its own profile check fails (packages/browser/src/main.mjs). */
export const WRONG_PROFILE_EXIT = 78;
export class WrongProfileError extends Error {
  readonly code = "wrong_profile";
  constructor(readonly removal: SidecarRemoval) {
    super(`wrong_profile: the browser sidecar is not running under the ${BROWSER_APPARMOR} AppArmor profile, so the browser stays off; load the profile (docs/design/agent-browser.md, D58)`);
  }
}
/**
 * D121 (Windows, and on top of AppArmor everywhere): what `/proc/1/status` in the sidecar must show. Seccomp 2 is a filter
 * (the shipped Chromium profile; 0 would be none), NoNewPrivs 1, and no effective capability at all. Anything else, or a
 * status that can't be read, is wrong_profile.
 */
export function sidecarStatusOk(status: string): boolean {
  const field = (k: string) => new RegExp(`^${k}:\\s*(\\S+)\\s*$`, "m").exec(status)?.[1];
  return field("Seccomp") === "2" && field("NoNewPrivs") === "1" && /^0+$/.test(field("CapEff") ?? "x");
}
/** The parts of `docker container inspect` the sidecar check reads. */
export interface SidecarInspect {
  HostConfig?: { ReadonlyRootfs?: boolean; Privileged?: boolean; CapAdd?: string[] | null; SecurityOpt?: string[] | null; NetworkMode?: string };
  Mounts?: Array<{ Type?: string; Destination?: string; Source?: string; Name?: string }> | null;
  NetworkSettings?: { Networks?: Record<string, unknown> | null };
}
/**
 * D121: the sidecar as Docker ran it: a read-only root, not privileged, no capability added, no-new-privileges and a seccomp
 * profile that isn't `unconfined`, only its own network, and only its two mounts (the socket volume at /sock, the profile at
 * /browser), so no Docker socket and no other host folder. Missing fields count as wrong, never as fine.
 */
export function sidecarInspectOk(j: SidecarInspect, net: string): boolean {
  const h = j.HostConfig;
  if (!h || h.ReadonlyRootfs !== true || h.Privileged !== false || (h.CapAdd ?? []).length !== 0) return false;
  const opt = h.SecurityOpt ?? [];
  if (!opt.includes("no-new-privileges") || !opt.some((o) => o.startsWith("seccomp=")) || opt.some((o) => /^seccomp[=:]unconfined$/.test(o))) return false;
  const nets = Object.keys(j.NetworkSettings?.Networks ?? {});
  if (nets.length !== 1 || nets[0] !== net || (h.NetworkMode !== undefined && h.NetworkMode !== net)) return false;
  const mounts = j.Mounts ?? [];
  if (mounts.length !== 2) return false;
  const sock = mounts.find((m) => m.Destination === "/sock"), prof = mounts.find((m) => m.Destination === "/browser");
  return sock?.Type === "volume" && (prof?.Type === "volume" || prof?.Type === "bind");
}
/** The sidecar was not running right after its start (it exited or crashed): not a profile problem, so not wrong_profile. */
export class BrowserStartFailedError extends Error {
  readonly code = "browser_start_failed";
  constructor(readonly removal: SidecarRemoval) {
    super("browser_start_failed: the browser sidecar stopped right after it started, so the browser stays off; see the container's log");
  }
}
/** How many checked sidecar runs are remembered (entries also go when their container is removed). */
const PROFILE_CACHE_MAX = 256;

/** `envKey`: the ENV_LABEL key, kept across restarts by main.ts; without it a random key for this runtime's lifetime (every container is recreated once). */
/** How long ensure waits for a new agent container's service (QA's conditions on B), and how often it asks. */
export const AGENT_READY_MS = 30_000;
const AGENT_READY_EVERY_MS = 250;

/**
 * `waitReady` (main.ts sets it): after starting an agent container, ensure returns only once the service answers `/health` with
 * 200 and the run id given to this start, so the first turn doesn't fail with "fetch failed" (commander's step-2 run, item B).
 */
/**
 * D71: the container's user (the server's uid, any number) as an account sudo accepts. /etc/passwd alone isn't enough: pam_unix's
 * account check fails without a shadow line ("account validation failure, is your account locked?") before sudoers is read.
 * `*` is no password, not locked (`!` would be locked). An existing passwd entry for the uid keeps its name. Run as root.
 */
/**
 * D152: Orcie's own files in an image, by directory. A sudo container (root, writable root filesystem) gets each one that exists in
 * its image as a read-only volume over the same path: root has no SYS_ADMIN, so it cannot remount them, and the hook's node, the
 * hook scripts, the managed settings and the tools stay the image's own. /usr/local/share/orcie holds the gitconfig copy that
 * GIT_CONFIG_SYSTEM names in a sudo container (/etc/gitconfig is one file, and a volume holds a directory).
 */
export const SUDO_RO_DIRS: readonly string[] = ["/app", "/etc/claude-code", "/etc/codex", "/opt/claude-code", "/opt/dsh", "/opt/gemini-cli", "/usr/local/bin", "/usr/local/share/orcie"];
export const SUDO_GITCONFIG = "/usr/local/share/orcie/gitconfig";

export function sudoUserScript(uid: string, gid: string): string {
  if (!/^\d{1,10}$/.test(uid) || !/^\d{1,10}$/.test(gid)) throw new Error("bad uid or gid");
  return `u=$(getent passwd ${uid} | cut -d: -f1); if [ -z "$u" ]; then u=agent; echo "agent:x:${uid}:${gid}:agent:/data:/bin/bash" >> /etc/passwd; fi; `
    + `grep -q "^$u:" /etc/shadow || echo "$u:*:20000:0:99999:7:::" >> /etc/shadow; `
    + `rm -f /etc/ld.so.preload`; // D152: no preload at the start (the server checks it again at every turn)
}

/**
 * D121, Docker Desktop (Windows and macOS): a container there can reach the host's 127.0.0.1, where Orcie listens, through
 * host.docker.internal and the host-gateway address. The host block: a short-lived helper joins the agent container's network
 * namespace with NET_ADMIN (the agent itself has none, so it can't undo this) and adds drop rules, IPv4 and IPv6, for the
 * addresses host.docker.internal and gateway.docker.internal resolve to, the default gateways, and Docker Desktop's internal VM
 * range. DNS to the container's own nameservers (port 53 only) stays allowed. It then writes this run's stamp (namespace, boot
 * id, PID 1 start time) to a volume the agent mounts read-only; the agent's service waits for exactly that stamp before it
 * starts (packages/agent/src/host-block.ts). Run on every start. Fixed script; its only input is the stamp, checked by pattern.
 */
export const HOST_BLOCK_CHAIN = "ORCIE-HOSTBLOCK";
/** The label saying a container was made with the host block's marker volume (recreated when it differs). */
export const HOST_BLOCK_LABEL = "com.automapal.orcie.hostblock";
/** #2700: set on the host block's helper container, with the agent's id (it names which agent's helper this is). */
export const HOST_BLOCK_HELPER_LABEL = "com.automapal.orcie.hostblock-helper";
/**
 * #2700: the helper's container name. A "." can't be in an agent id (ID_PATTERN), so no agent's own container can have it.
 */
export const hostBlockHelperName = (workspaceId: string, agentId: string) => `${containerName(workspaceId, agentId)}.hostblock`;
/** Where the agent sees the marker volume, read-only (packages/agent/src/host-block.ts). */
export const HOST_BLOCK_DIR = "/run/orcie-hostblock";
/** The host block failed or couldn't be checked: the agent waits and never starts (fail closed), and the start says why. */
export class HostBlockError extends Error {
  readonly code = "host_block_failed";
  constructor() { super("host_block_failed: Orcie couldn't block this agent from the host (Docker Desktop), so the agent doesn't start; see orcie doctor"); }
}
/**
 * D121 head 3: the rules are in, yet the helper could still open a connection to Orcie's port on the host (it got through, or
 * was refused by the host itself rather than dropped). The probe runs in the helper, never with the agent's own programs.
 */
export class HostReachableError extends Error {
  readonly code = "host_reachable";
  constructor() { super("host_reachable: this agent can still reach Orcie on this computer (Docker Desktop) after the host block, so the agent doesn't start; see orcie doctor"); }
}
/** The helper's exit code when the probe reached the host. */
export const HOST_REACHABLE_EXIT = 3;
/**
 * Colima (lead ruling, 2026-12-17): where this computer answers from a Colima VM's containers, besides what the helper looks up
 * itself. `host.lima.internal`'s usual address (slirp, 192.168.5.2) and --network-address mode's col0 gateway (192.168.106.1).
 * They are dropped and probed on every engine (harmless where nothing answers there).
 */
export const COLIMA_HOST_ADDRESSES = ["192.168.5.2", "192.168.106.1"] as const;
/** The extra addresses as the helper's env: valid IPv4 only, at most 8, comma separated, never loopback or unspecified. Empty is fine. */
export const hostExtra = (list: readonly string[]): string => {
  const ok = [...new Set(list)].filter((a) => /^(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)$/.test(a) && !/^(?:0|127|2[2-5]\d)\./.test(a));
  return ok.slice(0, 8).join(",");
};
/** The ports the probe tries (Orcie's own), as the helper's env: up to 8 port numbers, comma separated. */
export const hostProbePorts = (ports: readonly number[]): string => {
  const ok = [...new Set(ports)].filter((p) => Number.isInteger(p) && p > 0 && p < 65536).slice(0, 8);
  return ok.join(",");
};
/**
 * D121 head 4: is this engine Docker Desktop? Then there is no AppArmor (the browser sidecar is held to the other checks) and
 * every agent gets the host block, because Docker Desktop routes host.docker.internal and its gateway to this computer.
 * Windows: always (the only engine Orcie supports there). macOS: when `docker info --format {{.OperatingSystem}}` says
 * "Docker Desktop" (Colima and OrbStack say otherwise). Linux: never here (Orcie's Linux install uses the host's engine).
 */
export function isDockerDesktop(os: NodeJS.Platform, operatingSystem: string | undefined): boolean {
  if (os === "win32") return true;
  return os === "darwin" && /^Docker Desktop$/.test((operatingSystem ?? "").trim());
}
/**
 * D121 head 4, QA on e4ed0592: what the server turns on for this engine. `answer` is `docker info`'s OperatingSystem, undefined
 * when Docker didn't answer (Docker Desktop still starting at login). On a Mac that can't be told apart, both stay on the safe
 * side for the whole run: the host block is on (harmless on other engines: it drops only the host's addresses and gateways, and
 * keeps DNS) and the browser still requires AppArmor (so it stays off rather than running with less).
 */
export function enginePlan(os: NodeJS.Platform, answer: string | undefined): { browserAppArmor: boolean; hostBlock: boolean; unknown: boolean } {
  if (os === "win32") return { browserAppArmor: false, hostBlock: true, unknown: false };
  if (os !== "darwin") return { browserAppArmor: true, hostBlock: false, unknown: false };
  if (answer === undefined) return { browserAppArmor: true, hostBlock: true, unknown: true };
  const desktop = isDockerDesktop(os, answer);
  return { browserAppArmor: !desktop, hostBlock: desktop, unknown: false };
}
/** Docker Desktop's internal VM network (its default; the host-gateway address 192.168.65.254 is in it). */
export const DOCKER_DESKTOP_VM_RANGE = "192.168.65.0/24";
export const HOST_BLOCK_SCRIPT = String.raw`
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const dns = require("node:dns").promises;
const net = require("node:net");
const run = (t, a) => execFileSync(t, a, { stdio: ["ignore", "pipe", "pipe"] }).toString();
const hex4 = (h) => [3, 2, 1, 0].map((i) => parseInt(h.slice(i * 2, i * 2 + 2), 16)).join(".");
const hex6 = (h) => h.match(/.{4}/g).join(":");
(async () => {
  const ns = fs.readlinkSync("/proc/self/ns/net");
  fs.rmSync("/out/ready", { force: true });
  const stamp = process.env.ORCIE_HOSTBLOCK_STAMP || "";
  if (!/^net:\[\d+\] [0-9a-f-]{36} \d{1,20}$/.test(stamp) || stamp.split(" ")[0] !== ns) throw new Error("bad stamp");
  const v4 = new Set(["${DOCKER_DESKTOP_VM_RANGE}"]), v6 = new Set();
  for (const h of ["host.docker.internal", "gateway.docker.internal", "host.lima.internal"]) {
    try { for (const a of await dns.lookup(h, { all: true })) (a.family === 4 ? v4 : v6).add(a.family === 4 ? a.address + "/32" : a.address + "/128"); } catch {}
  }
  for (const l of fs.readFileSync("/proc/net/route", "utf8").split("\n").slice(1)) {
    const f = l.trim().split(/\s+/); if (f[1] === "00000000" && f[2] && f[2] !== "00000000") v4.add(hex4(f[2]) + "/32");
  }
  try {
    for (const l of fs.readFileSync("/proc/net/ipv6_route", "utf8").split("\n")) {
      const f = l.trim().split(/\s+/); if (f[0] === "0".repeat(32) && f[1] === "00" && f[4] && !/^0+$/.test(f[4])) v6.add(hex6(f[4]) + "/128");
    }
  } catch {}
  // Colima: its fixed host addresses, and the ones this start's VM reported (validated here again as plain IPv4).
  for (const a of ${JSON.stringify(COLIMA_HOST_ADDRESSES)}.concat((process.env.ORCIE_HOSTBLOCK_EXTRA || "").split(",").filter(Boolean).slice(0, 8))) if (/^\d{1,3}(\.\d{1,3}){3}$/.test(a) && a.split(".").every((o) => Number(o) < 256)) v4.add(a + "/32");
  const dnsServers = fs.readFileSync("/etc/resolv.conf", "utf8").split("\n").map((l) => /^nameserver\s+(\S+)/.exec(l)?.[1]).filter(Boolean);
  let hasV6 = false;
  try { hasV6 = fs.readFileSync("/proc/net/if_inet6", "utf8").split("\n").some((l) => l.trim() && !/\slo$/.test(l.trim())); } catch {}
  // QA on 965202d7: the chain's rules are swapped in one step (iptables-restore --noflush: declaring the chain empties it and
  // the new rules go in within the same commit), so a running agent never sees an empty chain between two turns. The jump
  // from OUTPUT is only ever added before an old one is removed, so there is always one.
  const apply = (t, dsts, nsv) => {
    const lines = ["*filter", ":${HOST_BLOCK_CHAIN} - [0:0]"];
    // Mac run on edf55ef2 (shared Colima): the server reaches the agent through the published port, from the VM's bridge address,
    // and that address is dropped below. Replies of a connection that came in (ESTABLISHED, RELATED) go out first; anything the
    // agent starts toward the host is NEW, so it is still dropped.
    lines.push("-A ${HOST_BLOCK_CHAIN} -m conntrack --ctstate ESTABLISHED,RELATED -j RETURN");
    for (const d of nsv) for (const p of ["udp", "tcp"]) lines.push("-A ${HOST_BLOCK_CHAIN} -d " + d + " -p " + p + " --dport 53 -j RETURN");
    for (const d of dsts) lines.push("-A ${HOST_BLOCK_CHAIN} -d " + d + " -j DROP");
    lines.push("COMMIT", "");
    execFileSync(t + "-restore", ["--noflush"], { input: lines.join("\n"), stdio: ["pipe", "pipe", "pipe"] });
    const jump = (l) => l === "-A OUTPUT -j ${HOST_BLOCK_CHAIN}";
    const out = () => run(t, ["-S", "OUTPUT"]).split("\n").filter((l) => l.startsWith("-A OUTPUT"));
    if (!out().length || !jump(out()[0])) run(t, ["-I", "OUTPUT", "1", "-j", "${HOST_BLOCK_CHAIN}"]);
    // Extra jumps after the first (from an earlier run) go, last first; the first stays throughout.
    for (let k = out().length - 1; k > 0; k--) if (jump(out()[k])) run(t, ["-D", "OUTPUT", String(k + 1)]);
    const n = run(t, ["-S", "${HOST_BLOCK_CHAIN}"]).split("\n").filter((l) => / -j DROP$/.test(l)).length;
    if (n !== dsts.size || !jump(out()[0])) throw new Error(t + ": " + n + " of " + dsts.size + " rules");
  };
  apply("iptables", v4, dnsServers.filter((d) => !d.includes(":")));
  // IPv6 too (host.docker.internal can resolve to an IPv6 address): required whenever the container has an IPv6 address.
  if (hasV6 || v6.size) apply("ip6tables", v6, dnsServers.filter((d) => d.includes(":")));
  // D121 head 3, QA: check from here (the helper, in the agent's namespace, under the rules just applied), not with anything of
  // the agent's. Each blocked address, plus the host gateway, on each of Orcie's ports: a connection, or a refusal from the far
  // end, means the host answered, so the stamp is not written and the agent never starts. A drop fails at once (EPERM) or times out.
  const ports = process.env.ORCIE_HOSTBLOCK_PORTS || "";
  if (!/^\d{1,5}(,\d{1,5}){0,7}$/.test(ports)) throw new Error("bad ports");
  const targets = new Set(["192.168.65.254"]);
  for (const d of [...v4, ...v6]) if (!d.endsWith("/24")) targets.add(d.replace(/\/\d+$/, ""));
  const reached = [];
  await Promise.all([...targets].flatMap((h) => ports.split(",").map((p) => new Promise((done) => {
    const c = net.connect({ host: h, port: Number(p), timeout: 1500 });
    const end = (hit) => { if (hit) reached.push(h + ":" + p); c.destroy(); done(); };
    c.on("connect", () => end(true));
    c.on("timeout", () => end(false));
    c.on("error", (e) => end(e && (e.code === "ECONNREFUSED" || e.code === "ECONNRESET")));
  }))));
  if (reached.length) { console.error("host reachable: " + reached.sort().join(" ")); process.exit(${HOST_REACHABLE_EXIT}); }
  fs.writeFileSync("/out/ready", stamp + "\n");
  console.log("blocked " + v4.size + " " + v6.size + ", probed " + targets.size + " addresses");
})().catch((e) => { console.error(String(e && e.message || e)); process.exit(1); });
`;
export function createDockerRuntime(opts: { workspaceId: string; exec?: Exec; spawn?: Spawn; envKey?: Buffer; waitReady?: { fetch?: typeof fetch; timeoutMs?: number; everyMs?: number }; onDisk?: (e: DiskEvent) => void; agentKnown?: (agentId: string) => boolean; browserRetryMs?: number; platform?: Platform;
  /** D121: false where the engine has no AppArmor (Docker Desktop's WSL 2 engine on Windows): the sidecar runs without the
   * orcie-browser profile and is held to the other checks alone. Default true. */
  browserAppArmor?: boolean;
  /** D121: on Docker Desktop, the host block for every agent container, run with this image (the Claude agent image, which has
   * iptables). Undefined: off (Orcie's own Colima VM blocks the gateway itself, vm-hardening.md; Linux has no such route).
   * `ports`: Orcie's own listening ports; after the rules go in, the helper checks none of them answers (head 3). */
  hostBlock?: { readonly image: string; readonly ports: readonly number[];
    /** Asked at each agent start: true means Orcie's own VM has its gateway rule right now, so this agent needs no helper. Absent or false: the helper runs. */
    readonly skip?: () => Promise<boolean>;
    /** Asked at each agent start: more IPv4 addresses of this computer, as the VM knows them (Colima). Failures give none. */
    readonly extra?: () => Promise<readonly string[]> } }): ContainerRuntime {
  const platform = opts.platform ?? hostPlatform;
  const appArmor = opts.browserAppArmor ?? true;
  if (!isValidId(opts.workspaceId)) throw new Error("invalid workspace id");
  const envKey = opts.envKey ?? randomBytes(32);
  if (envKey.length < 32) throw new Error("env label key too short");
  const exec = opts.exec ?? cliExec();
  const nameOf = (agentId: string) => {
    if (!isValidId(agentId)) throw new Error("invalid agent id");
    return containerName(opts.workspaceId, agentId);
  };
  const label = `${WORKSPACE_LABEL}=${opts.workspaceId}`;
  const disks = createDisks({ exec, workspaceId: opts.workspaceId, containerName: nameOf, label, ...(opts.onDisk ? { onEvent: opts.onDisk } : {}), ...(opts.agentKnown ? { known: opts.agentKnown } : {}) });
  /**
   * A disk-backed container is never restarted by the engine on its own (`--restart no`, QA): after an engine restart its
   * volume may name a loop device another disk now holds, so only ensure starts it, after the device check.
   */
  // D121 (QA on e8bb3a1f): a host-blocked agent is never restarted by Docker on its own. A restart is a fresh namespace with
  // no rules, and only Orcie's ensure adds them, so Orcie restarts it (the next turn's ensure) and blocks it first.
  const restartFor = (disk: unknown, block: boolean) => ["--restart", disk || block ? "no" : "unless-stopped"];
  const diskWant = (d: { gb: number } | undefined) => (d ? String(d.gb) : "none");
  /** Readiness waits in progress, by agent: removing or stopping the agent ends its wait at once. */
  const waits = new Map<string, AbortController>();
  const endWait = (agentId: string) => { waits.get(agentId)?.abort(); waits.delete(agentId); };
  /** Agents with a stop or remove queued behind a start: a readiness wait that begins after it ends at once too. */
  const stopping = new Map<string, number>();
  const stopFor = async <T>(agentId: string, fn: () => Promise<T>): Promise<T> => {
    stopping.set(agentId, (stopping.get(agentId) ?? 0) + 1);
    endWait(agentId); // before the lock: a start waiting for readiness holds it
    try { return await serial(`a:${agentId}`, fn); } finally {
      const n = (stopping.get(agentId) ?? 1) - 1;
      if (n > 0) stopping.set(agentId, n); else stopping.delete(agentId);
    }
  };
  /** Polls the new container's /health on its loopback port until it answers 200 with this run's id; one agent's wait only. */
  async function waitReady(agentId: string, port: number, runId: string) {
    const w = opts.waitReady!;
    const f = w.fetch ?? fetch;
    const ctrl = new AbortController();
    endWait(agentId);
    if (stopping.has(agentId)) ctrl.abort();
    waits.set(agentId, ctrl);
    const until = Date.now() + (w.timeoutMs ?? AGENT_READY_MS);
    try {
      for (;;) {
        if (ctrl.signal.aborted) throw new Error("the agent was removed while its container was starting");
        try {
          const res = await f(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.any([ctrl.signal, AbortSignal.timeout(2_000)]) });
          if (res.status === 200) {
            const j = await res.json().catch(() => undefined) as { run?: unknown } | undefined;
            if (j?.run === runId) return;
          }
        } catch { /* not listening yet, or a cut connection: ask again */ }
        if (ctrl.signal.aborted) throw new Error("the agent was removed while its container was starting");
        if (Date.now() >= until) throw new Error(`the agent didn't come up: its service did not answer within ${Math.round((w.timeoutMs ?? AGENT_READY_MS) / 1000)} s`);
        await new Promise<void>((r) => { const t = setTimeout(r, w.everyMs ?? AGENT_READY_EVERY_MS); ctrl.signal.addEventListener("abort", () => { clearTimeout(t); r(); }, { once: true }); });
      }
    } finally { if (waits.get(agentId) === ctrl) waits.delete(agentId); }
  }
  const egressName = `automapal-orcie-${opts.workspaceId}-browser-egress`.toLowerCase();
  // One Docker change at a time per key (commander, 14:44 restart: two calls raced on the egress `rm` and an agent `run` name).
  // Keys nest in one order only, agent -> browser -> egress, so no two calls can wait on each other.
  const chains = new Map<string, Promise<unknown>>();
  function serial<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const run = (chains.get(key) ?? Promise.resolve()).catch(() => undefined).then(fn);
    const tail = run.catch(() => undefined);
    chains.set(key, tail);
    void tail.then(() => { if (chains.get(key) === tail) chains.delete(key); });
    return run;
  }
  const must = async (argv: string[]) => {
    const r = await exec(argv);
    if (r.code !== 0) throw new Error(`container runtime failed: ${argv[0]} (${r.stderr.trim().split("\n")[0] ?? ""})`);
    return r;
  };
  const num = (n: number, what: string) => {
    if (!Number.isFinite(n) || n <= 0) throw new Error(`invalid ${what}`);
    return String(n);
  };

  type Inspected = {
    Id?: string; State?: { Running?: boolean; Restarting?: boolean; StartedAt?: string; ExitCode?: number }; Config?: { Image?: string; Labels?: Record<string, string> | null }; Image?: string;
    HostConfig?: { RestartPolicy?: { Name?: string } } & NonNullable<SidecarInspect["HostConfig"]>; Mounts?: SidecarInspect["Mounts"];
    NetworkSettings?: { Ports?: Record<string, Array<{ HostIp?: string; HostPort?: string }> | null>; Networks?: Record<string, { IPAddress?: string } | null> };
  };
  /** The container with this agent's name: ours (labelled for this workspace), foreign (same name, not ours) or absent. */
  async function lookup(agentId: string, suffix = ""): Promise<{ kind: "ours"; j: Inspected } | { kind: "foreign" } | { kind: "absent" }> {
    const r = await exec(["container", "inspect", "--format", "{{json .}}", nameOf(agentId) + suffix]);
    if (r.code !== 0) return { kind: "absent" };
    let j: Inspected;
    try { j = JSON.parse(r.stdout) as Inspected; } catch { return { kind: "foreign" }; }
    return j.Config?.Labels?.[WORKSPACE_LABEL] === opts.workspaceId ? { kind: "ours", j } : { kind: "foreign" };
  }
  /** The name of this agent's container, only if it is ours; anything else is refused before Docker is asked to act. */
  async function owned(agentId: string): Promise<string> {
    const l = await lookup(agentId);
    if (l.kind === "absent") throw new Error("container runtime failed: no such agent container");
    if (l.kind === "foreign") throw new Error("container runtime refused: a container with this name is not ours (D34)");
    return nameOf(agentId);
  }

  async function inspect(agentId: string): Promise<ContainerInfo> {
    const l = await lookup(agentId);
    if (l.kind !== "ours") return { state: "missing" };
    const j = l.j as {
      State?: { Running?: boolean }; Config?: { Image?: string }; Image?: string;
      NetworkSettings?: { Ports?: Record<string, Array<{ HostIp?: string; HostPort?: string }> | null> };
    };
    const bind = Object.values(j.NetworkSettings?.Ports ?? {}).flat().find((b) => b?.HostPort);
    const running = j.State?.Running === true;
    return {
      state: running ? "running" : "stopped",
      ...(j.Config?.Image ? { image: j.Config.Image } : {}),
      ...(j.Image ? { imageId: j.Image } : {}),
      ...(running && bind?.HostPort ? { hostPort: Number(bind.HostPort) } : {}),
    };
  }

  /**
   * D58(d): sidecar container ids whose profile read `orcie-browser (enforce)`. A running container's profile can't change, so
   * each container is read once; a new container (another id) is read again.
   */
  // Keyed by container id AND its start time (QA on #96): with --restart unless-stopped the same container (same id) starts again
  // after a daemon or VM restart, and an engine that came back without AppArmor would start it unconfined. A new run is read again.
  const profileOk = new Map<string, string>(); // `${id} ${startedAt}` -> id
  const runKey = (j: Inspected) => (j.Id && j.State?.StartedAt ? `${j.Id} ${j.State.StartedAt}` : undefined);
  const forget = (id: string | undefined) => { if (id) for (const [k, v] of profileOk) if (v === id) profileOk.delete(k); };
  /**
   * Reads the profile inside this run of the sidecar, addressed by its container id (never its name, which another container
   * could take between the lookup and the exec). True only for exactly BROWSER_APPARMOR_CURRENT; an error or a timeout is false.
   */
  /**
   * D121: the host block's marker volume for this agent, ours by label (one named like it but not ours is refused). `fresh`
   * (before every `docker run` of the agent, QA on 93ebb907): the volume is removed and made again empty, so no marker from an
   * earlier run is there when the new one starts. The old agent is already gone at that point; a helper left over from an
   * earlier start (#2700) is removed first, or the volume would stay in use and every later start would fail.
   */
  async function ensureHostBlockVolume(agentId: string, fresh = false): Promise<string> {
    const vol = `${nameOf(agentId)}-hostblock`;
    const r = await exec(["volume", "inspect", "--format", `{{index .Labels "${WORKSPACE_LABEL}"}}`, vol]);
    if (r.code === 0) {
      if (r.stdout.trim() !== opts.workspaceId) throw new Error("container runtime refused: a volume with this name is not ours (D34)");
      if (!fresh) return vol;
      await clearHostBlockHelpers(agentId, vol, "volume-rm");
      // Still in use (a holder came back between the listing and here): clear once more and retry, then fail this start only.
      if ((await exec(["volume", "rm", vol])).code !== 0) { await clearHostBlockHelpers(agentId, vol, "volume-rm"); await must(["volume", "rm", vol]); }
    }
    await must(["volume", "create", "--label", label, vol]);
    return vol;
  }
  /**
   * #2700 (8089's fe outage): removes this agent's leftover host-block helpers. A helper whose run was cut off (the 60 s
   * timeout kills only the CLI, so --rm never happens) can stay in Created or Exited, keep the marker volume in use and fail
   * every later `volume rm`. Only helpers of ours: our workspace label (D34, re-read per container, not only the filter) and
   * either the helper label naming this agent or, for one made before helpers had that label, this agent's marker volume at
   * the helper's own mount point (/out; the agent mounts it elsewhere). Anything else using the volume is left alone.
   * Also this agent's own stale containers (lead, 2026-12-26): one made from an older agent image and never started (Created),
   * or one that ended, still mounts the volume at the agent's mount point (HOST_BLOCK_DIR) and fails `volume rm` on every turn.
   * Ours by workspace label, holding exactly this agent's volume there, and not running; a running container is never removed.
   * #1469 (the owner's Mac: two Created helpers of orcie-agent:0.1.221, random names from before v0.1.236 gave helpers one): an
   * old helper at /out is removed only when not running, and right before `volume rm` (`before`), so is any container of ours
   * holding this volume at any mount point that is Created, Exited or Dead. Only this agent's own named helper goes in any state
   * (a cut-off run can still be running, and its name must be free for the next one).
   */
  async function clearHostBlockHelpers(agentId: string, vol: string, before: "run" | "volume-rm" = "run"): Promise<void> {
    const r = await exec(["ps", "--all", "--filter", `label=${label}`, "--format", "{{.ID}}"]);
    if (r.code !== 0) return;
    for (const id of r.stdout.split("\n").map((x) => x.trim()).filter((x) => /^[a-f0-9]{12,64}$/.test(x))) {
      const i = await exec(["container", "inspect", "--format", `{{index .Config.Labels "${WORKSPACE_LABEL}"}}|{{index .Config.Labels "${HOST_BLOCK_HELPER_LABEL}"}}|{{range .Mounts}}{{.Name}}={{.Destination}}\t{{end}}|{{.State.Status}}`, id]);
      if (i.code !== 0) continue;
      const [ws, helper, mounts = "", state = ""] = i.stdout.trim().split("|");
      if (ws !== opts.workspaceId) continue;
      const held = mounts.split("\t");
      const ended = ["created", "exited", "dead"].includes(state.trim());
      // #1469: right before `volume rm`, any of ours that holds this volume (at any mount point) and is not running.
      const orphan = before === "volume-rm" && ended && held.some((m) => m.startsWith(`${vol}=`));
      const oldHelper = held.includes(`${vol}=/out`) && ended;
      const staleAgent = held.includes(`${vol}=${HOST_BLOCK_DIR}`) && ended;
      if (helper === agentId || oldHelper || staleAgent || orphan) await exec(["rm", "--force", id]);
    }
  }
  /**
   * #1469 (doctor): containers of ours that still mount an agent's host-block marker volume, other than that agent's own
   * container. Each one keeps the volume in use, so the next start of that agent fails "volume is in use". A stopped one
   * (Created, Exited, Dead) that start removes itself; a running one it never removes (the start fails closed), so it is listed
   * with `running: true` for the doctor to name [automapal-orcie-be-4]. The agent's own helper while it runs is not listed: it
   * is a one-shot `--rm` run of the start in progress.
   */
  async function hostBlockOrphans(): Promise<Array<{ name: string; image: string; volume: string; running?: true }>> {
    const r = await exec(["ps", "--all", "--filter", `label=${label}`, "--format", "{{.ID}}"]);
    if (r.code !== 0) return [];
    const out: Array<{ name: string; image: string; volume: string; running?: true }> = [];
    for (const id of r.stdout.split("\n").map((x) => x.trim()).filter((x) => /^[a-f0-9]{12,64}$/.test(x))) {
      const i = await exec(["container", "inspect", "--format", `{{index .Config.Labels "${WORKSPACE_LABEL}"}}|{{.Name}}|{{.Config.Image}}|{{range .Mounts}}{{.Name}}={{.Destination}}\t{{end}}|{{.State.Status}}`, id]);
      if (i.code !== 0) continue;
      const [ws, rawName = "", image = "", mounts = "", state = ""] = i.stdout.trim().split("|");
      if (ws !== opts.workspaceId) continue;
      const running = !["created", "exited", "dead"].includes(state.trim());
      const name = rawName.replace(/^\//, "");
      const vol = mounts.split("\t").map((m) => m.split("=")[0] ?? "").find((v) => v.endsWith("-hostblock"));
      if (!vol) continue;
      const agent = vol.slice(0, -"-hostblock".length);
      if (name === agent || (running && name === `${agent}.hostblock`)) continue;
      out.push(running ? { name, image, volume: vol, running: true } : { name, image, volume: vol });
    }
    return out;
  }
  /**
   * D152: the read-only volumes of Orcie's own files for this image: one per directory that exists in it, named by the image id,
   * ours by label, filled once by a short root run of the image itself (no network), marked when done. Returns [volume, dir] pairs.
   */
  const roVolumes = new Map<string, Promise<Array<[string, string]>>>();
  /** D152 (#405): image ids a start is using right now (from its fill to its `docker run`); the sweep leaves their volumes alone. */
  const roStarting = new Map<string, number>();
  /** Fills and the sweep take turns, so a volume is never removed while a start is about to (re)fill or mount it. */
  let roLock: Promise<unknown> = Promise.resolve();
  const roLocked = <T>(f: () => Promise<T>): Promise<T> => { const r = roLock.then(f, f); roLock = r.catch(() => undefined); return r; };
  /**
   * D152 (#405): runs `f` with this image's read-only volumes ready, after removing ours (by label, re-read per volume: D34) for
   * other image ids that no container uses. `docker volume rm` without --force refuses a volume a container still has (running or
   * stopped): that one stays, not an error. Unlabelled volumes and another workspace's are never listed or touched. Best effort: a
   * failed sweep never fails the start.
   */
  async function withRoVolumes<T>(image: string, f: (vols: Array<[string, string]>) => Promise<T>): Promise<T> {
    const idr = await must(["image", "inspect", "--format", "{{.Id}}", image]);
    const id = idr.stdout.trim().replace(/^sha256:/, "").slice(0, 12);
    if (!/^[a-f0-9]{3,12}$/.test(id)) throw new Error("container runtime refused: unexpected image id");
    roStarting.set(id, (roStarting.get(id) ?? 0) + 1);
    try {
      const vols = await ensureRoVolumes(id, image);
      try { await sweepRoVolumes(id); } catch { /* best effort */ }
      return await f(vols);
    } finally {
      const n = (roStarting.get(id) ?? 1) - 1;
      if (n > 0) roStarting.set(id, n); else roStarting.delete(id);
    }
  }
  async function sweepRoVolumes(current: string): Promise<void> {
    const ls = await exec(["volume", "ls", "--filter", `label=${label}`, "--format", "{{.Name}}"]);
    if (ls.code !== 0) return;
    for (const v of ls.stdout.split("\n").map((x) => x.trim())) {
      const m = /^orcie-ro-([a-f0-9]{3,12})-\d+$/.exec(v);
      if (!m || m[1] === current) continue;
      const id = m[1]!;
      await roLocked(async () => {
        if (roStarting.has(id)) return;
        const r = await exec(["volume", "inspect", "--format", `{{index .Labels "${WORKSPACE_LABEL}"}}`, v]);
        if (r.code !== 0 || r.stdout.trim() !== opts.workspaceId) return; // D34: not ours, never touched
        roVolumes.delete(id); // the next start with that image fills again
        await exec(["volume", "rm", v]); // in use: refused, stays
      });
    }
  }
  async function ensureRoVolumes(id: string, image: string): Promise<Array<[string, string]>> {
    let p = roVolumes.get(id);
    if (!p) {
      p = roLocked(async () => {
        const vols = SUDO_RO_DIRS.map((d, i) => [`orcie-ro-${id}-${i}`, d] as [string, string]);
        for (const [v] of vols) {
          const r = await exec(["volume", "inspect", "--format", `{{index .Labels "${WORKSPACE_LABEL}"}}`, v]);
          if (r.code === 0) { if (r.stdout.trim() !== opts.workspaceId) throw new Error("container runtime refused: a volume with this name is not ours (D34)"); continue; }
          await must(["volume", "create", "--label", label, v]);
        }
        // For each directory: absent in the image -> "-"; else copied once (marker), then listed.
        const script = vols.map(([, d], i) => `if [ -d ${d} ]; then if [ ! -e /ro/${i}/.orcie-ro ]; then cp -a ${d}/. /ro/${i}/ && touch /ro/${i}/.orcie-ro; fi; echo ${i}; fi`).join("; ");
        // #176: named and labelled, removed if it fails, so a refused start leaves no `Created` container behind.
        const run = await runProbe(exec, ["--network", "none", "--user", "0", "--cap-drop", "ALL", "--cap-add", "DAC_OVERRIDE", "--cap-add", "CHOWN", "--cap-add", "FOWNER", "--entrypoint", "sh",
          ...vols.flatMap(([v], i) => ["--mount", `type=volume,src=${v},dst=/ro/${i}`]), "--", image, "-c", script]);
        if (run.code !== 0) throw new Error(`container runtime failed: run (${run.stderr.trim().split("\n")[0] ?? ""})`);
        const present = new Set(run.stdout.split("\n").map((x) => x.trim()).filter((x) => /^\d+$/.test(x)).map(Number));
        return vols.filter((_, i) => present.has(i));
      });
      roVolumes.set(id, p);
      p.catch(() => roVolumes.delete(id));
    }
    return p;
  }
  /**
   * D121: this run of the agent's container as the marker must name it: `net:[inode] <boot id> <PID 1 start time>`, read from
   * inside it. The namespace id alone isn't enough (QA on 93ebb907): the kernel reuses a freed inode number, so a fresh
   * namespace with no rules can carry the old one's id. Undefined when it can't be read.
   */
  async function runStampOf(id: string): Promise<string | undefined> {
    const r = await exec(["exec", id, "sh", "-c", "readlink /proc/1/ns/net; cat /proc/sys/kernel/random/boot_id; cat /proc/1/stat"], undefined, 10_000);
    if (r.code !== 0) return undefined;
    const [ns = "", boot = "", ...rest] = r.stdout.split("\n");
    const stat = rest.join("\n");
    const start = stat.slice(stat.lastIndexOf(")") + 2).split(" ")[19];
    if (!/^net:\[\d+\]$/.test(ns.trim()) || !/^[0-9a-f-]{36}$/.test(boot.trim()) || !start || !/^\d{1,20}$/.test(start)) return undefined;
    return `${ns.trim()} ${boot.trim()} ${start}`;
  }
  /**
   * D121: makes sure this run of the agent's container is blocked from the host: the helper runs in its namespace every time
   * and writes the run's stamp. Fails closed: if the helper fails, the marker isn't written, the agent keeps waiting, and the
   * start fails with host_block_failed.
   */
  async function hostBlockNow(agentId: string): Promise<void> {
    const hb = opts.hostBlock!;
    const extra = hostExtra(await (hb.extra?.() ?? Promise.resolve([])).catch(() => []));
    const l = await lookup(agentId);
    if (l.kind !== "ours" || !l.j.Id) throw new HostBlockError();
    const id = l.j.Id;
    // The stamp is only what the agent's own wait compares; nothing here trusts it to skip the helper (QA on e8bb3a1f: a sudo
    // agent has a writable root and could make sh, cat or readlink report an old stamp). The helper runs on every ensure; its
    // rules are rebuilt from scratch each time, so running it again changes nothing on a container that is already blocked.
    const stamp = await runStampOf(id);
    if (!stamp) throw new HostBlockError();
    const vol = await ensureHostBlockVolume(agentId);
    // #2700: one helper per agent, by name and label; one left from an earlier start goes first, and this one goes if it fails.
    await clearHostBlockHelpers(agentId, vol);
    const r = await exec([
      "run", "--rm", "--name", hostBlockHelperName(opts.workspaceId, agentId), "--label", label, "--label", `${HOST_BLOCK_HELPER_LABEL}=${agentId}`,
      "--network", `container:${id}`, "--user", "0",
      "--cap-drop", "ALL", "--cap-add", "NET_ADMIN", "--cap-add", "NET_RAW", "--security-opt", "no-new-privileges", "--read-only",
      // The stamp is the helper's only input, checked by its pattern here and again in the script.
      "--env", `ORCIE_HOSTBLOCK_STAMP=${stamp}`, "--env", `ORCIE_HOSTBLOCK_PORTS=${hostProbePorts(hb.ports)}`, "--env", `ORCIE_HOSTBLOCK_EXTRA=${extra}`,
      "--mount", `type=volume,src=${vol},dst=/out`, "--entrypoint", "node", "--", hb.image, "-e", HOST_BLOCK_SCRIPT,
    ], undefined, 60_000);
    if (r.code !== 0) await clearHostBlockHelpers(agentId, vol);
    if (r.code === HOST_REACHABLE_EXIT) { console.error(`host block: an agent can still reach the host: ${r.stderr.trim().slice(0, 300)}`); throw new HostReachableError(); }
    if (r.code !== 0) { console.error(`host block failed for an agent: ${r.stderr.trim().slice(0, 300)}`); throw new HostBlockError(); }
    // Read back from the agent's side: the marker must now name this run, and the run must still be the same one.
    const again = await exec(["exec", id, "cat", `${HOST_BLOCK_DIR}/ready`], undefined, 10_000);
    if (again.code !== 0 || again.stdout.trim() !== stamp || await runStampOf(id) !== stamp) throw new HostBlockError();
  }
  async function sidecarConfined(j: Inspected, agentId: string): Promise<boolean> {
    const key = runKey(j);
    if (!key || !j.Id) return false;
    if (profileOk.has(key)) return true;
    // D121: the hardening every sidecar must have, read from Docker's own record and from inside this run. On Windows (no
    // AppArmor in Docker Desktop's WSL 2 engine) this is the whole check; elsewhere AppArmor is read on top.
    if (!sidecarInspectOk(j, `${nameOf(agentId)}-browser-net`)) return false;
    const st = await exec(["exec", j.Id, "cat", "/proc/1/status"], undefined, 10_000);
    if (st.code !== 0 || !sidecarStatusOk(st.stdout)) return false;
    let ok = true;
    if (appArmor) {
      const r = await exec(["exec", j.Id, "cat", "/proc/1/attr/current"], undefined, 10_000);
      // The kernel ends the value with a newline (and some with a NUL); nothing else is trimmed.
      ok = r.code === 0 && r.stdout.replace(/\0?\n?$/, "") === BROWSER_APPARMOR_CURRENT;
    }
    if (ok) {
      forget(j.Id); // an older run of the same container is not trusted any more
      profileOk.set(key, j.Id);
      while (profileOk.size > PROFILE_CACHE_MAX) profileOk.delete(profileOk.keys().next().value!);
    }
    return ok;
  }
  /**
   * Removes a sidecar that must not stay. A failed rm is not ignored (QA on #96): with --restart unless-stopped an unconfined
   * Chromium would keep running and come back after every daemon restart, so it is killed and its restart policy dropped.
   */
  async function removeSidecar(target: string, id: string | undefined): Promise<SidecarRemoval> {
    forget(id);
    if ((await exec(["rm", "--force", target])).code === 0) return "removed";
    await exec(["update", "--restart=no", target]);
    const killed = (await exec(["kill", target])).code === 0;
    console.error(`browser sidecar could not be removed and was ${killed ? "killed" : "not killed either"}; it is kept from restarting (D58(d))`);
    return killed ? "killed" : "kill_failed";
  }
  /**
   * The agent's browser sidecar (agent-browser B2): Chromium with its own sandbox (the shipped seccomp profile allows its
   * namespaces; capabilities stay dropped), on a network of its own where it can reach no other container, with only the
   * browser storage and the socket volume mounted. No environment from the agent, so no token of the agent's.
   */
  /** The sidecar's socket volume, labelled ours, made before the agent mounts it (D62: the sidecar may not exist yet). */
  async function ensureSocketVolume(agentId: string) {
    const vol = `${nameOf(agentId)}-browser-sock`;
    const r = await exec(["volume", "inspect", "--format", `{{index .Labels "${WORKSPACE_LABEL}"}}`, vol]);
    if (r.code === 0 && r.stdout.trim() !== opts.workspaceId) throw new Error("container runtime refused: a volume with this name is not ours (D34)");
    if (r.code !== 0) await must(["volume", "create", "--label", label, vol]);
  }
  /**
   * One retry on wrong_profile (owner's report, 2026-12-07): right after an engine or VM restart, AppArmor can come up after
   * dockerd, so the first sidecar starts unconfined and is refused. Only a sidecar that was really removed is retried, once,
   * after a short wait; the new one is checked exactly as strictly. Any other failure, or a second refusal, stands.
   */
  function ensureBrowser(spec: Pick<ContainerSpec, "agentId" | "browser">, user: string, cpus: string) {
    return serial(`b:${spec.agentId}`, async () => {
      try {
        await ensureBrowserNow(spec, user, cpus);
      } catch (e) {
        if (!(e instanceof WrongProfileError) || e.removal !== "removed") throw e;
        await new Promise((r) => setTimeout(r, opts.browserRetryMs ?? 2000));
        await ensureBrowserNow(spec, user, cpus);
      }
    });
  }
  async function ensureBrowserNow(spec: Pick<ContainerSpec, "agentId" | "browser">, user: string, cpus: string) {
    const b = spec.browser!;
    if (!IMAGE_REF.test(b.image)) throw new Error("invalid browser image reference");
    if (!hostPathOk(b.storageDir, platform)) throw new Error("invalid browser storage folder");
    if (!hostPathOk(b.seccompProfile, platform)) throw new Error("invalid seccomp profile path");
    const base = nameOf(spec.agentId), sc = `${base}-browser`, net = `${base}-browser-net`, vol = `${base}-browser-sock`;
    const l = await lookup(spec.agentId, "-browser");
    if (l.kind === "foreign") throw new Error("container runtime refused: a container with this name is not ours (D34)");
    const want = await exec(["image", "inspect", "--format", "{{.Id}}", b.image]);
    if (want.code !== 0) throw new Error("browser image not found; run setup again to build it");
    // A running sidecar is reused only if it is under its profile (D58(d)); one from before the profile, or one an engine
    // started unconfined, is recreated below and read again.
    const sameDisk = (l.kind === "ours" ? l.j.Config?.Labels?.[DISK_LABEL] ?? "none" : "") === diskWant(b.disk);
    // D69: reused only at its fixed address on a pool subnet; a sidecar from before is recreated (with its network) below.
    const fixed = await sidecarAddr(net);
    const atFixed = l.kind === "ours" && fixed !== undefined && l.j.NetworkSettings?.Networks?.[net]?.IPAddress === fixed;
    if (l.kind === "ours" && l.j.State?.Running === true && l.j.Image === want.stdout.trim() && sameDisk && await sidecarConfined(l.j, spec.agentId) && atFixed) {
      // A sidecar from before `--restart no` keeps running, but the engine must not start it again on its own after a restart.
      if (l.j.HostConfig?.RestartPolicy?.Name !== "no") await must(["update", "--restart=no", l.j.Id ?? sc]);
      return;
    }
    if (l.kind === "ours") { forget(l.j.Id); await must(["rm", "--force", sc]); }
    // The sidecar's network is --internal: no route out at all. Only the egress proxy container joins it, so the sidecar
    // reaches nothing but that proxy, and no other container (QA on 6709669). A network from before (not internal) is replaced.
    // D69: and on a pool subnet, so the sidecar has its fixed address; a network without one (from before) is replaced too.
    const ni = await exec(["network", "inspect", "--format", `{{.Internal}} {{index .Labels "${WORKSPACE_LABEL}"}}`, net]);
    const good = ni.code === 0 && ni.stdout.trim() === `true ${opts.workspaceId}` && fixed !== undefined;
    if (ni.code === 0 && !good) {
      if (!ni.stdout.trim().endsWith(` ${opts.workspaceId}`)) throw new Error("container runtime refused: a network with this name is not ours (D34)");
      await serial("egress", () => exec(["network", "disconnect", "--force", net, egressName]));
      await must(["network", "rm", net]);
    }
    if (!good) await createSidecarNet(net);
    const addr = await sidecarAddr(net);
    if (!addr) throw new Error("the browser's network has no fixed address for it");
    await ensureEgress(b.image, user, net);
    if ((await exec(["volume", "inspect", vol])).code !== 0) await must(["volume", "create", "--label", label, vol]);
    // The disk limit: the profile lives on its own size-limited disk (web pages write to it), copied from its folder once.
    const profileMount = b.disk
      ? `type=volume,src=${await disks.ensure({ agentId: spec.agentId, kind: "browser", dir: b.disk.dir, gb: b.disk.gb, user, image: b.image, migrateFrom: b.storageDir })},dst=/browser`
      : `type=bind,src=${b.storageDir},dst=/browser`;
    await must([
      "run", "--detach", "--init", ...LOG_LIMIT, "--name", sc, "--label", label, "--label", `${BROWSER_LABEL}=sidecar`, "--label", `${DISK_LABEL}=${diskWant(b.disk)}`, "--network", net, "--ip", addr,
      "--env", `ORCIE_EGRESS=${EGRESS_ALIAS}:3128`, "--env", `ORCIE_DOWNLOAD_MAX_MB=${Number.isInteger(b.downloadMaxMb) && b.downloadMaxMb! >= 1 ? b.downloadMaxMb : 100}`,
      "--user", user, "--cap-drop", "ALL", "--security-opt", "no-new-privileges", "--security-opt", `seccomp=${b.seccompProfile}`,
      // Without AppArmor (Windows) the entrypoint is told so, and checks its own seccomp, no-new-privileges and capabilities instead.
      ...(appArmor ? ["--security-opt", `apparmor=${BROWSER_APPARMOR}`] : ["--env", "ORCIE_BROWSER_APPARMOR=0"]),
      "--cpus", cpus, "--memory", "2048m", "--memory-swap", "2048m", "--pids-limit", String(BROWSER_PIDS_LIMIT),
      "--read-only", "--tmpfs", "/tmp:rw,nosuid,nodev,size=512m", "--shm-size", "1g",
      "--mount", `type=volume,src=${vol},dst=/sock`, "--mount", profileMount,
      // Never restarted by the engine on its own (owner's report, 2026-12-07): after a VM restart dockerd can start a sidecar
      // before AppArmor is up, unconfined, which the next check then refuses. Only ensure starts it, and checks it.
      "--restart", "no",
      "--", b.image,
    ]);
    // D58(d): fail closed. The image's entrypoint refuses to start Chromium unless it reads its own profile (the first layer);
    // this outside read is the second. Not running: a start failure, not a profile problem. Running but not under the profile:
    // removed at once, and the start fails with wrong_profile.
    // A sidecar that has exited is classified by its exit code: 78 is the entrypoint's own profile refusal (wrong_profile); any
    // other exit is a crash (browser_start_failed). A failed read is checked again the same way, because the read can race a
    // crash: the commander's real-Docker run on #96 saw an immediate crash reported as wrong_profile.
    const gone = async (j: Inspected | undefined) => {
      const removal = j ? await removeSidecar(j.Id ?? sc, j.Id) : "removed";
      throw j?.State?.ExitCode === WRONG_PROFILE_EXIT ? new WrongProfileError(removal) : new BrowserStartFailedError(removal);
    };
    // Restarting counts as not running (QA): it exited and Docker is starting it again.
    const up = (j: Inspected) => j.State?.Running === true && j.State?.Restarting !== true;
    const started = await lookup(spec.agentId, "-browser");
    if (started.kind !== "ours" || !up(started.j)) return gone(started.kind === "ours" ? started.j : undefined);
    if (!await sidecarConfined(started.j, spec.agentId)) {
      const again = await lookup(spec.agentId, "-browser");
      if (again.kind !== "ours" || !up(again.j) || again.j.Id !== started.j.Id) return gone(again.kind === "ours" ? again.j : undefined);
      throw new WrongProfileError(await removeSidecar(started.j.Id ?? sc, started.j.Id));
    }
  }
  /** D69: the sidecar's fixed address on its network, if the network is on a pool subnet. */
  async function sidecarAddr(net: string): Promise<string | undefined> {
    const r = await exec(["network", "inspect", "--format", "{{range .IPAM.Config}}{{.Subnet}} {{end}}", net]);
    if (r.code !== 0) return undefined;
    for (const s of r.stdout.trim().split(/\s+/)) { const a = addrOfSubnet(s); if (a) return a; }
    return undefined;
  }
  /** D69: an --internal network on a free /28 of the pool (the first try by the name's hash; an overlap tries the next). */
  async function createSidecarNet(net: string, what = "browser") {
    const start = createHash("sha256").update(net).digest().readUInt16BE(0);
    let last = "";
    for (let k = 0; k < 64; k++) {
      const { subnet } = sidecarSubnet(start + k);
      const r = await exec(["network", "create", "--internal", "--subnet", subnet, "--label", label, net]);
      if (r.code === 0) return;
      last = r.stderr;
      if (!/overlap/i.test(r.stderr)) break;
    }
    throw new Error(`the ${what}'s network could not be made${last ? `: ${last.trim().slice(0, 200)}` : ""}`);
  }
  /**
   * D69: sets (hosts) or lifts (null) the egress proxy's hold for this agent's sidecar, by its fixed address. True once the proxy
   * says so; false if there is no sidecar network, no proxy, or no answer.
   */
  async function egressHoldNow(agentId: string, hosts: readonly string[] | null): Promise<boolean> {
    const addr = await sidecarAddr(`${nameOf(agentId)}-browser-net`);
    if (!addr) return false;
    const l = await lookupName(egressName);
    if (l.kind !== "ours" || l.j.State?.Running !== true) return false;
    const cmd = hosts ? { cmd: "hold", addr, hosts } : { cmd: "unhold", addr };
    const r = await exec(["exec", "-i", l.j.Id!, "node", "/app/src/ctl.mjs", "egress"], `${JSON.stringify(cmd)}\n`, 10_000);
    try { const j = JSON.parse(r.stdout.trim().split("\n").at(-1) ?? "") as { held?: unknown }; return j.held === (hosts !== null); } catch { return false; }
  }
  /**
   * The browsers' egress proxy: one hardened container per workspace on the default bridge, joined to every sidecar's internal
   * network under the alias EGRESS_ALIAS. It runs the same image with `node /app/src/egress.mjs` and lets through only the
   * public internet. It holds nothing: no mount, no env, no storage.
   */
  function ensureEgress(image: string, user: string, net: string) {
    return serial("egress", () => ensureEgressNow(image, user, net));
  }
  async function ensureEgressNow(image: string, user: string, net: string) {
    const l = await lookupName(egressName);
    if (l.kind === "foreign") throw new Error("container runtime refused: a container with this name is not ours (D34)");
    const want = (await exec(["image", "inspect", "--format", "{{.Id}}", image])).stdout.trim();
    if (!(l.kind === "ours" && l.j.State?.Running === true && l.j.Image === want)) {
      if (l.kind === "ours") await must(["rm", "--force", egressName]);
      await must([
        "run", "--detach", "--init", ...LOG_LIMIT, "--name", egressName, "--label", label, "--label", `${BROWSER_LABEL}=egress`,
        "--user", user, "--cap-drop", "ALL", "--security-opt", "no-new-privileges", "--read-only", "--tmpfs", "/tmp:rw,nosuid,nodev,size=16m",
        "--cpus", "1", "--memory", "256m", "--memory-swap", "256m", "--pids-limit", "64",
        "--restart", "unless-stopped",
        "--", image, "node", "/app/src/egress.mjs",
      ]);
    }
    const nets = await exec(["container", "inspect", "--format", "{{json .NetworkSettings.Networks}}", egressName]);
    let joined: Record<string, unknown> = {};
    try { joined = JSON.parse(nets.stdout) as Record<string, unknown>; } catch { /* none */ }
    if (!(net in joined)) await must(["network", "connect", "--alias", EGRESS_ALIAS, net, egressName]);
  }
  async function lookupName(name: string): Promise<{ kind: "ours"; j: Inspected } | { kind: "foreign" } | { kind: "absent" }> {
    const r = await exec(["container", "inspect", "--format", "{{json .}}", name]);
    if (r.code !== 0) return { kind: "absent" };
    let j: Inspected;
    try { j = JSON.parse(r.stdout) as Inspected; } catch { return { kind: "foreign" }; }
    return j.Config?.Labels?.[WORKSPACE_LABEL] === opts.workspaceId ? { kind: "ours", j } : { kind: "foreign" };
  }
  /** D62: the sidecar container only (removed, never paused); its socket volume, network and profile folder stay. */
  function removeSidecarOnly(agentId: string) { return serial(`b:${agentId}`, () => removeSidecarOnlyNow(agentId)); }
  async function removeSidecarOnlyNow(agentId: string) {
    const l = await lookup(agentId, "-browser");
    if (l.kind === "ours") { const target = l.j.Id ?? `${nameOf(agentId)}-browser`; await stopGracefully(target); await removeSidecar(target, l.j.Id); }
  }
  /**
   * #635: SIGTERM first, so Chromium closes and writes its cookies to the profile before the container goes (a bare rm --force
   * is a SIGKILL: the last ~30 s of cookies were lost). Only for a sidecar that ran confined; a refused one is removed at once.
   */
  async function stopGracefully(target: string) { await exec(["stop", "--time", String(SIDECAR_STOP_S), target], undefined, (SIDECAR_STOP_S + 10) * 1000); }
  /** Removes the sidecar, its network and its socket volume; the browser storage stays on disk. */
  function removeBrowserAll(agentId: string) { return serial(`b:${agentId}`, () => removeBrowserAllNow(agentId)); }
  async function removeBrowserAllNow(agentId: string) {
    const base = nameOf(agentId);
    const l = await lookup(agentId, "-browser");
    if (l.kind === "ours") { forget(l.j.Id); await stopGracefully(`${base}-browser`); await exec(["rm", "--force", `${base}-browser`]); }
    await serial("egress", async () => { if ((await lookupName(egressName)).kind === "ours") await exec(["network", "disconnect", "--force", `${base}-browser-net`, egressName]); });
    for (const [kind, n] of [["network", `${base}-browser-net`], ["volume", `${base}-browser-sock`]] as const) {
      const r = await exec([kind, "inspect", "--format", `{{index .Labels "${WORKSPACE_LABEL}"}}`, n]);
      if (r.code === 0 && r.stdout.trim() === opts.workspaceId) await exec([kind, "rm", n]);
    }
  }

  /**
   * #642 slice 3 (Author: [automapal-orcie-be-2]): the connector sidecar, built like the browser's (D62): its own --internal
   * network where only the egress proxy joins, no /data, no agent env, a read-only root, a tmpfs and a cache volume. A running
   * one is reused only from the same image, with the same HMAC label, at its fixed address.
   */
  async function ensureConnectorsNow(spec: ConnectorStartSpec, user: string) {
    if (!IMAGE_REF.test(spec.image) || !IMAGE_REF.test(spec.egressImage)) throw new Error("invalid connectors image reference");
    const base = nameOf(spec.agentId), sc = `${base}-connectors`, net = `${base}-connectors-net`, vol = `${base}-connectors-cache`;
    const l = await lookup(spec.agentId, "-connectors");
    if (l.kind === "foreign") throw new Error("container runtime refused: a container with this name is not ours (D34)");
    const want = await exec(["image", "inspect", "--format", "{{.Id}}", spec.image]);
    if (want.code !== 0) throw new Error("connectors image not found; run setup again to build it");
    const wantId = want.stdout.trim();
    const hmac = envLabel(envKey, wantId, spec.fingerprint);
    const fixed = await sidecarAddr(net);
    const atFixed = l.kind === "ours" && fixed !== undefined && l.j.NetworkSettings?.Networks?.[net]?.IPAddress === fixed;
    const sameLabels = l.kind === "ours" && l.j.Config?.Labels?.[ENV_LABEL] === hmac && l.j.Config?.Labels?.[CONNECTORS_LABEL] === "sidecar";
    if (l.kind === "ours" && l.j.State?.Running === true && l.j.Image === wantId && sameLabels && atFixed) {
      // The proxy forgets every source when it restarts: tell it this one again on each start.
      await ensureEgress(spec.egressImage, user, net);
      await connectorsUnhold(fixed!);
      return;
    }
    if (l.kind === "ours") { forget(l.j.Id); await must(["rm", "--force", sc]); }
    const ni = await exec(["network", "inspect", "--format", `{{.Internal}} {{index .Labels "${WORKSPACE_LABEL}"}}`, net]);
    const good = ni.code === 0 && ni.stdout.trim() === `true ${opts.workspaceId}` && fixed !== undefined;
    if (ni.code === 0 && !good) {
      if (!ni.stdout.trim().endsWith(` ${opts.workspaceId}`)) throw new Error("container runtime refused: a network with this name is not ours (D34)");
      await serial("egress", () => exec(["network", "disconnect", "--force", net, egressName]));
      await must(["network", "rm", net]);
    }
    if (!good) await createSidecarNet(net, "connector sidecar");
    const addr = await sidecarAddr(net);
    if (!addr) throw new Error("the connector sidecar's network has no fixed address for it");
    await ensureEgress(spec.egressImage, user, net);
    if ((await exec(["volume", "inspect", vol])).code !== 0) await must(["volume", "create", "--label", label, vol]);
    await must([
      "run", "--detach", "--init", ...LOG_LIMIT, "--name", sc, "--label", label, "--label", `${CONNECTORS_LABEL}=sidecar`, "--label", `${ENV_LABEL}=${hmac}`,
      "--network", net, "--ip", addr,
      "--user", user, "--cap-drop", "ALL", "--security-opt", "no-new-privileges",
      "--cpus", "1", "--memory", "1024m", "--memory-swap", "1024m", "--pids-limit", String(CONNECTORS_PIDS_LIMIT),
      "--read-only", "--tmpfs", "/tmp:rw,nosuid,nodev,size=256m",
      "--mount", `type=volume,src=${vol},dst=/cache`,
      "--restart", "no",
      "--", spec.image,
    ]);
    const started = await lookup(spec.agentId, "-connectors");
    if (started.kind !== "ours" || started.j.State?.Running !== true) {
      if (started.kind === "ours") { forget(started.j.Id); await exec(["rm", "--force", started.j.Id ?? sc]); }
      throw new Error("the connector sidecar stopped right after it started; see its log");
    }
    await connectorsUnhold(addr);
  }
  /** The egress proxy refuses a source it wasn't told about: registers the connector sidecar's address, with no hold. */
  async function connectorsUnhold(addr: string) {
    const e = await lookupName(egressName);
    if (e.kind !== "ours" || e.j.State?.Running !== true) throw new Error("the egress proxy isn't running");
    const r = await exec(["exec", "-i", e.j.Id!, "node", "/app/src/ctl.mjs", "egress"], `${JSON.stringify({ cmd: "unhold", addr })}\n`, 10_000);
    let ok = false;
    try { ok = (JSON.parse(r.stdout.trim().split("\n").at(-1) ?? "") as { held?: unknown }).held === false; } catch { /* no answer */ }
    if (!ok) throw new Error("the egress proxy didn't take the connector sidecar's address");
  }
  async function removeConnectorsNow(agentId: string) {
    const base = nameOf(agentId);
    const l = await lookup(agentId, "-connectors");
    if (l.kind === "ours") { forget(l.j.Id); await exec(["rm", "--force", l.j.Id ?? `${base}-connectors`]); }
    await serial("egress", async () => { if ((await lookupName(egressName)).kind === "ours") await exec(["network", "disconnect", "--force", `${base}-connectors-net`, egressName]); });
    for (const [kind, n] of [["network", `${base}-connectors-net`], ["volume", `${base}-connectors-cache`]] as const) {
      const r = await exec([kind, "inspect", "--format", `{{index .Labels "${WORKSPACE_LABEL}"}}`, n]);
      if (r.code === 0 && r.stdout.trim() === opts.workspaceId) await exec([kind, "rm", n]);
    }
  }

  return {
    inspect,
    startConnectors(spec: ConnectorStartSpec) {
      const user = spec.user ?? "1000:1000";
      if (!USER_SPEC.test(user)) return Promise.reject(new Error("invalid container user"));
      return serial(`c:${spec.agentId}`, () => ensureConnectorsNow(spec, user));
    },
    removeConnectors(agentId: string) { return serial(`c:${agentId}`, () => removeConnectorsNow(agentId)); },
    async connectorPipe(agentId: string): Promise<BrowserLiveStream | undefined> {
      const l = await lookup(agentId, "-connectors");
      if (l.kind !== "ours" || l.j.State?.Running !== true || l.j.Config?.Labels?.[CONNECTORS_LABEL] !== "sidecar") return undefined;
      const p = (opts.spawn ?? cliSpawn)(["exec", "-i", l.j.Id!, "node", "/app/ctl.mjs"]); // by id: the container that was checked
      let ended = false;
      const ends: Array<() => void> = [];
      const end = () => { if (ended) return; ended = true; for (const f of ends) f(); };
      p.on("exit", end);
      p.stdout.on("end", end);
      p.stdin.on("error", end);
      return {
        write: (d) => { if (!ended) p.stdin.write(d); },
        onData: (fn) => { p.stdout.on("data", (d: Buffer) => fn(d)); },
        onEnd: (fn) => { ends.push(fn); },
        close: () => { try { p.stdin.end(); p.kill(); } catch { /* gone */ } end(); },
      };
    },
    async listCreated() {
      // Read-only and no --filter (D34: every filter is on our label; these strays may have no label): the state and image are matched here.
      const r = await exec(["ps", "--all", "--format", "{{.Names}}\t{{.Image}}\t{{.State}}"]);
      if (r.code !== 0) return [];
      return r.stdout.split("\n").map((l) => l.trim().split("\t")).filter((p) => p.length === 3 && p[0] && p[1] && p[2] === "created").map(([name, image]) => ({ name: name!, image: image! }));
    },
    hostBlockOrphans,
    async removeLegacy(oldNamespace: string, dataDir: string) {
      const removed: string[] = []; const left: Array<{ name: string; reason: string }> = [];
      if (!isValidId(oldNamespace) || oldNamespace === opts.workspaceId) return { removed, left };
      // Docker may report a mount by another form of the same path (macOS's /var vs /private/var, a symlinked folder): a
      // source under either the real path or the path as given counts (lead on PR #19).
      // On Windows the same folder comes back as C:\..., /c/..., /run/desktop/mnt/host/c/... (audit N8): compare one spelling.
      const slash = (p: string) => dockerMountKey(p, platform.os).replace(/\/?$/, "/");
      const roots = [...new Set([slash(dataDir), (() => { try { return slash(realpathSync(dataDir)); } catch { return slash(dataDir); } })()])];
      const r = await exec(["ps", "--all", "--filter", `label=${WORKSPACE_LABEL}=${oldNamespace}`, "--format", "{{.ID}}"]);
      if (r.code !== 0) return { removed, left };
      for (const id of r.stdout.split("\n").map((x) => x.trim()).filter((x) => /^[a-f0-9]{12,64}$/.test(x))) {
        const i = await exec(["container", "inspect", "--format", `{{index .Config.Labels "${WORKSPACE_LABEL}"}}|{{.Name}}|{{range .Mounts}}{{.Type}}={{if eq .Type "volume"}}{{.Name}}{{else}}{{.Source}}{{end}}\t{{end}}`, id]);
        if (i.code !== 0) { left.push({ name: id, reason: "could not be inspected" }); continue; }
        const [lab, rawName = "", mounts = ""] = i.stdout.trim().split("|");
        const name = rawName.replace(/^\//, "");
        const sources = mounts.split("\t").filter(Boolean);
        // Ours only if labelled with the old namespace, named under it, and every mount is inside this data folder.
        if (lab !== oldNamespace) continue; // relabelled since the listing: not in scope
        // A bind mount must be inside this data folder; a named volume (the browser socket) must be one of the old namespace's.
        const inside = (m: string) => {
          const [type, ...rest] = m.split("="); const v = rest.join("=");
          if (type === "volume") return v.startsWith(`automapal-orcie-${oldNamespace.toLowerCase()}-`);
          return type === "bind" && roots.some((root) => slash(v).startsWith(root));
        };
        if (!sources.some((m) => m.startsWith("bind="))) continue; // mounts no folder: nothing ties it to this install
        const outside = sources.filter((m) => !inside(m));
        // Wholly another install's: not ours to report. Partly ours: left running, and said, so it can't run on quietly.
        if (outside.length === sources.length) continue;
        if (!name.startsWith(`automapal-orcie-${oldNamespace.toLowerCase()}-`)) { left.push({ name, reason: "not named as an Orcie container" }); continue; }
        if (outside.length) { left.push({ name, reason: "mounts this data folder and something outside it" }); continue; }
        if ((await exec(["rm", "--force", id])).code === 0) removed.push(name);
        else left.push({ name, reason: "docker rm failed" });
      }
      return { removed, left };
    },
    async imageLabel(image: string, key: string) {
      if (!/^[A-Za-z0-9][A-Za-z0-9._\/:@-]{0,254}$/.test(image) || !/^[a-z0-9.-]{1,100}$/.test(key)) throw new Error("invalid image or label");
      const r = await exec(["image", "inspect", "--format", `{{ index .Config.Labels "${key}" }}`, image]);
      const v = r.code === 0 ? r.stdout.trim() : "";
      return v && v !== "<no value>" ? v : undefined;
    },
    ensure(spec: ContainerSpec) { return serial(`a:${spec.agentId}`, async () => {
      const name = nameOf(spec.agentId);
      for (const k of Object.keys(spec.env)) if (!ENV_NAME.test(k)) throw new Error("invalid environment name");
      for (const v of Object.values(spec.env)) if (/[\r\n\0]/.test(v)) throw new Error("invalid environment value");
      if (!IMAGE_REF.test(spec.image)) throw new Error("invalid image reference");
      if (!hostPathOk(spec.storageDir, platform)) throw new Error("invalid storage folder");
      if (spec.skills && (!SKILLS_HASH.test(spec.skills.hash) || !hostPathOk(spec.skills.dir, platform))) throw new Error("invalid skills snapshot");
      const user = spec.user ?? "1000:1000";
      if (!USER_SPEC.test(user)) throw new Error("invalid user");
      if (user.split(":").some((n) => Number(n) === 0)) throw new Error("containers must not run as root (uid or gid 0)");
      const cpus = num(spec.cpus, "cpus"), mem = num(spec.memoryMb, "memory");
      const port = Number(num(spec.servicePort, "port"));
      const l = await lookup(spec.agentId);
      if (l.kind === "foreign") throw new Error("container runtime refused: a container with this name is not ours (D34)");
      const hadBrowser = l.kind === "ours" && l.j.Config?.Labels?.[BROWSER_LABEL] === "1";
      const current = await inspect(spec.agentId);
      // Compare image ids, not tags: rebuilding the same tag must recreate the container (02.4).
      const want = await exec(["image", "inspect", "--format", "{{.Id}}", spec.image]);
      if (want.code !== 0) throw new Error("agent image not found; build it first");
      const wantId = want.stdout.trim();
      // D58(d), lead's decision on #96: when the browser can't start safely the agent still runs, with its browser off, and the
      // refusal is returned so the server can say so once. The agent never fails to start for a browser reason.
      // D62: the sidecar is no longer started here but per turn (startBrowser); the agent only gets the socket volume mounted, so
      // starting or removing the sidecar never recreates the agent. `browserOff` stays for the port's shape and is never set.
      const browserOff: BrowserOff | undefined = undefined;
      if (spec.browser !== undefined) await ensureSocketVolume(spec.agentId);
      const withBrowser = spec.browser !== undefined;
      const envHmac = envLabel(envKey, wantId, spec.env);
      const sameEnv = l.kind === "ours" && l.j.Config?.Labels?.[ENV_LABEL] === envHmac;
      const sameDisk = l.kind === "ours" && (l.j.Config?.Labels?.[DISK_LABEL] ?? "none") === diskWant(spec.disk);
      const sudoWant = spec.sudo === true ? "1" : "0";
      const sameSudo = l.kind === "ours" && (l.j.Config?.Labels?.[SUDO_LABEL] ?? "0") === sudoWant;
      const block = !!opts.hostBlock && !(await (opts.hostBlock.skip?.() ?? Promise.resolve(false)).catch(() => false));
      // Lead ruling 2026-12-17 (QA on edf55ef2): on a Mac Docker never restarts an agent by itself, even in Orcie's own VM. After a VM
      // restart Docker would bring it back before `orcie up` has put the gateway rule back, so the agent would reach this computer
      // in between. Orcie starts it (the server's ensure, which checks the rule at that start). Label "2": no helper, restart no.
      const restartNo = block || platform.os === "darwin";
      const blockWant = block ? "1" : restartNo ? "2" : "0";
      const sameBlock = l.kind === "ours" && (l.j.Config?.Labels?.[HOST_BLOCK_LABEL] ?? "0") === blockWant;
      const skillsWant = spec.skills?.hash ?? "none";
      const sameSkills = l.kind === "ours" && (l.j.Config?.Labels?.[SKILLS_LABEL] ?? "none") === skillsWant;
      if (current.state === "running" && current.imageId === wantId && hadBrowser === withBrowser && sameEnv && sameDisk && sameSudo && sameBlock && sameSkills) {
        // D121: a running agent is checked too, since Docker may have restarted it (a fresh namespace) without us.
        if (block) await hostBlockNow(spec.agentId);
        return browserOff ? { ...current, browserOff } : current;
      }
      if (current.state !== "missing") await must(["rm", "--force", name]);
      // The disk limit: made, checked and attached (or grown) only once the old container is gone, so the agent can't write
      // while its files are copied in. The copy is from storageDir, once, read-only; the folder is kept.
      const dataMount = spec.disk
        ? `type=volume,src=${await disks.ensure({ agentId: spec.agentId, kind: "data", dir: spec.disk.dir, gb: spec.disk.gb, user, image: spec.image, migrateFrom: spec.storageDir })},dst=/data`
        : `type=bind,src=${spec.storageDir},dst=/data`;
      const runId = randomBytes(16).toString("hex");
      // Secrets go through a private env file, never argv (visible in process lists).
      const dir = mkdtempSync(join(tmpdir(), "orcie-env-"));
      const envFile = join(dir, "env");
      try {
        // ORCIE_RUN_ID: this start's id, for the readiness wait; outside the env label, so it never forces a recreate.
        writeFileSync(envFile, Object.entries({ ...spec.env, ORCIE_RUN_ID: runId }).map(([k, v]) => `${k}=${v}\n`).join(""), { mode: 0o600 });
        chmodSync(envFile, 0o600);
        const hostBlockMount = block ? ["--env", "ORCIE_HOST_BLOCK=1", "--mount", `type=volume,src=${await ensureHostBlockVolume(spec.agentId, true)},dst=${HOST_BLOCK_DIR},readonly`] : [];
        const run = (ro: Array<[string, string]> | undefined) => must([
          // --init (D39 rule 3): the agent service is the main process under Docker's init; if it dies the container ends, and the
          // service's end-of-turn sweep only runs under that init.
          "run", "--detach", "--init", ...LOG_LIMIT, "--name", name, "--label", label, "--label", `${ENV_LABEL}=${envHmac}`, "--label", `${DISK_LABEL}=${diskWant(spec.disk)}`, "--label", `${SUDO_LABEL}=${sudoWant}`, "--env-file", envFile,
          "--user", user, ...agentSecurityFlags(spec.sudo === true),
          "--cpus", cpus, "--memory", `${mem}m`, "--memory-swap", `${mem}m`, "--pids-limit", String(PIDS_LIMIT),
          // The root filesystem is read-only (D71: writable with sudo); scratch space is a size-limited tmpfs, and /data (the agent's
          // storage) is the only other writable place.
          "--tmpfs", "/tmp:rw,nosuid,nodev,size=256m",
          "--publish", `127.0.0.1::${port}`,
          "--mount", dataMount,
          // The browser sidecar's MCP socket, and nothing else of the browser's (never its profile or downloads).
          ...(withBrowser ? ["--label", `${BROWSER_LABEL}=1`, "--mount", `type=volume,src=${nameOf(spec.agentId)}-browser-sock,dst=/browser-sock`] : []),
          // D121: the host block's marker, read-only here; the service waits for it (ORCIE_HOST_BLOCK=1).
          "--label", `${HOST_BLOCK_LABEL}=${blockWant}`,
          // #642: the owner's picked skills, a snapshot only Orcie writes; read-only, and root in a sudo container can't remount it
          // (no SYS_ADMIN, D152).
          "--label", `${SKILLS_LABEL}=${skillsWant}`,
          ...(spec.skills ? ["--mount", `type=bind,src=${spec.skills.dir},dst=${SKILLS_MOUNT},readonly`] : []),
          ...hostBlockMount,
          // D152: a sudo container's Orcie files are read-only (root can't remount: no SYS_ADMIN), and git reads its system config from there.
          ...(ro ? [...ro.flatMap(([v, d]) => ["--mount", `type=volume,src=${v},dst=${d},readonly`]), "--env", `GIT_CONFIG_SYSTEM=${SUDO_GITCONFIG}`] : []),
          ...restartFor(spec.disk, restartNo),
          "--", spec.image,
        ]);
        // #405: the image's ro volumes stay marked in use until this run has mounted them.
        await (spec.sudo === true ? withRoVolumes(spec.image, run) : run(undefined));
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
      // D71: sudo needs the container's user in /etc/passwd and /etc/shadow, and the container runs as the server's own uid (any number). Added
      // as root once, right after the start (the root filesystem is writable only in a sudo container).
      if (spec.sudo === true) {
        const m = /^(\d{1,10}):(\d{1,10})$/.exec(user);
        if (m) await must(["exec", "-u", "0", name, "sh", "-c", sudoUserScript(m[1]!, m[2]!)]);
      }
      // Turned off: the sidecar, its network and socket volume go once the agent's container no longer mounts the volume.
      if (hadBrowser && !withBrowser) await removeBrowserAll(spec.agentId);
      if (block) await hostBlockNow(spec.agentId);
      let info = await inspect(spec.agentId);
      if (opts.waitReady) {
        if (info.state !== "running" || info.hostPort === undefined) throw new Error("the agent didn't come up: its container is not running");
        await waitReady(spec.agentId, info.hostPort, runId);
        info = await inspect(spec.agentId);
      }
      return browserOff ? { ...info, browserOff } : info;
    }); },
    async stop(agentId) {
      return stopFor(agentId, async () => {
      // The browser goes with its agent (paused, halted, laid off): no live Chromium with logged-in sites left running
      // (backend on 6709669). D62: removed, never paused; the next turn starts it again, and its profile stays on disk.
      await removeSidecarOnly(agentId);
      await must(["stop", await owned(agentId)]);
      });
    },
    async stopAll() {
      // Selected by our label only (D34). Each is acted on by id, and the label is checked again on the id.
      const r = await exec(["ps", "--filter", `label=${label}`, "--format", "{{.ID}}"]);
      // #351 QA [automapal-orcie-be-4]: a failed listing or stop is reported (ContainersLeftRunning), never returned as 0.
      if (r.code !== 0) throw new ContainersLeftRunning(0, undefined);
      // #351 [automapal-orcie-be-2]: all at once, so shutdown takes one stop grace (10 s), not one per agent.
      const ids = [...new Set(r.stdout.split("\n").map((x) => x.trim()).filter((x) => /^[a-f0-9]{12,64}$/.test(x)))];
      // #1297 [automapal-orcie-be-4]: one that is gone by the time it is checked or stopped (exited with --rm) is not running, so not left.
      const gone = (x: { stderr: string }) => /no such container/i.test(x.stderr);
      const done = await Promise.all(ids.map(async (id): Promise<"stopped" | "left" | "foreign" | "gone"> => {
        const l = await exec(["container", "inspect", "--format", `{{index .Config.Labels "${WORKSPACE_LABEL}"}}`, id]);
        if (l.code !== 0) return gone(l) ? "gone" : "left"; // listed by our label but not checked: not stopped, so counted as left running
        if (l.stdout.trim() !== opts.workspaceId) return "foreign";
        const st = await exec(["stop", id]);
        return st.code === 0 ? "stopped" : gone(st) ? "gone" : "left";
      }));
      const stopped = done.filter((x) => x === "stopped").length, left = done.filter((x) => x === "left").length;
      if (left > 0) throw new ContainersLeftRunning(stopped, left);
      return stopped;
    },
    async removeWorkspace(o) {
      // By our label only (D34), each object checked again by id before it is removed; never --force on volumes or networks.
      const out: { containers: number; networks: number; volumes: number; left?: string[] } = { containers: 0, networks: 0, volumes: 0 };
      const left: string[] = [];
      const ids = async (kind: "ps" | "network" | "volume") => {
        const args = kind === "ps" ? ["ps", "--all", "--filter", `label=${label}`, "--format", "{{.ID}}"] : [kind, "ls", "--filter", `label=${label}`, "--format", kind === "volume" ? "{{.Name}}" : "{{.ID}}"];
        const r = await exec(args);
        // #190 [automapal-orcie-be-2]: Docker missing or stopped must not read as "none of ours": the container list failing
        // throws, so a caller says Docker didn't answer instead of "removed 0" (and uninstall --purge names what is left).
        if (r.code !== 0 && kind === "ps") throw new Error("docker didn't answer");
        // 1290 follow-up [automapal-orcie-be-4]: a network or volume list that fails is "not listed", not "none of ours".
        if (r.code !== 0) { left.push(`the ${kind}s (Docker didn't list them)`); return []; }
        return r.stdout.split("\n").map((x) => x.trim()).filter((x) => /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(x));
      };
      // 1312 nit [automapal-orcie-be-4]: "No such …" means it went away between the list and this call: gone, not left.
      const gone = (x: { stderr?: string }) => /no such/i.test(x.stderr ?? "");
      // undefined: inspect failed, so it is listed under our label but unchecked; it stays and is counted as left.
      // null: Docker says it no longer exists.
      const labelOf = async (kind: "container" | "network" | "volume", id: string) => {
        const r = await exec([kind, "inspect", "--format", `{{index ${kind === "container" ? ".Config.Labels" : ".Labels"} "${WORKSPACE_LABEL}"}}`, id]);
        return r.code === 0 ? r.stdout.trim() : gone(r) ? null : undefined;
      };
      const sweep = async (kind: "container" | "network" | "volume", list: "ps" | "network" | "volume", rm: (id: string) => string[]) => {
        let removed = 0; let kept = 0;
        for (const id of await ids(list)) {
          const l = await labelOf(kind, id);
          if (l === null) continue; // gone already
          if (l !== undefined && l !== opts.workspaceId) continue; // another namespace's, or no label: not ours
          if (l === undefined) { kept++; continue; }
          const r = await exec(rm(id));
          if (r.code === 0) removed++; else if (!gone(r)) kept++;
        }
        if (kept) left.push(`${kept} ${kind}${kept === 1 ? "" : "s"}`);
        return removed;
      };
      out.containers = await sweep("container", "ps", (id) => ["rm", "--force", id]);
      out.networks = await sweep("network", "network", (id) => ["network", "rm", id]);
      if (o?.volumes !== false) out.volumes = await sweep("volume", "volume", (id) => ["volume", "rm", id]);
      if (left.length) out.left = left;
      return out;
    },
    async remove(agentId) {
      return stopFor(agentId, async () => {
      const l = await lookup(agentId);
      if (l.kind === "foreign") throw new Error("container runtime refused: a container with this name is not ours (D34)");
      if (l.kind === "ours") await exec(["rm", "--force", nameOf(agentId)]);
      await removeBrowserAll(agentId);
      });
    },
    async stopBrowser(agentId) { await removeSidecarOnly(agentId); },
    async resizeDisk(agentId, dir, gb, user, image) {
      const f = disks.file(agentId, "data", dir);
      if (!existsSync(f)) return; // made at its next start, at the new size
      const spec = { agentId, kind: "data" as const, dir, gb, user, image };
      if (statSync(f).size < gb * 1024 ** 3) await disks.ensure(spec); // ensure grows it, live
      else await disks.shrink(spec);
    },
    async releaseDisks(agentId, dir, images) {
      await disks.release(agentId, "data", dir, images.data);
      if (images.browser) await disks.release(agentId, "browser", dir, images.browser);
    },
    async archiveDisk(agentId, dir, outDir, name, user, image) {
      if (!existsSync(disks.file(agentId, "data", dir))) return false;
      await disks.archive(agentId, "data", outDir, name, user, image);
      return true;
    },
    async startBrowser(b) {
      const user = b.user ?? "1000:1000";
      if (!USER_SPEC.test(user)) throw new Error("invalid user");
      if (user.split(":").some((n) => Number(n) === 0)) throw new Error("containers must not run as root (uid or gid 0)");
      await ensureSocketVolume(b.agentId);
      await ensureBrowser({ agentId: b.agentId, browser: { image: b.image, storageDir: b.storageDir, seccompProfile: b.seccompProfile, ...(b.downloadMaxMb ? { downloadMaxMb: b.downloadMaxMb } : {}), ...(b.disk ? { disk: b.disk } : {}) } }, user, num(b.cpus, "cpus"));
    },
    async removeBrowser(agentId) { await removeSidecarOnly(agentId); },
    async inspectBrowser(agentId) {
      const l = await lookup(agentId, "-browser");
      if (l.kind !== "ours") return { state: "missing" as const };
      if (l.j.State?.Running === true && l.j.State?.Restarting !== true) return { state: "running" as const };
      return { state: "exited" as const, ...(typeof l.j.State?.ExitCode === "number" ? { exitCode: l.j.State.ExitCode } : {}) };
    },
    async freeMemoryMb() {
      // The engine's memory minus what the agent containers really use now, plus AGENT_HEADROOM_MB each for a turn's growth;
      // the sidecars are counted by the caller (1 GB each). Owner's bug (2026-12-05): limits were subtracted instead, and the
      // limits of four nearly idle agents (8+4+2+2 GB) filled a 16 GB engine, so no browser could ever start. A limit is a
      // ceiling, not usage. If `docker stats` fails, the limits are used again, as the safe side.
      const info = await exec(["info", "--format", "{{.MemTotal}}"]);
      const total = info.code === 0 && /^[0-9]{1,16}$/.test(info.stdout.trim()) ? Number(info.stdout.trim()) : undefined;
      if (!total) return undefined;
      const ps = await exec(["ps", "--filter", `label=${label}`, "--format", `{{.ID}} {{.Label "${BROWSER_LABEL}"}}`]);
      if (ps.code !== 0) return undefined;
      const agents = ps.stdout.split("\n").map((x) => x.trim().split(" ")).filter(([id, b]) => /^[a-f0-9]{12,64}$/.test(id ?? "") && b !== "sidecar" && b !== "egress").map(([id]) => id!);
      let used = 0;
      if (agents.length) {
        const st = await exec(["stats", "--no-stream", "--format", "{{.ID}} {{.MemUsage}}", ...agents]);
        const real = st.code === 0 ? memUsages(st.stdout) : undefined;
        if (real && real.length === agents.length) used = real.reduce((a, b) => a + b + AGENT_HEADROOM_MB * 1024 * 1024, 0);
        else {
          const m = await exec(["container", "inspect", "--format", "{{.HostConfig.Memory}}", ...agents]);
          if (m.code !== 0) return undefined;
          for (const v of m.stdout.split("\n").map((x) => x.trim()).filter(Boolean)) used += /^[0-9]{1,16}$/.test(v) ? Number(v) : 0;
        }
      }
      return Math.max(0, Math.floor((total - used) / (1024 * 1024)));
    },
    async browserLive(agentId): Promise<BrowserLiveStream | undefined> {
      const l = await lookup(agentId, "-browser");
      if (l.kind !== "ours" || l.j.State?.Running !== true) return undefined;
      // D58(d): no view of a sidecar that isn't under its profile.
      if (!await sidecarConfined(l.j, agentId)) return undefined;
      const p = (opts.spawn ?? cliSpawn)(["exec", "-i", l.j.Id!, "node", "/app/src/vncpipe.mjs"]); // by id: the container that was checked
      let ended = false;
      const ends: Array<() => void> = [];
      const end = () => { if (ended) return; ended = true; for (const f of ends) f(); };
      p.on("exit", end);
      p.stdout.on("end", end);
      p.stdin.on("error", end);
      return {
        write: (d) => { if (!ended) p.stdin.write(d); },
        onData: (fn) => { p.stdout.on("data", (d: Buffer) => fn(d)); },
        onEnd: (fn) => { ends.push(fn); },
        close: () => { try { p.stdin.end(); p.kill(); } catch { /* gone */ } end(); },
      };
    },
    egressHold(agentId, hosts) { return serial("egress", () => egressHoldNow(agentId, hosts)); },
    async browserControl(agentId, command, timeoutMs = 20_000) {
      const l = await lookup(agentId, "-browser");
      if (l.kind !== "ours") return undefined;
      // D58(d): no command reaches a sidecar that isn't under its profile.
      if (!await sidecarConfined(l.j, agentId)) return undefined;
      const r = await exec(["exec", "-i", l.j.Id!, "node", "/app/src/ctl.mjs"], `${JSON.stringify(command)}\n`, timeoutMs); // by id: the container that was checked
      try { const j = JSON.parse(r.stdout.trim().split("\n").at(-1) ?? ""); return typeof j === "object" && j !== null ? j as Record<string, unknown> : undefined; } catch { return undefined; }
    },
    async setLimits(agentId, l) { const name = await owned(agentId); await must(["update", "--cpus", num(l.cpus, "cpus"), "--memory", `${num(l.memoryMb, "memory")}m`, "--memory-swap", `${num(l.memoryMb, "memory")}m`, name]); },
    async engine() {
      const r = await exec(["info", "--format", "{{.NCPU}} {{.MemTotal}}"], undefined, 15_000); // #176: a stuck daemon must not hang GET /api/resources
      const m = r.code === 0 ? /^([0-9]{1,4}) ([0-9]{1,16})$/.exec(r.stdout.trim()) : null;
      if (!m) return undefined;
      const cpus = Number(m[1]), memoryMb = Math.floor(Number(m[2]) / (1024 * 1024));
      return cpus > 0 && memoryMb > 0 ? { cpus, memoryMb } : undefined;
    },
    async logs(agentId, tail) { return (await must(["logs", "--tail", String(Math.max(1, Math.floor(tail))), await owned(agentId)])).stdout; },
    exec: async (agentId, argv) => exec(["exec", await owned(agentId), ...argv]),
  };
}

/** Room left for a running agent's turn to grow, on top of what it uses now (browser capacity check). */
export const AGENT_HEADROOM_MB = 512;
const UNIT: Record<string, number> = { b: 1, kib: 1024, mib: 1024 ** 2, gib: 1024 ** 3, tib: 1024 ** 4, kb: 1e3, mb: 1e6, gb: 1e9, tb: 1e12 };
/** `docker stats` lines "<id> 31.5MiB / 2GiB": each container's usage in bytes; undefined if any line doesn't parse. */
export function memUsages(out: string): number[] | undefined {
  const res: number[] = [];
  for (const line of out.split("\n").map((x) => x.trim()).filter(Boolean)) {
    const m = /^[a-f0-9]{12,64}\s+([0-9]{1,12}(?:\.[0-9]{1,6})?)\s*([A-Za-z]{1,3})\s*\//.exec(line);
    const unit = m ? UNIT[m[2]!.toLowerCase()] : undefined;
    if (!m || unit === undefined) return undefined;
    res.push(Number(m[1]) * unit);
  }
  return res;
}
