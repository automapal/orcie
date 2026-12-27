// #643 step 3 [automapal-orcie-be-4]: tools/linux-install-e2e.sh --server, D117's server install from the single binary, and what
// tools/server-install-e2e.sh needs for it. The e2e itself needs Docker with systemd; these check the scripts here: they parse,
// the server pattern finds the server from the package and the binary (and nothing else), release_dir reads install.sh's
// launcher, and the texts they wait for are the ones install.sh and setup print.
import * as cp from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { imagesFor } from "../../src/cli/ops.js";
import { IMAGE_BUILD_LABEL } from "../../src/domain/agent-containers.js";

const BOUND = { timeout: 30_000, killSignal: "SIGKILL" as const, encoding: "utf8" as const };
const repo = join(__dirname, "../../../..");
const read = (p: string) => readFileSync(join(repo, p), "utf8");
const E2E = read("tools/server-install-e2e.sh");
const LINUX = read("tools/linux-install-e2e.sh");
const INSTALL = read("scripts/install.sh");
const tmps: string[] = [];
afterEach(() => { for (const d of tmps.splice(0)) rmSync(d, { recursive: true, force: true }); });

describe("#643 step 3: the server e2e from the single binary", () => {
  it("both scripts parse", () => {
    for (const f of ["tools/server-install-e2e.sh", "tools/linux-install-e2e.sh"]) {
      const r = cp.spawnSync("bash", ["-n", join(repo, f)], BOUND);
      expect(r.status, `${f}: ${r.stderr}`).toBe(0);
    }
  });

  it("finds the server from the package and from the binary, and not the binary's other bundles", () => {
    const pat = /^SERVER='([^']+)'$/m.exec(E2E)![1]!;
    expect(E2E).not.toMatch(/pgrep[^\n]*'packages\/server\/dist\/main\.js'/); // every pgrep uses the pattern
    const lines = [
      "node --no-warnings /opt/orcie/releases/9.9.9/packages/server/dist/main.js",
      "/opt/orcie/releases/9.9.9/orcie __entry main",
      "/opt/orcie/releases/9.9.9/orcie __entry main --port=7000",
      "/opt/orcie/releases/9.9.9/orcie __entry cli/orcie watch",
      "/opt/orcie/releases/9.9.9/orcie __entry mainly",
      "node /opt/orcie/releases/9.9.9/packages/server/dist/cli/orcie.js watch",
    ];
    const r = cp.spawnSync("grep", ["-E", pat], { ...BOUND, input: lines.join("\n") + "\n" });
    expect(r.stdout.trim().split("\n")).toEqual(lines.slice(0, 3));
  });

  it("release_dir reads the folder from the launcher install.sh writes", () => {
    const launch = /cat > "\$BIN\/orcie\.new" <<LAUNCH\n([\s\S]*?)\nLAUNCH\n/.exec(INSTALL)![1]!;
    const fn = /^release_dir\(\) \{ (sed .*) \/usr\/local\/bin\/orcie; \}$/m.exec(E2E)![1]!;
    const d = mkdtempSync(join(tmpdir(), "orcie-srv-e2e-")); tmps.push(d);
    for (const node of ["", "/opt/orcie/node/bin"]) {
      const sh = `BIN=/usr/local/bin; dest=/opt/orcie/releases/9.9.10; NODE_DIR='${node}'\ncat > "${d}/orcie" <<LAUNCH\n${launch}\nLAUNCH\n${fn} "${d}/orcie"\n`;
      const r = cp.spawnSync("sh", ["-c", sh], BOUND);
      expect(r.status, r.stderr).toBe(0);
      expect(r.stdout).toBe("/opt/orcie/releases/9.9.10\n");
    }
  });

  it("waits for what install.sh and setup print, and the binary layout install.sh makes", () => {
    for (const said of ["Using the single binary for linux-", "Node.js: not needed"]) {
      expect(E2E).toContain(said);
      expect(INSTALL).toContain(said.replace("linux-", "$plat-"));
    }
    const refusal = "must be owned by root and not writable by anyone else";
    expect(E2E).toContain(refusal);
    expect(read("packages/server/src/cli/server-install.ts")).toContain(refusal);
    expect(E2E).toContain('"RELEASE orcie "');
    expect(INSTALL).toContain('cp "$tmp/download" "$dest.new/orcie"; chmod 755 "$dest.new/orcie"');
    expect(INSTALL).toMatch(/> "\$dest\.new\/RELEASE"/); // what goes in it is p643-install-binary's to check (#4857)
    // After the upgrade, exactly one server, so the /proc/<pid>/exe loop can't pass on none (be-3's review). [automapal-orcie-be-4]
    expect(E2E).toContain('[ "$(pgrep -fc "$SERVER")" = 1 ] || { echo "FAIL not one server after the upgrade');
    // The upgrade goes through the binary's own `orcie upgrade` (tools/sea-launcher.cjs), to the version asked for.
    expect(E2E).toMatch(/orcie upgrade \$\{to:\+--version "\$to"\}/);
    expect(read("tools/sea-launcher.cjs")).toMatch(/const COMMANDS = \[[^\]]*"upgrade"/);
  });

  it("--server makes the binaries as a release does, hosts them where install.sh looks, and runs the server e2e on them", () => {
    expect(LINUX).toMatch(/server=""; if \[ "\$\{1:-\}" = --server \]; then server=1; shift; fi\nimage="\$\{1:-ubuntu:24\.04\}"/);
    expect(LINUX).toContain('tools/release-binaries.sh "$v" "$(git rev-parse HEAD)" "$work/orcie-$v" "$work/bin-$v"');
    // install.sh's url is $RELEASES/download/v$VERSION/orcie-$VERSION-$plat-$narch, with its .sha256 beside it.
    expect(INSTALL).toContain('url="$RELEASES/download/v$VERSION/$bname"');
    expect(LINUX).toContain('cp "$3/orcie-$2-linux-$narch" "$3/orcie-$2-linux-$narch.sha256" "$1/download/v$2/"');
    // #643 step 5 [automapal-orcie-be-4]: the hosts carry the binaries only, as a release now does: no package, no Node mirror.
    const srv = LINUX.slice(LINUX.indexOf('if [ -n "$server" ]; then'), LINUX.indexOf("exit 0\nfi\n"));
    expect(srv).not.toContain("tar -czf");
    expect(srv).not.toContain("nodejs.org");
    expect(srv).not.toContain("ORCIE_NODE_DIST");
    for (const v of ["9.9.9", "9.9.10"]) expect(LINUX).toContain(v);
    // Commander's #1207 debian:12 run [automapal-orcie-be-4]: the hosted binaries are checked against their .sha256 on this
    // machine and on the box (and a copy into the box's temp folder), before install.sh runs, so a mismatch names where.
    expect(srv).toContain('(cd "$work/rel/download/v$v" && sha256sum -c --quiet "orcie-$v-linux-$narch.sha256")');
    expect(srv).toContain('(cd "/e2e/rel/download/v$v" && sha256sum -c --quiet "orcie-$v-linux-$NARCH.sha256")');
    expect(srv.indexOf("on the host it did")).toBeLessThan(srv.indexOf("bash /e2e/server-install-e2e.sh 9.9.9"));
    expect(srv.indexOf("disk full?")).toBeGreaterThan(srv.indexOf("on the host it did"));
    expect(LINUX).toMatch(/-e ORCIE_RELEASES=\/e2e\/rel -e ORCIE_INSTALLER=\/e2e\/install\.sh -e ORCIE_EXPECT_BINARY=1 -e ORCIE_UPGRADE_TO=9\.9\.10 \\\n\s+-e ORCIE_IMAGE_REGISTRY=localhost:5000 \\\n\s+"\$cid" bash \/e2e\/server-install-e2e\.sh 9\.9\.9\n/);
    expect(LINUX).toContain("cp scripts/install.sh tools/server-install-e2e.sh \"$work/\"");
    // The server block ends the run: the user install checks below are a separate run.
    const block = LINUX.slice(LINUX.indexOf('if [ -n "$server" ]; then'));
    expect(block.indexOf("exit 0\nfi\n")).toBeLessThan(block.indexOf("tools/check-release-package.sh"));
  });

  // Lead #365 [automapal-orcie-be-4]: a binary install has no packages/ to build from and 9.9.9 has no image on ghcr, so the box
  // gets this checkout's images from its own localhost:5000, under the names, tags and label setup's obtainImage looks for.
  it("--server builds every image setup obtains, labelled with each build id, into a local registry setup and the unit pull from", () => {
    const block = LINUX.slice(LINUX.indexOf('if [ -n "$server" ]; then'), LINUX.indexOf("exit 0\nfi\n"));
    const pairs = [...block.matchAll(/"(orcie-[a-z-]+) (packages\/[a-z]+\/Dockerfile[.a-z]*)"/g)].map((m) => [m[1]!, m[2]!] as const);
    // The same five images setup obtains, each from the Dockerfile ops.ts builds it from, tagged as imageTag tags a build id.
    const ops = read("packages/server/src/cli/ops.ts");
    const sha = "0123456789abcdef0123456789abcdef01234567";
    const want = imagesFor(`9.9.10+${sha}`);
    expect(pairs.map(([n]) => `${n}:9.9.10-${sha}`).sort()).toEqual(Object.values(want).sort());
    for (const [name, file] of pairs) {
      const key = Object.entries(want).find(([, t]) => t.startsWith(`${name}:`))![0];
      expect(ops, `${name} from ${file}`).toContain(`obtainImage(d, "${file}", img.${key}, label)`);
    }
    // Built from each version's package, labelled <version>+<commit> under the label setup checks.
    expect(block).toContain(`label="$(sed -n 's/^export const IMAGE_BUILD_LABEL = "\\(.*\\)";.*/\\1/p' packages/server/src/domain/agent-containers.ts)"`);
    expect(read("packages/server/src/domain/agent-containers.ts")).toContain(`export const IMAGE_BUILD_LABEL = "${IMAGE_BUILD_LABEL}";`);
    expect(block).toContain('-e LABEL="$label" -e SHA="$(git rev-parse HEAD)"');
    expect(block).toContain("for v in 9.9.9 9.9.10; do");
    expect(block).toContain('r="localhost:5000/${x%% *}:$v-$SHA"');
    expect(block).toContain('(cd "/e2e/orcie-$v" && docker build -q --label "$LABEL=$v+$SHA" -t "$r" -f "${x#* }" .');
    // Pushed, and the box's own copies dropped, so setup must pull (and check the label) rather than keep them.
    expect(block).toContain('docker push -q "$r" >/dev/null && docker rmi "$r" >/dev/null');
    expect(block).toMatch(/docker run -d --restart=always -p 127\.0\.0\.1:5000:5000 --name registry registry:2/);
    // The box's dockerd keeps its images on volumes, not on the box's overlay root (overlay on overlay fails to mount), and
    // the volume goes with the box. [automapal-orcie-be-4]
    const box = /\n\s*cid="\$\(docker run -d --privileged [^\n]*"\$srvimg"\)"\n\s*trap '([^']*)' EXIT/.exec(block)!;
    expect(box[0]).toContain(" -v /var/lib/docker ");
    // A Docker on the containerd image store keeps its overlayfs snapshots under /var/lib/containerd. [automapal-orcie-be-4]
    expect(box[0]).toContain(" -v /var/lib/containerd ");
    expect(box[1]).toContain('docker rm -fv "$cid"');
    // ORCIE_IMAGE_REGISTRY for setup's shell and, through a drop-in (setup rewrites the env file), for the unit's `watch` after
    // the upgrade; localhost:5000 is a registry imageRegistryOf accepts.
    expect(block).toContain("-e ORCIE_IMAGE_REGISTRY=localhost:5000");
    expect(block).toContain('printf "[Service]\\nEnvironment=ORCIE_IMAGE_REGISTRY=localhost:5000\\n" > /etc/systemd/system/orcie.service.d/e2e-registry.conf');
    const re = /if \(v\) return \/(.*)\/\.test\(v\)/.exec(read("packages/server/src/cli/ops.ts"))![1]!; // [automapal-orcie-be-2] imageRegistryOf moved to ops.ts
    expect(new RegExp(re).test("localhost:5000")).toBe(true);
    expect(block.indexOf("e2e-registry.conf")).toBeLessThan(block.indexOf("bash /e2e/server-install-e2e.sh"));
  });
});

