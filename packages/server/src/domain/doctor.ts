// GET /api/doctor: the install checks the running server can see, in the shape `orcie doctor` prints (contract doctor.ts).
// Pure: the server gathers the facts, this turns them into checks. No path, host name, address or port goes into the words.
import { NO_LAN_INTERFACE } from "./lan-net.js";
import { VM_HOST_MEM_SHARE, VM_LOW_DISK_GIB, type DoctorCheck, type VmOther, type VmSize, type VmState, type VmWarning } from "@orcie/contract";

export interface DoctorFacts {
  /** False with the fake provider (tests, `--fake`): provider and container rows don't apply. */
  readonly containers: boolean;
  /** Providers signed in on this server, by display name. */
  readonly signedIn: readonly string[];
  /** Container agents whose provider isn't signed in, by name, with that provider's display name. */
  readonly signedOutAgents: readonly { readonly name: string; readonly provider: string }[];
  /** Container agents whose last container start or restart failed (cleared by a later success). */
  readonly startFailed: readonly { readonly id: string; readonly name: string }[];
  /** How many container agents there are. */
  readonly agentCount: number;
  /** D58(d): agents whose browser had to stay off at their last start, and why. */
  readonly browserOff: readonly { readonly name: string; readonly why: "wrong_profile" | "start_failed" }[];
  /**
   * D121 head 4: only where the host block is on (Docker Desktop on Windows): agents still waiting for it, those it couldn't set,
   * and those that could still reach this computer after it. Every name is held back until its block is in.
   */
  readonly hostBlock?: { readonly waiting: readonly string[]; readonly failed: readonly string[]; readonly reachable: readonly string[] };
  /** Free space for the data folder in bytes; undefined when it can't be read. */
  readonly diskFreeBytes: number | undefined;
  /**
   * #1470: only with the disk limit on (each container agent's /data has a size): the agents whose disk is past
   * DISK_FULL_PERCENT at the cleanup's last check, with the percent in use.
   */
  readonly agentDisks?: { readonly full: readonly { readonly name: string; readonly percent: number }[] };
  /** The server log's size in bytes; undefined when there is none. */
  readonly logBytes: number | undefined;
  /** D144 (#181): only when the home network is on. `notAfter` is the certificate's end; `readyBy` a queued order's date (epoch s). */
  readonly lanTls?: { readonly linked: boolean; readonly https: boolean; /** #187 re-walk: on, but every private interface is point-to-point (a cloud VM). */ readonly noLanInterface?: boolean; readonly state: string; readonly error?: string; readonly notAfter?: string; readonly readyBy?: number };
  /** D75/D79 (#193): only when Docker runs in Orcie's own Colima profile. `reading` is undefined when the VM didn't answer. */
  readonly vm?: VmFacts;
}

/** D75 (#193): what GET /api/system/vm reads, for the doctor's Docker VM row. */
export interface VmFacts {
  readonly state: VmState;
  /** Plain text, only when `state` is "failed". */
  readonly reason?: string;
  readonly reading?: {
    readonly size: VmSize; readonly memUsedGiB?: number; readonly diskFreeGiB: number; readonly warnings: readonly VmWarning[];
    /** #641: the other Lima/Colima VMs running on the Mac. */
    readonly others?: readonly VmOther[];
  };
}

const GB = 1024 ** 3, MB = 1024 ** 2;
const list = (names: readonly string[]) => names.join(", ");

