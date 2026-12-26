// #643 part 2: scripts/install.sh installs the single binary (orcie-X.Y.Z-<plat>-<arch>) when the release has one for this
// machine, checked like the package (its .sha256 on GitHub, its line in the signed SHA256SUMS on the mirror), and the package
// as before when it hasn't. Runs the real script against local release folders, with a PATH that has no Node.
// Author: automapal-orcie-fe-3.
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const repo = join(__dirname, "../../../..");
const plat = process.platform === "darwin" ? "darwin" : "linux";
const narch = process.arch === "arm64" ? "arm64" : "x64";
const V = "0.9.1";
const BIN_NAME = `orcie-${V}-${plat}-${narch}`;
const tmps: string[] = [];
afterEach(() => { for (const d of tmps.splice(0)) rmSync(d, { recursive: true, force: true }); });
const tmp = (p: string) => { const d = mkdtempSync(join(tmpdir(), p)); tmps.push(d); return d; };
const sha = (f: string) => createHash("sha256").update(readFileSync(f)).digest("hex");
const which = (c: string) => { const r = spawnSync("sh", ["-c", `command -v ${c}`], { encoding: "utf8" }); return r.status === 0 ? r.stdout.trim() : undefined; };
const TOOLS = ["sh", "cp", "mkdir", "rm", "mv", "cat", "tar", "gzip", "grep", "cut", "tr", "sed", "mktemp", "uname", "chmod", "id", "printf", "head", "sha256sum", "shasum", "dirname", "ln", "wc", "env", "curl", "openssl"];

/** A PATH with only the tools above (no node, unless asked), so a case proves the binary needs none. */
function pathWith(extra: string[] = []) {
  const b = tmp("p643-path-");
  for (const t of [...TOOLS, ...extra]) { const w = which(t); if (w) symlinkSync(w, join(b, t)); }
  return b;
}

// #4857 [automapal-orcie-be-4]: a release binary prints its RELEASE ("<version>\n<full commit>") for `--release`, and its short
// commit in --version; install.sh writes that RELEASE beside it, so Orcie's buildId (version+commit) is the package's.
const COMMIT = "0123456789abcdef0123456789abcdef01234567";
/** A stand-in single binary: `pre` runs first; `release` false is one built before `--release` (exits 2 as unknown flags do). */
function binary(o: { pre?: string; release?: boolean; version?: string } = {}) {
  const rel = o.release === false ? `echo "orcie: unknown option --release" >&2; exit 2` : `printf '%s\\n%s\\n' "${V}" "${COMMIT}"`;
  return `#!/bin/sh\n${o.pre ?? ""}case "$1" in --release) ${rel} ;; --version) echo "${o.version ?? `orcie ${V} (built from ${COMMIT.slice(0, 7)})`}" ;; *) echo binary ;; esac\n`;
}

/** The release's two kinds of asset: the package tarball (RELEASE + orcie) and a stand-in single binary. */
function assets(into: string, binBody = binary()) {
  const work = tmp("p643-build-"), pkg = join(work, `orcie-${V}`);
  mkdirSync(pkg); writeFileSync(join(pkg, "RELEASE"), `${V}\n`); writeFileSync(join(pkg, "orcie"), "#!/bin/sh\necho package\n"); chmodSync(join(pkg, "orcie"), 0o755);
  mkdirSync(into, { recursive: true });
  execFileSync("tar", ["-czf", join(into, `orcie-${V}.tar.gz`), "-C", work, `orcie-${V}`]);
  writeFileSync(join(into, BIN_NAME), binBody);
  return { tgz: join(into, `orcie-${V}.tar.gz`), bin: join(into, BIN_NAME) };
}

/** A host laid out like GitHub releases; `binSum` is what the binary's .sha256 says (none: no .sha256, so no binary asset). */
function github(o: { binSum?: "right" | "wrong"; binBody?: string } = {}) {
  const rel = tmp("p643-rel-"), d = join(rel, "download", `v${V}`);
  mkdirSync(join(rel, "latest/download"), { recursive: true }); writeFileSync(join(rel, "latest/download/LATEST"), `${V}\n`);
  const a = assets(d, o.binBody);
  writeFileSync(`${a.tgz}.sha256`, `${sha(a.tgz)}  orcie-${V}.tar.gz\n`);
  if (o.binSum) writeFileSync(`${a.bin}.sha256`, `${o.binSum === "right" ? sha(a.bin) : "0".repeat(64)}  ${BIN_NAME}\n`);
  return rel;
}

