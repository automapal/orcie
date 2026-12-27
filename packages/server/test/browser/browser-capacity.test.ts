// Owner's bug (2026-12-05 18:04, "No room for another browser right now"): freeMemoryMb subtracted each agent's memory
// LIMIT from the engine's memory. Limits of 8+4+2+2 GB on a 16 GB engine left "0 free" while the agents used ~60 MB, so no
// browser could start. It now counts real usage (docker stats) plus 512 MB headroom per agent.
import { describe, expect, it } from "vitest";
import { createDockerRuntime, memUsages, type Exec } from "../../src/adapters/docker-runtime.js";

const GB = 1024 ** 3;
function engine(o: { stats: "ok" | "fails" }) {
  const ids = ["aaaaaaaaaaa1", "aaaaaaaaaaa2", "aaaaaaaaaaa3", "aaaaaaaaaaa4"];
  const limits = [8 * GB, 4 * GB, 2 * GB, 2 * GB];
  const exec: Exec = async (a) => {
    const out = (stdout = "", code = 0) => ({ code, stdout, stderr: "" });
    if (a[0] === "info") return out(`${16 * GB}\n`);
    if (a[0] === "ps") return out(ids.map((id) => `${id} `).join("\n") + "\naaaaaaaaaab1 sidecar\n");
    if (a[0] === "stats") return o.stats === "ok" ? out(["15.2MiB / 8GiB", "14MiB / 4GiB", "20.5MiB / 2GiB", "10MiB / 2GiB"].map((u, i) => `${ids[i]} ${u}`).join("\n") + "\n") : out("", 1);
    if (a[0] === "container" && a[1] === "inspect") return out(limits.join("\n") + "\n");
    return out();
  };
  return createDockerRuntime({ workspaceId: "default", exec });
}

describe("room for a browser counts what agents use, not their limits", () => {
  it("16 GB engine, limits adding up to 16 GB, ~60 MB really used: about 13.9 GB free, so a 1 GB browser starts", async () => {
    const free = (await engine({ stats: "ok" }).freeMemoryMb!())!;
    expect(free).toBe(Math.floor((16 * 1024) - (15.2 + 14 + 20.5 + 10) - 4 * 512));
    expect(free).toBeGreaterThan(1024);
  });
  it("if docker stats fails, the limits are used, as before (the safe side)", async () => {
    expect(await engine({ stats: "fails" }).freeMemoryMb!()).toBe(0);
  });
  it("parses docker's units, and refuses a line it can't read", () => {
    expect(memUsages("aaaaaaaaaaa1 1.5GiB / 8GiB\naaaaaaaaaaa2 512KiB / 1GiB\naaaaaaaaaaa3 2MB / 1GB\n")).toEqual([1.5 * GB, 512 * 1024, 2e6]);
    expect(memUsages("aaaaaaaaaaa1 -- / --\n")).toBeUndefined();
  });
});
