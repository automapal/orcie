// D139(b): install.sh through the Orcie mirror, and tools/sign-release.sh that signs what the mirror serves. Runs the real
// scripts (a copy with a test key pinned) against a local mirror folder: a fake release (#643 step 5: its single binary, the
// release now; #1207: plus the package, for installers from 0.1.302 or older), and a PATH that holds only the tools named per case. Author: automapal-backend-dev.
import * as cp from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

// Every child here has a bound (a call's own timeout wins). spawnSync blocks the worker, so the describe's 60 s can't end a
// hung child: a `node -e` in release-key-fp.sh that couldn't start its threads at the container's pid cap held this file
// for an hour and the whole run with it. Now that is one failed test after 30 s [automapal-orcie-be-2].
const BOUND = { timeout: 30_000, killSignal: "SIGKILL" as const };
const spawnSync = ((c: string, a: readonly string[], o: cp.SpawnSyncOptions = {}) => cp.spawnSync(c, a, { ...BOUND, ...o })) as typeof cp.spawnSync;
const execFileSync = ((f: string, a?: readonly string[] | cp.ExecFileSyncOptions, o?: cp.ExecFileSyncOptions) =>
  Array.isArray(a) ? cp.execFileSync(f, a, { ...BOUND, ...o }) : cp.execFileSync(f, { ...BOUND, ...(a as cp.ExecFileSyncOptions | undefined) })) as typeof cp.execFileSync;
const repo = join(__dirname, "../../../..");
const plat = process.platform === "darwin" ? "darwin" : "linux";
const narch = process.arch === "arm64" ? "arm64" : "x64";
const V = "0.9.1";
const BIN = `orcie-${V}-${plat}-${narch}`;
const tmps: string[] = [];
afterEach(() => { for (const d of tmps.splice(0)) rmSync(d, { recursive: true, force: true }); });
const tmp = (p: string) => { const d = mkdtempSync(join(tmpdir(), p)); tmps.push(d); return d; };
const sha = (f: string) => createHash("sha256").update(readFileSync(f)).digest("hex");
const which = (c: string) => { const r = spawnSync("sh", ["-c", `command -v ${c}`], { encoding: "utf8" }); return r.status === 0 ? r.stdout.trim() : undefined; };
const BASE_TOOLS = ["sh", "cp", "mkdir", "rm", "mv", "cat", "tar", "gzip", "grep", "cut", "tr", "sed", "mktemp", "uname", "chmod", "id", "printf", "head", "sha256sum", "shasum", "dirname", "ln", "wc", "env", "perl", "curl"];

function keypair(d: string, name: string) {
  const key = join(d, `${name}.pem`);
  execFileSync("openssl", ["genpkey", "-algorithm", "ed25519", "-out", key]);
  const pub = execFileSync("openssl", ["pkey", "-in", key, "-pubout"], { encoding: "utf8" }).split("\n").filter((l) => l && !l.startsWith("-----")).join("");
  return { key, pub };
}

/** A repo copy holding install.sh (with `pub` pinned, and GitHub replaced by a host that refuses at once) and sign-release.sh. */
/** The fingerprint of a base64 public key, as tools/release-key-fp.sh prints it (computed here independently). */
const fpOf = (pub: string) => `SHA256:${createHash("sha256").update(Buffer.from(pub, "base64")).digest("base64").replace(/=+$/, "")}`;
function scripts(pub: string | undefined, floor?: string, fp = pub ? fpOf(pub) : undefined) {
  const d = tmp("orcie-scripts-");
  mkdirSync(join(d, "scripts")); mkdirSync(join(d, "tools"));
  let s = readFileSync(join(repo, "scripts/install.sh"), "utf8");
  // The repo pins the real release key; each test pins its own (or none), whatever the repo holds.
  const pinKey = /^RELEASE_PUBKEY="[A-Za-z0-9+/=]*"$/m, pinFp = /^RELEASE_KEY_FP="[A-Za-z0-9+/:]*"$/m;
  expect(s).toMatch(pinKey); expect(s).toMatch(pinFp);
  s = s.replace(pinKey, `RELEASE_PUBKEY="${pub ?? ""}"`).replace(pinFp, `RELEASE_KEY_FP="${fp ?? ""}"`);
  expect(s).toContain('\nRELEASE_FLOOR=""\n');
  if (floor) s = s.replace('\nRELEASE_FLOOR=""\n', `\nRELEASE_FLOOR="${floor}"\n`);
  s = s.replace("https://github.com/automapal/orcie-releases/releases", "http://127.0.0.1:9/unreachable");
  writeFileSync(join(d, "scripts/install.sh"), s);
  copyFileSync(join(repo, "tools/sign-release.sh"), join(d, "tools/sign-release.sh"));
  copyFileSync(join(repo, "tools/release-key-fp.sh"), join(d, "tools/release-key-fp.sh"));
  copyFileSync(join(repo, "tools/publish-mirror.sh"), join(d, "tools/publish-mirror.sh"));
  return d;
}

/** The mirror folder: this machine's single binary (a stand-in that prints "orcie") and LATEST. #643 step 5: no tarball, no Node
 *  (the current install.sh never fetches the package; #1207's tests below add it for the 0.1.302 installer). */
function mirror() {
  const m = tmp("orcie-mirror-");
  mkdirSync(join(m, V)); writeFileSync(join(m, V, BIN), `#!/bin/sh\n[ "$1" = --release ] && { printf '%s\\n%s\\n' "${V}" 0123456789abcdef0123456789abcdef01234567; exit 0; }\necho orcie\n`); chmodSync(join(m, V, BIN), 0o755);
  writeFileSync(join(m, "LATEST"), `${V}\n`);
  return { m, bin: join(m, V, BIN) };
}

