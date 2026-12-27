// #643 step 4 [automapal-orcie-be-4]: tools/release-binaries.sh, which makes the single Linux binaries a release attaches, and
// release-brew.sh's use of it. Runs the real script in a repo copy whose tools/build-sea.sh is a stub that records what it was
// given, against a local Node dist (file://) with fake tarballs: the host's node only answers -v.
import * as cp from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const BOUND = { timeout: 30_000, killSignal: "SIGKILL" as const, encoding: "utf8" as const };
const run = (c: string, a: readonly string[], o: { env?: NodeJS.ProcessEnv } = {}) => cp.spawnSync(c, a, { ...BOUND, ...o });
const repo = join(__dirname, "../../../..");
const NODE_VERSION = /^NODE_VERSION="\$\{ORCIE_NODE_VERSION:-([0-9.]+)\}"/m.exec(readFileSync(join(repo, "scripts/install.sh"), "utf8"))![1]!;
const HOST = `${process.platform === "darwin" ? "darwin" : "linux"}-${process.arch === "arm64" ? "arm64" : "x64"}`;
const V = "0.9.4", COMMIT = "0123456789abcdef0123456789abcdef01234567";
const tmps: string[] = [];
afterEach(() => { for (const d of tmps.splice(0)) rmSync(d, { recursive: true, force: true }); });
const tmp = (p: string) => { const d = mkdtempSync(join(tmpdir(), p)); tmps.push(d); return d; };
const sha = (f: string) => createHash("sha256").update(readFileSync(f)).digest("hex");

/** step 3's build-sea.sh takes ORCIE_SEA_TARGET_NODE; the stub writes a shell script instead of a binary, with one comment line per
 *  input, or fails for FAIL_TARGET. The script answers --version as the binary does; RUN_SAYS / RUN_FAILS (read when it runs) change that. */
const STUB = `#!/bin/sh
# a stub of build-sea.sh (ORCIE_SEA_TARGET, ORCIE_SEA_TARGET_NODE)
set -eu
cd "$(dirname "$0")/.."
[ "\${ORCIE_SEA_TARGET}" != "\${FAIL_TARGET:-}" ] || { echo "build-sea: stub failure" >&2; exit 1; }
mkdir -p "$1"
v="$(head -1 RELEASE)"
{ echo '#!/bin/sh'; echo '[ -z "\${RUN_FAILS:-}" ] || { echo "SyntaxError: stub" >&2; exit 1; }'
  printf '%s\\n' '[ "$1" = --version ] && echo "\${RUN_SAYS:-orcie '"$v"' (built from stub)}"'
  echo "# target=$ORCIE_SEA_TARGET"; echo "# sea-node=$("$ORCIE_SEA_NODE" -v)"; echo "# target-node=$(head -1 "$ORCIE_SEA_TARGET_NODE")"
  echo "# dist=$ORCIE_SEA_DIST"; echo "# web=$ORCIE_SEA_WEB"; echo "# release=$(tr '\\n' ' ' < RELEASE)"
  echo "# test-build=\${ORCIE_SEA_TEST_BUILD:-}"; } > "$1/orcie-server-$ORCIE_SEA_TARGET"
`;
/** curl -fsSL [--proto P] -o OUT URL for file:// URLs only, as curl -f fails on a missing file; anything else is refused. [automapal-orcie-be-3] */
const FAKE_CURL = (log: string) => `#!/bin/sh
out=""; url=""
while [ $# -gt 0 ]; do case "$1" in -o|--proto) [ "$1" = -o ] && out="$2"; shift 2 ;; -*) shift ;; *) url="$1"; shift ;; esac; done
case "$url" in file://*) ;; *) echo "fake curl: no network in this test: $url" >&2; exit 7 ;; esac
echo "$url" >> "${log}"
f="\${url#file://}"
[ -f "$f" ] || { echo "curl: (37) Couldn't open file $f" >&2; exit 37; }
if [ -n "$out" ]; then cp "$f" "$out"; else cat "$f"; fi
`;
const STEP1 = "#!/bin/sh\n# step 1: the host's server only\nmkdir -p \"$1\"; echo server > \"$1/orcie-server-linux-x64\"\n";

