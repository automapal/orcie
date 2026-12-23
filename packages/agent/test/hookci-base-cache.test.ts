// #3848 [automapal-orcie-be-4]: orcie-agent:hookci-base is built once on this machine's Docker and reused while the hash of
// packages/agent/Dockerfile and its context matches (tools/hookci-base-hash.sh, tools/local-ci-docker.sh, hook-ci/base-image.mjs).
// The local CI script runs here against a fake `docker` that records its calls, so a cold run, a warm run and a changed context
// are checked without a Docker engine.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { execFileSync, spawnSync } from "node:child_process";
import { appendFileSync, chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
// @ts-expect-error: plain .mjs next to run.mjs, no types
import { BASE_IMAGE, HASH_LABEL, baseHash, ensureBase } from "../hook-ci/base-image.mjs";

const ROOT = resolve(import.meta.dirname, "../../..");
const HASH = join("tools", "hookci-base-hash.sh");
let tmp = "";
const hashOf = (root: string) => execFileSync("sh", [join(root, HASH), root], { encoding: "utf8" }).trim();
/** A copy of the files the image and the local CI script need, without node_modules and dist. */
function copyTree(to: string) {
  mkdirSync(to, { recursive: true });
  execFileSync("sh", ["-c", `tar -C "$1" --exclude=node_modules --exclude=dist -cf - packages/agent tools tsconfig.base.json .dockerignore | tar -C "$2" -xf -`, "sh", ROOT, to]);
  return to;
}

beforeAll(() => { tmp = mkdtempSync(join(tmpdir(), "orcie-hookci-base-")); });
afterAll(() => { rmSync(tmp, { recursive: true, force: true }); });

describe("tools/hookci-base-hash.sh", () => {
  it("gives the same 64-character hash for the same files, wherever they are", () => {
    const h = hashOf(ROOT);
    expect(h).toMatch(/^[0-9a-f]{64}$/);
    expect(hashOf(copyTree(join(tmp, "same")))).toBe(h);
    expect(baseHash(ROOT)).toBe(h);
  });

  it("ignores node_modules, dist and files the Dockerfile doesn't copy, as .dockerignore and the Dockerfile do", () => {
    const t = copyTree(join(tmp, "ignored"));
    const h = hashOf(t);
    for (const d of ["packages/agent/node_modules/x", "packages/agent/dist", "packages/server/src", "apps"]) mkdirSync(join(t, d), { recursive: true });
    writeFileSync(join(t, "packages/agent/node_modules/x/index.js"), "x");
    writeFileSync(join(t, "packages/agent/dist/main.js"), "x");
    writeFileSync(join(t, "packages/server/src/a.ts"), "x");
    writeFileSync(join(t, "tools/unrelated.sh"), "x");
    expect(hashOf(t)).toBe(h);
    // The two left out are the two .dockerignore leaves out of the context.
    expect(readFileSync(join(ROOT, ".dockerignore"), "utf8").split("\n")).toEqual(expect.arrayContaining(["**/node_modules", "**/dist"]));
  });

  it.each([
    ["the Dockerfile", (t: string) => appendFileSync(join(t, "packages/agent/Dockerfile"), "\n# x\n")],
    [".dockerignore", (t: string) => appendFileSync(join(t, ".dockerignore"), "x\n")],
    ["a source under COPY packages/agent", (t: string) => appendFileSync(join(t, "packages/agent/src/main.ts"), "\n")],
    ["a new file under COPY packages/agent", (t: string) => writeFileSync(join(t, "packages/agent/src/new.ts"), "")],
    ["a pin file (tools/versions.env)", (t: string) => appendFileSync(join(t, "tools/versions.env"), "\n")],
    ["a fetch script", (t: string) => appendFileSync(join(t, "tools/fetch-ffmpeg.sh"), "\n")],
    ["a file's executable bit", (t: string) => chmodSync(join(t, "packages/agent/gitconfig"), 0o755)],
  ])("changes when %s changes", (_what, change) => {
    const t = copyTree(join(tmp, `chg-${Math.random().toString(36).slice(2)}`));
    const h = hashOf(t);
    change(t);
    expect(hashOf(t)).not.toBe(h);
  });

  it("fails, printing no hash, when a COPY source is missing or is a pattern", () => {
    const t = copyTree(join(tmp, "missing"));
    rmSync(join(t, "tools/fetch-protoc.sh"));
    let r = spawnSync("sh", [join(t, HASH), t], { encoding: "utf8" });
    expect([r.status, r.stdout, r.stderr]).toEqual([1, "", "hookci-base-hash: COPY source tools/fetch-protoc.sh is missing\n"]);
    const u = copyTree(join(tmp, "pattern"));
    appendFileSync(join(u, "packages/agent/Dockerfile"), "COPY tools/*.sh /x/\n");
    r = spawnSync("sh", [join(u, HASH), u], { encoding: "utf8" });
    expect([r.status, r.stdout]).toEqual([1, ""]);
    expect(r.stderr).toMatch(/COPY source tools\/\*\.sh is a pattern/);
  });
});

describe("hook-ci/base-image.mjs (run.mjs)", () => {
  const H = "a".repeat(64);
  const fakes = (label: string) => {
    const calls: string[][] = [];
    return { calls, docker: (...a: string[]) => { calls.push(a); return ""; }, tryDocker: (...a: string[]) => { calls.push(a); return label; } };
  };
  it("reuses the image when its label is the hash: no build", () => {
    const f = fakes(H);
    expect(ensureBase(ROOT, f.docker, f.tryDocker, H)).toEqual({ built: false, hash: H });
    expect(f.calls).toEqual([["image", "inspect", "--format", `{{index .Config.Labels "${HASH_LABEL}"}}`, BASE_IMAGE]]);
  });
  it.each([["no image", ""], ["another hash", "b".repeat(64)]])("builds it, labelled with the hash, when there is %s", (_w, label) => {
    const f = fakes(label);
    expect(ensureBase(ROOT, f.docker, f.tryDocker, H)).toEqual({ built: true, hash: H });
    expect(f.calls[1]).toEqual(["build", "-f", join(ROOT, "packages/agent/Dockerfile"), "--label", `${HASH_LABEL}=${H}`, "-t", BASE_IMAGE, ROOT]);
  });
  it("refuses a hash that isn't one", () => {
    const f = fakes("");
    expect(() => ensureBase(ROOT, f.docker, f.tryDocker, "")).toThrow(/gave no hash/);
    expect(f.calls).toEqual([]);
  });
});

// A docker CLI that records each call (one line, arguments joined by spaces) and keeps images as files named after their tag.
const FAKE_DOCKER = `#!/bin/bash
s="$FAKE_STATE"; echo "$*" >> "$s/calls"
img() { echo "$s/img/$(echo "$1" | tr '/:' '__')"; }
has_i=0; for a in "$@"; do [ "$a" = -i ] && has_i=1; done
case "$1 $2" in
  "version "*) echo 29.5.2 ;;
  "context show") echo default ;;
  "info "*) echo "$s" ;;
  "image inspect") if [ "$3" = --format ]; then f=$(img "$5"); [ -f "$f" ] && cat "$f" || exit 1; fi ;;
  "image ls") for f in "$s"/img/*; do [ -f "$f" ] && basename "$f" | sed 's/_/:/'; done; true ;;
  "image rm") rm "$(img "$3")" ;;
  "build "*) cat >/dev/null; l=""; t=""; while [ $# -gt 0 ]; do case "$1" in --label) l="\${2#orcie.hookci-base=}"; shift ;; -t) t="$2"; shift ;; esac; shift; done
    printf '%s' "$l" > "$(img "$t")" ;;
  "save "*) echo "image tar of $2" ;;
  "exec "*) [ "$has_i" = 1 ] && cat >/dev/null
    case "$*" in *" df "*) printf 'Filesystem 1K-blocks Used Available Use%% Mounted\\nx 1 1 999999999 1%% /\\n' ;; *" uname "*) echo x86_64 ;; esac ;;
esac
exit 0
`;

describe("tools/local-ci-docker.sh keeps hookci-base on this machine's Docker", () => {
  let repo = "", state = "", env: NodeJS.ProcessEnv = {};
  const git = (...a: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...a], { cwd: repo, encoding: "utf8" });
  const run = () => {
    writeFileSync(join(state, "calls"), "");
    const r = spawnSync("bash", [join(repo, "tools/local-ci-docker.sh")], { cwd: repo, env, encoding: "utf8" });
    expect(r.stderr).toBe("");
    expect(r.status).toBe(0);
    return { out: r.stdout, calls: readFileSync(join(state, "calls"), "utf8").trim().split("\n") };
  };
  const images = () => readdirSync(join(state, "img")).sort();
  beforeAll(() => {
    repo = copyTree(join(tmp, "repo"));
    state = join(tmp, "state"); mkdirSync(join(state, "img"), { recursive: true });
    const bin = join(tmp, "bin"); mkdirSync(bin);
    writeFileSync(join(bin, "docker"), FAKE_DOCKER, { mode: 0o755 });
    git("init", "-q"); git("add", "-A"); git("commit", "-qm", "c");
    const work = join(tmp, "work"); mkdirSync(work);
    env = { ...process.env, PATH: `${bin}:${process.env["PATH"]}`, FAKE_STATE: state, TMPDIR: work, ORCIE_LOCAL_CI_NEED_GB: "0" };
  });

  it("cold: builds it from the commit with the hash label, then loads it into the jobs' engine", () => {
    const h = hashOf(repo), tag = `orcie-agent:hookci-base-${h.slice(0, 12)}`;
    const { out, calls } = run();
    expect(out).toContain(`docker CI: hookci-base building (${tag})`);
    expect(calls).toContain(`build -q -f packages/agent/Dockerfile --label orcie.hookci-base=${h} -t ${tag} -`);
    // save and load are the two ends of one pipe, so either may log first; the tag comes after both.
    const build = calls.findIndex((c) => c.startsWith("build -q -f packages/agent/Dockerfile"));
    const save = calls.indexOf(`save ${tag}`);
    const load = calls.findIndex((c) => /^exec -i orcie-localci-dind-lci[0-9a-f]{8} docker load -q$/.test(c));
    const retag = calls.findIndex((c) => new RegExp(`^exec orcie-localci-dind-lci[0-9a-f]{8} docker tag ${tag} orcie-agent:hookci-base$`).test(c));
    expect(Math.min(save, load)).toBeGreaterThan(build);
    expect(retag).toBeGreaterThan(Math.max(save, load));
    expect(images()).toEqual([tag.replace(":", "_")]);
    expect(readdirSync(env["TMPDIR"]!).filter((f) => f.startsWith("orcie-localci-ctx"))).toEqual([]);
  });

  it("warm: the same hash reuses it with no rebuild, and still loads it", () => {
    const tag = `orcie-agent:hookci-base-${hashOf(repo).slice(0, 12)}`;
    const { out, calls } = run();
    expect(out).toContain(`docker CI: hookci-base reused, no rebuild (${tag})`);
    expect(calls.filter((c) => c.includes("packages/agent/Dockerfile"))).toEqual([]);
    expect(calls).toContain(`save ${tag}`);
    expect(images()).toEqual([tag.replace(":", "_")]);
  });

  it("a changed context builds a new one and removes the one it kept before", () => {
    const old = `orcie-agent_hookci-base-${hashOf(repo).slice(0, 12)}`;
    appendFileSync(join(repo, "packages/agent/src/main.ts"), "\n"); git("commit", "-qam", "change");
    const h = hashOf(repo), tag = `orcie-agent:hookci-base-${h.slice(0, 12)}`;
    const { out, calls } = run();
    expect(out).toContain(`docker CI: hookci-base building (${tag})`);
    expect(calls).toContain(`image rm ${old.replace("_", ":")}`);
    expect(images()).toEqual([tag.replace(":", "_")]);
  });

  it("a commit without the hash script (an older release) builds and loads nothing extra", () => {
    git("rm", "-q", HASH); git("commit", "-qm", "old");
    const { out, calls } = run();
    expect(out).not.toContain("hookci-base");
    expect(calls.filter((c) => /hookci-base|packages\/agent\/Dockerfile|^save /.test(c))).toEqual([]);
    expect(existsSync(join(state, "img"))).toBe(true);
  });
});