/** A PATH holding only these tools (and node or openssl when asked), so a case decides what the machine has. */
function pathWith(extra: string[]) {
  const b = tmp("orcie-path-");
  for (const t of [...BASE_TOOLS, ...extra]) { const w = which(t); if (w) symlinkSync(w, join(b, t)); }
  return b;
}

function install(sc: string, m: string, o: { tools?: string[]; env?: Record<string, string>; args?: string[]; prep?: (home: string) => void } = {}) {
  const home = tmp("orcie-home-");
  o.prep?.(home);
  const r = spawnSync("sh", [join(sc, "scripts/install.sh"), "--yes", ...(o.args ?? [])], {
    encoding: "utf8", timeout: 60_000,
    env: { PATH: pathWith(o.tools ?? ["openssl"]), HOME: home, ORCIE_SKIP_DOCKER: "1", ORCIE_MIRROR_BASE: m, ORCIE_INSTALL_DIR: join(home, "install"), ORCIE_BIN_DIR: join(home, "bin"), ...(o.env ?? {}) },
  });
  return { ...r, out: `${r.stdout}${r.stderr}`, installed: existsSync(join(home, "bin", "orcie")), home };
}

const sign = (sc: string, m: string, key: string) => spawnSync("sh", [join(sc, "tools/sign-release.sh"), V, join(m, V), key], { encoding: "utf8" });

describe("D139(b): sign-release.sh", { timeout: 60_000 }, () => {
  it("signs SHA256SUMS (the release's single binaries) only with the pinned key, and checks it like install.sh will", () => {
    const k = keypair(tmp("orcie-k-"), "release"), other = keypair(tmp("orcie-k-"), "other");
    const { m, bin } = mirror();
    const sc = scripts(k.pub);
    const r = sign(sc, m, k.key);
    expect(r.status, r.stderr).toBe(0);
    expect(readFileSync(join(m, V, "SHA256SUMS"), "utf8")).toBe(`${sha(bin)}  ${BIN}\n`);
    expect(readFileSync(join(m, V, "SHA256SUMS.sig")).length).toBe(64);
    // #643 step 5 [automapal-orcie-be-4]: every binary in the folder is listed (in platform order). #1207: so is the package,
    // last, for installers from 0.1.302 or older (they refuse a list that doesn't name it).
    const other2 = `orcie-${V}-${plat === "linux" && narch === "x64" ? "darwin-arm64" : "linux-x64"}`;
    writeFileSync(join(m, V, other2), "binary"); writeFileSync(join(m, V, `orcie-${V}.tar.gz`), "package");
    expect(sign(sc, m, k.key).status).toBe(0);
    const lines = readFileSync(join(m, V, "SHA256SUMS"), "utf8").trim().split("\n");
    const names = lines.map((l) => l.split("  ")[1]);
    expect([...names.slice(0, 2)].sort()).toEqual([BIN, other2].sort());
    expect(lines[2]).toBe(`${sha(join(m, V, `orcie-${V}.tar.gz`))}  orcie-${V}.tar.gz`);
    expect(lines).toHaveLength(3);
    rmSync(join(m, V, other2)); rmSync(join(m, V, `orcie-${V}.tar.gz`));
    // Another key, no pinned key, a wrong fingerprint, or no binary at all: nothing signed.
    rmSync(join(m, V, "SHA256SUMS")); rmSync(join(m, V, "SHA256SUMS.sig"));
    expect(sign(sc, m, other.key).stderr).toContain("isn't the release key pinned");
    expect(sign(scripts(undefined), m, k.key).stderr).toContain("pins no release key yet");
    expect(sign(scripts(k.pub, undefined, fpOf(other.pub)), m, k.key).stderr).toContain("isn't the pinned key's fingerprint");
    expect(sign(scripts(k.pub, undefined, ""), m, k.key).stderr).toContain("isn't the pinned key's fingerprint");
    rmSync(bin);
    const none = sign(sc, m, k.key);
    expect([none.status, none.stderr]).toEqual([1, `no single binary orcie-${V}-<platform>-<arch> in ${join(m, V)}; nothing signed\n`]);
    expect(existsSync(join(m, V, "SHA256SUMS"))).toBe(false);
    expect(existsSync(join(m, V, "SHA256SUMS.sig"))).toBe(false);
    // The old 4-argument form (with Node's SHASUMS256.txt) is refused, not half-used.
    expect(spawnSync("sh", [join(sc, "tools/sign-release.sh"), V, join(m, V), k.key, "SHASUMS256.txt"], { encoding: "utf8" }).status).toBe(2);
  });
});

