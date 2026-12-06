// The Docker VM all agents share (Colima on a Mac). D75: the server reads and resizes it itself; it runs as the owner's user
// and already drives `docker`, so `colima` gives it nothing new. The binary is resolved once at startup from the standard install
// places only, and called with execFile and fixed arguments, never a shell string.
//
// GET /api/system/vm -> VmStatus. The owner only; never agents, API keys, peers or MCP. The warnings and the free disk are sent to
//                       any owner session, even one without two-step sign-in, so a filling disk is never missed. `detail` (the
//                       Mac's hardware, the VM's sizes and use, the limits) only goes to a session that passed two-step sign-in;
//                       otherwise the field is left out, never null.
// PUT /api/system/vm {cpus, memGiB, diskGiB, confirm: true} -> 202 VmResizeAccepted. Owner with two-step sign-in and CSRF.
//                       Whole numbers within `recommendedMax`, else 400 `bad_size`; a smaller disk than now is 400 `disk_shrink`
//                       (the disk can only grow); missing confirm is 400 `confirm_needed`; a session without two-step
//                       sign-in is 403 `twofa_required`; a runtime other than Colima is 409
//                       `not_resizable`; a resize already running is 409 `busy`. Nothing runs before every check passes.
//                       Restarts the VM: running turns, every browser sidecar and every other container in that VM stop
//                       (`alsoStops`). `state` stays "restarting" until it ends "ok" or "failed" (with `reason`) after a fixed
//                       timeout; it never stays "restarting". Audited with the old size, the new size, who asked and the result.

export type VmRuntime = "colima" | "docker-desktop" | "linux";
export type VmState = "ok" | "restarting" | "failed";
export type VmWarning = "low_disk" | "mem_near_vm" | "overcommit";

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

export type VmError = "bad_size" | "disk_shrink" | "confirm_needed" | "not_resizable" | "busy" | "twofa_required";

/** Free disk below this many GiB raises `low_disk`. */
export const VM_LOW_DISK_GIB = 15;