function install(env: Record<string, string>, extraTools: string[] = [], script = join(repo, "scripts/install.sh")) {
  const home = tmp("p643-home-");
  const r = spawnSync("sh", [script, "--yes"], {
    encoding: "utf8", timeout: 60_000,
    env: { PATH: pathWith(extraTools), HOME: home, ORCIE_SKIP_DOCKER: "1", ORCIE_INSTALL_DIR: join(home, "install"), ORCIE_BIN_DIR: join(home, "bin"), ...env },
  });
  const launcher = join(home, "bin", "orcie");
  const ran = existsSync(launcher) ? spawnSync("sh", [launcher], { encoding: "utf8", env: { PATH: "/usr/bin:/bin" } }).stdout.trim() : undefined;
  return { ...r, out: `${r.stdout}${r.stderr}`, home, ran, launcher: existsSync(launcher) ? readFileSync(launcher, "utf8") : "" };
}

describe("#643 install.sh from GitHub", { timeout: 60_000 }, () => {
  it("installs the single binary when the release has one for this machine, with no Node anywhere", () => {
    const r = install({ ORCIE_RELEASES: github({ binSum: "right" }) });
    expect(r.status, r.out).toBe(0);
    expect(r.ran).toBe("binary");
    expect(r.out).toContain(`Using the single binary for ${plat}-${narch}.`);
    expect(r.out).toContain("Node.js: not needed");
    expect(r.out).not.toContain("deprecated"); // #643 step 4: only the package path warns [automapal-orcie-be-4]
    expect(r.launcher).not.toContain("PATH=");
    expect(r.launcher).toContain(`exec "${join(r.home, "install", "releases", V, "orcie")}" "$@"`); // the line installed_version and upgrade read
    expect(readFileSync(join(r.home, "install", "releases", V, "RELEASE"), "utf8")).toBe(`${V}\n${COMMIT}\n`); // #4857: with the commit
    expect(existsSync(join(r.home, "install", "node"))).toBe(false);
  });

  // #4857 [automapal-orcie-be-4]: RELEASE held only the version, so Orcie had no buildId and `orcie up` said "install is damaged".
  it("a binary built before --release: RELEASE gets the short commit from --version", () => {
    const r = install({ ORCIE_RELEASES: github({ binSum: "right", binBody: binary({ release: false }) }) });
    expect(r.status, r.out).toBe(0);
    expect(readFileSync(join(r.home, "install", "releases", V, "RELEASE"), "utf8")).toBe(`${V}\n${COMMIT.slice(0, 7)}\n`);
    expect(r.ran).toBe("binary");
  });

  it("a binary whose --release is for another version: falls back to --version's commit", () => {
    const other = binary({ pre: `[ "$1" = --release ] && { printf '9.9.9\\n${"f".repeat(40)}\\n'; exit 0; }\n` });
    const r = install({ ORCIE_RELEASES: github({ binSum: "right", binBody: other }) });
    expect(r.status, r.out).toBe(0);
    expect(readFileSync(join(r.home, "install", "releases", V, "RELEASE"), "utf8")).toBe(`${V}\n${COMMIT.slice(0, 7)}\n`);
  });

  it("a binary that names no commit at all: exit 1, nothing installed", () => {
    const r = install({ ORCIE_RELEASES: github({ binSum: "right", binBody: binary({ release: false, version: `orcie ${V}` }) }) });
    expect(r.status).not.toBe(0);
    expect(r.out).toContain("the single binary doesn't say which commit it was built from. Nothing installed.");
    expect(r.ran).toBeUndefined();
    expect(existsSync(join(r.home, "install", "releases", V))).toBe(false);
    expect(existsSync(join(r.home, "install", "releases", `${V}.new`))).toBe(false);
  });

  it("refuses a binary that doesn't match its .sha256, installing nothing (no quiet switch to the package)", () => {
    const r = install({ ORCIE_RELEASES: github({ binSum: "wrong" }) });
    expect(r.status).not.toBe(0);
    expect(r.out).toContain("didn't match its checksum; nothing installed");
    expect(r.out).not.toContain("Using the single binary"); // said only once the binary is checked [automapal-orcie-be-4]
    expect(r.ran).toBeUndefined();
  });

  // #643 step 4 [automapal-orcie-be-4]: the package path still works, and now says why it was taken and that the package is going.
  it("no binary for this machine (an older release), or ORCIE_NO_BINARY: the package, with the deprecation note", () => {
    const none = install({ ORCIE_RELEASES: github() }, ["node"]);
    expect(none.status, none.out).toBe(0);
    expect(none.ran).toBe("package");
    expect(none.out).not.toContain("Using the single binary");
    expect(none.out).toContain(`Using the package (this release has no single binary for ${plat}-${narch}). Note: the package is deprecated`);
    expect(none.out).toContain("see INSTALL.md");
    const optedOut = install({ ORCIE_RELEASES: github({ binSum: "right" }), ORCIE_NO_BINARY: "1" }, ["node"]);
    expect(optedOut.status, optedOut.out).toBe(0);
    expect(optedOut.ran).toBe("package");
    expect(optedOut.out).toContain("Using the package (ORCIE_NO_BINARY is set). Note: the package is deprecated");
  });
});

