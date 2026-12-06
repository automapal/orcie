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
    return inner(argv, input, timeoutMs);
  };
}
