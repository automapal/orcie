// #176: one-shot probe containers are named + labelled, removed on a failed start, and Created leftovers are swept.
// [automapal-orcie-be-4]
import { describe, expect, it } from "vitest";
import { PROBE_LABEL, probeArgs, probeName, runProbe, sweepProbes } from "../../src/adapters/docker-probe.js";

type R = { code: number; stdout: string; stderr: string };
function fakeRun(answer: (argv: readonly string[]) => R | Error) {
  const calls: string[][] = [];
  const run = async (argv: readonly string[]): Promise<R> => {
    calls.push([...argv]);
    const a = answer(argv);
    if (a instanceof Error) throw a;
    return a;
  };
  return { run, calls };
}
const ok = (stdout = ""): R => ({ code: 0, stdout, stderr: "" });

describe("docker probes (#176)", () => {
  it("names are orcie-probe-<12 hex> and differ per call", () => {
    const a = probeName();
    expect(a).toMatch(/^orcie-probe-[a-f0-9]{12}$/);
    expect(probeName()).not.toBe(a);
  });

  it("probeArgs puts --rm, --name and the label before the caller's args", () => {
    expect(probeArgs("orcie-probe-x", ["--read-only", "img", "true"])).toEqual(["run", "--rm", "--name", "orcie-probe-x", "--label", PROBE_LABEL, "--read-only", "img", "true"]);
    expect(PROBE_LABEL).toBe("orcie.probe=1");
  });

  it("a successful probe is not followed by rm", async () => {
    const f = fakeRun(() => ok("hi"));
    const r = await runProbe(f.run, ["img", "echo", "hi"]);
    expect(r.stdout).toBe("hi");
    expect(f.calls).toHaveLength(1);
    expect(f.calls[0]!.slice(0, 2)).toEqual(["run", "--rm"]);
  });

  it("a non-zero exit removes the container by name and returns the result", async () => {
    const f = fakeRun((a) => (a[0] === "run" ? { code: 125, stdout: "", stderr: "start failed" } : ok()));
    const r = await runProbe(f.run, ["img"]);
    expect(r.code).toBe(125);
    const name = f.calls[0]![3]!;
    expect(f.calls[1]).toEqual(["rm", "-f", name]);
  });

  it("a throwing run (timeout) removes the container and rethrows; a failing rm is ignored", async () => {
    const f = fakeRun((a) => (a[0] === "run" ? new Error("timed out") : new Error("no such container")));
    await expect(runProbe(f.run, ["img"])).rejects.toThrow("timed out");
    expect(f.calls[1]).toEqual(["rm", "-f", f.calls[0]![3]!]);
  });

  it("the rm can go through a separate runner", async () => {
    const f = fakeRun(() => ({ code: 1, stdout: "", stderr: "" }));
    const rm = fakeRun(() => ok());
    await runProbe(f.run, ["img"], rm.run);
    expect(f.calls).toHaveLength(1);
    expect(rm.calls[0]![0]).toBe("rm");
  });

  it("sweepProbes lists only Created probes and removes the valid ids", async () => {
    const f = fakeRun((a) => (a[0] === "ps" ? ok("abc123def456\n\n--bogus\nDEADBEEF\n0123456789ab\n") : ok()));
    expect(await sweepProbes(f.run)).toBe(2);
    expect(f.calls[0]).toEqual(["ps", "-a", "--quiet", "--filter", "label=orcie.probe=1", "--filter", "status=created"]);
    expect(f.calls[1]).toEqual(["rm", "-f", "abc123def456", "0123456789ab"]);
  });

  it("sweepProbes does nothing when there is nothing to sweep, and returns 0 on any failure", async () => {
    const none = fakeRun(() => ok("\n"));
    expect(await sweepProbes(none.run)).toBe(0);
    expect(none.calls).toHaveLength(1);
    expect(await sweepProbes(fakeRun(() => ({ code: 1, stdout: "", stderr: "no daemon" })).run)).toBe(0);
    expect(await sweepProbes(fakeRun(() => new Error("ENOENT docker")).run)).toBe(0);
    expect(await sweepProbes(fakeRun((a) => (a[0] === "ps" ? ok("abc123\n") : { code: 1, stdout: "", stderr: "" })).run)).toBe(0);
  });
});