// Commander's #1106 run on plain ubuntu:24.04 [automapal-orcie-be-4]: the single binary carries Node's Linux build, which needs
// libatomic.so.1, so install.sh runs the binary before installing it and offers libatomic1 as it does for Node. The stand-in
// binary fails like Node does until the fake apt-get has "installed" libatomic1 (a marker file).
describe("#643 install.sh: a single binary that can't start here", { timeout: 60_000 }, () => {
  const LIBATOMIC = "error while loading shared libraries: libatomic.so.1: cannot open shared object file: No such file or directory";
  function needsLibatomic() {
    const d = tmp("p643-lib-"), marker = join(d, "libatomic"), log = join(d, "apt.log"), fb = join(d, "fakebin");
    const binBody = binary({ pre: `[ -f "${marker}" ] || { echo "$0: ${LIBATOMIC}" >&2; exit 127; }\n` });
    mkdirSync(fb);
    return { marker, log, fb, binBody, apt: (body: string) => writeFileSync(join(fb, "apt-get"), `#!/bin/sh\necho "$*" >> "${log}"\n${body}`, { mode: 0o755 }) };
  }
  const withFake = (fb: string, env: Record<string, string>) => ({ ...env, PATH: `${fb}:${pathWith()}` });

  it("installs libatomic1 with apt (--yes), then the binary, which runs", () => {
    const l = needsLibatomic();
    l.apt(`[ "$1 $3" = "install libatomic1" ] && : > "${l.marker}"\n`);
    const r = install(withFake(l.fb, { ORCIE_RELEASES: github({ binSum: "right", binBody: l.binBody }) }));
    expect(r.status, r.out).toBe(0);
    expect(readFileSync(l.log, "utf8")).toBe("install -y libatomic1\n");
    expect(r.out).toContain("Orcie's single binary needs libatomic1; installing it.");
    expect(r.ran).toBe("binary");
  });

  it("apt's lists empty (a fresh container): apt-get update, then the install again", () => {
    const l = needsLibatomic();
    const updated = `${l.marker}.lists`;
    l.apt(`case "$1" in update) : > "${updated}" ;; install) [ -f "${updated}" ] || { echo "E: Unable to locate package libatomic1" >&2; exit 100; }; : > "${l.marker}" ;; esac\n`);
    const r = install(withFake(l.fb, { ORCIE_RELEASES: github({ binSum: "right", binBody: l.binBody }) }));
    expect(r.status, r.out).toBe(0);
    expect(readFileSync(l.log, "utf8")).toBe("install -y libatomic1\nupdate\ninstall -y libatomic1\n");
    expect(r.ran).toBe("binary");
  });

  it("a binary that still can't start: exit 1, nothing installed, and it says why", () => {
    const l = needsLibatomic();
    l.apt("exit 0\n"); // "installs" nothing that helps
    const r = install(withFake(l.fb, { ORCIE_RELEASES: github({ binSum: "right", binBody: l.binBody }) }));
    expect(r.status).not.toBe(0);
    expect(r.out).toContain(`orcie install: the single binary doesn't run here: `);
    expect(r.out).toContain("libatomic.so.1: cannot open shared object file");
    expect(r.out).toContain("It needs libatomic.so.1, which the libatomic1 package has: run apt-get install -y libatomic1, then run this installer again. Nothing installed.");
    expect(r.ran).toBeUndefined();
    expect(existsSync(join(r.home, "install", "releases", V))).toBe(false);
    expect(existsSync(join(r.home, "install", "releases", `${V}.new`))).toBe(false);
  });

  // #1111 follow-up [automapal-orcie-be-4]: other loader errors name the library, its package for this system's package manager
  // (none is run for them: only libatomic1 is offered), or the glibc the binary needs.
  const fails = (line: string) => `#!/bin/sh\necho "$0: ${line.replace(/`/g, "\\`")}" >&2; exit 127\n`;
  const cases: [string, string, string, string][] = [
    ["libstdc++ with apt", "apt-get", "error while loading shared libraries: libstdc++.so.6: cannot open shared object file: No such file or directory",
      "It needs libstdc++.so.6, which the libstdc++6 package has: run apt-get install -y libstdc++6, then run this installer again. Nothing installed."],
    ["libgcc_s with dnf", "dnf", "error while loading shared libraries: libgcc_s.so.1: cannot open shared object file: No such file or directory",
      "It needs libgcc_s.so.1, which the libgcc package has: run dnf install -y libgcc, then run this installer again. Nothing installed."],
    ["an unknown library, no package manager", "", "error while loading shared libraries: libfoo.so.3: cannot open shared object file: No such file or directory",
      "It needs libfoo.so.3: install the package that has it, then run this installer again. Nothing installed."],
    ["too old a glibc", "apt-get", "/lib/x86_64-linux-gnu/libc.so.6: version `GLIBC_2.34' not found (required by orcie)",
      "It needs glibc 2.34 or newer, and this system's is older. Nothing installed."],
  ];
  it.each(cases)("%s: prints the loader's error and what to install, installs nothing", (_n, pm, line, hint) => {
    const fb = tmp("p643-pm-"), log = join(fb, "pm.log");
    if (pm) writeFileSync(join(fb, pm), `#!/bin/sh\necho "$*" >> "${log}"\n`, { mode: 0o755 });
    const r = install({ ORCIE_RELEASES: github({ binSum: "right", binBody: fails(line) }), PATH: `${fb}:${pathWith()}` });
    expect(r.status).not.toBe(0);
    expect(r.out).toContain(`orcie install: the single binary doesn't run here: `);
    expect(r.out).toContain(`${line}. ${hint}`);
    expect(existsSync(log)).toBe(false); // nothing run for these
    expect(r.ran).toBeUndefined();
    expect(existsSync(join(r.home, "install", "releases", V))).toBe(false);
  });
});

