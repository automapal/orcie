// #845 audit (Q30): the site's download section after a release, one test per criterion of the issue and its done-when line.
// A criterion that holds is a plain `it`; a gap would be an `it.fails` naming it. The release side runs the real
// tools/release-site.sh in a throwaway checkout, with a fake rsync and the generator's --release file instead of GitHub, as
// tools/test-release-site.sh does (the real release needs a Mac, gh and the release keys). Author: [automapal-orcie-be]
// Q44 follow-up [automapal-orcie-be-4], base 6b3cf879: gaps 1b (the page commit is a manual step outside the release) and
// docs (docs/ops/cloud-vm.md still says the release opens a pull request with the page, pre-#1002), as it.fails.
// Q84 [automapal-orcie-fe], base 9545c12f7: the docs gap is fixed (cloud-vm.md no longer says the release opens a pull request), now a plain it.
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createCloudServer } from "../src/server.js";
import { watchSite } from "../src/site.js";
import { makeCloud, TEST_NOW } from "./helpers.js";

const repo = resolve(import.meta.dirname, "../../..");
const read = (p: string) => readFileSync(join(repo, p), "utf8");
const heading = (v: string) => `<h3 id="downloads">Or download Orcie ${v}</h3>`;

let t = "";
beforeEach(() => { t = mkdtempSync(join(tmpdir(), "orcie-d845-")); });
afterEach(() => { rmSync(t, { recursive: true, force: true }); t = ""; });

/** The generator's --release input for version `v` (the shape `latest` returns). */
function releaseFile(v: string): string {
  const u = `https://github.com/automapal/orcie-releases/releases/download/v${v}`;
  const names = [`orcie-${v}-darwin-arm64`, `orcie-${v}-linux-x64`];
  const f = join(t, `rel-${v}.json`);
  writeFileSync(f, JSON.stringify({ release: { tag_name: `v${v}`, assets: names.map((name) => ({ name, browser_download_url: `${u}/${name}` })) }, sums: Object.fromEntries(names.map((n) => [n, "a".repeat(64)])) }));
  return f;
}
/** A checkout with this repo's page and generator, committed, showing `v`; `gen` replaces the generator. */
function checkout(v: string, gen?: string): string {
  const src = join(t, "src");
  mkdirSync(join(src, "site"), { recursive: true }); mkdirSync(join(src, "tools"));
  copyFileSync(join(repo, "site/index.html"), join(src, "site/index.html"));
  copyFileSync(join(repo, "tools/site-downloads.mjs"), join(src, "tools/site-downloads.mjs"));
  execFileSync("node", [join(src, "tools/site-downloads.mjs"), "--release", releaseFile(v)], { stdio: "ignore" });
  if (gen !== undefined) writeFileSync(join(src, "tools/site-downloads.mjs"), gen);
  const git = (...a: string[]) => execFileSync("git", ["-C", src, "-c", "user.name=t", "-c", "user.email=t@t", ...a], { stdio: "ignore" });
  git("init", "-q", "-b", "main"); git("add", "-A"); git("commit", "-q", "-m", "base");
  return src;
}
/** Runs the release's site step for `ver` against release `rel`, deploying to `dest` with a fake rsync (a plain copy). */
function siteStep(src: string, ver: string, rel: string, dest: string) {
  const rsync = join(t, "rsync");
  writeFileSync(rsync, '#!/usr/bin/env bash\ncp -R "$3." "$4"\n'); chmodSync(rsync, 0o755);
  return spawnSync(join(repo, "tools/release-site.sh"), [ver, src], {
    encoding: "utf8",
    env: { ...process.env, ORCIE_SITE_RELEASE_FILE: releaseFile(rel), ORCIE_SITE_DEST: dest, ORCIE_SITE_RSYNC: rsync, GH_HOST: "gh.invalid", GH_TOKEN: "none" },
  });
}

