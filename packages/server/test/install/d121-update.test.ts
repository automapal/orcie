// D121: `orcie update` and the daily update line.
import { describe, expect, it } from "vitest";
import { currentVersion, waitHealthy, installKind, newer, npmPrefixOf, parseCache, update, updateNotice, validVersion, CHECK_EVERY_MS, type UpdateCache, type UpdateDeps } from "../../src/cli/update.js";
import { npmCommand } from "../../src/cli/update-npm.js";

const NPM_ROOT = "/opt/n/lib/node_modules/@automapal/orcie";

function deps(o: Partial<UpdateDeps> & { latestV?: string | undefined; installRc?: number; isRunning?: boolean; health?: boolean[]; restartRc?: number } = {}) {
  const lines: string[] = [], installs: Array<[string, string]> = [], caches: UpdateCache[] = [];
  let restarts = 0, brews = 0;
  const health = [...(o.health ?? [true])];
  const d: UpdateDeps = {
    kind: "npm", root: NPM_ROOT, platform: "linux", current: "0.1.5",
    latest: async () => ("latestV" in o ? o.latestV : "0.1.6"),
    install: async (p, v) => { installs.push([p, v]); return o.installRc ?? 0; },
    running: async () => o.isRunning ?? false,
    restart: async () => { restarts++; return o.restartRc ?? 0; },
    healthy: async () => health.shift() ?? false,
    brewUpgrade: async () => { brews++; return 0; },
    writeCache: (c) => caches.push(c), now: () => 1000, log: (l) => lines.push(l),
    ...o,
  };
  return { d, lines, installs, caches, restarts: () => restarts, brews: () => brews };
}

describe("D121 orcie update", () => {
  it("installs the newer version into the same prefix, keeps the answer, restarts a running server", async () => {
    const t = deps({ isRunning: true });
    expect(await update(t.d)).toBe(0);
    expect(t.installs).toEqual([["/opt/n", "0.1.6"]]);
    expect(t.caches).toEqual([{ checkedAt: 1000, latest: "0.1.6" }]);
    expect(t.restarts()).toBe(1);
  });
  it("puts the previous version back when the new one doesn't come up", async () => {
    const t = deps({ isRunning: true, health: [false, true] });
    expect(await update(t.d)).toBe(1);
    expect(t.installs).toEqual([["/opt/n", "0.1.6"], ["/opt/n", "0.1.5"]]);
    expect(t.restarts()).toBe(2);
    expect(t.lines.join("\n")).toContain("0.1.5 is running again");
  });
  it("says so when the previous version doesn't come up either", async () => {
    const t = deps({ isRunning: true, health: [false, false] });
    expect(await update(t.d)).toBe(1);
    expect(t.lines.join("\n")).toContain("did not start either");
  });
  it("can't put back an unknown previous version", async () => {
    const t = deps({ isRunning: true, current: undefined, health: [false] });
    expect(await update(t.d)).toBe(1);
    expect(t.installs).toEqual([["/opt/n", "0.1.6"]]);
  });
  it("a restart held back by working agents keeps the old server up and puts nothing back", async () => {
    const t = deps({ isRunning: true, restartRc: 1, health: [true] });
    expect(await update(t.d)).toBe(1);
    expect(t.installs).toEqual([["/opt/n", "0.1.6"]]);
    expect(t.lines.join("\n")).toContain("Run `orcie restart` when the agents are done");
  });
  it("does not restart a server that isn't running", async () => {
    const t = deps();
    expect(await update(t.d)).toBe(0);
    expect(t.restarts()).toBe(0);
  });
  it("--check reports and installs nothing", async () => {
    const t = deps();
    expect(await update(t.d, { check: true })).toBe(0);
    expect(t.installs).toEqual([]);
    expect(t.lines.join("\n")).toContain("Orcie 0.1.6 is available (this is 0.1.5)");
  });
  it("does nothing when the registry's version is not newer", async () => {
    for (const v of ["0.1.5", "0.1.4", "0.0.99"]) {
      const t = deps({ latestV: v });
      expect(await update(t.d)).toBe(0);
      expect(t.installs).toEqual([]);
      expect(t.lines.join("\n")).toContain("is the newest version");
    }
  });
  it("fails without installing when the registry can't be read", async () => {
    const t = deps({ latestV: undefined });
    expect(await update(t.d)).toBe(1);
    expect(t.installs).toEqual([]);
  });
  it("a failed npm install is reported, nothing restarts", async () => {
    const t = deps({ installRc: 3, isRunning: true });
    expect(await update(t.d)).toBe(3);
    expect(t.restarts()).toBe(0);
    expect(t.lines.join("\n")).toContain("0.1.5 is unchanged");
  });
  it("refuses an npm copy that isn't a global install", async () => {
    const t = deps({ root: "/work/app/node_modules/orcie-x" });
    expect(await update(t.d)).toBe(1);
    expect(t.installs).toEqual([]);
  });
  it("other installs get the command that updates them, and nothing runs", async () => {
    for (const [kind, text] of [["server", "sudo orcie upgrade"], ["clone", "git pull"], ["release", "install command again"]] as const) {
      const t = deps({ kind });
      expect(await update(t.d)).toBe(1);
      expect(await update(t.d, { check: true })).toBe(0);
      expect(t.installs).toEqual([]);
      expect(t.lines[0]).toContain(text);
    }
  });
});

