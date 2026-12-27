// #187: install.sh detects an actually openable /dev/tty and tells a noninteractive user how to install libatomic1. Author: automapal-orcie-be-3.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const installer = readFileSync(join(__dirname, "../../../../scripts/install.sh"), "utf8");

describe("#187 Linux install without a controlling terminal", () => {
  it("uses an open probe for /dev/tty and gives the unattended recovery commands", () => {
    expect(installer).toContain("if (: </dev/tty) 2>/dev/null; then");
    expect(installer).not.toContain("[ -r /dev/tty ] && [ -w /dev/tty ]");
    expect(installer).toContain("Re-run with | sudo sh -s -- --yes, or run apt-get install -y libatomic1.");
  });
});