export function doctorChecks(f: DoctorFacts): DoctorCheck[] {
  const out: DoctorCheck[] = [];
  if (f.containers) {
    if (f.signedIn.length === 0) {
      out.push({ id: "providers", code: "providers.none_signed_in", name: "AI providers", level: "fail", detail: "none signed in, so no agent can answer", fix: "Sign in under Settings → AI providers.", action: "providers" });
    } else if (f.signedOutAgents.length > 0) {
      const providers = [...new Set(f.signedOutAgents.map((a) => a.provider))];
      out.push({ id: "providers", code: "providers.agents_signed_out", params: { providers, agents: f.signedOutAgents.map((a) => a.name) }, name: "AI providers", level: "fail",
        detail: `${list(providers)} ${providers.length === 1 ? "is" : "are"} not signed in, so ${list(f.signedOutAgents.map((a) => a.name))} can't answer`,
        fix: "Sign in under Settings → AI providers.", action: "providers" });
    } else {
      out.push({ id: "providers", code: "providers.ok", params: { providers: f.signedIn }, name: "AI providers", level: "ok", detail: list(f.signedIn) });
    }
    out.push(f.startFailed.length > 0
      ? { id: "agents", code: "agents.start_failed", params: { agents: f.startFailed.map((a) => a.name) }, name: "Agents", level: "fail", detail: `the agent's container didn't start for ${list(f.startFailed.map((a) => a.name))}`,
          fix: "Restart the agent. If it still doesn't start, see `orcie logs`.", action: "restart-agents", agentIds: f.startFailed.map((a) => a.id) }
      : { id: "agents", code: "agents.ok", params: { count: f.agentCount }, name: "Agents", level: "ok", detail: `${f.agentCount} agent${f.agentCount === 1 ? "" : "s"}, none stuck` });
    if (f.hostBlock) {
      const h = f.hostBlock;
      const parts = [...(h.reachable.length ? [`${list(h.reachable)} could still reach this computer after the host block, so ${h.reachable.length === 1 ? "it doesn't" : "they don't"} start`] : []),
        ...(h.failed.length ? [`the host block couldn't be set for ${list(h.failed)}, so ${h.failed.length === 1 ? "it doesn't" : "they don't"} start`] : []),
        ...(h.waiting.length ? [`waiting for host block: ${list(h.waiting)}`] : [])];
      out.push(parts.length === 0
        ? { id: "agents-localhost", code: "agents-localhost.ok", name: "Agents and localhost", level: "ok", detail: "every agent is blocked from this computer before it starts" }
        : { id: "agents-localhost", code: "agents-localhost.problem", params: { reachable: h.reachable, failed: h.failed, waiting: h.waiting }, name: "Agents and localhost", level: h.reachable.length || h.failed.length ? "fail" : "warn", detail: parts.join("; "),
            fix: h.reachable.length || h.failed.length ? "Update Docker Desktop, then restart the agent. If it still doesn't start, see `orcie logs`." : "This takes a few seconds per agent; run doctor again." });
    }
    if (f.browserOff.length > 0) {
      const profile = f.browserOff.filter((b) => b.why === "wrong_profile").map((b) => b.name);
      const failed = f.browserOff.filter((b) => b.why === "start_failed").map((b) => b.name);
      const parts = [...(profile.length ? [`the browser sandbox isn't loaded, so ${list(profile)} work${profile.length === 1 ? "s" : ""} without a browser`] : []),
        ...(failed.length ? [`the browser didn't start for ${list(failed)}`] : [])];
      out.push({ id: "browser-sandbox", code: "browser-sandbox.off", params: { noBrowser: profile, notStarted: failed }, name: "Browser sandbox", level: "warn", detail: parts.join("; "),
        fix: "Agents still answer, with their browser off. Run `orcie doctor` on this computer for the exact fix." });
    }
  }
  if (f.diskFreeBytes !== undefined) {
    const gb = f.diskFreeBytes / GB;
    out.push({ id: "disk", code: "disk.free", params: { gb: Math.round(gb * 10) / 10 }, name: "Disk", level: gb < 2 ? "fail" : gb < 10 ? "warn" : "ok", detail: `${gb.toFixed(1)} GB free for the data folder`,
      ...(gb < 10 ? { fix: "Free some disk space; agents and their browsers write under the data folder." } : {}) });
  }
  if (f.agentDisks) out.push(agentDisksCheck(f.agentDisks.full));
  if (f.logBytes !== undefined && f.logBytes > 200 * MB) {
    out.push({ id: "server-log", code: "server-log.big", params: { mb: Math.round(f.logBytes / MB) }, name: "Server log", level: "warn", detail: `${Math.round(f.logBytes / MB)} MB`, fix: "It is safe to empty the server log in the data folder while Orcie is stopped." });
  }
  if (f.lanTls) out.push(lanHttpsCheck(f.lanTls));
  if (f.vm) out.push(vmCheck(f.vm));
  return out;
}

export type LanTlsFacts = NonNullable<DoctorFacts["lanTls"]>;