describe("D121 the health check after a restart", () => {
  const run = (answers: boolean[], o?: { tries?: number }) => { const a = [...answers]; return waitHealthy(async () => a.shift() ?? false, async () => {}, o); };
  it("needs three healthy answers in a row", async () => {
    expect(await run([true, true, true])).toBe(true);
    expect(await run([false, true, true, true])).toBe(true);
  });
  it("a server that answers and then crashes doesn't pass", async () => {
    expect(await run([true, true, false, false, false, false], { tries: 6 })).toBe(false);
    expect(await run([true, false, true, false, true, false], { tries: 6 })).toBe(false);
  });
  it("gives up after its polls", async () => {
    expect(await run([], { tries: 5 })).toBe(false);
  });
});

describe("D121 orcie update on a Homebrew install", () => {
  it("runs brew upgrade, and --check only says it would", async () => {
    const t = deps({ kind: "brew" });
    expect(await update(t.d, { check: true })).toBe(0);
    expect(t.brews()).toBe(0);
    expect(await update(t.d)).toBe(0);
    expect(t.brews()).toBe(1);
    expect(t.installs).toEqual([]);
  });
});

describe("D121 versions, kinds and prefixes", () => {
  it("compares x.y.z numerically", () => {
    expect(newer("0.1.10", "0.1.9")).toBe(true);
    expect(newer("1.0.0", "0.99.99")).toBe(true);
    expect(newer("0.1.9", "0.1.10")).toBe(false);
    expect(newer("0.1.9", "0.1.9")).toBe(false);
  });
  it("accepts only plain x.y.z", () => {
    for (const v of ["0.1.2", "10.0.0"]) expect(validVersion(v)).toBe(true);
    for (const v of ["0.1", "01.2.3", "1.2.3-beta", "1.2.3 && x", " 1.2.3", 1, undefined]) expect(validVersion(v)).toBe(false);
  });
  it("finds the global prefix on POSIX and Windows", () => {
    expect(npmPrefixOf(NPM_ROOT, "darwin")).toBe("/opt/n");
    expect(npmPrefixOf("/opt/n/node_modules/@automapal/orcie", "linux")).toBeUndefined();
    expect(npmPrefixOf("/opt/n/lib/node_modules/other", "linux")).toBeUndefined();
    expect(npmPrefixOf("/opt/n/lib/node_modules/orcie", "linux")).toBeUndefined();
    expect(npmPrefixOf("/opt/n/lib/node_modules/@other/orcie", "linux")).toBeUndefined();
    expect(npmPrefixOf("C:\\Users\\x\\AppData\\Roaming\\npm\\node_modules\\@automapal\\orcie".replaceAll("\\", "/"), "win32")).toBe("C:/Users/x/AppData/Roaming/npm");
  });
  it("tells the kinds of install apart", () => {
    const probe = (files: Record<string, string>, root = "/r", serverEnv = "/etc/orcie/orcie.env") =>
      installKind({ root, serverEnv, exists: (p) => p in files, read: (p) => files[p] });
    expect(probe({})).toBe("clone");
    expect(probe({ "/r/RELEASE": "0.1.0\n", "/r/package.json": '{"name":"@automapal/orcie"}' })).toBe("npm");
    expect(probe({ "/r/RELEASE": "0.1.0\n", "/r/package.json": '{"name":"orcie"}' })).toBe("release"); // the unscoped name was never published
    expect(probe({ "/r/RELEASE": "0.1.0\n", "/r/package.json": '{"name":"@orcie/x"}' })).toBe("release");
    const cask = "/opt/homebrew/Caskroom/orcie/0.1.0/orcie";
    expect(probe({ [`${cask}/RELEASE`]: "0.1.0\n" }, cask)).toBe("brew");
    expect(probe({ "/r/RELEASE": "0.1.0\n" })).toBe("release");
    expect(probe({ "/etc/orcie/orcie.env": "", "/r/RELEASE": "0.1.0\n", "/r/package.json": '{"name":"@automapal/orcie"}' })).toBe("server");
  });
  it("reads the version from RELEASE's first line only when it is x.y.z", () => {
    expect(currentVersion((p) => (p === "/r/RELEASE" ? "0.1.4\nabc1234\n" : undefined), "/r")).toBe("0.1.4");
    expect(currentVersion(() => "dev\n", "/r")).toBeUndefined();
    expect(currentVersion(() => undefined, "/r")).toBeUndefined();
  });
  it("runs the npm next to this Node, and on Windows only through the shell", () => {
    expect(npmCommand("/opt/n/bin/node", "linux", () => true)).toEqual({ cmd: "/opt/n/bin/npm", shell: false });
    expect(npmCommand("/opt/n/bin/node", "linux", () => false)).toEqual({ cmd: "npm", shell: false });
    expect(npmCommand("C:/n/node.exe", "win32", () => false)).toEqual({ cmd: "npm.cmd", shell: true });
  });
});