// Each test here runs install.sh (a shell, tar, openssl, curl) a few times. That is about 0.5 s on Linux, but 14–18 s for
// the whole file on a loaded Mac, so the server's 20 s default was too tight (0.1.110 held). The budget is explicit, and
// the floor cases are one test each.
describe("D139(b): install.sh through the mirror", { timeout: 60_000 }, () => {
  function signedMirror() {
    const k = keypair(tmp("orcie-k-"), "release");
    const mm = mirror();
    const sc = scripts(k.pub);
    expect(sign(sc, mm.m, k.key).status).toBe(0);
    return { ...mm, k, sc };
  }

  it("GitHub unreachable: falls back to the mirror, checks the signature, installs the single binary from the signed list", () => {
    const { m, sc } = signedMirror();
    const r = install(sc, m); // no node on PATH, and none is fetched (#643 step 5)
    expect(r.status, r.out).toBe(0);
    expect(r.out).toContain("GitHub can't be reached from here; using the Orcie mirror");
    expect(r.installed).toBe(true);
    expect(readFileSync(join(r.home, "install", "releases", V, "RELEASE"), "utf8")).toBe(`${V}\n0123456789abcdef0123456789abcdef01234567\n`); // version, then commit (#4857) [automapal-orcie-be-4]
    expect(execFileSync(join(r.home, "bin", "orcie"), { encoding: "utf8" })).toBe("orcie\n");
    expect(existsSync(join(r.home, "install", "node"))).toBe(false);
  });

  it("ORCIE_MIRROR=automapal uses it straight away, and with --version too; any other value is refused", () => {
    const { m, sc } = signedMirror();
    const r = install(sc, m, { env: { ORCIE_MIRROR: "automapal", ORCIE_RELEASES: "http://127.0.0.1:9/never" }, args: ["--version", V] });
    expect(r.status, r.out).toBe(0);
    expect(r.out).not.toContain("GitHub can't be reached");
    expect(install(sc, m, { env: { ORCIE_MIRROR: "github" } }).out).toContain("ORCIE_MIRROR can only be automapal");
  });

  it("with ORCIE_RELEASES set, an unreachable host is an error, never a quiet switch to the mirror", () => {
    const { m, sc } = signedMirror();
    const r = install(sc, m, { env: { ORCIE_RELEASES: "http://127.0.0.1:9/chosen" } });
    expect(r.status).not.toBe(0);
    expect(r.installed).toBe(false);
    expect(r.out).not.toContain("using the Orcie mirror");
  });

  it("refuses, installing nothing: a changed binary, a changed or re-signed list, a missing signature, and no pinned key", () => {
    const fresh = () => signedMirror();
    let x = fresh();
    writeFileSync(x.bin, "tampered");
    let r = install(x.sc, x.m);
    expect([r.installed, r.out]).toEqual([false, expect.stringContaining("didn't match its checksum")]);

    // A mirror that swaps the binary and fixes the list to match: the signature no longer holds.
    x = fresh();
    writeFileSync(x.bin, "tampered");
    const list = readFileSync(join(x.m, V, "SHA256SUMS"), "utf8").split("\n");
    list[0] = `${sha(x.bin)}  ${BIN}`;
    writeFileSync(join(x.m, V, "SHA256SUMS"), list.join("\n"));
    r = install(x.sc, x.m);
    expect([r.installed, r.out]).toEqual([false, expect.stringContaining("isn't signed by the Orcie release key")]);

    // Re-signed with a key of the mirror's own.
    x = fresh();
    const theirs = keypair(tmp("orcie-k-"), "theirs");
    execFileSync("openssl", ["pkeyutl", "-sign", "-inkey", theirs.key, "-rawin", "-in", join(x.m, V, "SHA256SUMS"), "-out", join(x.m, V, "SHA256SUMS.sig")]);
    expect(install(x.sc, x.m).out).toContain("isn't signed by the Orcie release key");

    // Another release's list, really signed, served under this version (a version swap): it names no orcie-<V>-<plat>-<arch>.
    x = fresh();
    const swapped = readFileSync(join(x.m, V, "SHA256SUMS"), "utf8").replace(BIN, `orcie-0.9.0-${plat}-${narch}`);
    writeFileSync(join(x.m, V, "SHA256SUMS"), swapped);
    execFileSync("openssl", ["pkeyutl", "-sign", "-inkey", x.k.key, "-rawin", "-in", join(x.m, V, "SHA256SUMS"), "-out", join(x.m, V, "SHA256SUMS.sig")]);
    r = install(x.sc, x.m);
    expect([r.installed, r.out]).toEqual([false, expect.stringContaining(`doesn't name ${BIN}`)]);

    x = fresh();
    rmSync(join(x.m, V, "SHA256SUMS.sig"));
    expect(install(x.sc, x.m).out).toContain("couldn't get the checksum list's signature");

    x = fresh();
    r = install(scripts(undefined), x.m);
    expect([r.installed, r.out]).toEqual([false, expect.stringContaining("no release key pinned yet")]);
  });

  // #643 step 5 [automapal-orcie-be-4]: install.sh fetches no Node, so its version (and a mirror's node/ folder) change nothing.
  it("ORCIE_NODE_VERSION changes nothing, and a node/ folder on the mirror is never read", () => {
    const x = signedMirror();
    mkdirSync(join(x.m, "node", "v26.0.0"), { recursive: true });
    const r = install(x.sc, x.m, { env: { ORCIE_NODE_VERSION: "26.0.0" } });
    expect(r.status, r.out).toBe(0);
    expect(r.installed).toBe(true);
    expect(r.out).not.toContain("node-v");
    expect(existsSync(join(r.home, "install", "node"))).toBe(false);
  });

  it("no curl and no wget: says so, instead of exiting without a word", () => {
    const x = signedMirror();
    const b = pathWith(["openssl"]);
    rmSync(join(b, "curl"), { force: true });
    const home = tmp("orcie-home-");
    const r = spawnSync("sh", [join(x.sc, "scripts/install.sh"), "--yes"], { encoding: "utf8", env: { PATH: b, HOME: home, ORCIE_MIRROR_BASE: x.m } });
    expect([r.status, r.stderr]).toEqual([1, "orcie install: needs curl or wget to download the release.\n"]);
  });

  /** A launcher as an earlier install wrote it, running `version` from `dir` (the install folder by default). */
  const launcher = (version: string, dir?: string) => (home: string) => {
    mkdirSync(join(home, "bin"), { recursive: true });
    writeFileSync(join(home, "bin", "orcie"), `#!/bin/sh\nORCIE_LAUNCHER="${home}/bin/orcie"; export ORCIE_LAUNCHER\nexec "${dir ?? join(home, "install")}/releases/${version}/orcie" "$@"\n`);
  };
  /** A signed mirror and its key, for the floor cases (each case is its own test, so none holds many installs). */
  const signed = () => {
    const k = keypair(tmp("orcie-k-"), "release");
    const mm = mirror();
    expect(sign(scripts(k.pub), mm.m, k.key).status).toBe(0);
    return { k, mm };
  };
  const ranV = (r: { installed: boolean; home: string }) => r.installed && readFileSync(join(r.home, "bin", "orcie"), "utf8").includes(`/releases/${V}/orcie`);

  // The lead's rule: the version installed here is a floor too, and the newer of the two counts.
  it.each([["0.9.2", false], ["0.10.0", false], ["0.9.1", true], ["0.8.10", true]] as const)("installed %s: the mirror's %s installs = %s", (cur, ok) => {
    const { k, mm } = signed();
    const r = install(scripts(k.pub), mm.m, { prep: launcher(cur) });
    expect(ranV(r), r.out).toBe(ok);
    if (!ok) expect(r.out).toContain(`older than the installed ${cur}; nothing installed`);
  });
  it("with both floors, the newer one refuses and is named", () => {
    const { k, mm } = signed();
    expect(install(scripts(k.pub, "0.9.0"), mm.m, { prep: launcher("0.10.0") }).out).toContain("older than the installed 0.10.0");
    expect(install(scripts(k.pub, "0.9.5"), mm.m, { prep: launcher("0.9.0") }).out).toContain("older than this installer's 0.9.5");
  });
  it("an install in another folder still counts; a launcher line that isn't one gives no floor", () => {
    const { k, mm } = signed();
    expect(install(scripts(k.pub), mm.m, { prep: launcher("0.9.9", "/elsewhere") }).out).toContain("older than the installed 0.9.9");
    expect(install(scripts(k.pub), mm.m, { prep: launcher("9.9") }).out).not.toContain("older than");
    expect(install(scripts(k.pub), mm.m, { prep: (h) => { launcher("0.9.9")(h); writeFileSync(join(h, "bin", "orcie"), readFileSync(join(h, "bin", "orcie"), "utf8").replace('"$@"', '"$@" # edited')); } }).out).not.toContain("older than");
  });

  it.each([[undefined, "0.9.5", "the installed 0.9.5"], ["1.0.0", "0.9.0", "this installer's 1.0.0"]] as const)("--allow-downgrade goes back past a floor on purpose and says so (stamp %s, installed %s)", (floor, cur, named) => {
    const { k, mm } = signed();
    const refused = install(scripts(k.pub, floor), mm.m, { prep: launcher(cur) });
    expect(refused.out).toContain(`older than ${named}; nothing installed. To go back on purpose, pass --allow-downgrade.`);
    const r = install(scripts(k.pub, floor), mm.m, { prep: launcher(cur), args: ["--allow-downgrade"] });
    expect(r.status, r.out).toBe(0);
    expect(r.out).toContain(`Going back to ${V} (older than ${named}), as --allow-downgrade asked.`);
    expect(ranV(r)).toBe(true);
  });

  // QA-2 on 23204e73: never back past the installer's own release, compared as numbers.
  it.each([["0.9.2", false], ["0.10.0", false], ["1.0.0", false], ["0.9.1", true], ["0.8.10", true], ["0.9.0", true]] as const)("installer stamped %s: the mirror's version installs = %s", (floor, ok) => {
    const { k, mm } = signed();
    const r = install(scripts(k.pub, floor), mm.m);
    expect(r.installed, r.out).toBe(ok);
    if (!ok) expect(r.out).toContain(`older than this installer's ${floor}`);
  });
  it("from the mirror, only an X.Y.Z version is taken", () => {
    const { k, mm } = signed();
    for (const v of ["0.9", "0.9.1.2", "0..1", ".9.1", "0.9.x"]) {
      expect(install(scripts(k.pub, "0.9.1"), mm.m, { env: { ORCIE_MIRROR: "automapal" }, args: ["--version", v] }).out).toContain(`not a version: ${v}`);
    }
  });

  it("the release stamps its installer with its own version (package-release.sh), and release-brew publishes that copy", () => {
    const pkg = readFileSync(join(repo, "scripts/package-release.sh"), "utf8");
    const line = pkg.split("\n").find((l) => l.startsWith("sed 's/^RELEASE_FLOOR=") && l.includes('> "$out/install.sh"'));
    expect(line).toBeDefined();
    // Run that same sed on the real install.sh, as the packaging does.
    const out = execFileSync("sh", ["-c", line!.replace('> "$out/install.sh"', "").replace("scripts/install.sh", join(repo, "scripts/install.sh"))], { encoding: "utf8", env: { PATH: process.env["PATH"], version: "1.2.3" } });
    expect(out.split("\n")).toContain('RELEASE_FLOOR="1.2.3"');
    expect(pkg).toContain('grep -qx "RELEASE_FLOOR=\\"$version\\"" "$out/install.sh" || {');
    expect(readFileSync(join(repo, "scripts/release-brew.sh"), "utf8")).not.toContain('cp "$work/src/scripts/install.sh"');
  });

  it("checks the signature with Node.js when OpenSSL can't, and refuses when neither is there", () => {
    const x = signedMirror();
    const r = install(x.sc, x.m, { tools: ["node"] }); // a real Node 22+ here, and no openssl
    expect(r.status, r.out).toBe(0);
    const y = signedMirror();
    const none = install(y.sc, y.m, { tools: [] });
    expect([none.installed, none.out]).toEqual([false, expect.stringContaining("neither OpenSSL 3 nor Node.js 22")]);
  });
});

