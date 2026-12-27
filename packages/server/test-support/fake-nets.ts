// D69: the sidecar networks a fake Docker has made, with their subnets, so docker-runtime finds the sidecar's fixed address.
import type { Exec } from "../src/adapters/docker-runtime.js";

const SUBNET_FMT = "{{range .IPAM.Config}}{{.Subnet}} {{end}}";
/** Wraps a fake exec: `network create --subnet` is remembered, and the subnet query answers from it (exit 1 for an unknown one). */
export function withNets(inner: Exec, nets = new Map<string, string>()): Exec {
  return async (argv, input, timeoutMs) => {
    if (argv[0] === "network" && argv[1] === "create") {
      const i = argv.indexOf("--subnet");
      if (i >= 0) nets.set(String(argv.at(-1)), argv[i + 1]!);
    }
    if (argv[0] === "network" && argv[1] === "rm") nets.delete(String(argv.at(-1)));
    if (argv[0] === "network" && argv[1] === "inspect" && argv.includes(SUBNET_FMT)) {
      const s = nets.get(String(argv.at(-1)));
      return s ? { code: 0, stdout: `${s} \n`, stderr: "" } : { code: 1, stdout: "", stderr: "" };
    }
    const r = await inner(argv, input, timeoutMs);
    // D121: unless a test says otherwise, the sidecar runs as it should: its status shows the seccomp filter, no-new-privileges
    // and no capabilities, and Docker's record shows a read-only root, its own network and only its two mounts.
    if (argv[0] === "exec" && argv.at(-1) === "/proc/1/status" && r.code === 0 && r.stdout === "") return { ...r, stdout: CONFINED_STATUS };
    if (argv[0] === "container" && argv[1] === "inspect" && String(argv.at(-1)).endsWith("-browser") && r.code === 0) {
      try { return { ...r, stdout: JSON.stringify(hardened(JSON.parse(r.stdout), String(argv.at(-1)))) }; } catch { return r; }
    }
    return r;
  };
}

/** /proc/1/status of a sidecar that is confined as D121 requires. */
export const CONFINED_STATUS = "Name:\tdocker-init\nUid:\t1000\t1000\t1000\t1000\nCapInh:\t0000000000000000\nCapPrm:\t0000000000000000\nCapEff:\t0000000000000000\nNoNewPrivs:\t1\nSeccomp:\t2\nSeccomp_filters:\t1\n";
/** Fills in, where a fake sidecar's inspect output leaves them out, the hardening Docker would record for it. */
function hardened(j: Record<string, any>, name: string): Record<string, any> {
  const net = `${name}-net`;
  return {
    ...j,
    HostConfig: { ReadonlyRootfs: true, Privileged: false, CapAdd: null, SecurityOpt: ["no-new-privileges", "seccomp={}", "apparmor=orcie-browser"], NetworkMode: net, ...(j.HostConfig ?? {}) },
    Mounts: j.Mounts ?? [{ Type: "volume", Name: `${name}-sock`, Destination: "/sock" }, { Type: "volume", Name: `${name}-disk`, Destination: "/browser" }],
    NetworkSettings: { ...(j.NetworkSettings ?? {}), Networks: j.NetworkSettings?.Networks ?? { [net]: { IPAddress: "" } } },
  };
}
