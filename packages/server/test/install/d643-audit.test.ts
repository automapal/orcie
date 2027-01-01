// #643 audit (Q14): download-and-run, one test per criterion of the issue's plan and its acceptance line. A criterion that holds is
// a plain `it`; a gap is an `it.fails` that passes once the gap is closed (then it should become a plain `it`).
// The release side is read from the scripts (they need a Mac, gh and the release keys to run); the first run calls the engine
// step with a fake machine, as test/runtime/engine.test.ts does. Author: [automapal-orcie-be]
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ensureEngine, type EngineIo } from "../../src/cli/engine.js";

const repo = resolve(import.meta.dirname, "../../../..");
const read = (p: string) => readFileSync(join(repo, p), "utf8");
// The site script is plain JavaScript; a computed specifier keeps tsc from typing it.
const siteScript = join(repo, "tools/site-downloads.mjs");
const site = () => import(siteScript) as Promise<{ REPO: string; INSTALL: string; MAC: string; MACHINES: { id: string }[]; filesOf: (r: unknown, s: Record<string, string>) => { version: string; binaries: { id: string; file?: { sha256: string } }[] } }>;
const PLATFORMS = ["darwin-arm64", "darwin-x64", "linux-x64", "linux-arm64"];

let home = "";
beforeEach(() => { home = mkdtempSync(join(tmpdir(), "orcie-d643-")); });
afterEach(() => { rmSync(home, { recursive: true, force: true }); });

/** A Mac with only the given files; docker answers once Colima has started. */
function mac(files: string[], cask: boolean) {
  const have = new Set(files); const ran: string[][] = []; let up = false;
  const io: EngineIo = {
    env: { platform: "darwin", darwinMajor: 23, host: { cpus: 10, memGiB: 16 }, home, path: "/usr/bin:/bin", exists: (p) => have.has(p) },
    cask, interactive: true, yes: true,
    run: async (cmd, args) => {
      ran.push([cmd, ...args]);
      const base = cmd.split("/").pop();
      if (base === "docker" && args[0] === "version") return { code: up ? 0 : 1, stdout: "", stderr: "" };
      if (base === "colima" && args[0] === "list") return { code: 0, stdout: "", stderr: "" };
      if (base === "colima" && args[0] === "start") { up = true; return { code: 0, stdout: "", stderr: "" }; }
      return { code: 0, stdout: "", stderr: "" };
    },
    log: () => {}, confirm: async () => true, sleep: async () => {}, now: () => 0,
  };
  return { io, ran };
}

describe("#643 audit: download-and-run", () => {
  it("1. one binary per platform (macOS arm64/x64, Linux x64/arm64) is built in the release job, each with its sha256", () => {
    const bins = read("tools/release-binaries.sh");
    const targets = [...bins.matchAll(/TARGETS="([^"]*)"/g)].map((m) => m[1]!).join(" ").replace(/\$TARGETS/g, "").split(/\s+/).filter(Boolean);
    expect(new Set(targets)).toEqual(new Set(PLATFORMS));
    expect(bins).toMatch(/\.sha256/);
    expect(read("tools/build-sea.sh")).toMatch(/postject/); // Node SEA
    const job = read("scripts/release-brew.sh");
    expect(job).toMatch(/tools\/release-binaries\.sh" "\$ver"/);
    for (const p of PLATFORMS) expect(job).toContain(p);
  });

  it.fails("1b. gap: the macOS binaries are signed and notarized (today: ad-hoc codesign only, no notarytool)", () => {
    const mac = read("tools/release-binaries.sh") + read("tools/build-sea.sh") + read("scripts/release-brew.sh");
    expect(mac).toMatch(/notarytool submit/);
    expect(mac).toMatch(/codesign[^\n]*--sign (?!-)/); // a Developer ID, not the ad-hoc "-"
  });

  it("2. a curl | sh install line and a download button per machine, each with its checksum", async () => {
    const s = await site();
    expect(s.MAC).toMatch(/^curl -fsSL https:\/\/orcie\.automapal\.com\/[\w/]*install\.sh \| sh\n/);
    expect(s.INSTALL).toMatch(/^curl -fsSL https:\/\/orcie\.automapal\.com\/[\w/]*install\.sh \| sudo sh\n/);
    expect(s.MACHINES.map((m) => m.id)).toEqual(PLATFORMS);
    const v = "9.9.9", base = `https://github.com/${s.REPO}/releases/download/v${v}/`;
    const assets = PLATFORMS.map((p) => ({ name: `orcie-${v}-${p}`, browser_download_url: base + `orcie-${v}-${p}` }));
    const sums = Object.fromEntries(PLATFORMS.slice(1).map((p) => [`orcie-${v}-${p}`, "a".repeat(64)]));
    const f = s.filesOf({ tag_name: `v${v}`, assets }, sums);
    expect(f.binaries.map((b) => [b.id, b.file?.sha256 !== undefined])).toEqual([["darwin-arm64", false], ["darwin-x64", true], ["linux-x64", true], ["linux-arm64", true]]);
    const page = read("site/index.html");
    for (const p of PLATFORMS) expect(page).toMatch(new RegExp(`orcie-\\d+\\.\\d+\\.\\d+-${p}"?[^]*?sha256`));
    expect(read("scripts/install.sh")).toMatch(/Darwin\) plat=darwin/);
  });

  it("3. first run is `orcie setup`, which starts the engine and its VM (Colima, sized from the Mac)", async () => {
    const { io, ran } = mac(["/opt/homebrew/bin/docker", "/opt/homebrew/bin/colima"], true);
    expect(await ensureEngine(io, "setup")).toMatchObject({ ok: true, how: "colima", size: { diskGiB: 60 } });
    expect(ran.some((c) => c[0]!.endsWith("colima") && c[1] === "start")).toBe(true);
    expect(read("packages/server/src/cli/ops.ts")).toMatch(/export async function setup[^]*?ensureEngine\(engineIo\(d/);
  });

  it.fails("3b. gap: setup offers the optional cloud link (today it never mentions the cloud; Connect is only on the page)", () => {
    const ops = read("packages/server/src/cli/ops.ts");
    const body = ops.slice(ops.indexOf("export async function setup("), ops.indexOf("export async function awaitServer("));
    expect(body.length).toBeGreaterThan(1000);
    expect(body).toMatch(/cloud/i);
  });

  it("4. the release job attaches the binaries to the GitHub release, and the download section is written from the latest one", () => {
    const job = read("scripts/release-brew.sh");
    expect(job).toMatch(/gh release create "v\$ver"[^\n]*--latest[^]*?"\$\{bin_files\[@\]\}"/);
    expect(job).toMatch(/tools\/release-site\.sh/);
    expect(read("tools/release-site.sh")).toMatch(/site-downloads\.mjs/);
    expect(read("tools/site-downloads.mjs")).toMatch(/repos\/\$\{REPO\}\/releases\/latest/);
  });

  it.fails("5. gap (acceptance): a fresh Mac with no Homebrew gets a running engine from `orcie setup` (today: \"Install Homebrew first\" or \"brew reinstall\")", async () => {
    for (const cask of [false, true]) {
      const { io } = mac([], cask);
      const r = await ensureEngine(io, "setup");
      expect(r.ok ? "" : r.fix).not.toMatch(/brew/i);
      expect(r.ok).toBe(true);
    }
  });
});
