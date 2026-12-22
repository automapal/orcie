// The Docker VM all agents share (Colima on a Mac). D75: the server reads and resizes it itself; it runs as the owner's user
// and already drives `docker`, so `colima` gives it nothing new. The binary is resolved once at startup from the standard install
// places only, and called with execFile and fixed arguments, never a shell string.
//
// D79: "the VM" is Orcie's own Colima profile "orcie" (setup starts it); `features.vm` in GET /api/session is on only then.
// Docker Desktop, OrbStack and Linux: features.vm off, GET answers without `detail`, PUT is 409 `not_resizable`.
// GET /api/system/vm -> VmStatus. The owner only; never agents, API keys, peers or MCP. The warnings and the free disk are sent to
//                       any owner session, even one without two-step sign-in, so a filling disk is never missed. `detail` (the
//                       Mac's hardware, the VM's sizes and use, the limits) only goes to a session that passed two-step sign-in;
//                       otherwise the field is left out, never null.
// PUT /api/system/vm {cpus, memGiB, diskGiB, confirm: true} -> 202 VmResizeAccepted. Owner with two-step sign-in and CSRF.
//                       Whole numbers within `recommendedMax`, else 400 `bad_size`; a smaller disk than now is 400 `disk_shrink`
//                       (the disk can only grow); missing confirm is 400 `confirm_needed`; a session without two-step
//                       sign-in is 403 `2fa_required`; a runtime other than Orcie's own Colima profile ("orcie", D79) is 409
//                       `not_resizable`; a resize already running is 409 `busy`; the size it already has is 400 `no_change`. Nothing runs before every check passes.
//                       Restarts the VM: running turns, every browser sidecar and every other container in that VM stop
//                       (`alsoStops`). `state` stays "restarting" until it ends "ok" or "failed" (with `reason`) after a fixed
//                       timeout; it never stays "restarting". Audited with the old size, the new size, who asked and the result.

export type VmRuntime = "colima" | "docker-desktop" | "linux";
export type VmState = "ok" | "restarting" | "failed";
export type VmWarning = "low_disk" | "mem_near_vm" | "overcommit" | "host_mem_tight";

/** A machine size. Whole CPUs and whole GiB. */
export interface VmSize {
  readonly cpus: number;
  readonly memGiB: number;
  readonly diskGiB: number;
}

/** The two-step part of VmStatus. */
export interface VmDetail {
  /** The Mac itself. */
  readonly host: { readonly cpus: number; readonly memGiB: number };
  /** The VM's size and what is in use now. */
  readonly vm: VmSize & { readonly memUsedGiB: number; readonly diskUsedGiB: number };
  /** What setup suggests on this Mac. */
  readonly defaults: VmSize;
  /** The most Orcie will set: about a quarter of the memory and 2 CPUs stay with macOS. */
  readonly recommendedMax: VmSize;
  /** The sum of every agent's CPU and memory ceiling (ceilings, not reservations). */
  readonly agentsCeiling: { readonly cpus: number; readonly memGiB: number };
  /** What a resize would stop besides this Orcie's agents, so the confirm screen can name it before the owner confirms. */
  readonly alsoStops: readonly VmAlsoStops[];
  /** #641: other Lima/Colima VMs running on this Mac (not Orcie's own), with their memory and the command that stops one. */
  readonly others: readonly VmOther[];
  /** #641: how many agents have the browser on (a sidecar each). */
  readonly browsers: number;
  /** #641: `suggestedVmMemGiB(agentsCeiling.memGiB, browsers)`. */
  readonly suggestedMemGiB: number;
}

/** #641: another running Lima VM (a Colima profile or a plain Lima instance). Orcie never stops it; it only names the command. */
export interface VmOther {
  /** The Lima instance name, e.g. "colima" (Colima's default profile), "colima-work", or "default". */
  readonly name: string;
  readonly memGiB: number;
  readonly cpus?: number;
  /** The command the owner runs to stop it, e.g. `colima stop` or `colima stop work`. */
  readonly stop: string;
}

export interface VmStatus {
  readonly runtime: VmRuntime;
  readonly state: VmState;
  /** Plain text, only when state is "failed". */
  readonly reason?: string;
  readonly warnings: readonly VmWarning[];
  readonly diskFreeGiB: number;
  /** Only for a session that passed two-step sign-in. */
  readonly detail?: VmDetail;
}

export interface VmResizeRequest extends VmSize {
  readonly confirm: true;
}

export interface VmResizeAccepted {
  /** When the restart begins (ISO time). */
  readonly restartAt: string;
  /** What else in the same VM stops too: other Orcie stacks (by workspace, e.g. acceptance) and other containers by name. */
  readonly alsoStops: readonly VmAlsoStops[];
}

/** Another Orcie stack (containers named orcie-<workspace>-<agent> with another workspace), or any other container. */
export interface VmAlsoStops {
  readonly kind: "orcie-stack" | "container";
  readonly name: string;
  /** For an Orcie stack: how many of its containers are running. */
  readonly count?: number;
}

export type VmError = "bad_size" | "disk_shrink" | "confirm_needed" | "not_resizable" | "busy" | "no_change" | "2fa_required";

/** Free disk below this many GiB raises `low_disk`. */
export const VM_LOW_DISK_GIB = 15;

/** #641: memory each browser sidecar is given room for, and the headroom on top, in GiB. */
export const VM_BROWSER_GIB = 2;
export const VM_HEADROOM_GIB = 1;
/** #641: the doctor warns when Orcie's VM plus the other VMs ask for more than this share of the Mac's memory. */
export const VM_HOST_MEM_SHARE = 0.75;

/** #641: the VM memory to suggest: every agent's memory limit, 2 GiB per browser sidecar and 1 GiB headroom, in whole GiB. */
export function suggestedVmMemGiB(agentsMemGiB: number, browsers: number): number {
  return Math.ceil(agentsMemGiB + VM_BROWSER_GIB * browsers + VM_HEADROOM_GIB);
}

/** D75/D79: the disk setup gives a new VM, in GiB. It can only grow later. */
export const VM_DEFAULT_DISK_GIB = 60;

/**
 * D75/D79: the most Orcie will set on a machine with `host`: a quarter of the memory (at least 2 GiB) and 2 CPUs stay with
 * macOS. One function for setup, the server's resize check and the Settings screen, so all three give the same numbers.
 */
export function maxVmSize(host: { readonly cpus: number; readonly memGiB: number }): VmSize {
  const cpus = Math.max(1, Math.floor(host.cpus) - 2);
  const memGiB = Math.max(1, Math.floor(host.memGiB - Math.max(2, host.memGiB / 4)));
  return { cpus, memGiB, diskGiB: 1024 };
}

/**
 * D75/D79: what setup gives a new VM, with no question asked: up to 4 CPUs and 8 GiB, never more than half the machine's
 * memory or more than `maxVmSize`, and 60 GiB of disk. An 8 GiB Mac gets 4 GiB; a 4-core Mac gets 2 CPUs.
 */
export function recommendedVmSize(host: { readonly cpus: number; readonly memGiB: number }): VmSize {
  const max = maxVmSize(host);
  return {
    cpus: Math.max(1, Math.min(4, max.cpus)),
    memGiB: Math.max(1, Math.min(8, Math.floor(host.memGiB / 2), max.memGiB)),
    diskGiB: VM_DEFAULT_DISK_GIB,
  };
}
