#!/usr/bin/env node
// Prints the Colima `provision:` block that loads the browser sidecar's AppArmor profile (D58) into Colima's VM at every VM
// start. It embeds the shipped profile (packages/browser/apparmor/orcie-browser), because the VM sees only the home folder
// and the install lives elsewhere. The owner adds it to ~/.colima/default/colima.yaml once, after approving it (it changes
// their Docker host); nothing here edits that file or runs as root.
import { readFileSync } from "node:fs";

const profile = readFileSync(new URL("../../packages/browser/apparmor/orcie-browser", import.meta.url), "utf8");
if (profile.includes("ORCIE_BROWSER_PROFILE_END")) throw new Error("the profile must not contain the heredoc marker");
const body = [
  "set -eu",
  "f=/etc/apparmor.d/orcie-browser",
  "t=$(mktemp)",
  "cat > \"$t\" <<'ORCIE_BROWSER_PROFILE_END'",
  ...profile.replace(/\n$/, "").split("\n"),
  "ORCIE_BROWSER_PROFILE_END",
  "# Load only when missing or changed; never touch docker-default or any other profile.",
  "if ! cmp -s \"$t\" \"$f\" || ! grep -qx 'orcie-browser (enforce)' /sys/kernel/security/apparmor/profiles; then",
  "  install -m 0644 \"$t\" \"$f\"",
  "  apparmor_parser -r \"$f\"",
  "fi",
  "rm -f \"$t\"",
];
process.stdout.write(["provision:", "  - mode: system", "    script: |", ...body.map((l) => (l ? `      ${l}` : ""))].join("\n") + "\n");
