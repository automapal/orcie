// Author: automapal-orcie-be-2
// #351: shutdown stopped the agents' containers one at a time (Docker's 10 s grace each) before the stores closed, and the systemd
// units had no TimeoutStopSec (90 s default): with 9 or more agents systemd SIGKILLed the server before its stores closed.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createDockerRuntime, type Exec } from "../../src/adapters/docker-runtime.js";
import { CONTAINER_STOP_DEADLINE_MS, startServer } from "../../src/adapters/http/server.js";
import { FakeProvider } from "../../src/adapters/fake-provider.js";
import { FakeRuntime } from "../../src/adapters/fake-runtime.js";
import { openFileCredentials } from "../../src/adapters/file-credentials.js";
import { unit } from "../../src/cli/autostart.js";
import type { Deps } from "../../src/cli/ops.js";
import { serverUnit } from "../../src/cli/server-install.js";
import { createAgentContainers } from "../../src/domain/agent-containers.js";
import { createProviderRegistry } from "../../src/domain/provider-registry.js";

const ids = Array.from({ length: 12 }, (_, i) => `${i.toString(16)}`.padStart(12, "a"));

afterEach(() => { vi.useRealTimers(); });

describe("#351 the agents' containers stop in parallel", () => {
  it("12 containers that each take 10 s to stop are all stopped after 10 s, not 120 s", async () => {
    vi.useFakeTimers();
    let inFlight = 0, most = 0;
    const exec: Exec = async (argv) => {
      if (argv[0] === "ps") return { code: 0, stdout: `${ids.join("\n")}\n`, stderr: "" };
      if (argv[0] === "container" && argv[1] === "inspect") return { code: 0, stdout: argv.at(-1) === ids[3] ? "other\n" : "default\n", stderr: "" };
      if (argv[0] === "stop") {
        inFlight++; most = Math.max(most, inFlight);
        await new Promise((ok) => setTimeout(ok, 10_000));
        inFlight--;
        return { code: 0, stdout: "", stderr: "" };
      }
      return { code: 0, stdout: "", stderr: "" };
    };
    let n: number | undefined;
    void createDockerRuntime({ workspaceId: "default", exec }).stopAll().then((x) => { n = x; });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(n).toBe(11); // the one with another workspace's label is still left alone (D34)
    expect(most).toBe(11);
  });
});

describe("#351 server stop closes its stores first and waits for the containers only up to one deadline", () => {
  it("containers that never finish stopping: stop() returns after the deadline, and the stores closed before they were asked to stop", async () => {
    const dir = mkdtempSync(join(tmpdir(), "orcie-351-"));
    try {
      const providers = createProviderRegistry(); providers.register(new FakeProvider("claude"));
      const runtime = new FakeRuntime();
      const seen: string[] = [];
      runtime.stopAll = () => { seen.push("stopAll"); return new Promise<number>(() => undefined); }; // 12 × 10 s, or a hung Docker
      const containers = createAgentContainers({ runtime, credentials: openFileCredentials(dir, "default"), image: "orcie-agent:1", dataDir: dir });
      const srv = await startServer({ port: 0, dataDir: dir, testLogin: true, providers, containers, hrProviderId: "claude", containerStopDeadlineMs: 300 });
      const close = srv.store.close.bind(srv.store);
      (srv.store as { close(): void }).close = () => { seen.push("store closed"); close(); };
      const t0 = Date.now();
      await srv.stop();
      expect(Date.now() - t0).toBeLessThan(5_000);
      expect(seen).toEqual(["store closed", "stopAll"]);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }, 20_000);
});

describe("#351 the systemd units give shutdown time to finish", () => {
  it("the server unit and the desktop user unit set TimeoutStopSec above the turn wait plus the container deadline", () => {
    const d = { dataDir: "/srv/orcie", workspaceId: "default" } as unknown as Deps;
    for (const text of [serverUnit("/opt/orcie/orcie", "/usr/bin:/bin"), unit(d, { platform: "linux", home: "/home/a", launcher: "/opt/orcie/orcie", path: "/usr/bin" })]) {
      const v = /^TimeoutStopSec=(\d+)$/m.exec(text)?.[1];
      expect(v).toBeDefined();
      expect(Number(v) * 1000).toBeGreaterThanOrEqual(2_000 + CONTAINER_STOP_DEADLINE_MS + 10_000);
      expect(text.indexOf("TimeoutStopSec=")).toBeGreaterThan(text.indexOf("[Service]"));
    }
  });
});
