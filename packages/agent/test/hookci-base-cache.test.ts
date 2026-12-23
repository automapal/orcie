// #3846 review [automapal-orcie-be-4]: tools/local-ci-docker.sh keeps the hook test's base image (packages/agent/Dockerfile)
// on this machine's Docker as orcie-localci-hookci-base:<key> and loads it into the run's engine while the key (that Dockerfile
// and the files it copies, at the commit) is the same; hook-ci/run.mjs and ci-docker/jobs.sh skip their build when the image
// carries the key. The script runs here against a fake `docker` that records its calls and keeps the images of this machine and
// of the run's engine as files, so cold, warm and changed runs are checked without a Docker engine.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { execFileSync, spawnSync } from "node:child_process";
import { appendFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "../../..");
const KEY_LABEL = "orcie.local-ci.key";
let tmp = "";

// docker <args>: one line per call in $FAKE_STATE/calls. Images are files named after their tag holding their key label, in
// $FAKE_STATE/host (this machine) and $FAKE_STATE/dind (the run's engine, reached as `docker exec [-i] <dind> docker ...`).
const FAKE_DOCKER = `#!/bin/bash
s="$FAKE_STATE"; echo "$*" >> "$s/calls"
f() { echo "$s/$1/$(echo "$2" | tr '/:' '__')"; }
eng=host
if [ "$1" = exec ]; then
  shift; i=0; [ "$1" = -i ] && { i=1; shift; }
  case "$1" in orcie-localci-dind-*) ;; *) exit 0 ;; esac
  shift; [ "$1" = docker ] || { case "$1" in df) printf 'Filesystem 1K-blocks Used Available Use%% Mounted\\nx 1 1 999999999 1%% /\\n' ;; esac; exit 0; }
  shift; eng=dind
  if [ "$1" = exec ]; then   # a command in the runner
    [ "$i" = 1 ] && [ ! -t 0 ] && case "$*" in *" tar "*) cat >/dev/null ;; esac
    case "$*" in *" uname "*) echo x86_64 ;; *orcie-ci-jobs*) echo "jobs ran with $*" ;; esac; exit 0
  fi
fi
case "$1 $2" in
  "version "*) echo 29.5.2 ;;
  "context show") echo colima-ci ;;
  "info "*) echo "$s" ;;
  "image inspect") [ "$3" = --format ] || exit 1; [ -f "$(f $eng "$5")" ] && cat "$(f $eng "$5")" || exit 1 ;;
  "image ls") for x in "$s/$eng"/*; do [ -f "$x" ] && basename "$x" | sed 's/_/:/'; done; true ;;
  "image rm") rm "$(f $eng "$3")" 2>/dev/null || exit 1 ;;
  "build "*) cat >/dev/null; k=""; t=""; while [ $# -gt 0 ]; do case "$1" in --label) case "$2" in ${KEY_LABEL}=*) k="\${2#*=}" ;; esac; shift ;; -t) t="$2"; shift ;; esac; shift; done
    printf '%s' "$k" > "$(f $eng "$t")" ;;
  "tag "*) cp "$(f $eng "$2")" "$(f $eng "$3")" ;;
  "save "*) printf '%s %s\\n' "$2" "$(cat "$(f $eng "$2")")" ;;
  "load "*) read -r t k; printf '%s' "$k" > "$(f $eng "$t")" ;;
esac
exit 0
`;
// The free-space check (#3846, commander on a Mac): the fake docker names a colima context, so the script measures the Docker
// disk with `colima ssh -- df`, answered here. It never reaches this machine's own docker context or its df, and the default-context
// branch (Linux only, the DockerRootDir on this machine) isn't taken, so the run is the same on Linux and macOS.
// $FAKE_STATE/colima-fail makes the measurement fail.
const FAKE_COLIMA = `#!/bin/bash
s="$FAKE_STATE"; echo "colima $*" >> "$s/calls"
[ -f "$s/colima-fail" ] && exit 1
printf 'Filesystem 1K-blocks Used Available Use%% Mounted\\nx 1 1 999999999 1%% /var/lib/docker\\n'
`;