function setup(buildSea = STUB, host = HOST) {
  const d = tmp("orcie-relbin-");
  const src = join(d, "src"), pkg = join(d, "pkg"), nd = join(d, "node", `v${NODE_VERSION}`);
  for (const p of [join(src, "tools"), join(src, "scripts"), join(pkg, "packages/server/dist"), join(pkg, "apps/web/dist"), nd]) mkdirSync(p, { recursive: true });
  copyFileSync(join(repo, "tools/release-binaries.sh"), join(src, "tools/release-binaries.sh"));
  copyFileSync(join(repo, "scripts/install.sh"), join(src, "scripts/install.sh"));
  writeFileSync(join(src, "tools/build-sea.sh"), buildSea); chmodSync(join(src, "tools/build-sea.sh"), 0o755);
  const sums: string[] = [];
  for (const p of new Set([HOST, host, "linux-x64", "linux-arm64", "darwin-x64", "darwin-arm64"])) {
    const name = `node-v${NODE_VERSION}-${p}`, b = join(d, "t", name, "bin");
    mkdirSync(b, { recursive: true });
    writeFileSync(join(b, "node"), p === host ? `#!/bin/sh\necho v${NODE_VERSION}\n` : `node for ${p}`, { mode: 0o755 });
    const r = run("tar", ["-czf", join(nd, `${name}.tar.gz`), "-C", join(d, "t"), name]);
    expect(r.status, r.stderr).toBe(0);
    sums.push(`${sha(join(nd, `${name}.tar.gz`))}  ${name}.tar.gz`);
  }
  writeFileSync(join(nd, "SHASUMS256.txt"), sums.join("\n") + "\n");
  // #643 step 2 [automapal-orcie-be-4]: the host is a uname that says so, and a codesign that logs its arguments (and fails for
  // the binary named in CODESIGN_FAILS), first on PATH. Always, even when the host asked for is this one: on a Mac the real
  // codesign would check the stub's shell scripts and find them unsigned (commander on #1097, batch 6a3cb6b3).
  const fb = join(d, "fakebin"), [os, arch] = host.split("-");
  mkdirSync(fb);
  writeFileSync(join(fb, "uname"), `#!/bin/sh\ncase "$1" in -s) echo ${os === "darwin" ? "Darwin" : "Linux"} ;; -m) echo ${arch === "arm64" ? "arm64" : "x86_64"} ;; esac\n`, { mode: 0o755 });
  writeFileSync(join(fb, "codesign"), `#!/bin/sh\necho "$*" >> "${join(d, "codesign.log")}"\ncase "$*" in *"\${CODESIGN_FAILS:-^}") echo "code object is not signed at all" >&2; exit 1 ;; esac\n`, { mode: 0o755 });
  // [automapal-orcie-be-3] and a curl that only copies file:// URLs, logging each, so the host's curl is never used: on a host
  // without network its curl may be a shim that can't read file:// either ("curl shim: fetch failed", lead on #5063).
  writeFileSync(join(fb, "curl"), FAKE_CURL(join(d, "curl.log")), { mode: 0o755 });
  const path = `${fb}:${process.env.PATH ?? ""}`;
  const go = (env: Record<string, string> = {}) => run("sh", [join(src, "tools/release-binaries.sh"), V, COMMIT, pkg, join(d, "bin")],
    { env: { ...process.env, PATH: path, ORCIE_NODE_DIST: `file://${join(d, "node")}`, ...env } });
  return { d, src, pkg, nd, out: join(d, "bin"), go, codesignLog: join(d, "codesign.log"), curlLog: join(d, "curl.log") };
}

/** release-brew's lines that build bin_note from bin_files: from `bin_names=""` to the `bin_note=` line. [automapal-orcie-be-2] */
const noteBlock = (rb: string) => {
  const lines = rb.split("\n"), to = lines.findIndex((l) => l.startsWith("bin_note="));
  const from = lines.findIndex((l) => l === 'bin_names=""');
  expect(from, "bin_names before bin_note").toBeGreaterThanOrEqual(0);
  expect(to).toBeGreaterThan(from);
  return lines.slice(from, to + 1).join("\n");
};