describe("#643 install.sh from the mirror", { timeout: 60_000 }, () => {
  /** A mirror whose SHA256SUMS is signed by a test key pinned in a copy of install.sh; `listBinary` puts the binary in that list. */
  function mirror(listBinary: boolean) {
    const k = tmp("p643-k-"), key = join(k, "release.pem");
    execFileSync("openssl", ["genpkey", "-algorithm", "ed25519", "-out", key]);
    const pub = execFileSync("openssl", ["pkey", "-in", key, "-pubout"], { encoding: "utf8" }).split("\n").filter((l) => l && !l.startsWith("-----")).join("");
    const m = tmp("p643-mirror-"), a = assets(join(m, V));
    writeFileSync(join(m, "LATEST"), `${V}\n`);
    const list = [`${sha(a.tgz)}  orcie-${V}.tar.gz`, ...(listBinary ? [`${sha(a.bin)}  ${BIN_NAME}`] : [])];
    writeFileSync(join(m, V, "SHA256SUMS"), list.join("\n") + "\n");
    execFileSync("openssl", ["pkeyutl", "-sign", "-inkey", key, "-rawin", "-in", join(m, V, "SHA256SUMS"), "-out", join(m, V, "SHA256SUMS.sig")]);
    const sc = join(tmp("p643-sc-"), "install.sh");
    writeFileSync(sc, readFileSync(join(repo, "scripts/install.sh"), "utf8").replace(/^RELEASE_PUBKEY="[^"]*"$/m, `RELEASE_PUBKEY="${pub}"`)
      .replace("https://github.com/automapal/orcie-releases/releases", "http://127.0.0.1:9/unreachable"));
    return { m, sc };
  }

  it("installs the binary only when the signed list names it, with no Node", () => {
    const x = mirror(true);
    const r = install({ ORCIE_MIRROR: "automapal", ORCIE_MIRROR_BASE: x.m }, [], x.sc);
    expect(r.status, r.out).toBe(0);
    expect(r.ran).toBe("binary");
    expect(r.launcher).not.toContain("PATH=");
  });

  // #643 step 1 [automapal-orcie-be-4]: a cloud deployed before the mirror served binaries answers 404 for one the list names.
  it("a binary the signed list names but the mirror can't serve: the signed package instead, and it says so", () => {
    const x = mirror(true);
    rmSync(join(x.m, V, BIN_NAME));
    const r = install({ ORCIE_MIRROR: "automapal", ORCIE_MIRROR_BASE: x.m }, ["node"], x.sc);
    expect(r.status, r.out).toBe(0);
    expect(r.ran).toBe("package");
    expect(r.out).toContain(`Using the package (the single binary for ${plat}-${narch} couldn't be downloaded). Note: the package is deprecated`);
    expect(r.out).not.toContain("Using the single binary");
  });

  it("a binary the signed list doesn't name is never used: the package (and its signed checks) instead", () => {
    const x = mirror(false);
    // A correct .sha256 beside the binary, as on GitHub, must not stand in for the signed list on the mirror. [automapal-orcie-be-4]
    const bin = join(x.m, V, BIN_NAME);
    writeFileSync(`${bin}.sha256`, `${sha(bin)}  ${BIN_NAME}\n`);
    const r = install({ ORCIE_MIRROR: "automapal", ORCIE_MIRROR_BASE: x.m }, ["node"], x.sc);
    expect(r.status, r.out).toBe(0);
    expect(r.ran).toBe("package");
    expect(r.out).not.toContain("Using the single binary");
    expect(r.out).toContain(`Using the package (this release has no single binary for ${plat}-${narch}). Note: the package is deprecated`); // [automapal-orcie-be-4]
  });
});

