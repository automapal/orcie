// [automapal-orcie-be-3] #1470 item 3: the weekly cleanup of an agent's disk, one test per rule, and the 85% line.
// The rules run against a real `find` and `git` in a temp folder that stands in for the container's /data.
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  CACHE_DIRS, CLEANUP_EVERY_MS, EMPTY_STATE, MAX_REPOS, cleanAgentDisk, createDiskCleanup, diskPercent, parseFind, parseState, pickDeletes,
  type CleanupState, type DiskCleanupDeps,
} from "../../src/domain/disk-cleanup.js";

let root: string;
const at = (p: string) => join(root, p);
const mk = (p: string, file = "x") => { mkdirSync(at(p), { recursive: true }); writeFileSync(join(at(p), file), "bytes"); };
const git = (repo: string, ...args: string[]) => execFileSync("git", ["-C", at(repo), ...args], { stdio: "pipe" });
function repo(p: string, ignore = "dist/\ncoverage/\ntest-results/\nplaywright-report/\n") {
  mkdirSync(at(p), { recursive: true });
  git(p, "init", "-q");
  writeFileSync(join(at(p), ".gitignore"), ignore);
  writeFileSync(join(at(p), "README"), "hi");
  git(p, "add", "-A");
  git(p, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "init");
}
/** Runs argv on this machine with /data standing for the temp root, and maps the paths back in the answer. */
const exec = async (argv: readonly string[]) => {
  const map = (s: string) => (s === "/data" || s.startsWith("/data/") ? root + s.slice(5) : s);
  const r = spawnSync(argv[0]!, argv.slice(1).map(map), { encoding: "utf8" });
  const back = (s: string) => s.split(root).join("/data");
  return { code: r.status ?? 1, stdout: back(r.stdout ?? ""), stderr: r.stderr ?? "" };
};

beforeEach(() => { root = mkdtempSync(join(tmpdir(), "orcie-diskclean-")); });
afterEach(() => { rmSync(root, { recursive: true, force: true }); });

