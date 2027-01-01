// #1470 acceptance audit [automapal-orcie-fe-3]: one test per box of issue 1470 (agent disks: 40 GB and a weekly cleanup), on main
// as it stands. A box main meets is a plain test; a box it misses is `it.fails` with its reason. Item 1 and the resize in item 2
// are one-time steps on the owner's machine: what the repo can show is that the code does the same safe deletes and offers the
// 40 GB size; the run itself is not in the repo. The cleanup rules run against a real `find` and `git` in a temp folder standing
// in for the container's /data, as in test/agent/disk-cleanup.test.ts.
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  CACHE_DIRS, CLEANUP_EVERY_MS, DISK_FULL_PERCENT, EMPTY_STATE, cleanAgentDisk, createDiskCleanup, type CleanupState, type DiskCleanupDeps,
} from "../../src/domain/disk-cleanup.js";
import { agentDisksCheck } from "../../src/domain/doctor.js";
import { checkResourceChange } from "../../src/domain/resources.js";
import { diskCleanupCommand, readSettings, type Deps } from "../../src/cli/ops.js";

const ROOT = join(import.meta.dirname, "../../../..");
const src = (p: string) => readFileSync(join(ROOT, "packages/server", p), "utf8");

let root: string;
const at = (p: string) => join(root, p);
const mk = (p: string) => { mkdirSync(at(p), { recursive: true }); writeFileSync(join(at(p), "x"), "bytes"); };
const git = (repo: string, ...args: string[]) => execFileSync("git", ["-C", at(repo), ...args], { stdio: "pipe" });
function repo(p: string) {
  mkdirSync(at(p), { recursive: true });
  git(p, "init", "-q");
  writeFileSync(join(at(p), ".gitignore"), "test-results/\nplaywright-report/\ncoverage/\ndist/\n");
  writeFileSync(join(at(p), "README"), "hi");
  git(p, "add", "-A");
  git(p, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "init");
}
/** argv run here with /data standing for the temp root; paths mapped back in the answer. */
const exec = async (argv: readonly string[]) => {
  const map = (s: string) => (s === "/data" || s.startsWith("/data/") ? root + s.slice(5) : s);
  const r = spawnSync(argv[0]!, argv.slice(1).map(map), { encoding: "utf8" });
  return { code: r.status ?? 1, stdout: (r.stdout ?? "").split(root).join("/data"), stderr: r.stderr ?? "" };
};
beforeEach(() => { root = mkdtempSync(join(tmpdir(), "orcie-d1470-")); });
afterEach(() => { rmSync(root, { recursive: true, force: true }); });

/** A cleanup over one agent on a 20 GB disk with `used` GB in use and a clock; records cleanups and notices. */
function world(o: Partial<DiskCleanupDeps> = {}) {
  const w = { state: EMPTY_STATE as CleanupState, now: 1_000_000_000_000, used: 4, cleaned: 0, notices: [] as number[] };
  const c = createDiskCleanup({
    enabled: true, agents: () => [{ id: "a1", name: "Ann" }], busy: () => false,
    clean: async () => { w.cleaned++; return [...CACHE_DIRS]; },
    space: async () => ({ diskGb: 20, diskUsedGb: w.used }),
    load: () => w.state, save: (s) => { w.state = s; }, now: () => w.now, onFull: (_id, p) => w.notices.push(p), ...o,
  });
  return { w, c };
}