describe("D139(b): the release key's fingerprint, for people to compare (lead on 8121fd91)", () => {
  it("release-key-fp.sh prints SHA256:<base64> of the key's DER, with node or with openssl only", () => {
    const k = keypair(tmp("orcie-k-"), "release");
    const sc = scripts(k.pub);
    for (const tools of [["node"], ["openssl"]]) {
      const r = spawnSync("sh", [join(sc, "tools/release-key-fp.sh")], { encoding: "utf8", env: { PATH: pathWith(tools) } });
      expect([tools[0], r.stdout], r.stderr).toEqual([tools[0], `${fpOf(k.pub)}\n`]);
    }
    expect(spawnSync("sh", [join(repo, "tools/release-key-fp.sh"), "not base64!"], { encoding: "utf8" }).status).toBe(2);
    expect(spawnSync("sh", [join(scripts(undefined), "tools/release-key-fp.sh")], { encoding: "utf8" }).stderr).toContain("no release key pinned");
  });

  it("install.sh says first which release key it pins (or that none is), and the repo's pinned pair agrees", () => {
    const k = keypair(tmp("orcie-k-"), "release");
    const mm = mirror();
    const first = (sc: string) => install(sc, mm.m).stdout.split("\n")[0];
    expect(first(scripts(k.pub, "0.9.0"))).toBe(`Orcie installer 0.9.0, release key ${fpOf(k.pub)}`);
    expect(first(scripts(undefined))).toBe("Orcie installer, release key not pinned (no installs from the mirror)");
    // The source tree: the key and its fingerprint are pinned together, or neither is.
    const src = readFileSync(join(repo, "scripts/install.sh"), "utf8");
    const pinned = /^RELEASE_PUBKEY="([^"]*)"$/m.exec(src)![1]!, fp = /^RELEASE_KEY_FP="([^"]*)"$/m.exec(src)![1]!;
    expect(fp).toBe(pinned ? fpOf(pinned) : "");
    // D139(b): the owner's release key is pinned (the commander's public key and fingerprint), and the install docs list it.
    expect([pinned, fp]).toEqual(["MCowBQYDK2VwAyEAePlRgnRo84+SKji/NnOHqaJP9S8NahLXH1odvUKLG3w=", "SHA256:vYbibmD9o+3NTl1ZX0Hpi2PJNlYHL7R/XyOGpYx3mj0"]);
    expect(readFileSync(join(repo, "docs/publish/INSTALL.md"), "utf8")).toContain(`Orcie release key: \`${fp}\``);
  });
});