// #213 [automapal-orcie-be-2]: root with a bare PATH (cron, a unit, `env -i`: no /usr/sbin or /sbin) runs the real setup, a status,
// a restart and the uninstall, so the e2e proves each finds useradd, runuser and the rest by itself.
describe("#213: the server e2e runs root's commands with a bare PATH", () => {
  it("bare() gives the installed command only PATH=/usr/bin:/bin and HOME, nothing of the caller's", () => {
    const fn = /^bare\(\) \{ (.*) \/usr\/local\/bin\/orcie "\$@"; \}$/m.exec(E2E)?.[1];
    expect(fn).toBe("env -i PATH=/usr/bin:/bin HOME=/root");
    const r = cp.spawnSync("bash", ["-c", `bare() { ${fn} /usr/bin/env; }; bare`], { ...BOUND, env: { ...process.env, PATH: `/usr/sbin:/sbin:${process.env.PATH}`, LEAK: "1" } });
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout.trim().split("\n").sort()).toEqual(["HOME=/root", "PATH=/usr/bin:/bin"]);
  });
  it("the first setup, a status, a restart and the uninstall go through bare()", () => {
    for (const line of [
      "bare setup --headless --server --yes </dev/null\nport=",
      "bare status </dev/null >/root/orcie-bare.log 2>&1 ||",
      "bare restart </dev/null >/root/orcie-bare.log 2>&1 ||",
      "bare uninstall --server </dev/null;",
    ]) expect(E2E).toContain(line);
    // the restart must come back, or a bare-PATH restart that stopped the unit would pass
    expect(E2E).toMatch(/bare restart [^\n]*\nwait_for health \|\|/);
  });
});