function copyTree(to: string) {
  mkdirSync(to, { recursive: true });
  execFileSync("sh", ["-c", `tar -C "$1" --exclude=node_modules --exclude=dist -cf - packages/agent tools tsconfig.base.json .dockerignore | tar -C "$2" -xf -`, "sh", ROOT, to]);
  return to;
}

let repo = "", state = "", env: NodeJS.ProcessEnv = {};
const git = (...a: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...a], { cwd: repo, encoding: "utf8" });
const reset = () => writeFileSync(join(state, "calls"), "");
const calls = () => readFileSync(join(state, "calls"), "utf8").trim().split("\n");
const images = (eng: string) => readdirSync(join(state, eng)).sort();
const keyOf = (eng: string, file: string) => readFileSync(join(state, eng, file), "utf8");
function run() {
  reset();
  rmSync(join(state, "dind"), { recursive: true, force: true }); mkdirSync(join(state, "dind"));   // each run has a new engine
  const r = spawnSync("bash", [join(repo, "tools/local-ci-docker.sh")], { cwd: repo, env, encoding: "utf8" });
  expect(r.stderr).toBe("");
  expect(r.status).toBe(0);
  return { out: r.stdout, calls: calls() };
}

beforeAll(() => {
  tmp = mkdtempSync(join(tmpdir(), "orcie-hookci-base-"));
  repo = copyTree(join(tmp, "repo"));
  state = join(tmp, "state"); mkdirSync(join(state, "host"), { recursive: true });
  const bin = join(tmp, "bin"); mkdirSync(bin);
  writeFileSync(join(bin, "docker"), FAKE_DOCKER, { mode: 0o755 });
  writeFileSync(join(bin, "colima"), FAKE_COLIMA, { mode: 0o755 });
  git("init", "-q"); git("add", "-A"); git("commit", "-qm", "c");
  const work = join(tmp, "work"); mkdirSync(work);
  env = { ...process.env, PATH: `${bin}:${process.env["PATH"]}`, FAKE_STATE: state, TMPDIR: work, ORCIE_LOCAL_CI_NEED_GB: "0", ORCIE_HOOKCI_BASE_WEEK: "2026-W52" };
});
afterAll(() => { rmSync(tmp, { recursive: true, force: true }); });