describe("#643 step 4: tools/release-binaries.sh", () => {
  it("makes orcie-<version>-linux-x64 and -linux-arm64, each with a .sha256 as install.sh reads it, from the package with the pinned Node", () => {
    const s = setup(STUB, "linux-x64");
    writeFileSync(join(s.src, "RELEASE"), "kept\n");
    const r = s.go();
    expect(r.status, r.stderr + r.stdout).toBe(0);
    expect(readdirSync(s.out).sort()).toEqual([`orcie-${V}-linux-arm64`, `orcie-${V}-linux-arm64.sha256`, `orcie-${V}-linux-x64`, `orcie-${V}-linux-x64.sha256`]);
    for (const t of ["linux-x64", "linux-arm64"]) {
      const b = join(s.out, `orcie-${V}-${t}`);
      expect(readFileSync(`${b}.sha256`, "utf8")).toBe(`${sha(b)}  orcie-${V}-${t}\n`);
      const got = readFileSync(b, "utf8");
      expect(got).toContain(`target=${t}\n`);
      expect(got).toContain(`sea-node=v${NODE_VERSION}\n`);
      expect(got).toContain(t === "linux-x64" ? `target-node=#!/bin/sh` : `target-node=node for ${t}\n`);
      expect(got).toContain(`dist=${join(s.pkg, "packages/server/dist")}\n`);
      expect(got).toContain(`web=${join(s.pkg, "apps/web/dist")}\n`);
      expect(got).toContain(`release=${V} ${COMMIT} \n`);
      expect(r.stdout).toContain(`${b} ${sha(b)}`);
    }
    // The checkout's own RELEASE is put back.
    expect(readFileSync(join(s.src, "RELEASE"), "utf8")).toBe("kept\n");
    expect(existsSync(join(s.src, "RELEASE.binaries"))).toBe(false);
    // Every download went through the test's file:// curl, none through the host's. [automapal-orcie-be-3]
    const fetched = readFileSync(s.curlLog, "utf8").trim().split("\n");
    expect(fetched[0]).toBe(`file://${join(s.d, "node", `v${NODE_VERSION}`, "SHASUMS256.txt")}`);
    for (const t of ["linux-x64", "linux-arm64"]) expect(fetched).toContain(`file://${join(s.nd, `node-v${NODE_VERSION}-${t}.tar.gz`)}`);
  });

  // #643 step 5 [automapal-orcie-be-4]: ORCIE_TEST_BUILD=1 (tools/linux-install-e2e.sh's 9.9.8 host) makes test builds; without
  // it, a stray ORCIE_SEA_TEST_BUILD in the environment never reaches build-sea.sh.
  it("ORCIE_TEST_BUILD=1 has build-sea.sh mark the binaries test builds, with a note; otherwise they never are", () => {
    for (const [env, want] of [[{}, ""], [{ ORCIE_SEA_TEST_BUILD: "1" }, ""], [{ ORCIE_TEST_BUILD: "yes" }, ""], [{ ORCIE_TEST_BUILD: "1" }, "1"]] as const) {
      const s = setup(STUB, "linux-x64");
      const r = s.go(env);
      expect(r.status, r.stderr + r.stdout).toBe(0);
      for (const t of ["linux-x64", "linux-arm64"]) expect(readFileSync(join(s.out, `orcie-${V}-${t}`), "utf8"), JSON.stringify(env)).toContain(`# test-build=${want}\n`);
      expect(r.stderr.includes("these binaries are test builds"), JSON.stringify(env)).toBe(want === "1");
    }
  });

  it("build-sea.sh adds the test-build asset only for ORCIE_SEA_TEST_BUILD=1", () => {
    const bs = readFileSync(join(repo, "tools/build-sea.sh"), "utf8");
    const from = bs.indexOf('if [ "${ORCIE_SEA_TEST_BUILD:-}" = 1 ]; then'), to = bs.indexOf("\nfi\n", from);
    expect(from).toBeGreaterThan(bs.indexOf("version.txt\t"));
    expect(from).toBeLessThan(bs.indexOf("sea.json"));
    for (const [v, want] of [["", ""], ["0", ""], ["1", "test-build\t"]] as const) {
      const work = tmp("orcie-seatb-");
      const r = run("sh", ["-euc", `work="$1"; assets="$work/assets.tsv"; : > "$assets"\n${bs.slice(from, to + 4)}cat "$assets"`, "sh", work], { env: { ...process.env, ORCIE_SEA_TEST_BUILD: v } });
      expect(r.status, r.stderr).toBe(0);
      expect(r.stdout, v).toBe(want ? `${want}${join(work, "test-build")}\n` : "");
    }
  });

  it("a Node tarball that doesn't match SHASUMS256.txt: nothing made, exit 1", () => {
    const s = setup();
    const t = join(s.nd, `node-v${NODE_VERSION}-linux-x64.tar.gz`);
    writeFileSync(t, Buffer.concat([readFileSync(t), Buffer.from("x")]));
    const r = s.go();
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("didn't match Node's SHASUMS256.txt");
    expect(existsSync(s.out)).toBe(false);
    expect(existsSync(join(s.src, "RELEASE"))).toBe(false);
  });

  it("both or neither: one target's build failing leaves no binary, and no RELEASE in the checkout", () => {
    for (const fail of ["linux-x64", "linux-arm64"]) {
      const s = setup();
      const r = s.go({ FAIL_TARGET: fail });
      expect(r.status, fail).toBe(1);
      expect(r.stderr).toContain(`the ${fail} binary was not made`);
      expect(existsSync(s.out), fail).toBe(false);
      expect(existsSync(join(s.src, "RELEASE")), fail).toBe(false);
    }
  });

  it("runs this host's binary: one whose --version fails or names another version is never attached", () => {
    if (!["linux-x64", "linux-arm64"].includes(HOST)) return;
    for (const [env, says] of [[{ RUN_FAILS: "1" }, "binary doesn't start: SyntaxError: stub"], [{ RUN_SAYS: "orcie 0.9.3" }, "binary's --version said 'orcie 0.9.3', not orcie 0.9.4"]] as const) {
      const s = setup();
      const r = s.go(env);
      expect(r.status, r.stdout).toBe(1);
      expect(r.stderr).toContain(`the ${HOST} ${says}`);
      expect(existsSync(s.out)).toBe(false);
      expect(existsSync(join(s.src, "RELEASE"))).toBe(false);
    }
  });

  it("a step-1 build-sea.sh (the host's server only): a note, exit 0, nothing made", () => {
    const s = setup(STEP1);
    const r = s.go();
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toContain(`note: no single binaries for ${V}`);
    expect(existsSync(s.out)).toBe(false);
  });

  it("refuses a bad version or commit, and a package without the server or web build", () => {
    const s = setup();
    for (const [v, c] of [["0.9.4; rm -rf /", COMMIT], [V, "HEAD"]] as const) {
      const r = run("sh", [join(s.src, "tools/release-binaries.sh"), v, c, s.pkg, s.out]);
      expect(r.status).toBe(2);
    }
    rmSync(join(s.pkg, "apps/web/dist"), { recursive: true });
    const r = s.go();
    expect(r.status).toBe(1); expect(r.stderr).toContain("apps/web/dist");
  });

  it("release-brew makes them from the release checkout before the GitHub release and attaches them", () => {
    const rb = readFileSync(join(repo, "scripts/release-brew.sh"), "utf8");
    const call = rb.indexOf('env -u ORCIE_TEST_BUILD -u ORCIE_SEA_TEST_BUILD "$work/src/tools/release-binaries.sh" "$ver" "$sha" "$work/pkg" "$work/bin"');
    const gh = rb.indexOf("gh release create");
    expect(call).toBeGreaterThan(rb.indexOf('scripts/package-release.sh "$ver" "$work/pkg"'));
    expect(call).toBeLessThan(gh);
    // #643 step 5 [automapal-orcie-be-4]: the release's files are LATEST and the binaries. #1207: and the package with its .sha256,
    // which installers from 0.1.302 or older need to find the release (d139-install-mirror.test.ts runs that installer).
    expect(rb.slice(gh, rb.indexOf("\n", rb.indexOf("assets/LATEST", gh)))).toContain('assets/LATEST "assets/orcie-$ver.tar.gz" "assets/orcie-$ver.tar.gz.sha256" "${bin_files[@]}"');
    expect(rb.lastIndexOf("git archive HEAD) | tar", gh)).toBeGreaterThan(rb.lastIndexOf('if [ -n "$have_linux" ]; then', gh));
    expect(rb).toContain('bin_files+=("bin/orcie-$ver-$p" "bin/orcie-$ver-$p.sha256")');
    expect(rb).toContain("for p in linux-x64 linux-arm64 darwin-x64 darwin-arm64; do"); // step 2: the Mac's darwin ones too
    // A failure is a note, never the end of the release run.
    expect(rb.slice(call, gh)).toMatch(/\| shown \\\n\s+\|\| echo "note: tools\/release-binaries\.sh \$ver failed\."/);
  });

  // #643 step 5 [automapal-orcie-be-4]: the e2e builds its 9.9.8 host, and only that one, as a test build, then runs the
  // headless setup (fake mode) on it and the reboot gate; install.sh has no switch of its own for it.
  it("linux-install-e2e sets ORCIE_TEST_BUILD only for the 9.9.8 test-build host, and install.sh never reads it", () => {
    const e2e = readFileSync(join(repo, "tools/linux-install-e2e.sh"), "utf8");
    const uses = e2e.split("\n").filter((l) => !l.trimStart().startsWith("#") && l.includes("ORCIE_TEST_BUILD"));
    expect(uses).toEqual([`mkdir -p "$work/tbin"; ORCIE_TEST_BUILD=1 tools/release-binaries.sh 9.9.8 "$(git rev-parse HEAD)" "$work/orcie-9.9.9" "$work/tbin" >/dev/null`]);
    expect(e2e).toContain(`host "$work/tst" 9.9.8 "$work/tbin"`);
    expect(e2e).toContain("ORCIE_RELEASES=/e2e/tst sh /e2e/install.sh --version 9.9.8");
    expect(e2e).toContain("orcie setup --yes --fake");
    expect(e2e).not.toMatch(/^exit 0$/m);
    expect(e2e).not.toMatch(/node-mirror|NODE_VERSION|orcie\.js watch/);
    expect(readFileSync(join(repo, "scripts/install.sh"), "utf8")).not.toMatch(/TEST_BUILD|TEST-BUILD|--fake/);
  });

  // [automapal-orcie-be-4] the nosum leg expects what install.sh says when a release's .sha256 is missing.
  it("linux-install-e2e's nosum leg expects install.sh's own missing-checksum message", () => {
    const e2e = readFileSync(join(repo, "tools/linux-install-e2e.sh"), "utf8");
    const want = /^refused "a binary with no sha256" "([^"]+)"/m.exec(e2e)![1]!;
    expect(readFileSync(join(repo, "scripts/install.sh"), "utf8")).toContain(`die "couldn't get $bname.sha256 for $VERSION: $no_binary"`);
    for (const narch of ["x64", "arm64"]) expect(`couldn't get orcie-9.9.9-linux-${narch}.sha256 for 9.9.9: release 9.9.9 has`).toMatch(new RegExp(want));
  });

  // #643 step 5 [automapal-orcie-be-4]: a release is never a test build. release-brew sets neither switch, and clears both for
  // its release-binaries call, so one left in the releaser's shell can't reach the binaries; the call is run as written.
  it("release-brew never passes ORCIE_TEST_BUILD (or ORCIE_SEA_TEST_BUILD) to release-binaries", () => {
    const rb = rbSrc();
    for (const name of ["ORCIE_TEST_BUILD", "ORCIE_SEA_TEST_BUILD"]) {
      const uses = rb.split("\n").filter((l) => l.includes(name) && !l.trimStart().startsWith("#"));
      expect(uses.length, name).toBeGreaterThan(0);
      for (const l of uses) expect(l.replaceAll(`-u ${name} `, ""), l).not.toContain(name);
    }
    const line = rb.split("\n").find((l) => l.includes('"$work/src/tools/release-binaries.sh" "$ver"'))!;
    const call = line.slice(0, line.indexOf(" 2>&1")).trim();
    expect(call.startsWith("env -u ORCIE_TEST_BUILD -u ORCIE_SEA_TEST_BUILD ")).toBe(true);
    const work = tmp("orcie-brewtb-");
    mkdirSync(join(work, "src/tools"), { recursive: true });
    writeFileSync(join(work, "src/tools/release-binaries.sh"), '#!/bin/sh\necho "tb=${ORCIE_TEST_BUILD:-} sea=${ORCIE_SEA_TEST_BUILD:-} args=$*"\n', { mode: 0o755 });
    const r = run("bash", ["-euc", `work="$1"; ver=1.2.3; sha=abc\n${call}`, "brew", work], { env: { ...process.env, ORCIE_TEST_BUILD: "1", ORCIE_SEA_TEST_BUILD: "1" } });
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toBe(`tb= sea= args=1.2.3 abc ${join(work, "pkg")} ${join(work, "bin")}\n`);
  });

  // #643 step 1/5 [automapal-orcie-be-4]: release-brew's mirror block, run as written (with the lines that decide whether the
  // release has both Linux binaries), with a stub publish-mirror.sh that lists the folder it is given: the binaries
  // release-binaries made are in it beside LATEST (publish-mirror stages and signs every binary there, d139-install-mirror.test.ts);
  // without both Linux binaries there is nothing for install.sh to fetch, so it isn't called.
  const rbSrc = () => readFileSync(join(repo, "scripts/release-brew.sh"), "utf8");
  const haveLinux = () => {
    const lines = rbSrc().split("\n"), i = lines.indexOf("have_linux=1");
    expect(i).toBeGreaterThan(0);
    expect(lines[i + 1]).toMatch(/^for p in linux-x64 linux-arm64; do/);
    return `${lines[i]}\n${lines[i + 1]}\n`;
  };
  const block = () => {
    const rb = rbSrc();
    const from = rb.indexOf('if [ -x "$work/src/tools/publish-mirror.sh" ]');
    const to = rb.indexOf("\n", rb.indexOf("fi\n", rb.indexOf("note: no mirror upload", from)));
    expect(from).toBeGreaterThan(rb.indexOf("gh release create"));
    return rb.slice(from, to + 1);
  };
  const BIN_PLATS = ["linux-x64", "linux-arm64", "darwin-x64", "darwin-arm64"];
  const mirrorRun = (plats: string[]) => {
    const work = tmp("orcie-brewmirror-");
    for (const p of ["src/tools", "assets", "bin", "pkg"]) mkdirSync(join(work, p), { recursive: true });
    writeFileSync(join(work, "assets", "LATEST"), "x");
    writeFileSync(join(work, "src/tools/publish-mirror.sh"), '#!/bin/sh\necho "args: $*"; ls "$2"\n', { mode: 0o755 });
    const files: string[] = [];
    // step 2: a Mac's run makes the darwin pair too, and they go to the mirror the same way.
    for (const p of plats) for (const f of [`orcie-${V}-${p}`, `orcie-${V}-${p}.sha256`]) { writeFileSync(join(work, "bin", f), f); files.push(`bin/${f}`); }
    const script = `set -eu\nwork="$1"; ver="$2"; short=abc; shown() { cat; }; mirror_failed=0\nbin_files=(${files.map((f) => `"${f}"`).join(" ")})\n${haveLinux()}${block()}`;
    const r = run("bash", ["-c", script, "brew", work, V]);
    expect(r.status, r.stderr).toBe(0);
    return { r, work };
  };
  it("release-brew hands the single binaries to publish-mirror beside LATEST, and nothing when a Linux one is missing", () => {
    const { r, work } = mirrorRun(BIN_PLATS);
    expect(r.stdout).toContain(`args: ${V} ${join(work, "assets")} ${join(work, "pkg/install.sh")}`);
    const listed = r.stdout.split("\n").filter((l) => l && !l.startsWith("args: ")).sort();
    expect(listed).toEqual([...BIN_PLATS.flatMap((p) => [`orcie-${V}-${p}`, `orcie-${V}-${p}.sha256`]), "LATEST"].sort());
    expect(readFileSync(join(work, "assets", `orcie-${V}-linux-x64`), "utf8")).toBe(`orcie-${V}-linux-x64`);
    const linuxOnly = mirrorRun(["linux-x64", "linux-arm64"]);
    expect(linuxOnly.r.stdout).toContain("args: ");
    for (const plats of [[], ["linux-x64"], ["linux-arm64", "darwin-arm64"]]) {
      const none = mirrorRun(plats);
      expect(none.r.stdout, plats.join()).toBe(""); // not called; release-brew's earlier note says why
      expect(readdirSync(join(none.work, "assets"))).toEqual(["LATEST"]);
    }
  });

  // [automapal-orcie-be]: a listed binary that is gone by the copy is named and publish-mirror is skipped, not a bare cp error. The
  // GitHub release is already live then, so the rest of release-brew (the tap and the source tag) still runs, and it exits 1 at the
  // end. Runs release-brew from the mirror block to its last line, with gh and git as functions that log what they are asked.
  it("release-brew names a listed single binary that is missing, skips publish-mirror, still pushes the tap and the tag, and exits 1", () => {
    const rb = readFileSync(join(repo, "scripts/release-brew.sh"), "utf8");
    const from = rb.indexOf("mirror_failed=0\n");
    expect(from).toBeGreaterThan(rb.indexOf("gh release create"));
    expect(from).toBeLessThan(rb.indexOf('if [ -x "$work/src/tools/publish-mirror.sh" ]'));
    const work = tmp("orcie-brewmissing-"), cwd = tmp("orcie-brewcwd-");
    for (const p of ["src/tools", "assets", "bin", "pkg", "tap/Casks"]) mkdirSync(join(work, p), { recursive: true });
    writeFileSync(join(work, "assets", "LATEST"), "x");
    writeFileSync(join(work, "src/tools/publish-mirror.sh"), '#!/bin/sh\necho "PUBLISHED"\n', { mode: 0o755 });
    writeFileSync(join(work, "tap/Casks/orcie.rb"), '  version "0.9.3"\n  url "old"\n');
    writeFileSync(join(work, "bin", `orcie-${V}-linux-x64`), "b"); writeFileSync(join(work, "bin", `orcie-${V}-linux-x64.sha256`), "s");
    const files = [`bin/orcie-${V}-linux-x64`, `bin/orcie-${V}-linux-x64.sha256`, `bin/orcie-${V}-linux-arm64`, `bin/orcie-${V}-linux-arm64.sha256`];
    const stubs = [
      'gh() { echo "GH $*"; }',
      'git() { echo "GIT $*"; [ "$1" != ls-remote ]; }',
      "shown() { cat; }",
      'SRC_REPO=a/src; TAP_REPO=a/tap; REL_REPO=a/rel; rel_sha=r1; sha=s1; short=s1; local_src=here; docker_note=none; npm_tgz=""; have_linux=1',
    ].join("\n");
    const script = `set -euo pipefail\nwork="$1"; ver="$2"\n${stubs}\nbin_files=(${files.map((f) => `"${f}"`).join(" ")})\nsite_failed=0\n${rb.slice(from)}`;
    const go = () => cp.spawnSync("bash", ["-c", script, "brew", work, V], { ...BOUND, cwd });
    const r = go();
    expect(r.status, r.stderr + r.stdout).toBe(1);
    expect(r.stderr).toContain(`error: the single binary bin/orcie-${V}-linux-arm64 is missing from ${work}`);
    expect(r.stderr).not.toMatch(/^cp: /m);
    expect(r.stdout).not.toContain("PUBLISHED");
    // The tap and the source tag still follow.
    expect(r.stdout).toContain(`GH repo clone a/tap ${join(work, "tap")}`);
    expect(r.stdout).toContain(`GIT commit -q -s -am orcie ${V}`);
    expect(r.stdout).toContain("GIT push -q origin HEAD:main");
    expect(readFileSync(join(work, "tap/Casks/orcie.rb"), "utf8")).toContain(`version "${V}"`);
    expect(r.stdout).toContain(`GIT tag -a v${V} s1`);
    expect(r.stdout).toContain(`GIT push -q https://github.com/a/src.git refs/tags/v${V}`);
    expect(r.stdout).toContain(`Released orcie ${V} from s1.`);
    expect(r.stdout).toContain(`The mirror step failed`);
    // With every listed binary there, the same lines publish them and exit 0.
    writeFileSync(join(work, "bin", `orcie-${V}-linux-arm64`), "b"); writeFileSync(join(work, "bin", `orcie-${V}-linux-arm64.sha256`), "s");
    writeFileSync(join(work, "tap/Casks/orcie.rb"), '  version "0.9.3"\n  url "old"\n'); rmSync(join(work, "tap/Casks/orcie.rb.bak"), { force: true });
    const ok = go();
    expect(ok.status, ok.stderr + ok.stdout).toBe(0);
    expect(ok.stdout).toContain("PUBLISHED");
    expect(ok.stdout).not.toContain("The mirror step failed");
    expect(existsSync(join(work, "assets", `orcie-${V}-linux-arm64`))).toBe(true);
  });

  // [automapal-orcie-be-3]: publish-mirror itself failing (every binary there) counts as a mirror failure too: named on stderr,
  // the site, the tap and the tag still run, and release-brew exits 1 at the end (it was a note and exit 0).
  it("release-brew names a failed publish-mirror, still runs the site, the tap and the tag, and exits 1", () => {
    const rb = readFileSync(join(repo, "scripts/release-brew.sh"), "utf8");
    const from = rb.indexOf("mirror_failed=0\n");
    expect(from).toBeGreaterThan(rb.indexOf("gh release create"));
    const work = tmp("orcie-brewpubfail-"), cwd = tmp("orcie-brewcwd-");
    for (const p of ["src/tools", "assets", "bin", "pkg", "tap/Casks"]) mkdirSync(join(work, p), { recursive: true });
    writeFileSync(join(work, "src/tools/publish-mirror.sh"), '#!/bin/sh\necho "PUBLISHING"; echo "mirror: upload refused" >&2; exit 3\n', { mode: 0o755 });
    writeFileSync(join(work, "src/tools/release-site.sh"), '#!/bin/sh\necho "SITE $1"\n', { mode: 0o755 });
    writeFileSync(join(work, "tap/Casks/orcie.rb"), '  version "0.9.3"\n  url "old"\n');
    const files = [`bin/orcie-${V}-linux-x64`, `bin/orcie-${V}-linux-x64.sha256`];
    for (const f of files) writeFileSync(join(work, f), "b");
    const stubs = [
      'gh() { echo "GH $*"; }',
      'git() { echo "GIT $*"; [ "$1" != ls-remote ]; }',
      "shown() { cat; }",
      'SRC_REPO=a/src; TAP_REPO=a/tap; REL_REPO=a/rel; rel_sha=r1; sha=s1; short=s1; local_src=here; docker_note=none; npm_tgz=""; have_linux=1',
    ].join("\n");
    const script = `set -euo pipefail\nwork="$1"; ver="$2"\n${stubs}\nbin_files=(${files.map((f) => `"${f}"`).join(" ")})\n${rb.slice(from)}`;
    const r = cp.spawnSync("bash", ["-c", script, "brew", work, V], { ...BOUND, cwd });
    expect(r.status, r.stderr + r.stdout).toBe(1);
    expect(r.stdout).toContain("PUBLISHING");
    expect(r.stdout).toContain("mirror: upload refused");
    expect(r.stderr).toContain(`error: tools/publish-mirror.sh failed (its lines are above); orcie ${V} is not on the mirror.`);
    expect(r.stdout).toContain(`SITE ${V}`);
    expect(r.stdout).toContain(`GIT commit -q -s -am orcie ${V}`);
    expect(r.stdout).toContain("GIT push -q origin HEAD:main");
    expect(r.stdout).toContain(`GIT push -q https://github.com/a/src.git refs/tags/v${V}`);
    expect(r.stdout).toContain(`Released orcie ${V} from s1.`);
    expect(r.stdout).toContain("The mirror step failed");
    expect(r.stdout).not.toContain("The site step failed");
  });

  // #1207 [automapal-orcie-be-4]: release-brew's own package lines, run in bash on a release checkout: orcie-<version>.tar.gz
  // holds the checkout under orcie-<version>/ (what installers from 0.1.302 or older unpack with --strip-components=1), and its
  // .sha256 is the one they check it against.
  it("#1207: release-brew makes the package and its .sha256 from the release checkout", () => {
    const rb = rbSrc(), gh = rb.indexOf("gh release create");
    const from = rb.lastIndexOf('mkdir -p "assets/orcie-$ver"', gh), to = rb.indexOf(" \\\n    && echo \"$ver\" > assets/LATEST", from);
    expect(from).toBeGreaterThan(0); expect(to).toBeGreaterThan(from);
    const work = tmp("orcie-rb-"), rel = join(work, "rel");
    mkdirSync(rel); writeFileSync(join(rel, "RELEASE"), "1.2.3\nabc\n"); writeFileSync(join(rel, "orcie"), "#!/bin/sh\n", { mode: 0o755 });
    const g = (...a: string[]) => expect(run("git", ["-C", rel, "-c", "user.name=t", "-c", "user.email=t@t", ...a]).status).toBe(0);
    g("init", "-q"); g("add", "."); g("commit", "-qm", "r");
    const r = run("bash", ["-euc", `cd "${work}" && ver=1.2.3 && ${rb.slice(from, to)}`]);
    expect(r.status, String(r.stderr)).toBe(0);
    expect(readdirSync(join(work, "assets")).sort()).toEqual(["orcie-1.2.3.tar.gz", "orcie-1.2.3.tar.gz.sha256"]);
    const pkg = join(work, "assets", "orcie-1.2.3.tar.gz");
    expect(readFileSync(`${pkg}.sha256`, "utf8")).toBe(`${createHash("sha256").update(readFileSync(pkg)).digest("hex")}  orcie-1.2.3.tar.gz\n`);
    const out = tmp("orcie-unpack-");
    expect(run("tar", ["-xzf", pkg, "-C", out, "--strip-components=1"]).status).toBe(0);
    expect(readFileSync(join(out, "RELEASE"), "utf8")).toBe("1.2.3\nabc\n");
    expect(existsSync(join(out, "orcie"))).toBe(true);
  });

  // #1107 follow-up [automapal-orcie-be-2]: the note names the binaries actually attached, so a release built on a Mac lists its
  // darwin ones, and one missing a binary doesn't name it. The old fixed note named the two Linux binaries whatever was attached.
  it("release notes name exactly the single binaries attached", () => {
    const rb = readFileSync(join(repo, "scripts/release-brew.sh"), "utf8");
    const note = (files: string[]) => {
      const r = run("bash", ["-uc", `ver=1.2.3; bin_files=(${files.map((f) => `"${f}"`).join(" ")}); ${noteBlock(rb)}; printf '%s' "$bin_note"`]);
      expect(r.status, String(r.stderr)).toBe(0);
      return /^The single binaries \(([^)]*)\)/.exec(String(r.stdout))?.[1];
    };
    const files = (ps: string[]) => ps.flatMap((p) => [`bin/orcie-1.2.3-${p}`, `bin/orcie-1.2.3-${p}.sha256`]);
    expect(note(files(["linux-x64", "linux-arm64", "darwin-x64", "darwin-arm64"])))
      .toBe("orcie-1.2.3-linux-x64, orcie-1.2.3-linux-arm64, orcie-1.2.3-darwin-x64, orcie-1.2.3-darwin-arm64");
    expect(note(files(["linux-x64", "darwin-arm64"]))).toBe("orcie-1.2.3-linux-x64, orcie-1.2.3-darwin-arm64");
  });

  // #643 step 5 [automapal-orcie-be-4]: the notes say why the package is still attached (#1207); a release without both Linux binaries
  // isn't created at all (one note instead). Runs release-brew's own lines in bash.
  it("release notes say why the package is attached, and no release is created without both Linux binaries", () => {
    const rb = rbSrc();
    const noteLine = noteBlock(rb);
    expect(noteLine).toContain("orcie-$ver.tar.gz is attached only so that installers from 0.1.302 or older can find this release");
    const notes = /--notes ("Built from \$SRC_REPO \$short\. \$bin_note")/.exec(rb)?.[1];
    expect(notes).toBeDefined();
    const say = run("bash", ["-uc", `ver=1.2.3; SRC_REPO=a/b; short=abc; bin_files=(bin/orcie-1.2.3-linux-x64 bin/orcie-1.2.3-linux-x64.sha256); ${noteLine}; printf '%s' ${notes}`]);
    expect(say.status, String(say.stderr)).toBe(0);
    expect(String(say.stdout)).toMatch(/^Built from a\/b abc\. The single binaries .* orcie-1\.2\.3\.tar\.gz is attached only so that installers from 0\.1\.302 or older can find this release; they then install the single binary too\. See INSTALL\.md\.$/);
    const gate = (plats: string[]) => run("bash", ["-uc", `ver=1.2.3; bin_files=(${plats.map((p) => `bin/orcie-1.2.3-${p}`).join(" ")}); ${haveLinux()}printf '%s' "$have_linux"`]);
    expect(String(gate(["linux-x64", "linux-arm64"]).stdout)).toBe("1");
    for (const p of [[], ["linux-x64"], ["darwin-x64", "darwin-arm64", "linux-arm64"]]) expect(String(gate(p).stdout), p.join()).toBe("");
    const gh = rb.indexOf("gh release create");
    expect(rb.lastIndexOf('if [ -n "$have_linux" ]; then', gh)).toBeGreaterThan(rb.indexOf("have_linux=1"));
    expect(rb).toContain('else echo "note: no single Linux binaries for $ver, so no GitHub release files and no mirror upload');
  });
});

