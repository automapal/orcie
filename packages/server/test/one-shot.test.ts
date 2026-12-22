// #176: one-shot containers are named, labelled and removed when their run fails. [automapal-orcie-be-4]
import { describe, expect, it } from "vitest";
import { oneShotName, PROBE_LABEL, runOneShot } from "../src/adapters/one-shot.js";
import type { Exec } from "../src/adapters/docker-runtime.js";

const fake = (run: Awaited<ReturnType<Exec>> | Error, rm: "ok" | "fails" | "throws" = "ok") => {
  const calls: { argv: string[]; input?: string; timeoutMs?: number }[] = [];
  const exec: Exec = async (argv, input, timeoutMs) => {
    calls.push({ argv: [...argv], input, timeoutMs });
    if (argv[0] === "rm") {
      if (rm === "throws") throw new Error("docker gone");
      return { code: rm === "ok" ? 0 : 1, stdout: "", stderr: "No such container" };
    }
    if (run instanceof Error) throw run;
    return run;
  };
  return { exec, calls };
};

describe("runOneShot (#176)", () => {
  it("names and labels the container, passes input and timeout, and removes nothing on success", async () => {
    const f = fake({ code: 0, stdout: "hi\n", stderr: "" });
    const r = await runOneShot(f.exec, ["--network", "none", "--entrypoint", "cat", "img", "/x"], "in", 5000, "orcie-probe-0123456789abcdef");
    expect(r).toEqual({ code: 0, stdout: "hi\n", stderr: "" });
    expect(f.calls).toEqual([{ argv: ["run", "--rm", "--name", "orcie-probe-0123456789abcdef", "--label", PROBE_LABEL, "--network", "none", "--entrypoint", "cat", "img", "/x"], input: "in", timeoutMs: 5000 }]);
  });
  it("on a nonzero code it runs docker rm -f by name and returns the run's own result, even if the removal fails", async () => {
    for (const rm of ["ok", "fails", "throws"] as const) {
      const f = fake({ code: 125, stdout: "", stderr: "start failed" }, rm);
      const r = await runOneShot(f.exec, ["img"], undefined, undefined, "orcie-probe-00000000000000aa");
      expect(r).toEqual({ code: 125, stdout: "", stderr: "start failed" });
      expect(f.calls.map((c) => c.argv)).toEqual([["run", "--rm", "--name", "orcie-probe-00000000000000aa", "--label", PROBE_LABEL, "img"], ["rm", "-f", "orcie-probe-00000000000000aa"]]);
    }
  });
  it("when the run throws (a killed client) it removes the container and rethrows the run's error", async () => {
    const f = fake(new Error("timed out"), "throws");
    await expect(runOneShot(f.exec, ["img"], undefined, 10, "orcie-probe-00000000000000bb")).rejects.toThrow("timed out");
    expect(f.calls.at(-1)!.argv).toEqual(["rm", "-f", "orcie-probe-00000000000000bb"]);
  });
  it("makes a fresh name each time and refuses a name that isn't its own", async () => {
    const a = oneShotName(), b = oneShotName();
    expect(a).toMatch(/^orcie-probe-[a-f0-9]{16}$/);
    expect(a).not.toBe(b);
    const f = fake({ code: 0, stdout: "", stderr: "" });
    await expect(runOneShot(f.exec, ["img"], undefined, undefined, "automapal-orcie-default-alice")).rejects.toThrow(/name/);
    expect(f.calls).toEqual([]);
  });
});
