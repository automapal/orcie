import { execFileSync } from "node:child_process";
import { expect, test } from "@playwright/test";
import { requireEnv } from "./helpers";

// Runs only where Docker is reachable and agent containers exist (the Mac acceptance run, after
// `./orcie up` with agents): inspects every `orcie-*` container the platform started and checks the
// isolation and resource rules (spec 02.4, 09; D31, D33). Skipped, not failed, anywhere else.

const LABEL = "com.automapal.orcie.workspace";
// D71: "1" on a container made with sudo (the owner's switch; acceptance's answerer has it on). Same names and set as
// SUDO_LABEL / SUDO_CAPS in packages/server/src/adapters/docker-runtime.ts, repeated here so the spec states the rule itself.
const SUDO_LABEL = "com.automapal.orcie.sudo";
const SUDO_CAPS = ["CHOWN", "DAC_OVERRIDE", "FOWNER", "SETUID", "SETGID", "KILL"];
const capName = (c: string): string => c.replace(/^CAP_/, "").toUpperCase();
const docker = (...args: string[]): string => execFileSync("docker", args, { encoding: "utf8", timeout: 20_000 });
// Ours only by label (D34), never by name: other platforms may run orcie-* containers on the same machine.
let names: string[] = [];
try {
  names = docker("ps", "--filter", `label=${LABEL}`, "--format", "{{.Names}}").split("\n").map((s) => s.trim()).filter(Boolean);
} catch {
  names = [];
}

interface Inspect {
  Config: { User: string; Env: string[]; Labels?: Record<string, string> | null };
  HostConfig: {
    Privileged: boolean; ReadonlyRootfs: boolean; CapDrop: string[] | null; CapAdd: string[] | null; SecurityOpt: string[] | null;
    NanoCpus: number; Memory: number; MemorySwap: number; PidsLimit: number | null; NetworkMode: string;
    PortBindings: Record<string, Array<{ HostIp: string; HostPort: string }>> | null; Binds: string[] | null; PidMode: string; IpcMode: string;
  };
  Mounts: Array<{ Type: string; Source: string; Destination: string }>;
}

/** The labelled containers running now, inspected; one that stopped in between is left out. */
const live = (): Array<{ name: string; i: Inspect }> => {
  let now: string[] = [];
  try { now = docker("ps", "--filter", `label=${LABEL}`, "--format", "{{.Names}}").split("\n").map((x) => x.trim()).filter(Boolean); } catch { now = []; }
  return now.flatMap((name) => { try { return [{ name, i: (JSON.parse(docker("inspect", name)) as Inspect[])[0]! }]; } catch { return []; } });
};

requireEnv("containers", names.length === 0, "no labeled orcie agent containers running");