describe("#1470 acceptance audit", () => {
  it("1. the safe deletes: npm and pip caches, test-results, playwright-report, coverage; never a checkout with uncommitted work, nor memory", async () => {
    for (const c of ["/data/.npm/_cacache", "/data/.cache/pip"]) { expect(CACHE_DIRS).toContain(c); mk(c.slice(6)); }
    repo("work/clean");
    for (const o of ["test-results", "playwright-report", "coverage", "dist"]) mk(`work/clean/${o}`);
    repo("work/dirty"); mk("work/dirty/coverage"); writeFileSync(at("work/dirty/README"), "edited");
    repo("work/new"); mk("work/new/test-results"); writeFileSync(at("work/new/draft.md"), "not yet added");
    mk(".claude/projects/p/memory"); mk("notes/memory");
    const removed = await cleanAgentDisk(exec);
    for (const o of ["test-results", "playwright-report", "coverage", "dist"]) expect(existsSync(at(`work/clean/${o}`)), o).toBe(false);
    expect(existsSync(at(".npm/_cacache"))).toBe(false);
    expect(existsSync(at(".cache/pip"))).toBe(false);
    expect(existsSync(at("work/dirty/coverage"))).toBe(true);
    expect(existsSync(at("work/new/test-results"))).toBe(true); // an untracked file is uncommitted work too
    expect(existsSync(at(".claude/projects/p/memory/x"))).toBe(true);
    expect(existsSync(at("notes/memory/x"))).toBe(true);
    expect(removed.every((p) => !p.includes("memory") && !p.startsWith("/data/work/dirty"))).toBe(true);
    expect(git("work/clean", "status", "--porcelain").toString()).toBe("");
  });

  // Item 1 also prunes docker images no agent uses and the builder cache. The weekly cleanup runs inside each agent's container,
  // so it never does either; if item 3's "the same safe deletes" is meant to include them, this is the gap.
  it.fails("1b. the weekly cleanup also prunes unused docker images and the builder cache (gap: nothing in the server does)", () => {
    const code = [src("src/domain/disk-cleanup.ts"), src("src/adapters/http/server.ts"), src("src/domain/agent-containers.ts")].join("\n");
    expect(code).toMatch(/image prune|builder prune/);
  });

  it("2. an agent's /data can grow to 40 GB, sparse and live", () => {
    expect(checkResourceChange({ diskGb: 40 }, { cpus: 8, memoryMb: 16384 }, [])).toEqual({ ok: true, value: { diskGb: 40 } });
    const disks = src("src/adapters/agent-disks.ts");
    expect(disks).toMatch(/ftruncateSync\(fd, bytes\)/); // a sparse file: no blocks taken until written
    expect(disks).not.toMatch(/fallocate/);
    expect(disks).toMatch(/resize2fs grows it online/);
    // The route grows before anything stops (test/runtime/disk-size.test.ts "grows live").
    expect(src("src/domain/agent-containers.ts")).toMatch(/if \(gb >= dataGbOf\(agentId\)\) \{ await opts\.runtime\.resizeDisk!/);
  });

  it("3a. the cleanup is weekly and automatic: once a week, not more, from a server timer with a first look soon after start", async () => {
    expect(CLEANUP_EVERY_MS).toBe(7 * 24 * 60 * 60 * 1000);
    const { w, c } = world();
    await c.tick(); expect(w.cleaned).toBe(1);
    w.now += CLEANUP_EVERY_MS - 1; await c.tick(); expect(w.cleaned).toBe(1);
    w.now += 1; await c.tick(); expect(w.cleaned).toBe(2);
    const server = src("src/adapters/http/server.ts");
    expect(server).toMatch(/setInterval\(\(\) => \{ void diskCleanup\.tick\(\); \}, CHECK_EVERY_MS\)/);
    expect(server).toMatch(/setTimeout\(\(\) => \{ void diskCleanup\.tick\(\); \}, opts\.diskCheckFirstMs \?\? 60_000\)/);
  });

  it("3b. past 85%: a doctor row and one notice per crossing, not at 85% itself", async () => {
    expect(DISK_FULL_PERCENT).toBe(85);
    const at85 = world(); at85.w.used = 17; await at85.c.tick();
    expect([at85.w.notices, at85.c.full()]).toEqual([[], []]);
    const { w, c } = world({ clean: async () => [] }); w.used = 17.4; // 87%
    await c.tick(); await c.tick();
    expect(w.notices).toEqual([87]);
    expect(c.full()).toEqual([{ id: "a1", percent: 87 }]);
    expect(agentDisksCheck([{ name: "Ann", percent: 87 }])).toMatchObject({ code: "agent-disks.full", level: "warn", detail: "past 85% full: Ann (87%)" });
    expect(agentDisksCheck([])).toMatchObject({ code: "agent-disks.ok", level: "ok" });
    // The server feeds full() to the doctor and posts the notice in the agent's DM (test/runtime/disk-cleanup-server.test.ts).
    const server = src("src/adapters/http/server.ts");
    expect(server).toMatch(/agentDisks: \{ full: diskCleanup\.full\(\)/);
    expect(server).toMatch(/onFull: \(id, percent\) => \{[\s\S]{0,400}conversationId: a\.dmId/);
  });

  it("3c. every cleanup rule has its own unit test", () => {
    const titles = [...src("test/agent/disk-cleanup.test.ts").matchAll(/\bit\("([^"]+)"/g)].map((m) => m[1]!);
    const rules: Array<[string, RegExp]> = [
      ["caches", /npm and pip caches/], ["ignored output in a clean checkout", /removes ignored build and test output/],
      ["uncommitted work", /never touches a checkout with uncommitted work/], ["untracked files", /untracked file counts as uncommitted/],
      ["memory", /never touches memory/], ["committed output", /does not ignore/], ["memory inside output", /holds a folder named memory/],
      ["force-added file", /force-added/], ["outside a checkout", /outside any checkout/], ["nested checkout", /another checkout inside/],
      ["own checkout", /judges each output by its own checkout/], ["node_modules", /node_modules/], ["weekly", /once a week/],
      ["busy or stopped", /busy/], ["switch off", /turned it off/], ["85% line", /past 85%/],
    ];
    for (const [rule, t] of rules) expect(titles.some((x) => t.test(x)), rule).toBe(true);
  });

  it("3d. the owner's setting turns it off: `orcie disk-cleanup off` reaches the server, which then removes nothing", async () => {
    const dataDir = join(root, "data"); mkdirSync(dataDir);
    writeFileSync(join(dataDir, "settings.json"), JSON.stringify({ version: 1, port: 8089, mode: "fake", image: "orcie-agent:1", model: "m" }));
    const out: string[] = [];
    const deps = { root, dataDir, workspaceId: "default", log: (l: string) => out.push(l) } as unknown as Deps;
    expect(diskCleanupCommand(deps, ["off"])).toBe(0);
    expect(readSettings(deps)?.diskCleanup).toBe(false);
    expect(src("src/cli/ops.ts")).toMatch(/s\.diskCleanup === false \? \{ ORCIE_DISK_CLEANUP: "off" \}/);
    expect(src("src/main.ts")).toMatch(/env\["ORCIE_DISK_CLEANUP"\] === "off" \? \{ diskCleanup: false \}/);
    expect(src("src/adapters/http/server.ts")).toMatch(/enabled: opts\.diskCleanup !== false/);
    const { w, c } = world({ enabled: false }); w.used = 19;
    await c.tick(); w.now += 2 * CLEANUP_EVERY_MS; await c.tick();
    expect(w.cleaned).toBe(0);
    expect(w.notices).toEqual([95]); // still told
  });
});
