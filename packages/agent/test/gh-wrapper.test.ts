// D66: the `gh` wrapper (packages/agent/bin/gh, installed as /usr/local/bin/gh ahead of Debian's /usr/bin/gh). It gets
// github.com's code-host token from git-credential-orcie for one gh run, in that run's GH_TOKEN only. These tests run the
// real script with a fake helper and a fake gh, injected through ORCIE_GH_HELPER / ORCIE_GH_REAL (honored only when the
// script isn't the installed /usr/local/bin/gh). [automapal-orcie-be-4]
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const WRAPPER = resolve(import.meta.dirname, "../bin/gh");
const SECRET = "github_pat_CanaryGhWrapper0123456789";
const CALLER_TOKEN = "ghp_CallerSetThisToken000000000000000";

let dir = "";
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "orcie-gh-test-"));
  // The fake helper: records each call (its stdin and whether it saw a GH_TOKEN), and answers only when `grant` exists.
  writeFileSync(join(dir, "helper"), `#!/bin/sh
in=$(cat)
printf '%s\\n--\\nargs=%s\\nGH_TOKEN=%s\\n' "$in" "$*" "\${GH_TOKEN-unset}" >> "${dir}/helper.calls"
[ -f "${dir}/why" ] && cat "${dir}/why" >&2
[ -f "${dir}/grant" ] || exit 0
printf 'protocol=https\\nhost=github.com\\nusername=x-access-token\\npassword=%s\\n' "$(cat "${dir}/grant")"
`);
  // The fake gh: writes what it got to a file (never to its output), and lists its config folder's contents.
  writeFileSync(join(dir, "realgh"), `#!/bin/sh
{
  echo "args=$*"
  echo "GH_TOKEN=\${GH_TOKEN-unset}"
  echo "GH_HOST=\${GH_HOST-unset}"
  echo "GITHUB_TOKEN=\${GITHUB_TOKEN-unset}"
  echo "GH_ENTERPRISE_TOKEN=\${GH_ENTERPRISE_TOKEN-unset}"
  echo "GITHUB_ENTERPRISE_TOKEN=\${GITHUB_ENTERPRISE_TOKEN-unset}"
  echo "GH_CONFIG_DIR=\${GH_CONFIG_DIR-unset}"
  echo "config_entries=$(ls -A "$GH_CONFIG_DIR" | wc -l | tr -d ' ')"
} > "${dir}/gh.seen"
echo "fake gh ran"
echo "fake gh warning" >&2
exit 7
`);
  chmodSync(join(dir, "helper"), 0o755); chmodSync(join(dir, "realgh"), 0o755);
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const grant = () => writeFileSync(join(dir, "grant"), SECRET);
const run = (args: string[], env: Record<string, string> = {}) => {
  const tmp = join(dir, "tmp");
  rmSync(tmp, { recursive: true, force: true });
  spawnSync("mkdir", [tmp]);
  return spawnSync(WRAPPER, args, { encoding: "utf8", env: { PATH: process.env["PATH"] ?? "/usr/bin:/bin", TMPDIR: tmp, ORCIE_GH_HELPER: join(dir, "helper"), ORCIE_GH_REAL: join(dir, "realgh"), ...env } });
};
const seen = () => Object.fromEntries(readFileSync(join(dir, "gh.seen"), "utf8").trim().split("\n").map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]));
const helperCalls = () => existsSync(join(dir, "helper.calls")) ? readFileSync(join(dir, "helper.calls"), "utf8") : "";

