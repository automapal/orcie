import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

// tools/check-closed-source.sh (D95, owner 2026-12-07: anyone can brew install, nobody sees the source). Each case builds a
// package folder that passes, then adds one thing the owner doesn't want shipped and expects the check to fail on it.
const script = join(__dirname, "..", "..", "..", "tools", "check-closed-source.sh");
let pkg: string;
const put = (rel: string, body = "x") => { mkdirSync(dirname(join(pkg, rel)), { recursive: true }); writeFileSync(join(pkg, rel), body); };
const run = (): { ok: boolean; out: string } => {
  try { return { ok: true, out: execFileSync("bash", [script, pkg], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }) }; }
  catch (e) { const x = e as { stderr?: string; stdout?: string }; return { ok: false, out: `${x.stdout ?? ""}${x.stderr ?? ""}` }; }
};

beforeEach(() => {
  pkg = mkdtempSync(join(tmpdir(), "orcie-ccs-"));
  put("RELEASE", "0.0.0\n");
  put("LICENSE", "Orcie licence. Free to use. No redistribution, no reverse engineering.\n");
  put("packages/server/dist/main.js", "console.log(1)\n");
  put("packages/agent/dist/agent.js", "console.log(2)\n");
  put("packages/agent/Dockerfile", "FROM node:22\nCOPY packages/agent/dist/ /app/\n");
  put("apps/web/dist/index.html", "<!doctype html>");
  put("apps/web/dist/third-party/novnc/LICENSE.txt", "Apache License\nVersion 2.0\n");
  put("node_modules/somelib/index.d.ts", "export {}\n");
  put("node_modules/somelib/LICENSE", "Apache License\n");
  put("node_modules/somelib/src/index.ts", "export {}\n");
});
afterEach(() => rmSync(pkg, { recursive: true, force: true }));

describe("closed-source package check", () => {
  it("passes a package with bundles only (third-party typings, sources and licences under node_modules are theirs)", () => {
    const r = run();
    expect(r.out).toContain("closed-source check passed");
    expect(r.ok).toBe(true);
  });
  it("fails on one .ts file of ours", () => { put("packages/agent/main.ts", "export {}"); expect(run()).toMatchObject({ ok: false, out: expect.stringContaining("TypeScript") }); });
  it("fails on .tsx, .d.ts, .mts and .cts", () => {
    for (const f of ["apps/web/x.tsx", "packages/server/dist/main.d.ts", "packages/contract/x.mts", "packages/contract/y.cts"]) {
      const p = join(pkg, f); put(f, "x"); expect(run().ok, f).toBe(false); rmSync(p);
    }
    expect(run().ok).toBe(true);
  });
  it("fails on our C source (the reaper)", () => { put("packages/agent/reaper/reaper.c", "int main(){}"); expect(run()).toMatchObject({ ok: false, out: expect.stringContaining("C source") }); });
  it("fails on one .map file", () => { put("packages/server/dist/main.js.map", "{}"); expect(run()).toMatchObject({ ok: false, out: expect.stringContaining("source maps") }); });
  it("fails on a sourceMappingURL comment", () => { put("packages/server/dist/main.js", "x\n//# sourceMappingURL=main.js.map\n"); expect(run().ok).toBe(false); });
  it("fails on a src/ folder of ours, even an empty-looking one with JS in it", () => { put("packages/browser/src/pipe.js", "x"); expect(run()).toMatchObject({ ok: false, out: expect.stringContaining("src/ folder") }); });
  it("fails on our own @orcie package under node_modules carrying source", () => { put("node_modules/@orcie/contract/dist/index.d.ts", "x"); expect(run().ok).toBe(false); });
  it("fails on a workspace symlink into a source folder", () => {
    mkdirSync(join(pkg, "../ccs-outside-" + process.pid, "lib"), { recursive: true });
    writeFileSync(join(pkg, "../ccs-outside-" + process.pid, "lib", "a.ts"), "x");
    symlinkSync(join(pkg, "../ccs-outside-" + process.pid), join(pkg, "packages/linked"));
    try { expect(run().ok).toBe(false); } finally { rmSync(join(pkg, "../ccs-outside-" + process.pid), { recursive: true, force: true }); }
  });
  it("fails on a Dockerfile that copies a src/ path", () => {
    put("packages/agent/Dockerfile", "FROM node:22\nCOPY packages/agent/src/ /app/src/\n");
    expect(run()).toMatchObject({ ok: false, out: expect.stringContaining("Dockerfile copies a src/ path") });
  });
  it("ignores copies inside the image (COPY --from) and destination paths named src", () => {
    put("packages/agent/Dockerfile", "FROM node:22 AS build\nCOPY packages/agent/dist/ /src/app/\nFROM node:22\nCOPY --from=build /src/app/ /app/\n");
    expect(run().ok).toBe(true);
  });
  it("fails when our LICENSE is the Apache licence", () => {
    put("LICENSE", "                                 Apache License\n                           Version 2.0, January 2004\n");
    expect(run()).toMatchObject({ ok: false, out: expect.stringContaining("Apache licence") });
  });
  it("check-release-package.sh runs it", async () => {
    const { readFileSync } = await import("node:fs");
    expect(readFileSync(join(dirname(script), "check-release-package.sh"), "utf8")).toMatch(/check-closed-source\.sh" "\$pkg"[^\n]*\|\| fail=1/);
  });
});
