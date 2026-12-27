import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

// D60/D69 (lead): a release is refused when the host live-browser check is red, and the check sends unhold first.
const root = join(__dirname, "..", "..", "..", "..");
const read = (p: string) => readFileSync(join(root, p), "utf8");

describe("release gate: the host live-browser check", () => {
  it("release-brew.sh runs browser-live-host.sh on the release commit and refuses on a red or missing pass line, before anything is published", () => {
    const rb = read("scripts/release-brew.sh");
    const run = rb.indexOf("bash tools/browser-live-host.sh ) > \"$work/live-host.log\"");
    const refuse = rb.indexOf('if [ "$live_rc" != 0 ] || ! grep -q "^browser-live (host) passed $sha" "$work/live-host.log"; then\n');
    expect(run).toBeGreaterThan(0);
    expect(run).toBeLessThan(rb.indexOf("\ngit worktree remove --force \"$work/check\"\n"));
    expect(refuse).toBeGreaterThan(run);
    expect(rb.slice(refuse, refuse + 700)).toMatch(/not releasing[\s\S]*exit 1/);
    expect(refuse).toBeLessThan(rb.indexOf("git worktree add -q --detach \"$work/src\""));
  });
  it("the host script and the Docker CI job send unhold before the photo check (D69)", () => {
    for (const p of ["tools/browser-live-host.sh", "tools/ci-docker/jobs.sh"]) {
      const s = read(p);
      const unhold = s.indexOf(`echo '{"cmd":"unhold"}' | docker exec -i "$name" node /app/src/ctl.mjs`);
      expect(unhold, p).toBeGreaterThan(0);
      expect(unhold, p).toBeLessThan(s.indexOf("packages/browser/test/paint-photo.mjs"));
    }
  });
});