describe("#643 step 2 [automapal-orcie-be-4]: the darwin binaries, made on a Mac only", () => {
  const ALL = ["linux-x64", "linux-arm64", "darwin-x64", "darwin-arm64"];
  it("on a Mac: all four, the darwin ones checked with codesign --verify, and the Mac's own binary run", () => {
    const s = setup(STUB, "darwin-arm64");
    const r = s.go();
    expect(r.status, r.stderr + r.stdout).toBe(0);
    expect(readdirSync(s.out).sort()).toEqual(ALL.flatMap((t) => [`orcie-${V}-${t}`, `orcie-${V}-${t}.sha256`]).sort());
    for (const t of ALL) {
      const b = join(s.out, `orcie-${V}-${t}`);
      expect(readFileSync(`${b}.sha256`, "utf8")).toBe(`${sha(b)}  orcie-${V}-${t}\n`);
      expect(readFileSync(b, "utf8")).toContain(t === "darwin-arm64" ? "target-node=#!/bin/sh" : `target-node=node for ${t}\n`);
    }
    const log = readFileSync(s.codesignLog, "utf8").trim().split("\n");
    expect(log).toHaveLength(2);
    for (const t of ["darwin-x64", "darwin-arm64"]) expect(log.some((l) => l.startsWith("--verify --strict ") && l.endsWith(`/orcie-${V}-${t}`))).toBe(true);
    expect(r.stdout).not.toContain("no darwin binaries");
    expect(r.stdout).not.toContain("is not a target");
  });

  it("on a Mac, a darwin binary whose signature doesn't verify: none of the four, exit 1", () => {
    for (const t of ["darwin-x64", "darwin-arm64"]) {
      const s = setup(STUB, "darwin-x64");
      const r = s.go({ CODESIGN_FAILS: `orcie-${V}-${t}` });
      expect(r.status, t).toBe(1);
      expect(r.stderr).toContain(`the ${t} binary's signature doesn't hold: code object is not signed at all`);
      expect(existsSync(s.out), t).toBe(false);
      expect(existsSync(join(s.src, "RELEASE")), t).toBe(false);
    }
  });

  it("on Linux: the two Linux binaries only, codesign never called, and a note that darwin is made on a Mac", () => {
    const s = setup(STUB, "linux-arm64");
    const r = s.go();
    expect(r.status, r.stderr + r.stdout).toBe(0);
    expect(readdirSync(s.out).filter((f) => f.includes("darwin"))).toEqual([]);
    expect(readdirSync(s.out)).toHaveLength(4);
    expect(r.stdout).toContain(`note: no darwin binaries for ${V}: they are made and ad-hoc signed on a Mac only (#643).`);
    expect(existsSync(s.codesignLog)).toBe(false);
  });
});