/** D144 (#181): the home-network HTTPS row. GET /api/doctor sends it, and GET /api/fleet hands the same row to `orcie doctor`. */
export function lanHttpsCheck(t: LanTlsFacts, now = Date.now()): DoctorCheck {
  const days = t.notAfter !== undefined ? Math.max(0, Math.floor((Date.parse(t.notAfter) - now) / 86_400_000)) : undefined;
  const name = "Home network HTTPS";
  // #187 re-walk: no home network to serve on (a cloud VM's /32): say so rather than talk about a certificate for a link that can't open.
  if (t.noLanInterface === true) return { id: "lan-https", code: "lan-https.no_lan_interface", name: "Home network", level: "warn", detail: NO_LAN_INTERFACE, fix: t.linked ? "Open Orcie at its cloud address (you sign in with your Automapal account)." : "On this machine, `sudo orcie signin` gives a sign-in link; from another computer, use an SSH tunnel." };
  // Q174 (#181) [automapal-orcie-be]: the row names the certificate's end date and a queued order's time (UTC), and a wait keeps its code.
  const until = t.notAfter !== undefined && !Number.isNaN(Date.parse(t.notAfter)) ? new Date(t.notAfter).toISOString().slice(0, 10) : undefined;
  if (t.https) return { id: "lan-https", code: "lan-https.ok", ...(days !== undefined && until ? { params: { days, until: [until] } } : {}), name, level: "ok", detail: days !== undefined && until ? `serving, certificate good until ${until} (${days} more days)` : "serving" };
  if (!t.linked) return { id: "lan-https", code: "lan-https.not_linked", name, level: "warn", detail: "needs this server linked to the Automapal cloud; the plain http link works meanwhile", fix: "Run `sudo orcie connect` on the server." };
  if (t.state === "queued") return { id: "lan-https", code: "lan-https.queued", ...(t.readyBy !== undefined ? { params: { readyBy: t.readyBy } } : {}), name, level: "warn", detail: `the certificate is queued${t.readyBy !== undefined ? ` until ${new Date(t.readyBy * 1000).toISOString().slice(0, 16).replace("T", " ")} UTC` : ""} (a weekly limit); the plain http link works meanwhile`, fix: "Nothing to do: it goes on by itself." };
  if (t.state === "error") return { id: "lan-https", code: "lan-https.problem", params: { error: [(t.error ?? "error").slice(0, 40)] }, name, level: "warn", detail: `the certificate isn't ready (${(t.error ?? "error").slice(0, 40)}); the plain http link works meanwhile`, fix: "It retries by itself; `orcie lan status` shows when." };
  const why = t.error !== undefined ? t.error.slice(0, 40) : undefined;
  const doing = t.state === "ordering" ? "is being ordered" : t.state === "renewing" ? "is being renewed" : t.state === "waiting" ? `waits to be ordered again${why ? ` (${why})` : ""}` : "is on its way";
  return { id: "lan-https", code: "lan-https.waiting", params: { state: [t.state], ...(why ? { error: [why] } : {}) }, name, level: "warn", detail: `the certificate ${doing}; the plain http link works meanwhile`, fix: "Give it a few minutes; `orcie lan status` shows how it goes." };
}

/**
 * D75 (#193): the VM's warnings, worst first. GET /api/system/vm and the doctor's Docker VM row share them. `memUsedGiB` is
 * undefined when the VM didn't say; `agentsMemGiB` is the sum of every agent's memory ceiling. #641: with `host`, the VM's memory
 * plus the other VMs' over 75% of the Mac's memory is `host_mem_tight`.
 */
export function vmWarnings(size: VmSize, memUsedGiB: number | undefined, diskFreeGiB: number, agentsMemGiB: number,
  host?: { readonly memGiB: number; readonly others: readonly VmOther[] }): VmWarning[] {
  const w: VmWarning[] = [];
  if (diskFreeGiB < VM_LOW_DISK_GIB) w.push("low_disk");
  if (memUsedGiB !== undefined && memUsedGiB >= 0.9 * size.memGiB) w.push("mem_near_vm");
  if (agentsMemGiB > size.memGiB) w.push("overcommit");
  if (host && host.memGiB > 0 && size.memGiB + host.others.reduce((n, o) => n + o.memGiB, 0) > VM_HOST_MEM_SHARE * host.memGiB) w.push("host_mem_tight");
  return w;
}