describe("#845 audit: the download section after a release", () => {
  it("1: the release flow runs the site step, which writes the page with the generator and fails when --check fails", () => {
    const brew = read("scripts/release-brew.sh");
    expect(brew).toMatch(/"\$work\/src\/tools\/release-site\.sh" "\$ver" "\$work\/src" 2>&1 \| shown \|\| site_failed=1/);
    expect(brew).toMatch(/^set -euo pipefail$/m); // so the step's exit survives the pipe into `shown`
    expect(brew).toMatch(/if \[ "\$site_failed" = 1 \] \|\| \[ "\$mirror_failed" = 1 \]; then exit 1; fi/);
    // A generator whose --check fails: the step exits 1, says so, and deploys nothing. The checkout already shows the released
    // version, so the heading check after --check would pass: only the --check failure can stop the step (lead, #8670).
    const src = checkout("0.0.2", "if (process.argv.includes('--check')) process.exit(1);\n");
    const dest = join(t, "site"); mkdirSync(dest);
    const r = siteStep(src, "0.0.2", "0.0.2", dest);
    expect(r.status).toBe(1);
    expect(r.stdout).toContain("site/index.html failed its check");
    expect(r.stdout).not.toContain("isn't orcie 0.0.2 yet");
    expect(() => readFileSync(join(dest, "index.html"))).toThrow();
  });

  it("2: the cloud follows its site folder (watchSite on ORCIE_CLOUD_SITE_DIR), so a new page needs no restart", () => {
    expect(read("packages/cloud/src/main.ts")).toMatch(/cfg\.siteDir \? \{ site: watchSite\(cfg\.siteDir\) \}/);
    expect(read("packages/cloud/src/config.ts")).toMatch(/env\["ORCIE_CLOUD_SITE_DIR"\]/);
  });

  it("3 and done-when: a release's site step updates 'Or download Orcie X' on the running cloud, with no manual step or restart", async () => {
    const dest = join(t, "site"); mkdirSync(dest);
    const src = checkout("0.1.241");
    expect(siteStep(src, "0.1.241", "0.1.241", dest).status).toBe(0);
    const c = makeCloud();
    let now = TEST_NOW * 1000;
    const { server } = createCloudServer({ store: c.store, nowMs: () => now, site: watchSite(dest, { nowMs: () => now }) });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const home = async () => (await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/`)).text();
    try {
      expect(await home()).toContain(heading("0.1.241"));
      const r = siteStep(src, "0.1.242", "0.1.242", dest); // the next release, same server
      expect(r.status, r.stdout).toBe(0);
      now += 5000;
      const html = await home();
      expect(html).toContain(heading("0.1.242"));
      expect(html).not.toContain("0.1.241");
    } finally { server.close(); c.store.close(); }
  });

  it("done-when: the generator check in the release and the no-restart reload have their own tests, run by local CI", () => {
    const ci = read("tools/local-ci.sh");
    expect(ci).toContain("tools/test-release-site.sh ||");
    expect(ci).toContain("node --test tools/site-downloads.test.mjs");
    expect(read("tools/test-release-site.sh")).toContain("GitHub's latest isn't this release yet");
    expect(read("packages/cloud/test/site-watch.test.ts")).toContain("serves 'Or download Orcie X' for the new release with no restart");
  });

  it.fails("1b (gap: the page commit isn't part of the release; the step leaves site/index.html changed in the release checkout, which release-brew.sh removes, and commander lands the page in a PR of its own, #271)", () => {
    // The release's own step: after it runs, the written page is only an uncommitted change in the checkout.
    const src = checkout("0.1.241");
    const dest = join(t, "site"); mkdirSync(dest);
    expect(siteStep(src, "0.1.242", "0.1.242", dest).status).toBe(0);
    const status = execFileSync("git", ["-C", src, "status", "--porcelain"], { encoding: "utf8" });
    expect(status, "the page should be committed by the release, not left for a manual PR").toBe("");
  });

  it("docs: docs/ops/cloud-vm.md says the release opens no pull request (#1002) and commander lands the page (#271)", () => {
    const doc = read("docs/ops/cloud-vm.md");
    expect(doc).toContain("ORCIE_SITE_DEST=<vm>:/opt/orcie/cloud/site"); // the section is still there
    expect(doc).not.toMatch(/opens a pull request with the page|still opens the pull request/);
    expect(doc).toContain("so a site deploy needs no\n  restart"); // the restart note is already current (#845)
  });
});