// D139(b): release-brew's mirror step, tools/publish-mirror.sh, end to end: a test key from a file (on the release Mac it comes
// from the keychain), a local mirror folder; then install.sh installs from what it published. #643 step 5: the release's
// assets are its single binaries (no Node). #1207 [automapal-orcie-be-4]: and the package, for installers from 0.1.302 or older.
const PKG = `orcie-${V}.tar.gz`;
/** The release's assets folder, as release-brew leaves $work/assets: the binary, the package, each with its .sha256. */
function release(sc: string) {
  const assets = tmp("orcie-assets-");
  writeFileSync(join(assets, BIN), `#!/bin/sh\n[ "$1" = --release ] && { printf '%s\\n%s\\n' "${V}" 0123456789abcdef0123456789abcdef01234567; exit 0; }\necho binary\n`); chmodSync(join(assets, BIN), 0o755);
  writeFileSync(join(assets, `${BIN}.sha256`), `${sha(join(assets, BIN))}  ${BIN}\n`);
  writeFileSync(join(assets, PKG), "package");
  writeFileSync(join(assets, `${PKG}.sha256`), `${sha(join(assets, PKG))}  ${PKG}\n`);
  const installer = join(assets, "install.sh");
  writeFileSync(installer, readFileSync(join(sc, "scripts/install.sh"), "utf8").replace(/^RELEASE_FLOOR=""$/m, `RELEASE_FLOOR="${V}"`));
  return { assets, installer };
}
const publish = (sc: string, r: ReturnType<typeof release>, env: Record<string, string>) =>
  spawnSync("sh", [join(sc, "tools/publish-mirror.sh"), V, r.assets, r.installer], { encoding: "utf8", env: { PATH: process.env.PATH!, ...env } });