test.describe("agent containers", () => {
  test.skip(names.length === 0, "no labeled orcie agent containers running (needs Docker, D34 and `./orcie up` with agents)");

  // One test over the containers running when it runs, not one test per name found at load time: since D62 browser sidecars
  // come and go (per turn, 10-minute idle stop) on every stack sharing the engine, so a name collected by the runner can be
  // gone in the worker ("Test not found in the worker process"), and a container can vanish between ps and inspect.
  test("every labelled agent container: not privileged, not root, read-only and no capabilities (sudo ones: the D71 set), own limits, loopback only", () => {
    const now = live();
    expect(now.length, "labelled containers running").toBeGreaterThan(0);
    for (const { name, i } of now) {
      const h = i.HostConfig;
      expect(h.Privileged, `${name}: privileged`).toBe(false);
      expect(h.CapDrop ?? [], `${name}: capabilities dropped`).toContain("ALL");
      if (i.Config.Labels?.[SUDO_LABEL] === "1") {
        // D71 sudo rules: a writable root and exactly the capabilities passwordless sudo and package installs need; no-new-privileges
        // is off (sudo is setuid). NET_ADMIN, NET_RAW and everything else stay dropped; all the other checks below still apply.
        expect([...(h.CapAdd ?? [])].map(capName).sort(), `${name}: sudo container's added capabilities`).toEqual([...SUDO_CAPS].sort());
        expect((h.SecurityOpt ?? []).join(" "), `${name}: sudo container has no-new-privileges off`).not.toContain("no-new-privileges");
      } else {
        expect(h.ReadonlyRootfs, `${name}: read-only root filesystem`).toBe(true);
        expect(h.CapAdd ?? [], `${name}: no capability added`).toEqual([]);
        expect((h.SecurityOpt ?? []).join(" "), `${name}: no-new-privileges`).toContain("no-new-privileges");
      }
      expect(["host", "container"].some((m) => h.NetworkMode.startsWith(m)), `${name}: not on the host or another container's network`).toBe(false);
      expect(h.PidMode, `${name}: own PID namespace`).toBe("");
      expect(h.IpcMode === "host" || h.IpcMode === "container", `${name}: own IPC namespace`).toBe(false);

      const uid = i.Config.User.split(":")[0] ?? "";
      expect(uid, `${name}: a user is set`).not.toBe("");
      expect(uid === "0" || uid === "root", `${name}: not root`).toBe(false);

      // Dedicated resources: both set, and memory is a hard limit (swap equal to memory, not unlimited).
      expect(h.NanoCpus, `${name}: CPU limit set`).toBeGreaterThan(0);
      expect(h.Memory, `${name}: memory limit set`).toBeGreaterThan(0);
      expect(h.MemorySwap, `${name}: swap must equal memory, so memory is a hard limit`).toBe(h.Memory);
      expect(h.PidsLimit ?? 0, `${name}: process limit set`).toBeGreaterThan(0);

      // Published ports are on loopback only.
      for (const [port, bindings] of Object.entries(h.PortBindings ?? {})) {
        for (const b of bindings) expect(b.HostIp, `${name}: port ${port} host address`).toBe("127.0.0.1");
      }

      // Mounts: no Docker socket, no host root, nothing from the repo or the service-token folder.
      const sources = [...(h.Binds ?? []), ...i.Mounts.map((m) => `${m.Source}:${m.Destination}`)].join("\n");
      expect(sources, `${name}: docker socket mounted`).not.toContain("docker.sock");
      expect(sources, `${name}: host root mounted`).not.toMatch(/(^|\n)\/:/);
      expect(sources, `${name}: service token mounted`).not.toContain("service-token");
      expect(i.Mounts.filter((m) => m.Type === "bind").length, `${name}: only the agent's own storage is bind-mounted`).toBeLessThanOrEqual(1);

      // Environment: only the agent's own variables; never the service token or another provider's token.
      const keys = i.Config.Env.map((e) => e.split("=")[0]!);
      expect(keys.some((k) => /SERVICE_TOKEN|ORCIE_TEST|CSRF|SESSION_SECRET/i.test(k)), `${name}: a platform secret in the container environment`).toBe(false);
      const providerTokens = keys.filter((k) => /(OAUTH_TOKEN|API_KEY|ANTHROPIC|OPENAI)/i.test(k));
      expect(providerTokens.length, `${name}: at most one provider token`).toBeLessThanOrEqual(1);
      expect(keys.some((k) => /API_KEY/i.test(k)), `${name}: API keys are never given to an agent (spec 00.4.10)`).toBe(false);
    }
  });

  test("containers of different agents do not share a storage directory or a published port", () => {
    const all = live().map((x) => x.i);
    const storage = all.flatMap((i) => i.Mounts.filter((m) => m.Type === "bind").map((m) => m.Source));
    expect(new Set(storage).size, "each agent has its own storage").toBe(storage.length);
    const ports = all.flatMap((i) => Object.values(i.HostConfig.PortBindings ?? {}).flat().map((b) => b.HostPort).filter((p) => p !== ""));
    expect(new Set(ports).size, "each agent has its own host port").toBe(ports.length);
  });
});
