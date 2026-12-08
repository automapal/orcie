import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

// tools/check-closed-source.sh (D95, owner 2026-12-07: anyone can brew install, nobody sees the source). Each case builds a
// package folder that passes, then adds one thing the owner doesn't want shipped and expects the check to fail on it.
const root = join(__dirname, "..", "..", "..");
const script = join(root, "tools", "check-closed-source.sh");
const MIN = `!function(){${"var a=1,b=2;".repeat(60)}}();\n`;
const licence = readFileSync(join(root, "scripts", "package-LICENSE.txt"), "utf8");
let pkg: string;
const put = (rel: string, body = "x") => { mkdirSync(dirname(join(pkg, rel)), { recursive: true }); writeFileSync(join(pkg, rel), body); };
const run = (): { ok: boolean; out: string } => {
  try { return { ok: true, out: execFileSync("bash", [script, pkg], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }) }; }
  catch (e) { const x = e as { stderr?: string; stdout?: string }; return { ok: false, out: `${x.stdout ?? ""}${x.stderr ?? ""}` }; }
};

beforeEach(() => {
  pkg = mkdtempSync(join(tmpdir(), "orcie-ccs-"));
  put("RELEASE", "0.0.0\n");
  put("LICENSE", licence);
  put("packages/server/dist/orcie-server.js", `/*! licence: see LICENSE */\n${MIN}var m="you@example.com";\n`.replace("\nvar", "var"));
  put("packages/agent/dist/orcie-agent.js", MIN);
  put("apps/web/dist/assets/index-abc123.js", MIN);
  put("packages/agent/Dockerfile", "FROM node:22\nCOPY packages/agent/dist/orcie-agent.js /app/\n");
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
  it("fails on a sourceMappingURL comment", () => { put("packages/server/dist/orcie-server.js", `${MIN}//# sourceMappingURL=main.js.map\n`); expect(run().ok).toBe(false); });
  it("fails on an inline source map far from the end of the file (QA 1)", () => {
    put("packages/server/dist/orcie-server.js", `${MIN}//# sourceMappingURL=data:application/json;base64,${"A".repeat(5000)}\n${"y".repeat(2000)}\n`);
    expect(run()).toMatchObject({ ok: false, out: expect.stringContaining("sourceMappingURL") });
  });
  it("fails on an allowed bundle that isn't minified (QA, round 2)", () => {
    put("packages/server/dist/orcie-server.js", "// the server\nexport function signIn(user) {\n  return check(user);\n}\n");
    expect(run()).toMatchObject({ ok: false, out: expect.stringContaining("isn't minified") });
    put("packages/server/dist/orcie-server.js", "export function signIn(user) {\n  return check(user);\n}\nexport function check(u) {\n  return !!u;\n}\n");
    expect(run()).toMatchObject({ ok: false, out: expect.stringContaining("average line") });
    put("apps/web/dist/third-party/novnc/rfb.js", "// third-party, readable\nexport class RFB {\n}\n");
    put("packages/server/dist/orcie-server.js", MIN); expect(run().ok).toBe(true);
  });
  it("fails on readable compiled JS of ours that isn't a bundle file (QA 2)", () => {
    put("packages/server/dist/domain/cloud-signin.js", "export function signin() {}");
    expect(run()).toMatchObject({ ok: false, out: expect.stringContaining("isn't an allowed bundle file") });
  });
  it("fails on a src/ folder of ours, even an empty-looking one with JS in it", () => { put("packages/browser/src/pipe.js", "x"); expect(run()).toMatchObject({ ok: false, out: expect.stringContaining("src/ folder") }); });
  it("fails on our own @orcie package under node_modules carrying source", () => { put("node_modules/@orcie/contract/dist/index.d.ts", "x"); expect(run().ok).toBe(false); });
  it("fails on a workspace symlink into a source folder", () => {
    mkdirSync(join(pkg, "../ccs-outside-" + process.pid, "lib"), { recursive: true });
    writeFileSync(join(pkg, "../ccs-outside-" + process.pid, "lib", "a.ts"), "x");
    symlinkSync(join(pkg, "../ccs-outside-" + process.pid), join(pkg, "packages/linked"));
    try { expect(run().ok).toBe(false); } finally { rmSync(join(pkg, "../ccs-outside-" + process.pid), { recursive: true, force: true }); }
  });
  it("fails on the other Dockerfile forms: JSON, lowercase, continuation lines (QA 3)", () => {
    for (const body of ['COPY ["packages/agent/src/", "/app/src/"]\n', 'COPY ["src", "/app/"]\n', "copy packages/agent/src/ /app/\n", "COPY --chown=1000:1000 \\\n  packages/agent/dist/orcie-agent.js \\\n  packages/agent/src/ \\\n  /app/\n"]) {
      put("packages/agent/Dockerfile", `FROM node:22\n${body}`); expect(run().ok, body).toBe(false);
    }
  });
  it("fails on a Dockerfile that copies a src/ path", () => {
    put("packages/agent/Dockerfile", "FROM node:22\nCOPY packages/agent/src/ /app/src/\n");
    expect(run()).toMatchObject({ ok: false, out: expect.stringContaining("Dockerfile copies a src/ path") });
  });
  it("ignores copies inside the image (COPY --from) and destination paths named src", () => {
    put("packages/agent/Dockerfile", "FROM node:22 AS build\nCOPY packages/agent/dist/orcie-agent.js /src/app/\nFROM node:22\nCOPY --from=build /src/app/ /app/\n");
    expect(run().ok).toBe(true);
  });
  it("fails when LICENSE isn't exactly the package licence (QA 4), Apache or a one-word change", () => {
    put("LICENSE", "                                 Apache License\n                           Version 2.0, January 2004\n");
    expect(run()).toMatchObject({ ok: false, out: expect.stringContaining("LICENSE is not") });
    put("LICENSE", licence.replace("free", "paid")); expect(run().ok).toBe(false);
    rmSync(join(pkg, "LICENSE")); expect(run()).toMatchObject({ ok: false, out: expect.stringContaining("no LICENSE") });
  });
  it("fails on an email address that isn't allowlisted (example domains are allowed)", () => {
    put("apps/web/dist/assets/index-abc123.js", `${MIN}a='login.example@evil.example';b='you@example.com';`);
    expect(run().ok).toBe(true);
    put("packages/server/dist/orcie-server.js", `${MIN}const owner='someone@realmail.com';`);
    expect(run()).toMatchObject({ ok: false, out: expect.stringContaining("someone@realmail.com") });
  });
  it("fails when THIRD_PARTY_NOTICES lists one of our @orcie packages", () => {
    put("THIRD_PARTY_NOTICES", "somelib 1.0.0 MIT\nCopyright (c) Someone <someone@realmail.com>\n"); expect(run().ok).toBe(true);
    put("THIRD_PARTY_NOTICES", "somelib 1.0.0 MIT\n@orcie/contract 0.0.1\n");
    expect(run()).toMatchObject({ ok: false, out: expect.stringContaining("THIRD_PARTY_NOTICES") });
  });
  it("fails on a link to the private source repo, in the package or in the cask (lead)", () => {
    put("apps/web/dist/assets/about-1.js", `${MIN}a="https://github.com/automapal/orcie-downloads";`);
    put("THIRD_PARTY_NOTICES", "see https://github.com/automapal/orcie-downloads.git\n");
    expect(run().ok).toBe(true);
    put("apps/web/dist/assets/about-1.js", `${MIN}a="https://github.com/automapal/orcie/issues";`);
    expect(run()).toMatchObject({ ok: false, out: expect.stringContaining("private repo") });
    put("apps/web/dist/assets/about-1.js", MIN);
    put("Casks/orcie.rb", 'cask "orcie" do\n  homepage "https://github.com/automapal/orcie-downloads"\nend\n');
    const links = (): boolean => { try { execFileSync("bash", [script, "--links", join(pkg, "Casks/orcie.rb")], { stdio: "pipe" }); return true; } catch { return false; } };
    expect(links()).toBe(true);
    put("Casks/orcie.rb", 'cask "orcie" do\n  homepage "https://github.com/automapal/orcie"\nend\n');
    expect(links()).toBe(false);
  });
  it("release-brew.sh checks the cask's links before anything is pushed (QA: a failure leaves nothing behind)", () => {
    const rb = readFileSync(join(root, "scripts", "release-brew.sh"), "utf8");
    const check = rb.indexOf('check-closed-source.sh" --links "$work/cask-preview.rb"; then');
    const firstPush = Math.min(...["git push -q origin HEAD:main \"v$ver\"", "gh release create", "git commit -q -s -am \"orcie $ver\""].map((p) => rb.indexOf(p)).filter((i) => i >= 0));
    expect(check).toBeGreaterThan(0);
    expect(check).toBeLessThan(firstPush);
    expect(rb.slice(check, check + 200)).toMatch(/exit 1/);
  });
  it("install.sh is in the package before the package check, and points at orcie-downloads (QA)", () => {
    const rb = readFileSync(join(root, "scripts", "release-brew.sh"), "utf8");
    const copy = rb.indexOf('cp "$work/src/scripts/install.sh" "$work/pkg/install.sh"');
    expect(copy).toBeGreaterThan(0);
    expect(copy).toBeLessThan(rb.indexOf('check-release-package.sh" "$work/pkg"'));
    expect(rb).not.toContain('cp "$work/src/scripts/install.sh" install.sh');
    const sh = readFileSync(join(root, "scripts", "install.sh"), "utf8");
    put("install.sh", sh); expect(run().ok).toBe(true);
    put("install.sh", sh.replace("orcie-downloads", "orcie-releases")); expect(run()).toMatchObject({ ok: false, out: expect.stringContaining("private repo") });
  });
  it("check-release-package.sh runs it", async () => {
    const { readFileSync } = await import("node:fs");
    expect(readFileSync(join(dirname(script), "check-release-package.sh"), "utf8")).toMatch(/check-closed-source\.sh" "\$pkg"[^\n]*\|\| fail=1/);
  });
});
