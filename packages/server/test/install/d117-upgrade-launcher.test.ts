// D117: `sudo orcie upgrade` runs install.sh with Orcie's own Node already first on PATH; the new launcher must keep its PATH line,
// or every `orcie` command on a box with no system Node breaks after an upgrade. Author: automapal-backend-dev-2.
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const installer = join(dirname(fileURLToPath(import.meta.url)), "../../../../scripts/install.sh");

function install(o: { ownNodeFirst: boolean }) {
  const d = mkdtempSync(join(tmpdir(), "d117up-"));
  try {
    const pkg = join(d, "pkg", "orcie-1.0.0"); mkdirSync(pkg, { recursive: true });
    writeFileSync(join(pkg, "RELEASE"), "1.0.0\n" + "a".repeat(40) + "\n"); writeFileSync(join(pkg, "orcie"), "#!/bin/sh\n"); chmodSync(join(pkg, "orcie"), 0o755);
    const rel = join(d, "rel"); mkdirSync(join(rel, "latest/download"), { recursive: true }); mkdirSync(join(rel, "download/v1.0.0"), { recursive: true });
    writeFileSync(join(rel, "latest/download/LATEST"), "1.0.0\n");
    const tgz = join(rel, "download/v1.0.0/orcie-1.0.0.tar.gz");
    expect(spawnSync("tar", ["-czf", tgz, "-C", join(d, "pkg"), "orcie-1.0.0"]).status).toBe(0);
    writeFileSync(`${tgz}.sha256`, `${createHash("sha256").update(readFileSync(tgz)).digest("hex")}  orcie-1.0.0.tar.gz\n`);
    const dir = join(d, "opt"), bin = join(d, "bin");
    mkdirSync(join(dir, "node/bin"), { recursive: true }); symlinkSync(process.execPath, join(dir, "node/bin/node"));
    const path = `${o.ownNodeFirst ? join(dir, "node/bin") + ":" : ""}${dirname(process.execPath)}:/usr/bin:/bin`;
    const r = spawnSync("sh", [installer, "--yes", "--dir", dir, "--version", "1.0.0"], { encoding: "utf8", env: { PATH: path, HOME: d, ORCIE_RELEASES: rel, ORCIE_BIN_DIR: bin, ORCIE_SKIP_DOCKER: "1" } });
    expect(r.status, r.stderr + r.stdout).toBe(0);
    return { launcher: readFileSync(join(bin, "orcie"), "utf8"), dir };
  } finally { rmSync(d, { recursive: true, force: true }); }
}

describe("D117 an upgrade keeps Orcie's own Node on the launcher's PATH", () => {
  it("when Orcie's own node is the one found first (as under `orcie upgrade`)", () => {
    const { launcher, dir } = install({ ownNodeFirst: true });
    expect(launcher).toContain(`PATH=${dir}/node/bin:$PATH; export PATH`);
  });
  it("and a system Node still gets no PATH line", () => {
    expect(install({ ownNodeFirst: false }).launcher).not.toContain("PATH=");
  });
});
