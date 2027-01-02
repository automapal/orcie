// #225 acceptance audit [automapal-orcie-be-4] (lead queue Q49). One test per criterion in issue 225's "Done when": the host block is
// applied on every Colima profile, there is a test, and the GAPS row is done. A plain `it` is a criterion main meets; `it.fails` marks
// a gap, with its reason in the title. Base eafccb32b. Gap: 3 (the GAPS row is still partial: no Mac run in Orcie's own `orcie` profile).
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { createVmHostBlock } from "../../src/adapters/host-block-vm.js";
import { DOCKER_CONTEXT } from "../../src/cli/engine.js";

const ROOT = new URL("../../../../", import.meta.url);
const src = (rel: string) => readFileSync(new URL(rel, ROOT), "utf8");
const HOST_BLOCK_TEST = "packages/server/test/runtime/colima-host-block.test.ts";

type Ran = { cmd: string; args: string[] };
/** A Mac with colima installed; Docker points at `context`; the VM answers every script with `stdout`. */
function mac(context: string, rule: string) {
  const ran: Ran[] = [];
  return {
    ran,
    io: {
      env: { platform: "darwin", host: { cpus: 4, memGiB: 16 }, home: "/Users/x", path: "/usr/bin", exists: (p: string) => p === "/opt/homebrew/bin/colima" },
      cask: false, interactive: false, yes: false, log: () => undefined, confirm: async () => false, sleep: async () => undefined, now: () => 0,
      run: async (cmd: string, args: readonly string[]) => {
        ran.push({ cmd, args: [...args] });
        if (cmd === "docker") return { code: 0, stdout: `${context}\n`, stderr: "" };
        return { code: 0, stdout: args.includes("sudo") ? rule : "H 192.168.5.2\nC 192.168.107.2/24\n", stderr: "" };
      },
    },
  };
}

describe("#225 acceptance audit", () => {
  it("1: the host block is applied on every Colima profile: default, named and unknown profiles always; Orcie's own only skips with its rule read back", async () => {
    for (const [context, profile] of [["colima", "default"], ["colima-work", "work"], ["colima-a.b_c-1", "a.b_c-1"]] as const) {
      const m = mac(context, "1\n"); // a VM that would say "rule in place" isn't asked: it isn't Orcie's
      const b = createVmHostBlock(m.io);
      expect([context, await b.skip()]).toEqual([context, false]);
      expect([context, await b.extra()]).toEqual([context, ["192.168.5.2", "192.168.107.1"]]);
      const vm = m.ran.filter((r) => r.cmd.endsWith("colima"));
      expect(vm.map((r) => r.args.slice(0, 3))).toEqual([["ssh", "-p", profile]]);
      expect(vm.filter((r) => r.args.includes("sudo"))).toEqual([]);
    }
    expect(await createVmHostBlock(mac(DOCKER_CONTEXT, "1\n").io).skip()).toBe(true);
    expect(await createVmHostBlock(mac(DOCKER_CONTEXT, "0\n").io).skip()).toBe(false);
  });

  it("2: there is a test: colima-host-block.test.ts runs the real VM check in the Mac runtime for every profile and for Orcie's own across a VM restart", () => {
    const t = src(HOST_BLOCK_TEST);
    for (const title of [
      "#225: every Colima profile gets the block, the user's own default included",
      "default, a named profile and an unknown engine: the helper runs with the VM's addresses, restart no, and no root command in the VM",
      "Orcie's own profile: no helper while its rule reads back; after a VM restart without `orcie up` the next start is blocked; after `orcie up` it isn't",
    ]) expect(t, title).toContain(title);
    expect(src("docs/GAPS.md")).toMatch(/\| On a Colima VM Orcie didn't create[^\n]*#225[^\n]*colima-host-block\.test\.ts/); // the row names this test
  });

  it.fails("3: the GAPS row is done (gap: still partial, a Mac run in Orcie's own `orcie` profile after a VM restart plus `orcie up` is missing)", () => {
    const row = src("docs/GAPS.md").split("\n").find((l) => l.startsWith("| On a Colima VM Orcie didn't create"));
    expect(row).toBeDefined();
    const status = row!.split(" | ").at(-2)!;
    expect(status).not.toMatch(/^partial|Missing:/);
  });
});