describe("D139(b): publish-mirror.sh", { timeout: 60_000 }, () => {
  it("signs and uploads the layout the cloud serves (the binaries and the package), and install.sh installs from it", () => {
    const k = keypair(tmp("orcie-k-"), "release"), sc = scripts(k.pub), r = release(sc), dest = tmp("orcie-dest-");
    const scratch = tmp("orcie-scratch-");
    const p = publish(sc, r, { ORCIE_RELEASE_KEY_FILE: k.key, ORCIE_MIRROR_DEST: dest, TMPDIR: scratch });
    expect(p.status, p.stderr).toBe(0);
    expect(execFileSync("ls", ["-A", scratch], { encoding: "utf8" })).toBe(""); // the 0600 key copy went with its temp folder
    expect(p.stdout).toBe(`orcie ${V} is on the mirror (signed; 1 single binaries).\n`);
    expect(readFileSync(join(dest, "LATEST"), "utf8")).toBe(`${V}\n`);
    expect(readFileSync(join(dest, "install.sh"), "utf8")).toContain(`RELEASE_FLOOR="${V}"`);
    expect(execFileSync("ls", ["-A", join(dest, V)], { encoding: "utf8" }).trim().split("\n").sort()).toEqual([BIN, `${BIN}.sha256`, PKG, `${PKG}.sha256`, "SHA256SUMS", "SHA256SUMS.sig"].sort());
    expect(readFileSync(join(dest, V, "SHA256SUMS"), "utf8")).toBe(`${sha(join(r.assets, BIN))}  ${BIN}\n${sha(join(r.assets, PKG))}  ${PKG}\n`);
    expect(existsSync(join(dest, "node"))).toBe(false);
    // The private key is nowhere in the output or the mirror.
    const pem = readFileSync(k.key, "utf8").split("\n")[1]!;
    expect(`${p.stdout}${p.stderr}`).not.toContain(pem);
    expect(spawnSync("grep", ["-rl", "PRIVATE KEY", dest], { encoding: "utf8" }).status).toBe(1); // no file holds it
    const inst = install(sc, dest, { tools: ["openssl"] });
    expect(inst.installed, inst.out).toBe(true);
    expect(inst.out).toContain(`Using the single binary for ${plat}-${narch}.`);
    expect(execFileSync(join(inst.home, "bin", "orcie"), { encoding: "utf8" })).toBe("binary\n");
  });
  // Owner 2027-01-02 [automapal-commander]: the mirror keeps the newest ORCIE_MIRROR_KEEP versions (default 10), never the
  // one just published, and leaves other names (node/, LATEST, install.sh) alone; 0 keeps every version.
  it("keeps only the newest ORCIE_MIRROR_KEEP versions, by version order, and 0 keeps them all", () => {
    const k = keypair(tmp("orcie-k-"), "release"), sc = scripts(k.pub), r = release(sc), dest = tmp("orcie-dest-");
    const old = ["0.0.2", "0.0.10", "0.1.1", "0.1.9", "0.1.10", "0.1.11", "0.2.0", "0.3.0", "0.4.0", "0.5.0", "0.6.0", "0.7.0"];
    for (const v of [...old, "node"]) mkdirSync(join(dest, v), { recursive: true });
    const p = publish(sc, r, { ORCIE_RELEASE_KEY_FILE: k.key, ORCIE_MIRROR_DEST: dest, ORCIE_MIRROR_KEEP: "10" });
    expect(p.status, p.stderr).toBe(0);
    const left = execFileSync("ls", ["-A", dest], { encoding: "utf8" }).trim().split("\n").sort();
    expect(left).toEqual([V, ...old.slice(3), "LATEST", "install.sh", "node"].sort()); // 13 versions with V: the 3 oldest go
    expect(p.stdout).toContain("mirror: removed 3 older versions, keeping the newest 10.");
    const all = tmp("orcie-dest-");
    for (const v of old) mkdirSync(join(all, v));
    expect(publish(sc, r, { ORCIE_RELEASE_KEY_FILE: k.key, ORCIE_MIRROR_DEST: all, ORCIE_MIRROR_KEEP: "0" }).status).toBe(0);
    for (const v of old) expect(existsSync(join(all, v))).toBe(true);
  });
  // #643 follow-up (lead on fe3/643-download-page@70c9dae0): a binary that doesn't match its .sha256 stops the run.
  // Author: automapal-orcie-fe-3. #643 step 5 [automapal-orcie-be-4]: so does a folder with no binary at all.
  it("#643: a binary that doesn't match its .sha256, has none, or isn't there: nothing is uploaded", () => {
    const k = keypair(tmp("orcie-k-"), "release"), sc = scripts(k.pub), r = release(sc);
    const d1 = tmp("orcie-dest-");
    writeFileSync(join(r.assets, BIN), "#!/bin/sh\necho changed\n");
    const bad = publish(sc, r, { ORCIE_RELEASE_KEY_FILE: k.key, ORCIE_MIRROR_DEST: d1 });
    expect(bad.status).not.toBe(0); expect(bad.stderr).toContain(`${BIN} didn't match its .sha256`);
    expect(execFileSync("ls", ["-A", d1], { encoding: "utf8" })).toBe("");
    rmSync(join(r.assets, `${BIN}.sha256`));
    const d2 = tmp("orcie-dest-");
    const nosum = publish(sc, r, { ORCIE_RELEASE_KEY_FILE: k.key, ORCIE_MIRROR_DEST: d2 });
    expect(nosum.status).not.toBe(0); expect(nosum.stderr).toContain(`${BIN}.sha256`);
    expect(execFileSync("ls", ["-A", d2], { encoding: "utf8" })).toBe("");
    rmSync(join(r.assets, BIN));
    const d3 = tmp("orcie-dest-");
    const none = publish(sc, r, { ORCIE_RELEASE_KEY_FILE: k.key, ORCIE_MIRROR_DEST: d3 });
    expect([none.status, none.stderr]).toEqual([1, `no single binary orcie-${V}-<platform>-<arch> in ${r.assets}; nothing uploaded\n`]);
    expect(execFileSync("ls", ["-A", d3], { encoding: "utf8" })).toBe("");
  });
  // #1207 [automapal-orcie-be-4]: 0.1.303's mirror release had no package, so no installer from 0.1.302 or older could take it.
  it("#1207: a package that is missing, has no .sha256, or doesn't match it: nothing is uploaded", () => {
    const k = keypair(tmp("orcie-k-"), "release"), sc = scripts(k.pub);
    const cases: [string, (a: string) => void, string][] = [
      ["missing", (a) => rmSync(join(a, PKG)), `no %A/${PKG} (installers from 0.1.302 or older need it to upgrade); nothing uploaded\n`],
      ["no .sha256", (a) => rmSync(join(a, `${PKG}.sha256`)), `no %A/${PKG}.sha256; nothing uploaded\n`],
      ["changed", (a) => writeFileSync(join(a, PKG), "changed"), `${PKG} didn't match its .sha256; nothing uploaded\n`],
    ];
    for (const [what, spoil, says] of cases) {
      const r = release(sc), d = tmp("orcie-dest-");
      spoil(r.assets);
      const p = publish(sc, r, { ORCIE_RELEASE_KEY_FILE: k.key, ORCIE_MIRROR_DEST: d });
      expect([what, p.status, p.stderr]).toEqual([what, 1, says.replace("%A", r.assets)]);
      expect(execFileSync("ls", ["-A", d], { encoding: "utf8" })).toBe("");
    }
  });
  it("without ORCIE_MIRROR_DEST it uploads nothing and says so; with another key, nothing is uploaded", () => {
    const k = keypair(tmp("orcie-k-"), "release"), other = keypair(tmp("orcie-k-"), "other"), sc = scripts(k.pub), r = release(sc);
    const none = publish(sc, r, { ORCIE_RELEASE_KEY_FILE: k.key });
    expect([none.status, none.stdout]).toEqual([0, `note: ORCIE_MIRROR_DEST is not set; orcie ${V} is not on the mirror.\n`]);
    const d1 = tmp("orcie-dest-");
    const wrong = publish(sc, r, { ORCIE_RELEASE_KEY_FILE: other.key, ORCIE_MIRROR_DEST: d1 });
    expect(wrong.status).not.toBe(0); expect(wrong.stderr).toContain("isn't the release key pinned");
    expect(execFileSync("ls", ["-A", d1], { encoding: "utf8" })).toBe("");
  });
  it("to a host:folder it uploads with rsync, which (as on macOS) makes no missing parent folder itself and has no --chmod", () => {
    const k = keypair(tmp("orcie-k-"), "release"), sc = scripts(k.pub), r = release(sc), root = tmp("orcie-host-"), bin = tmp("orcie-bin-"), calls = join(bin, "calls");
    // A stand-in rsync: the last argument is host:path under $root; like rsync without --mkpath, the destination's parent must exist.
    writeFileSync(join(bin, "rsync"), `#!/bin/sh
for a; do last="$a"; done; for a; do case "$a" in --chmod*) echo "rsync: unrecognized option '--chmod'" >&2; exit 1 ;; -*) ;; *) [ "$a" = "$last" ] || src="$a" ;; esac; done
echo "$*" >> "${calls}"
d="${root}/\${last#*:}"; case "$d" in */) d="\${d%/}" ;; esac
[ -d "$(dirname "$d")" ] || { echo "mkdir failed: No such file or directory" >&2; exit 11; }
case "$src" in */) mkdir -p "$d"; cp -Rp "$src." "$d/" ;; *) cp -p "$src" "$d" ;; esac # -p: rsync -a keeps the modes
`); chmodSync(join(bin, "rsync"), 0o755);
    const p = spawnSync("sh", [join(sc, "tools/publish-mirror.sh"), V, r.assets, r.installer], { encoding: "utf8", env: { PATH: `${bin}:${process.env.PATH!}`, ORCIE_RELEASE_KEY_FILE: k.key, ORCIE_MIRROR_DEST: "mirror-host:/srv/rel" } });
    mkdirSync(join(root, "srv"), { recursive: true }); // (the first run above had no /srv: it must fail, not half-publish LATEST)
    expect(p.status).not.toBe(0); expect(existsSync(join(root, "srv/rel/LATEST"))).toBe(false);
    mkdirSync(join(root, "srv/rel"));
    const q = spawnSync("sh", [join(sc, "tools/publish-mirror.sh"), V, r.assets, r.installer], { encoding: "utf8", env: { PATH: `${bin}:${process.env.PATH!}`, ORCIE_RELEASE_KEY_FILE: k.key, ORCIE_MIRROR_DEST: "mirror-host:/srv/rel" } });
    expect(q.status, q.stderr).toBe(0);
    expect(existsSync(join(root, "srv/rel", V, BIN))).toBe(true);
    expect(readFileSync(join(root, "srv/rel/LATEST"), "utf8")).toBe(`${V}\n`);
    const lines = readFileSync(calls, "utf8").trim().split("\n");
    expect(lines.at(-1)).toContain("mirror-host:/srv/rel/LATEST"); // LATEST last
    // The modes come from the staged tree (rsync -a keeps them): world-readable files and folders on the mirror.
    expect(statSync(join(root, "srv/rel/LATEST")).mode & 0o777).toBe(0o644);
    expect(statSync(join(root, "srv/rel", V)).mode & 0o777).toBe(0o755);
    const inst = install(sc, join(root, "srv/rel"), { tools: ["openssl"] });
    expect(inst.installed, inst.out).toBe(true);
  });
  it("refuses an installer not stamped with this version, and release-brew runs it after the GitHub release", () => {
    const k = keypair(tmp("orcie-k-"), "release"), sc = scripts(k.pub), r = release(sc);
    writeFileSync(r.installer, readFileSync(join(sc, "scripts/install.sh"), "utf8"));
    const p = publish(sc, r, { ORCIE_RELEASE_KEY_FILE: k.key, ORCIE_MIRROR_DEST: tmp("orcie-dest-") });
    expect(p.status).not.toBe(0); expect(p.stderr).toContain("isn't stamped with");
    const rb = readFileSync(join(repo, "scripts/release-brew.sh"), "utf8");
    const at = rb.indexOf('"$work/src/tools/publish-mirror.sh" "$ver" "$work/assets" "$work/pkg/install.sh"');
    expect(at).toBeGreaterThan(rb.indexOf("gh release create"));
    expect(at).toBeLessThan(rb.indexOf('git worktree remove --force "$work/src"'));
  });
});