describe("cleanAgentDisk: what goes and what stays", () => {
  it("drops the npm and pip caches", async () => {
    mk(".npm/_cacache/content"); mk(".npm/_logs"); mk(".cache/pip/http");
    mk(".npm/keep"); // .npm itself and the rest of it stay
    const removed = await cleanAgentDisk(exec);
    expect(removed).toEqual(expect.arrayContaining([...CACHE_DIRS]));
    expect(existsSync(at(".npm/_cacache"))).toBe(false);
    expect(existsSync(at(".npm/_logs"))).toBe(false);
    expect(existsSync(at(".cache/pip"))).toBe(false);
    expect(existsSync(at(".npm/keep/x"))).toBe(true);
  });

  it("removes ignored build and test output in a clean checkout", async () => {
    repo("work/app");
    mk("work/app/dist"); mk("work/app/coverage"); mk("work/app/test-results"); mk("work/app/playwright-report"); mk("work/app/src");
    git("work/app", "add", "-A"); git("work/app", "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "src");
    await cleanAgentDisk(exec);
    for (const d of ["dist", "coverage", "test-results", "playwright-report"]) expect(existsSync(at(`work/app/${d}`)), d).toBe(false);
    expect(existsSync(at("work/app/src/x"))).toBe(true);
    expect(git("work/app", "status", "--porcelain").toString()).toBe("");
  });

  it("never touches a checkout with uncommitted work", async () => {
    repo("work/app");
    mk("work/app/dist");
    writeFileSync(at("work/app/README"), "edited");
    await cleanAgentDisk(exec);
    expect(existsSync(at("work/app/dist/x"))).toBe(true);
  });

  it("an untracked file counts as uncommitted work", async () => {
    repo("work/app");
    mk("work/app/dist");
    writeFileSync(at("work/app/notes.txt"), "new");
    await cleanAgentDisk(exec);
    expect(existsSync(at("work/app/dist/x"))).toBe(true);
  });

  it("never touches memory: a folder named memory, or the providers' homes", async () => {
    repo("work/app", "dist/\nmemory/\n");
    mk("work/app/memory/dist");
    mk(".claude/projects/p/memory"); mk(".claude/dist"); mk(".codex/coverage");
    await cleanAgentDisk(exec);
    expect(existsSync(at("work/app/memory/dist/x"))).toBe(true);
    expect(existsSync(at(".claude/dist/x"))).toBe(true);
    expect(existsSync(at(".codex/coverage/x"))).toBe(true);
  });

  it("keeps an output folder git does not ignore (it is committed)", async () => {
    repo("work/app", "coverage/\n");
    mk("work/app/dist");
    git("work/app", "add", "-A"); git("work/app", "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "dist");
    await cleanAgentDisk(exec);
    expect(existsSync(at("work/app/dist/x"))).toBe(true);
  });

  // QA #1470 [automapal-orcie-be-2]: the gaps found after PR 1562 merged; each failed before the fix.
  it("keeps an output folder that holds a folder named memory (memory is never removed, nor what holds it)", async () => {
    repo("work/app");
    mk("work/app/dist/memory", "note.md"); mk("work/app/coverage/.claude/projects/p/memory", "m.md");
    await cleanAgentDisk(exec);
    expect(existsSync(at("work/app/dist/memory/note.md"))).toBe(true);
    expect(existsSync(at("work/app/coverage/.claude/projects/p/memory/m.md"))).toBe(true);
  });

  it("an untracked file counts as uncommitted work even when the config hides untracked files", async () => {
    repo("work/app");
    git("work/app", "config", "status.showUntrackedFiles", "no");
    mk("work/app/dist");
    writeFileSync(at("work/app/new.txt"), "new");
    await cleanAgentDisk(exec);
    expect(existsSync(at("work/app/dist/x"))).toBe(true);
  });

  it("keeps an output folder with a checkout inside a node_modules in it (that checkout is never looked at)", async () => {
    repo("work/app");
    repo("work/app/dist/node_modules/dep");
    writeFileSync(at("work/app/dist/node_modules/dep/wip.txt"), "uncommitted");
    await cleanAgentDisk(exec);
    expect(existsSync(at("work/app/dist/node_modules/dep/wip.txt"))).toBe(true);
  });

  it("keeps an ignored folder that holds a force-added file", async () => {
    repo("work/app");
    mk("work/app/dist");
    git("work/app", "add", "-f", "dist/x"); git("work/app", "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "dist");
    await cleanAgentDisk(exec);
    expect(existsSync(at("work/app/dist/x"))).toBe(true);
  });

  it("keeps output outside any checkout (it may be the only copy)", async () => {
    mk("scratch/dist"); mk("files/coverage"); mk("downloads/build");
    await cleanAgentDisk(exec);
    expect(existsSync(at("scratch/dist/x"))).toBe(true);
    expect(existsSync(at("files/coverage/x"))).toBe(true);
    expect(existsSync(at("downloads/build/x"))).toBe(true);
  });

  it("keeps an output folder with another checkout inside it", async () => {
    repo("work/app", "build/\n");
    repo("work/app/build/inner");
    await cleanAgentDisk(exec);
    expect(existsSync(at("work/app/build/inner/README"))).toBe(true);
  });

  it("judges each output by its own checkout (a dirty inner one, a clean outer one)", async () => {
    repo("work/outer", "inner/\ndist/\n");
    mk("work/outer/dist");
    repo("work/outer/inner");
    mk("work/outer/inner/dist");
    writeFileSync(at("work/outer/inner/README"), "edited");
    await cleanAgentDisk(exec);
    expect(existsSync(at("work/outer/dist"))).toBe(false);
    expect(existsSync(at("work/outer/inner/dist/x"))).toBe(true);
  });

  it("does not follow node_modules", async () => {
    repo("work/app", "node_modules/\ndist/\n");
    mk("work/app/node_modules/pkg/dist");
    await cleanAgentDisk(exec);
    expect(existsSync(at("work/app/node_modules/pkg/dist/x"))).toBe(true);
  });
});

describe("pickDeletes (pure)", () => {
  it("drops unsafe paths find might print", () => {
    const repos = ["/data/r"], outputs = ["/data/r/../x/dist", "/data/r/a\nb", "/etc/dist"];
    const facts = new Map([["/data/r", { dirty: false, ignored: new Set(outputs) }]]);
    expect(pickDeletes({ repos, outputs }, facts)).toEqual([...CACHE_DIRS]);
  });

  it("find prints memory and node_modules (as held) before pruning them; an output holding one is kept, its neighbours go", () => {
    const found = parseFind(["/data/r/.git", "/data/r/dist", "/data/r/dist/memory", "/data/r/build", "/data/r/build/node_modules", "/data/r/coverage", "/data/r/memory"].join("\0"));
    expect(found.held).toEqual(["/data/r/dist/memory", "/data/r/build/node_modules", "/data/r/memory"]);
    const facts = new Map([["/data/r", { dirty: false, ignored: new Set(["/data/r/dist", "/data/r/build", "/data/r/coverage"]) }]]);
    expect(pickDeletes(found, facts)).toEqual([...CACHE_DIRS, "/data/r/coverage"]);
  });

  it("an output inside one that goes is not named again", () => {
    const found = parseFind(["/data/r/.git", "/data/r/build", "/data/r/build/dist"].join("\0"));
    const facts = new Map([["/data/r", { dirty: false, ignored: new Set(["/data/r/build", "/data/r/build/dist"]) }]]);
    expect(pickDeletes(found, facts)).toEqual([...CACHE_DIRS, "/data/r/build"]);
  });

  it("an output in a checkout past MAX_REPOS is kept, not credited to the clean outer checkout that ignores its folder", () => {
    const many = Array.from({ length: MAX_REPOS }, (_, i) => `/data/r${i}`);
    const found = parseFind([...many, "/data/a", "/data/a/sub"].map((r) => r + "/.git").concat("/data/a/sub/dist", "/data/a/dist").join("\0"));
    expect(found.repos).toHaveLength(MAX_REPOS + 2); // every checkout is kept for matching
    // Only the outer /data/a was checked (clean, and it ignores sub/ and so sub/dist); /data/a/sub was not.
    const facts = new Map([["/data/a", { dirty: false, ignored: new Set(["/data/a/sub/dist", "/data/a/dist"]) }]]);
    expect(pickDeletes(found, facts)).toEqual([...CACHE_DIRS, "/data/a/dist"]);
  });

  it("cleanAgentDisk runs git in at most MAX_REPOS checkouts", async () => {
    const repos = Array.from({ length: MAX_REPOS + 5 }, (_, i) => `/data/r${i}`);
    const gitIn = new Set<string>();
    const fake = async (argv: readonly string[]) => {
      if (argv.includes("find")) return { code: 0, stdout: repos.flatMap((r) => [r + "/.git", r + "/dist"]).join("\0"), stderr: "" };
      if (argv.includes("git")) { gitIn.add(argv[argv.indexOf("-C") + 1]!); return { code: 0, stdout: "", stderr: "" }; }
      return { code: 0, stdout: "", stderr: "" };
    };
    const removed = await cleanAgentDisk(fake);
    expect(gitIn.size).toBe(MAX_REPOS);
    expect(removed).toEqual([...CACHE_DIRS]); // check-ignore printed nothing: nothing ignored, nothing goes
  });
});

describe("diskPercent and the saved state", () => {
  it("reads only both numbers, and a broken state file is empty", () => {
    expect(diskPercent({ diskGb: 20, diskUsedGb: 17.4 })).toBe(87);
    expect(diskPercent({ diskGb: 20, diskUsedGb: undefined })).toBeUndefined();
    expect(diskPercent(undefined)).toBeUndefined();
    expect(parseState("nope")).toEqual(EMPTY_STATE);
    expect(parseState({ cleanedAt: { a: 5, b: "x" }, warned: ["a", 3] })).toEqual({ cleanedAt: { a: 5 }, warned: ["a"] });
  });
});

describe("createDiskCleanup: when it runs and when it tells the owner", () => {
  let state: CleanupState; let now: number; let used: Record<string, number>; let busy: Set<string>; let cleaned: string[]; let notices: [string, number][];
  const make = (o: Partial<DiskCleanupDeps> = {}) => createDiskCleanup({
    enabled: true,
    agents: () => [{ id: "a1", name: "Ann" }],
    busy: (id) => busy.has(id),
    // Each cleanup frees 1 GB.
    clean: async (id) => { cleaned.push(id); used[id] = Math.max(0, (used[id] ?? 0) - 1); return [...CACHE_DIRS]; },
    space: async (id) => ({ diskGb: 20, diskUsedGb: used[id] }),
    load: () => state, save: (s) => { state = s; }, now: () => now,
    onFull: (id, p) => notices.push([id, p]),
    ...o,
  });
  beforeEach(() => { state = EMPTY_STATE; now = 1_000_000_000_000; used = { a1: 4 }; busy = new Set(); cleaned = []; notices = []; });

  it("cleans once a week, not more", async () => {
    const c = make();
    await c.tick(); expect(cleaned).toEqual(["a1"]);
    now += CLEANUP_EVERY_MS - 1; await c.tick(); expect(cleaned).toEqual(["a1"]);
    now += 1; await c.tick(); expect(cleaned).toEqual(["a1", "a1"]);
  });

  it("waits while the agent is busy, and skips a stopped container", async () => {
    busy.add("a1");
    await make().tick(); expect(cleaned).toEqual([]);
    busy.clear();
    const stopped = make({ clean: async () => undefined }); await stopped.tick(); await stopped.tick(); // not recorded: tried again
    await make().tick(); expect(cleaned).toEqual(["a1"]);
  });

  it("does nothing to the disk when the owner turned it off", async () => {
    const c = make({ enabled: false });
    await c.tick(); now += 2 * CLEANUP_EVERY_MS; await c.tick();
    expect(cleaned).toEqual([]);
  });

  it("past 85% it cleans first, then tells the owner once per crossing, and the doctor sees it", async () => {
    state = { cleanedAt: { a1: now - 1 }, warned: [] }; // cleaned just now: no early cleanup yet
    used.a1 = 18; // 90%
    const c = make();
    await c.tick();
    expect(notices).toEqual([["a1", 90]]);
    expect(c.full()).toEqual([{ id: "a1", percent: 90 }]);
    await c.tick(); expect(notices).toHaveLength(1); // told once
    now += 24 * 60 * 60 * 1000; await c.tick(); // a day on: an early cleanup (90% -> 85%, not past the line)
    expect(cleaned).toEqual(["a1"]);
    expect(c.full()).toEqual([]);
    used.a1 = 15; await c.tick(); // 75%: under 80, the next crossing is news again
    used.a1 = 19; await c.tick();
    expect(notices).toEqual([["a1", 90], ["a1", 95]]);
  });

  it("still tells the owner when the cleanup is off", async () => {
    used.a1 = 18;
    await make({ enabled: false }).tick();
    expect(notices).toEqual([["a1", 90]]);
    expect(cleaned).toEqual([]); // past the line, still no early cleanup while off
    now += 2 * CLEANUP_EVERY_MS; await make({ enabled: false }).tick();
    expect(cleaned).toEqual([]);
  });

  it("no disk limit: no line, no notice", async () => {
    await make({ space: async () => undefined }).tick();
    expect(notices).toEqual([]);
    expect(cleaned).toEqual(["a1"]);
  });
});
