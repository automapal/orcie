// D117: `sudo orcie upgrade` runs install.sh with Orcie's own Node already first on PATH. Under the package the new launcher had
// to keep its PATH line; #643 step 5 [automapal-orcie-be-4]: the single binary carries its own Node, so an upgrade from a package
// install (an old node/ folder, first on PATH) writes a launcher with no PATH line, and one that runs with no Node anywhere.
// Author: automapal-backend-dev-2.
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const installer = join(dirname(fileURLToPath(import.meta.url)), "../../../../scripts/install.sh");
const BIN = `orcie-1.0.0-${process.platform === "darwin" ? "darwin" : "linux"}-${process.arch === "arm64" ? "arm64" : "x64"}`;

function install(o: { ownNodeFirst: boolean }) {
  const d = mkdtempSync(join(tmpdir(), "d117up-"));
  try {
    const rel = join(d, "rel"); mkdirSync(join(rel, "latest/download"), { recursive: true }); mkdirSync(join(rel, "download/v1.0.0"), { recursive: true });
    writeFileSync(join(rel, "latest/download/LATEST"), "1.0.0\n");
    const bin = join(rel, "download/v1.0.0", BIN);
    writeFileSync(bin, `#!/bin/sh\n[ "$1" = --release ] && { printf '%s\\n%s\\n' "1.0.0" 0123456789abcdef0123456789abcdef01234567; exit 0; }\necho binary\n`); // it names its commit as a release binary does (`--release`), which install.sh writes into RELEASE [automapal-orcie-be-4]
    writeFileSync(`${bin}.sha256`, `${createHash("sha256").update(readFileSync(bin)).digest("hex")}  ${BIN}\n`);
    const dir = join(d, "opt"), binDir = join(d, "bin");
    mkdirSync(join(dir, "node/bin"), { recursive: true }); symlinkSync(process.execPath, join(dir, "node/bin/node"));
    const path = `${o.ownNodeFirst ? join(dir, "node/bin") + ":" : ""}${dirname(process.execPath)}:/usr/bin:/bin`;
    const r = spawnSync("sh", [installer, "--yes", "--dir", dir, "--version", "1.0.0"], { encoding: "utf8", env: { PATH: path, HOME: d, ORCIE_RELEASES: rel, ORCIE_BIN_DIR: binDir, ORCIE_SKIP_DOCKER: "1" } });
    expect(r.status, r.stderr + r.stdout).toBe(0);
    const launcher = join(binDir, "orcie");
    const ran = spawnSync("/bin/sh", [launcher], { encoding: "utf8", env: { PATH: "/nonexistent" } }).stdout;
    return { launcher: readFileSync(launcher, "utf8"), dir, ran };
  } finally { rmSync(d, { recursive: true, force: true }); }
}

describe("D117 an upgrade's launcher needs no Node on PATH (#643 step 5: the single binary)", () => {
  it("when Orcie's own node is the one found first (as under `orcie upgrade` from a package install)", () => {
    const { launcher, dir, ran } = install({ ownNodeFirst: true });
    expect(launcher).not.toContain("PATH=");
    expect(launcher).toContain(`exec "${dir}/releases/1.0.0/orcie" "$@"`);
    expect(ran).toBe("binary\n");
  });
  it("and a system Node gets no PATH line either", () => {
    expect(install({ ownNodeFirst: false }).launcher).not.toContain("PATH=");
  });
});