// #1207 [automapal-orcie-be-4]: an install at 0.1.302 or older upgrades with its own install.sh (`orcie upgrade` runs the one it
// has), which looks for the package orcie-<version>.tar.gz (on GitHub its .sha256, on the mirror its line in the signed
// SHA256SUMS) before the single binary. 0.1.303 published no package, so none of them could upgrade. fixtures/install-0.1.302.sh
// is v0.1.302's scripts/install.sh byte for byte (a fixture, as CI's checkout has no tags); here it gets the test key pinned and
// GitHub replaced by a host that refuses at once, and runs against what publish-mirror.sh uploads and what release-brew.sh
// attaches to the GitHub release (the same assets folder).
describe("#1207: the installer from 0.1.302 upgrades to a release made now", { timeout: 60_000 }, () => {
  function oldScripts(pub: string) {
    const d = tmp("orcie-old-");
    mkdirSync(join(d, "scripts"));
    let s = readFileSync(join(__dirname, "fixtures/install-0.1.302.sh"), "utf8");
    const pinKey = /^RELEASE_PUBKEY="[A-Za-z0-9+/=]*"$/m, pinFp = /^RELEASE_KEY_FP="[A-Za-z0-9+/:]*"$/m;
    expect(s).toMatch(pinKey); expect(s).toMatch(pinFp); expect(s).toContain("https://github.com/automapal/orcie-releases/releases");
    s = s.replace(pinKey, `RELEASE_PUBKEY="${pub}"`).replace(pinFp, `RELEASE_KEY_FP="${fpOf(pub)}"`)
      .replace("https://github.com/automapal/orcie-releases/releases", "http://127.0.0.1:9/unreachable");
    writeFileSync(join(d, "scripts/install.sh"), s);
    return d;
  }
  /** An install at 0.1.302, as that installer left it (the launcher is how it reads the installed version). */
  const at302 = (home: string) => {
    mkdirSync(join(home, "bin"), { recursive: true });
    writeFileSync(join(home, "bin", "orcie"), `#!/bin/sh\nexec "${join(home, "install")}/releases/0.1.302/orcie" "$@"\n`, { mode: 0o755 });
  };
  const upgraded = (r: ReturnType<typeof install>) => {
    expect(r.status, r.out).toBe(0);
    expect(r.out).toContain(`Using the single binary for ${plat}-${narch}.`);
    expect(r.out).toContain(`Orcie ${V} is installed`);
    expect(readFileSync(join(r.home, "bin", "orcie"), "utf8")).toContain(`/releases/${V}/orcie" "$@"`);
    expect(readFileSync(join(r.home, "install", "releases", V, "RELEASE"), "utf8")).toBe(`${V}\n0123456789abcdef0123456789abcdef01234567\n`);
  };

  it("from the mirror (ORCIE_MIRROR=automapal, and when GitHub can't be reached), with and without --version", () => {
    const k = keypair(tmp("orcie-k-"), "release"), sc = scripts(k.pub), r = release(sc), dest = tmp("orcie-dest-");
    expect(publish(sc, r, { ORCIE_RELEASE_KEY_FILE: k.key, ORCIE_MIRROR_DEST: dest }).status).toBe(0);
    const old = oldScripts(k.pub);
    upgraded(install(old, dest, { env: { ORCIE_MIRROR: "automapal" }, prep: at302 }));
    upgraded(install(old, dest, { args: ["--version", V], prep: at302 }));
    const fell = install(old, dest, { prep: at302 });
    upgraded(fell);
    expect(fell.out).toContain("GitHub can't be reached from here; using the Orcie mirror");
  });

  it("from a host laid out like the GitHub release (ORCIE_RELEASES), with and without --version", () => {
    const k = keypair(tmp("orcie-k-"), "release"), sc = scripts(k.pub), r = release(sc);
    const gh = tmp("orcie-gh-");
    mkdirSync(join(gh, "download", `v${V}`), { recursive: true }); mkdirSync(join(gh, "latest", "download"), { recursive: true });
    for (const f of [BIN, `${BIN}.sha256`, PKG, `${PKG}.sha256`]) copyFileSync(join(r.assets, f), join(gh, "download", `v${V}`, f));
    writeFileSync(join(gh, "latest", "download", "LATEST"), `${V}\n`);
    const old = oldScripts(k.pub), nowhere = join(tmp("orcie-nomirror-"), "none");
    upgraded(install(old, nowhere, { env: { ORCIE_RELEASES: gh }, prep: at302 }));
    upgraded(install(old, nowhere, { env: { ORCIE_RELEASES: gh }, args: ["--version", V], prep: at302 }));
    // 0.1.303's GitHub release: no package, so no .sha256 for it.
    rmSync(join(gh, "download", `v${V}`, `${PKG}.sha256`));
    const no = install(old, nowhere, { env: { ORCIE_RELEASES: gh }, prep: at302 });
    expect([no.status, no.out]).toEqual([1, expect.stringContaining(`couldn't get the checksum for ${V}; nothing installed.`)]);
    expect(existsSync(join(no.home, "install", "releases", V))).toBe(false);
  });

  it("control: a mirror release signed without the package (0.1.303's shape) is refused by it", () => {
    const k = keypair(tmp("orcie-k-"), "release"), sc = scripts(k.pub), r = release(sc), dest = tmp("orcie-dest-");
    expect(publish(sc, r, { ORCIE_RELEASE_KEY_FILE: k.key, ORCIE_MIRROR_DEST: dest }).status).toBe(0);
    rmSync(join(dest, V, PKG)); rmSync(join(dest, V, `${PKG}.sha256`));
    expect(sign(sc, dest, k.key).status).toBe(0);
    expect(readFileSync(join(dest, V, "SHA256SUMS"), "utf8")).not.toContain(PKG);
    const no = install(oldScripts(k.pub), dest, { env: { ORCIE_MIRROR: "automapal" }, prep: at302 });
    expect([no.status, no.out]).toEqual([1, expect.stringContaining(`the signed checksum list for ${V} doesn't name ${PKG}; nothing installed.`)]);
    expect(existsSync(join(no.home, "install", "releases", V))).toBe(false);
  });
});