describe("tools/local-ci-docker.sh keeps the hook base image on this machine", () => {
  let key = "";
  it("cold: builds it in the run's engine, labelled with its key, saves it here, and hands the key to the jobs", () => {
    const { out, calls } = run();
    expect(calls[calls.findIndex((c) => c.startsWith("colima "))]).toBe("colima ssh --profile ci -- df -Pk /var/lib/docker");
    key = /building the hook base image ([0-9a-f]{16}) /.exec(out)?.[1] ?? "";
    expect(key).toMatch(/^[0-9a-f]{16}$/);
    const img = `orcie-localci-hookci-base:${key}`;
    expect(calls.some((c) => c.endsWith(`docker build -q -f packages/agent/Dockerfile --label orcie.local-ci.cache=hookci-base --label ${KEY_LABEL}=${key} -t ${img} -`))).toBe(true);
    expect(images("host")).toEqual([img.replace(":", "_")]);
    expect(keyOf("host", img.replace(":", "_"))).toBe(key);
    expect(keyOf("dind", "orcie-agent_hookci-base")).toBe(key);
    expect(out).toContain(`jobs ran with exec -e ORCIE_HOOKCI_BASE_KEY=${key} runner orcie-ci-jobs`);
  });

  it("warm: the same key loads it from this machine with no build of the Dockerfile", () => {
    const { out, calls } = run();
    expect(out).toContain(`docker CI: hook base image ${key} from this machine's cache`);
    expect(out).not.toContain("building the hook base image");
    expect(calls.filter((c) => c.includes("packages/agent/Dockerfile"))).toEqual([]);
    expect(calls).toContain(`save orcie-localci-hookci-base:${key}`);
    expect(keyOf("dind", "orcie-agent_hookci-base")).toBe(key);
    expect(out).toContain(`ORCIE_HOOKCI_BASE_KEY=${key} runner`);
  });

  it("a change to a file outside the Dockerfile's sources keeps the key", () => {
    mkdirSync(join(repo, "packages/server"), { recursive: true });
    writeFileSync(join(repo, "packages/server/x.ts"), "x"); git("add", "-A"); git("commit", "-qm", "unrelated");
    expect(run().out).toContain(`hook base image ${key} from this machine's cache`);
  });

  it("a change to a copied file builds under a new key and removes the old image", () => {
    appendFileSync(join(repo, "packages/agent/src/main.ts"), "\n"); git("commit", "-qam", "change");
    const { out, calls } = run();
    const k2 = /building the hook base image ([0-9a-f]{16}) /.exec(out)?.[1] ?? "";
    expect(k2).toMatch(/^[0-9a-f]{16}$/);
    expect(k2).not.toBe(key);
    expect(calls).toContain(`image rm orcie-localci-hookci-base:${key}`);
    expect(images("host")).toEqual([`orcie-localci-hookci-base_${k2}`]);
    key = k2;
  });

  it("a new ISO week builds under a new key, so the unpinned apt and npm layers are rebuilt at least weekly", () => {
    const week = env["ORCIE_HOOKCI_BASE_WEEK"];
    env["ORCIE_HOOKCI_BASE_WEEK"] = "2026-W53";
    try {
      const { out } = run();
      const k2 = /building the hook base image ([0-9a-f]{16}) /.exec(out)?.[1] ?? "";
      expect(k2).toMatch(/^[0-9a-f]{16}$/);
      expect(k2).not.toBe(key);
      expect(images("host")).toEqual([`orcie-localci-hookci-base_${k2}`]);
    } finally { env["ORCIE_HOOKCI_BASE_WEEK"] = week; }
    const { out } = run();   // back in the first week: built again, under the first key
    expect(out).toContain(`building the hook base image ${key} `);
  });

  // QA-1 on cff06c90: the key's parser reads only an unindented, uppercase, one-line COPY. Any other form could take files the
  // key leaves out, so it caches nothing. Each form is added on its own, at a commit, and then reverted.
  it.each([
    ["ADD packages/agent/x /x/", "an ADD line"],
    ["copy packages/agent/x /x/", "a COPY that is indented or not uppercase"],
    ["  COPY packages/agent/x /x/", "a COPY that is indented or not uppercase"],
    ["COPY tools/docker-mirrors.sh \\\n  packages/agent/x /x/", "a COPY continued on the next line"],
    ["COPY <<EOF /x\nhi\nEOF", "a heredoc COPY"],
    ['COPY ["packages/agent/x","/x/"]', "an exec-form COPY"],
    ['COPY --chown=1:1 ["packages/agent/x", "/x/"]', "an exec-form COPY"],
    ["RUN --mount=type=bind,source=packages/agent/x,target=/x true", "a RUN --mount"],
    ["ONBUILD COPY packages/agent/x /x/", "an ONBUILD line"],
    ["# escape=`", "an escape directive"],
  ])("a Dockerfile with %j caches nothing", (line, what) => {
    const df = join(repo, "packages/agent/Dockerfile"), before = readFileSync(df, "utf8");
    writeFileSync(df, `${before}${line}\n`); git("commit", "-qam", "odd");
    try {
      const { out, calls } = run();
      expect(out).toContain(`hook base image not cached: packages/agent/Dockerfile has ${what}, which the key doesn't read`);
      expect(calls.filter((c) => c.includes("hookci-base"))).toEqual([]);
      expect(out).toContain("ORCIE_HOOKCI_BASE_KEY= runner orcie-ci-jobs");
      expect(images("host")).toEqual([`orcie-localci-hookci-base_${key}`]);
    } finally { writeFileSync(df, before); git("commit", "-qam", "revert odd"); }
  });

  it("a COPY source that isn't a path at the commit (a pattern) caches nothing, so the hook test builds as before", () => {
    appendFileSync(join(repo, "packages/agent/Dockerfile"), "COPY tools/*.sh /x/\n"); git("commit", "-qam", "pattern");
    const { out, calls } = run();
    expect(out).toContain("hook base image not cached: COPY source tools/*.sh is not a path at this commit");
    expect(calls.filter((c) => c.includes("hookci-base"))).toEqual([]);
    expect(out).toContain("ORCIE_HOOKCI_BASE_KEY= runner orcie-ci-jobs");
    expect(images("host")).toEqual([`orcie-localci-hookci-base_${key}`]);
  });

  it("a commit without packages/agent/Dockerfile (an older release) does nothing with it", () => {
    git("rm", "-q", "packages/agent/Dockerfile"); git("commit", "-qm", "old");
    const { out, calls } = run();
    expect(out).not.toContain("hook base image");
    expect(calls.filter((c) => c.includes("hookci-base"))).toEqual([]);
    expect(out).toContain("ORCIE_HOOKCI_BASE_KEY= runner orcie-ci-jobs");
  });
});