describe("gh wrapper: the token reaches that one gh run only", () => {
  it("gives the child GH_TOKEN and GH_HOST=github.com, asks the helper for github.com over https, and passes gh's args and exit code through", () => {
    grant();
    const r = run(["issue", "list", "-R", "automapal/orcie"]);
    expect(r.status).toBe(7);
    expect(r.stdout).toBe("fake gh ran\n");
    expect(seen()).toMatchObject({ args: "issue list -R automapal/orcie", GH_TOKEN: SECRET, GH_HOST: "github.com" });
    expect(helperCalls()).toContain("protocol=https\nhost=github.com\n");
    expect(helperCalls()).toContain("args=get\n");
  });
  it("leaves the caller's own environment without GH_TOKEN", () => {
    grant();
    // A shell that runs gh and then looks at its own GH_TOKEN.
    const r = spawnSync("sh", ["-c", `"$1" pr view 12; echo "after=\${GH_TOKEN-unset}"`, "sh", WRAPPER], { encoding: "utf8", env: { PATH: process.env["PATH"] ?? "", TMPDIR: dir, ORCIE_GH_HELPER: join(dir, "helper"), ORCIE_GH_REAL: join(dir, "realgh") } });
    expect(seen()["GH_TOKEN"]).toBe(SECRET);
    expect(r.stdout).toContain("after=unset");
  });
  it("never puts the token in stdout or stderr, on success, on gh's own failure, or on a refusal", () => {
    grant();
    for (const [args, code] of [[["issue", "view", "1"], 7], [["pr", "create", "--title", "t", "--body", "b"], 7], [["auth", "status"], 7], [["auth", "token"], 2], [["auth", "status", "-t"], 2]] as const) {
      const r = run([...args]);
      expect(r.status).toBe(code);
      expect(r.stdout + r.stderr).not.toContain(SECRET);
      expect(r.stdout + r.stderr).not.toContain("CanaryGhWrapper");
    }
  });
  it("ignores a GH_TOKEN the caller set, and unsets GITHUB_TOKEN and the enterprise tokens", () => {
    grant();
    run(["issue", "list"], { GH_TOKEN: CALLER_TOKEN, GITHUB_TOKEN: CALLER_TOKEN, GH_ENTERPRISE_TOKEN: CALLER_TOKEN, GITHUB_ENTERPRISE_TOKEN: CALLER_TOKEN });
    expect(seen()).toMatchObject({ GH_TOKEN: SECRET, GITHUB_TOKEN: "unset", GH_ENTERPRISE_TOKEN: "unset", GITHUB_ENTERPRISE_TOKEN: "unset" });
    // The helper didn't see the caller's token either.
    expect(helperCalls()).toContain("GH_TOKEN=unset");
  });
  it("with no grant, a caller's GH_TOKEN doesn't stand in for one: gh doesn't run", () => {
    const r = run(["issue", "list"], { GH_TOKEN: CALLER_TOKEN });
    expect(r.status).toBe(1);
    expect(r.stderr).toBe("gh: no code-host grant for github.com\n");
    expect(existsSync(join(dir, "gh.seen"))).toBe(false);
  });
  it("points GH_CONFIG_DIR at a fresh empty folder each call and removes it afterwards", () => {
    grant();
    run(["issue", "list"]);
    const first = seen()["GH_CONFIG_DIR"]!;
    expect(first.startsWith(join(dir, "tmp"))).toBe(true);
    expect(seen()["config_entries"]).toBe("0");
    expect(existsSync(first)).toBe(false);
    expect(readdirSync(join(dir, "tmp"))).toEqual([]);
    run(["issue", "list"], { GH_CONFIG_DIR: join(dir, "callers-config") });
    expect(seen()["GH_CONFIG_DIR"]).not.toBe(join(dir, "callers-config"));
    expect(seen()["GH_CONFIG_DIR"]).not.toBe(first);
  });
});

describe("gh wrapper: no grant", () => {
  it("#1264: shows the helper's refusal line (several tokens, named), and nothing else the helper wrote", () => {
    writeFileSync(join(dir, "why"), 'noise from somewhere\norcie: no code-host credential for github.com: several code-host entries ...; the matching entries: "gh work", "gh site"\n');
    const r = run(["pr", "list"]);
    expect(r.status).toBe(1);
    expect(r.stderr).toBe('orcie: no code-host credential for github.com: several code-host entries ...; the matching entries: "gh work", "gh site"\ngh: no code-host grant for github.com\n');
    expect(existsSync(join(dir, "gh.seen"))).toBe(false);
  });
  it("exits non-zero with one line, and never runs gh", () => {
    const r = run(["issue", "list", "-R", "automapal/orcie"]);
    expect(r.status).toBe(1);
    expect(r.stderr).toBe("gh: no code-host grant for github.com\n");
    expect(r.stdout).toBe("");
    expect(existsSync(join(dir, "gh.seen"))).toBe(false);
    expect(helperCalls()).toContain("host=github.com");
  });
  it("`gh --version` and `gh help` need no grant and fetch no token", () => {
    expect(run(["--version"]).status).toBe(7);
    expect(seen()["GH_TOKEN"]).toBe("unset");
    run(["help"]);
    expect(seen()["GH_TOKEN"]).toBe("unset");
    expect(helperCalls()).toBe("");
  });
});

describe("gh wrapper: refused commands", () => {
  const refused = [
    ["auth", "token"], ["auth", "login", "--with-token"], ["auth", "refresh"], ["auth", "setup-git"],
    ["auth", "status", "-t"], ["auth", "status", "--show-token"], ["auth", "status", "-a", "-t"], ["auth", "status", "-at"],
    ["extension", "install", "x/gh-y"], ["ext", "list"], ["extensions", "list"], ["alias", "set", "co", "pr checkout"], ["config", "set", "editor", "vim"],
    // The subcommand is found after gh's flags, -R's value included.
    ["-R", "automapal/orcie", "auth", "token"], ["--repo", "automapal/orcie", "extension", "install", "x/gh-y"], ["--repo=automapal/orcie", "auth", "token"],
  ];
  for (const args of refused) {
    it(`refuses \`gh ${args.join(" ")}\` with exit 2 and one line, before asking the helper`, () => {
      grant();
      const r = run(args);
      expect(r.status).toBe(2);
      expect(r.stdout).toBe("");
      expect(r.stderr.trim().split("\n")).toHaveLength(1);
      expect(r.stderr).toContain("not available to agents");
      expect(helperCalls()).toBe("");
      expect(existsSync(join(dir, "gh.seen"))).toBe(false);
    });
  }
  it("still runs the allowed neighbours: auth status, alias list, config get, a repo named like a refused word", () => {
    grant();
    for (const args of [["auth", "status"], ["alias", "list"], ["config", "get", "editor"], ["-R", "auth", "issue", "list"], ["issue", "comment", "3", "--body", "auth token"]]) {
      rmSync(join(dir, "gh.seen"), { force: true });
      expect(run(args).status).toBe(7);
      expect(seen()["args"]).toBe(args.join(" "));
    }
  });
});