// #643 docs [automapal-orcie-be-4]: INSTALL.md's binary section quotes install.sh, so it must say what the script says and
// install where the script installs. A changed message or folder in either fails here, not in a user's terminal.
describe("#643: INSTALL.md matches install.sh's binary path", () => {
  const doc = readFileSync(join(repo, "docs/publish/INSTALL.md"), "utf8");
  const script = readFileSync(join(repo, "scripts/install.sh"), "utf8");
  it("the messages, the opt-out and the folders the doc names are install.sh's", () => {
    expect(script).toContain('say "Using the single binary for $plat-$narch."');
    expect(doc).toContain("`Using the single binary for linux-x64` (or `linux-arm64`)");
    expect(script).toContain('say "Node.js: not needed (the single binary carries its own)."');
    expect(doc).toContain("`Node.js: not needed`");
    expect(script).toContain("ORCIE_NO_BINARY");
    expect(doc).toContain("`ORCIE_NO_BINARY=1`");
    expect(script).toContain("${XDG_DATA_HOME:-$HOME/.local/share}/automapal-orcie/install");
    expect(doc).toContain("`~/.local/share/automapal-orcie/install`");
    expect(script).toContain('BIN="${ORCIE_BIN_DIR:-$HOME/.local/bin}"');
    expect(doc).toContain("`~/.local/bin`");
  });
  it("the hand check downloads the names a release attaches, from a folder that may run programs", () => {
    expect(script).toContain('bname="orcie-$VERSION-$plat-$narch"');
    expect(doc).toContain("curl -fsSLO $rel/download/v$v/orcie-$v-linux-$a\n");
    expect(doc).toContain("curl -fsSLO $rel/download/v$v/orcie-$v-linux-$a.sha256\n");
    expect(doc).toContain('mktemp -d "$HOME/orcie-check.XXXXXX"');
    expect(doc).toContain("sha256sum -c orcie-$v-linux-$a.sha256");
  });
  // #1069 review [automapal-orcie-be-4]: the mirror path takes a binary its signed SHA256SUMS lists; the doc must not say otherwise.
  it("the mirror case says what install.sh does: a binary only when the signed list names it", () => {
    expect(script).toContain('bsum="$(signed "$bname")"');
    expect(doc).toContain("From the mirror, it uses a binary only when the release's signed checksum list names it.");
    expect(doc).not.toContain("doesn't serve the binaries");
  });
  // #643 step 4 [automapal-orcie-be-4]: the installer's note points at INSTALL.md, so the doc must carry the deprecation and its window.
  it("the doc says the package is deprecated, how long it stays, and that installs using it say so", () => {
    expect(script).toContain("Note: the package is deprecated and will stop being made in a later release");
    expect(doc).toContain("**The package is deprecated.**");
    expect(doc).toContain("for at least three releases after that");
    expect(doc).toContain("The release notes name the last release");
    expect(doc).toContain("An install that\nuses the package says why, and says the package is going.");
  });
});