const VM_WARNING_TEXT: Readonly<Record<VmWarning, { readonly detail: string; readonly fix: string }>> = {
  low_disk: { detail: "Docker's disk is nearly full", fix: "Give the VM more disk in Settings → Docker VM, or remove images and containers you no longer use." },
  mem_near_vm: { detail: "memory in use is near the VM's size", fix: "Give the VM more memory in Settings → Docker VM, or stop an agent you don't need now." },
  overcommit: { detail: "the agents together may use more memory than the VM has", fix: "Give the VM more memory in Settings → Docker VM, or lower some agents' memory." },
  host_mem_tight: { detail: "this VM and the other VMs together ask for more than 75% of the Mac's memory", fix: "Stop a VM you don't need now, or give Orcie's VM less memory in Settings → Docker VM." },
};
const othersText = (others: readonly VmOther[]) =>
  `other VMs running: ${others.map((o) => `${o.name} (${gb1(o.memGiB)} GB, stop with \`${o.stop}\`)`).join(", ")}`;
const gb1 = (n: number) => (Math.round(n * 10) / 10).toFixed(1);

/** D75 (#193): the Docker VM row: its size and live use, then its warnings (low disk first), a resize under way, or one that failed. */
export function vmCheck(v: VmFacts): DoctorCheck {
  const name = "Docker VM";
  const r = v.reading;
  if (v.state === "restarting") return { id: "vm", code: "vm.restarting", name, level: "warn", detail: "restarting at a new size; agents are back when it's done", fix: "Wait a few minutes, then run doctor again." };
  if (v.state === "failed") {
    const why = (v.reason ?? "it didn't finish").slice(0, 80);
    return { id: "vm", code: "vm.resize_failed", params: { error: [why] }, name, level: r ? "warn" : "fail", detail: `the last resize didn't finish (${why})`,
      fix: "Try again in Settings → Docker VM. If it fails again, run `colima start orcie` to see why." };
  }
  if (!r) return { id: "vm", code: "vm.unreadable", name, level: "warn", detail: "the VM didn't say its size or use", fix: "Run `colima status orcie`. If it is stopped, `orcie up` starts it." };
  const others = r.others ?? [];
  const params = { cpus: r.size.cpus, memGiB: r.size.memGiB, diskGiB: r.size.diskGiB, diskFreeGiB: Math.round(r.diskFreeGiB * 10) / 10, ...(r.memUsedGiB !== undefined ? { memUsedGiB: Math.round(r.memUsedGiB * 10) / 10 } : {}),
    // #641: the other VMs, as three lists of the same length (name, memory in GB, the command that stops it).
    ...(others.length ? { others: others.map((o) => o.name), othersMemGiB: others.map((o) => gb1(o.memGiB)), othersStop: others.map((o) => o.stop) } : {}) };
  const size = `${r.size.cpus} CPUs, ${r.size.memGiB} GB memory${r.memUsedGiB !== undefined ? ` (${gb1(r.memUsedGiB)} GB in use)` : ""}, ${r.size.diskGiB} GB disk (${gb1(r.diskFreeGiB)} GB free)`;
  const facts = others.length ? [size, othersText(others)] : [size];
  if (r.warnings.length === 0) return { id: "vm", code: "vm.ok", params, name, level: "ok", detail: facts.join("; ") };
  const first = r.warnings[0]!;
  const fix = first === "host_mem_tight" && others.length
    ? `Stop a VM you don't need now (${others.map((o) => `\`${o.stop}\``).join(", ")}), or give Orcie's VM less memory in Settings → Docker VM.`
    : VM_WARNING_TEXT[first].fix;
  return { id: "vm", code: "vm.warnings", params: { ...params, warnings: [...r.warnings] }, name, level: "warn",
    detail: [...facts, ...r.warnings.map((w) => VM_WARNING_TEXT[w].detail)].join("; "), fix };
}

/** #176: what the server found reaching each running agent container the way a turn does, and containers stuck in Created that no agent owns. */
export interface ReachFacts {
  /** Agents whose container the engine calls running (or that the server tried to reach), with why the server couldn't talk to them; empty when all answered. */
  unreachable: Array<{ id: string; name: string; why: string }>;
  /** How many running agent containers were probed. */
  probed: number;
  /** Containers left in Created that use Orcie's images but belong to no agent. */
  strays: Array<{ name: string; image: string }>;
  /**
   * #1469: containers of ours still holding an agent's host-block volume; that agent's every start fails "volume is in use".
   * `running` ones the start never removes (it fails closed), so they get their own row [automapal-orcie-be-4].
   */
  orphans?: Array<{ name: string; image: string; volume: string; running?: true }>;
}