describe("tools/local-ci-docker.sh stops when it can't measure the Docker disk", () => {
  it("fails before any pull, build or run, and says so", () => {
    reset(); writeFileSync(join(state, "colima-fail"), "");
    try {
      const r = spawnSync("bash", [join(repo, "tools/local-ci-docker.sh")], { cwd: repo, env, encoding: "utf8" });
      expect(r.status).toBe(1);
      expect(r.stderr).toContain("docker CI FAILED: couldn't measure free space on the Docker disk, so nothing was pulled or built");
      expect(calls().filter((c) => /^(run|pull|build|volume|network) /.test(c))).toEqual([]);
    } finally { rmSync(join(state, "colima-fail")); }
  });
});

// The two places that may skip the build read the same label the script writes, and skip only when it is the key.
describe("the jobs skip the base build only for the key they were given", () => {
  const src = (p: string) => readFileSync(join(ROOT, p), "utf8");
  it("hook-ci/run.mjs reads the key label and builds when there is no key or it differs", () => {
    const s = src("packages/agent/hook-ci/run.mjs");
    expect(s).toContain(`if (!baseKey || tryDocker("image", "inspect", "--format", '{{index .Config.Labels "${KEY_LABEL}"}}', "orcie-agent:hookci-base") !== baseKey)`);
  });

  // The condition from jobs.sh's claude-image step, run against the fake docker's run engine.
  const cond = src("tools/ci-docker/jobs.sh").split("\n").find((l) => l.includes("ORCIE_HOOKCI_BASE_KEY:-"))!.replace(/^if /, "").replace(/; then$/, "");
  const claudeImage = (key: string, label: string | null) => {
    rmSync(join(state, "host"), { recursive: true, force: true }); mkdirSync(join(state, "host"));
    if (label !== null) writeFileSync(join(state, "host", "orcie-agent_hookci-base"), label);
    return execFileSync("bash", ["-c", `if ${cond}; then echo tag; else echo build; fi`], { env: { ...env, ORCIE_HOOKCI_BASE_KEY: key }, encoding: "utf8" }).trim();
  };
  it("jobs.sh claude-image tags the base image only when its key label matches", () => {
    expect(cond).toContain(KEY_LABEL);
    expect(claudeImage("abc", "abc")).toBe("tag");
    expect(claudeImage("abc", "def")).toBe("build");
    expect(claudeImage("abc", null)).toBe("build");
    expect(claudeImage("", "")).toBe("build");
  });
});