describe("D121 the daily update line", () => {
  const notice = (o: { kind?: "npm" | "brew"; cache?: UpdateCache | undefined; disabled?: boolean; current?: string | undefined; now?: number }) => {
    const lines: string[] = []; let refreshed = 0;
    updateNotice({
      kind: o.kind ?? "npm", current: "current" in o ? o.current : "0.1.5", disabled: o.disabled ?? false, cache: o.cache,
      now: () => o.now ?? CHECK_EVERY_MS * 10, refresh: () => { refreshed++; }, log: (l) => lines.push(l),
    });
    return { lines, refreshed };
  };
  const fresh = (latest: string) => ({ checkedAt: CHECK_EVERY_MS * 10 - 1000, latest });
  it("prints one line from a fresh cache naming a newer version, and doesn't refresh", () => {
    const r = notice({ cache: fresh("0.1.7") });
    expect(r.lines).toEqual(["Orcie 0.1.7 is available (this is 0.1.5). Update with: orcie update"]);
    expect(r.refreshed).toBe(0);
  });
  it("is silent when up to date", () => {
    expect(notice({ cache: fresh("0.1.5") }).lines).toEqual([]);
  });
  it("refreshes when there is no cache, a day-old one, or one from the future", () => {
    expect(notice({ cache: undefined }).refreshed).toBe(1);
    expect(notice({ cache: { checkedAt: CHECK_EVERY_MS * 9, latest: "0.1.5" } }).refreshed).toBe(1);
    expect(notice({ cache: { checkedAt: CHECK_EVERY_MS * 11, latest: "0.1.5" } }).refreshed).toBe(1);
  });
  it("is off for other installs, when disabled, and without a known version", () => {
    for (const o of [{ kind: "brew" as const }, { disabled: true }, { current: undefined }]) {
      const r = notice({ ...o, cache: { checkedAt: 0, latest: "9.0.0" } });
      expect(r).toEqual({ lines: [], refreshed: 0 });
    }
  });
  it("ignores a cache of the wrong shape", () => {
    expect(parseCache('{"checkedAt":1,"latest":"1.2.3"}')).toEqual({ checkedAt: 1, latest: "1.2.3" });
    for (const t of ['{"checkedAt":1,"latest":"1.2.3; rm"}', '{"latest":"1.2.3"}', "nope", undefined]) expect(parseCache(t)).toBeUndefined();
  });
});