export function reachChecks(r: ReachFacts): DoctorCheck[] {
  const out: DoctorCheck[] = [];
  if (r.unreachable.length > 0) {
    out.push({ id: "agents-reach", name: "Agents reachable", level: "fail",
      detail: r.unreachable.map((u) => `${u.name} shows as running, but ${u.why}`).join("; ") + ". Every turn for it fails with \"could not answer\".",
      fix: "Restart the agent (`orcie recreate <name>`). If it stays the same, see `orcie logs`, and check that nothing stops the service user reaching 127.0.0.1 ports Docker publishes.",
      action: "restart-agents", agentIds: r.unreachable.map((u) => u.id) });
  } else {
    out.push({ id: "agents-reach", name: "Agents reachable", level: "ok", detail: r.probed === 0 ? "no agent container running to reach" : `${r.probed} running agent${r.probed === 1 ? "" : "s"} answered the server` });
  }
  const busy = (r.orphans ?? []).filter((o) => o.running);
  const orphans = (r.orphans ?? []).filter((o) => !o.running);
  // One row per container: an orphan is reported (and fixed) under its own row, not also as a stray.
  const strays = r.strays.filter((s) => !orphans.some((o) => o.name === s.name) && !busy.some((o) => o.name === s.name));
  if (strays.length > 0) {
    out.push({ id: "containers-stray", name: "Stray containers", level: "warn",
      detail: `${strays.length} container${strays.length === 1 ? " is" : "s are"} stuck in Created and no agent owns ${strays.length === 1 ? "it" : "them"}: ${list(strays.map((s) => s.name))}`,
      fix: `Remove ${strays.length === 1 ? "it" : "them"} with \`docker rm ${strays.map((s) => s.name).join(" ")}\`.` });
  }
  if (orphans.length > 0) {
    const vols = [...new Set(orphans.map((o) => o.volume))];
    out.push({ id: "containers-hostblock-orphan", name: "Orphan containers", level: "warn",
      detail: `${orphans.length} stopped container${orphans.length === 1 ? " holds" : "s hold"} an agent's host-block volume (${list(vols)}), so that agent's next start fails with "volume is in use": ${list(orphans.map((o) => o.name))}`,
      fix: `Remove ${orphans.length === 1 ? "it" : "them"} with \`docker rm ${orphans.map((o) => o.name).join(" ")}\`. The next start of the agent also removes ${orphans.length === 1 ? "it" : "them"}.` });
  }
  if (busy.length > 0) {
    const vols = [...new Set(busy.map((o) => o.volume))];
    const one = busy.length === 1;
    // #1469 (3) [automapal-orcie-be-4]: a running holder is never removed by a start, so until someone stops it every start fails.
    out.push({ id: "containers-hostblock-busy", name: "Running containers holding an agent's volume", level: "warn",
      detail: `${busy.length} running container${one ? " holds" : "s hold"} an agent's host-block volume (${list(vols)}), so that agent's every start fails with "volume is in use" until ${one ? "it stops" : "they stop"}: ${list(busy.map((o) => o.name))}`,
      fix: `Orcie never removes a running container. If nothing needs ${one ? "it" : "them"}, stop and remove ${one ? "it" : "them"} with \`docker rm --force ${busy.map((o) => o.name).join(" ")}\`, then start the agent again.` });
  }
  return out;
}

/** #1470 [automapal-orcie-be-3]: the agents' own disks; warn when one is past DISK_FULL_PERCENT (85%) after its cleanup. */
export function agentDisksCheck(full: readonly { readonly name: string; readonly percent: number }[]): DoctorCheck {
  if (full.length === 0) return { id: "agent-disks", code: "agent-disks.ok", params: {}, name: "Agent disks", level: "ok", detail: "every agent's disk is under 85% full" };
  const percent = Math.max(...full.map((a) => a.percent));
  return { id: "agent-disks", code: "agent-disks.full", params: { agents: full.map((a) => a.name), percents: full.map((a) => String(a.percent)), percent }, name: "Agent disks", level: "warn",
    detail: `past 85% full: ${full.map((a) => `${a.name} (${a.percent}%)`).join(", ")}`,
    fix: "Orcie already removed caches and build output; ask the agent to delete files it no longer needs, or give it a bigger disk in its Resources." };
}
