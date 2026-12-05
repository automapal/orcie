import { execFileSync } from "node:child_process";
import { expect, test } from "@playwright/test";
import { requireEnv } from "./helpers";

// Runs only where Docker is reachable and agent containers exist (the Mac acceptance run, after
// `./orcie up` with agents): inspects every `orcie-*` container the platform started and checks the
// isolation and resource rules (spec 02.4, 09; D31, D33). Skipped, not failed, anywhere else.

const LABEL = "com.automapal.orcie.workspace";
const docker = (...args: string[]): string => execFileSync("docker", args, { encoding: "utf8", timeout: 20_000 });
// Ours only by label (D34), never by name: other platforms may run orcie-* containers on the same machine.
let names: string[] = [];
try {
  names = docker("ps", "--filter", `label=${LABEL}`, "--format", "{{.Names}}").split("\n").map((s) => s.trim()).filter(Boolean);
} catch {
  names = [];
}

interface Inspect {
  Config: { User: string; Env: string[] };
  HostConfig: {
    Privileged: boolean; ReadonlyRootfs: boolean; CapDrop: string[] | null; CapAdd: string[] | null; SecurityOpt: string[] | null;
    NanoCpus: number; Memory: number; MemorySwap: number; PidsLimit: number | null; NetworkMode: string;
    PortBindings: Record<string, Array<{ HostIp: string; HostPort: string }>> | null; Binds: string[] | null; PidMode: string; IpcMode: string;
  };
  Mounts: Array<{ Type: string; Source: string; Destination: string }>;
}

requireEnv("containers", names.length === 0, "no labeled orcie agent containers running");

test.describe("agent containers", () => {
  test.skip(names.length === 0, "no labeled orcie agent containers running (needs Docker, D34 and `./orcie up` with agents)");

  for (const name of names) {
    test(`${name}: not privileged, not root, read-only, no capabilities, own limits, loopback only`, () => {
      const i = (JSON.parse(docker("inspect", name)) as Inspect[])[0]!;
      const h = i.HostConfig;
      expect(h.Privileged, "privileged").toBe(false);
      expect(h.ReadonlyRootfs, "read-only root filesystem").toBe(true);
      expect(h.CapDrop ?? [], "capabilities dropped").toContain("ALL");
      expect(h.CapAdd ?? [], "no capability added").toEqual([]);
      expect((h.SecurityOpt ?? []).join(" "), "no-new-privileges").toContain("no-new-privileges");
      expect(["host", "container"].some((m) => h.NetworkMode.startsWith(m)), "not on the host or another container's network").toBe(false);
      expect(h.PidMode, "own PID namespace").toBe("");
      expect(h.IpcMode === "host" || h.IpcMode === "container", "own IPC namespace").toBe(false);

      const uid = i.Config.User.split(":")[0] ?? "";
      expect(uid, "a user is set").not.toBe("");
      expect(uid === "0" || uid === "root", "not root").toBe(false);

      // Dedicated resources: both set, and memory is a hard limit (swap equal to memory, not unlimited).
      expect(h.NanoCpus, "CPU limit set").toBeGreaterThan(0);
      expect(h.Memory, "memory limit set").toBeGreaterThan(0);
      expect(h.MemorySwap, "swap must equal memory, so memory is a hard limit").toBe(h.Memory);
      expect(h.PidsLimit ?? 0, "process limit set").toBeGreaterThan(0);

      // Published ports are on loopback only.
      for (const [port, bindings] of Object.entries(h.PortBindings ?? {})) {
        for (const b of bindings) expect(b.HostIp, `port ${port} host address`).toBe("127.0.0.1");
      }

      // Mounts: no Docker socket, no host root, nothing from the repo or the service-token folder.
      const sources = [...(h.Binds ?? []), ...i.Mounts.map((m) => `${m.Source}:${m.Destination}`)].join("\n");
      expect(sources, "docker socket mounted").not.toContain("docker.sock");
      expect(sources, "host root mounted").not.toMatch(/(^|\n)\/:/);
      expect(sources, "service token mounted").not.toContain("service-token");
      expect(i.Mounts.filter((m) => m.Type === "bind").length, "only the agent's own storage is bind-mounted").toBeLessThanOrEqual(1);

      // Environment: only the agent's own variables; never the service token or another provider's token.
      const keys = i.Config.Env.map((e) => e.split("=")[0]!);
      expect(keys.some((k) => /SERVICE_TOKEN|ORCIE_TEST|CSRF|SESSION_SECRET/i.test(k)), "a platform secret in the container environment").toBe(false);
      const providerTokens = keys.filter((k) => /(OAUTH_TOKEN|API_KEY|ANTHROPIC|OPENAI)/i.test(k));
      expect(providerTokens.length, "at most one provider token").toBeLessThanOrEqual(1);
      expect(keys.some((k) => /API_KEY/i.test(k)), "API keys are never given to an agent (spec 00.4.10)").toBe(false);
    });
  }

  test("containers of different agents do not share a storage directory or a published port", () => {
    const all = names.map((n) => (JSON.parse(docker("inspect", n)) as Inspect[])[0]!);
    const storage = all.flatMap((i) => i.Mounts.filter((m) => m.Type === "bind").map((m) => m.Source));
    expect(new Set(storage).size, "each agent has its own storage").toBe(storage.length);
    const ports = all.flatMap((i) => Object.values(i.HostConfig.PortBindings ?? {}).flat().map((b) => b.HostPort).filter((p) => p !== ""));
    expect(new Set(ports).size, "each agent has its own host port").toBe(ports.length);
  });
});