// The refusal as it runs (lead and QA on dcd95dbe): the real release-brew.sh, under its own set -euo pipefail, in a stub repo
// whose CI jobs pass and whose live check exits 1. Nothing here touches GitHub: `gh` is a stub that only makes local repos.
describe("release-brew.sh with a red live check (stub repo)", () => {
  const dirs: string[] = [];
  afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
  const sh = (cwd: string, ...a: string[]) => execFileSync("git", a, { cwd, stdio: "pipe" }).toString().trim();
  const put = (f: string, body: string) => { mkdirSync(join(f, ".."), { recursive: true }); writeFileSync(f, body); chmodSync(f, 0o755); };
  const run = (ciPasses: boolean | "docker", live: "red" | "other-sha" = "red", homeCache = false, takeLock = false) => {
    const t = mkdtempSync(join(tmpdir(), "rb-live-")); dirs.push(t);
    const repo = join(t, "repo"), bin = join(t, "bin"), cache = join(t, "cache"), mark = join(t, "docker-job-ran");
    mkdirSync(repo); sh(repo, "init", "-q", "-b", "main");
    cpSync(join(root, "scripts", "release-brew.sh"), join(repo, "scripts", "release-brew.sh"));
    // The stub CI records the release lock it sees, and whether that pid is one of its own ancestors (release-brew itself).
    const seen = join(t, "lock-seen");
    put(join(repo, "tools", "local-ci.sh"), `#!/bin/bash\nf="\${XDG_CACHE_HOME:-$HOME/.cache}/orcie-release/release.pid"; l=$(cat "$f" 2>/dev/null); a=no; p=$$; while [ -n "$p" ] && [ "$p" -gt 1 ]; do [ "$p" = "$l" ] && a=yes; p=$(ps -o ppid= -p "$p" | tr -d ' '); done; echo "\${l:-none} $a" > "${seen}"\n${takeLock ? 'echo 424242 > "$f"\n' : ""}echo " FAIL  test/x.test.ts at $HOME/repo/x.test.ts:1"\necho "local CI passed $(git rev-parse HEAD) (with e2e)"\n`);
    put(join(repo, "tools", "local-ci-docker.sh"), `#!/bin/bash\nsleep 2; touch "${mark}"; echo "docker CI passed $1"\n`);
    put(join(repo, "tools", "check-pass-lines.sh"), `#!/bin/bash\n${ciPasses === "docker" ? '[ $# -ge 3 ] && exit 1' : ""}\nexit ${ciPasses === false ? 1 : 0}\n`);
    put(join(repo, "tools", "ci-ledger.sh"), "#!/bin/bash\nexit 1\n");
    put(join(repo, "tools", "browser-live-host.sh"), live === "red" ? '#!/bin/bash\necho "stub line 1 at $HOME/live.ts"; echo "browser-live (host) FAILED: Chromium did not draw the photo page"; exit 1\n'
      : '#!/bin/bash\necho "stub line 1"; echo "browser-live (host) passed 0123456789abcdef0123456789abcdef01234567: stub"; exit 0\n');
    put(join(repo, "node_modules", ".keep"), ""); put(join(repo, "packages", "contract", "dist", "src", "index.js"), "");
    writeFileSync(join(repo, ".gitignore"), "");
    sh(repo, "add", "-A"); sh(repo, "-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "-m", "stub");
    const bare = join(t, "origin.git"); sh(t, "clone", "-q", "--bare", repo, bare); sh(repo, "remote", "add", "origin", bare); sh(repo, "fetch", "-q", "origin");
    // gh repo clone <repo> <dir>: an empty release repo with one commit and no tags. Any other gh call fails the test.
    put(join(bin, "gh"), `#!/bin/bash\nif [ "$1 $2" = "repo clone" ]; then git init -q "$4" && git -C "$4" -c user.name=t -c user.email=t@example.com commit -q --allow-empty -m "orcie 0.0.1 (built from automapal/orcie 0000000)"; exit 0; fi\necho "unexpected gh $*" >&2; exit 9\n`);
    const r = spawnSync("bash", ["scripts/release-brew.sh"], { cwd: repo, env: homeCache ? { ...process.env, ORCIE_RELEASE_FAST: "0", PATH: `${bin}:${process.env.PATH}`, HOME: t, XDG_CACHE_HOME: "" } : { ...process.env, ORCIE_RELEASE_FAST: "0", PATH: `${bin}:${process.env.PATH}`, XDG_CACHE_HOME: cache, HOME: "/nonexistent-home" }, encoding: "utf8", timeout: 60_000 });
    const out = `${r.stdout}${r.stderr}`;
    const short = sh(repo, "rev-parse", "--short=7", "HEAD");
    return { r, out, short, repo, cache, mark, t, seen };
  };
  it("says not releasing, shows the last lines, keeps the whole log, removes the worktree, leaves no docker job, exits 1", () => {
    const { r, out, short, repo, cache, mark } = run(true);
    expect(r.status, out).toBe(1);
    expect(out).toContain("the live browser check on this host did not pass; not releasing");
    expect(out).toContain("Chromium did not draw the photo page");
    const kept = join(cache, "orcie-release", `${short}-live-host.log`);
    expect(out).toContain(kept);
    expect(existsSync(kept) && readFileSync(kept, "utf8")).toContain("stub line 1");
    expect(sh(repo, "worktree", "list").split("\n")).toHaveLength(1);
    expect(existsSync(mark)).toBe(true); // the docker job finished before the refusal
    expect(spawnSync("pgrep", ["-f", join(repo, "tools", "local-ci-docker.sh")]).status).toBe(1);
    expect(out).not.toContain("unexpected gh");
    expect(out).not.toMatch(/Released orcie/);
  }, 90_000);
  it("refuses an exit-0 run whose pass line names another commit, and keeps its log (QA on 3bb1c6f5)", () => {
    const { r, out, short, cache } = run(true, "other-sha");
    expect(r.status, out).toBe(1);
    const kept = join(cache, "orcie-release", `${short}-live-host.log`);
    expect(out).toContain(`the live browser check on this host did not pass; not releasing. Full log: ${kept}`);
    expect(readFileSync(kept, "utf8")).toContain("passed 0123456789abcdef");
  }, 90_000);
  it("names the red live log with a Docker refusal too (QA on 3bb1c6f5)", () => {
    const { r, out, short, cache } = run("docker");
    expect(r.status, out).toBe(1);
    expect(out).toContain("the Docker and Codex jobs did not pass; not releasing");
    expect(out).toContain(`The live browser check was red too: ${join(cache, "orcie-release", `${short}-live-host.log`)}`);
  }, 90_000);
  it("prints kept-log paths with ~, never the home folder (rule 6, lead)", () => {
    const { r, out, short, t } = run(false, "red", true);
    expect(r.status, out).toBe(1);
    expect(out).toContain(`Full log: ~/.cache/orcie-release/${short}-local-ci.log`);
    expect(out).toContain(`red too: ~/.cache/orcie-release/${short}-live-host.log`);
    expect(out).not.toContain(t);
  }, 90_000);
  it("holds the release lock for tools/e2e.sh's guard while it runs, as its own pid, and removes it on exit (af611e2e)", () => {
    const { r, out, cache, seen } = run(false);
    expect(r.status, out).toBe(1);
    const [pid, ancestor] = readFileSync(seen, "utf8").trim().split(" ");
    expect(pid).toMatch(/^\d+$/);
    expect(ancestor).toBe("yes"); // the pid in the lock is release-brew.sh itself, so its own e2e passes the guard
    expect(existsSync(join(cache, "orcie-release", "release.pid"))).toBe(false);
  }, 90_000);
  it("leaves a lock that another run took over in the meantime (QA's nit on 580e66a0)", () => {
    const { r, out, cache } = run(false, "red", false, true);
    expect(r.status, out).toBe(1);
    const lock = join(cache, "orcie-release", "release.pid");
    expect(existsSync(lock) && readFileSync(lock, "utf8").trim()).toBe("424242");
  }, 90_000);
  it("keeps the live log when local CI fails too, and names it with the CI refusal (QA on e273b9a5)", () => {
    const { r, out, short, cache } = run(false);
    expect(r.status, out).toBe(1);
    expect(out).toContain("local CI did not pass; not releasing");
    const kept = join(cache, "orcie-release", `${short}-live-host.log`);
    expect(out).toContain(`The live browser check was red too: ${kept}`);
    expect(readFileSync(kept, "utf8")).toContain("stub line 1");
  }, 90_000);
});
