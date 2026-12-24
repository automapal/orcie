// The `orcie` launcher passes only listed commands on to the CLI. `public` (L2.5) was missing from that list, so
// `orcie public on` said "unknown command" on every install while the CLI's own tests passed. Every command the CLI
// handles must be on the launcher's list and in its usage text.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const root = join(__dirname, "../../../..");
const launcher = readFileSync(join(root, "orcie"), "utf8");
const cli = readFileSync(join(root, "packages/server/src/cli/orcie.ts"), "utf8");

describe("the orcie launcher", () => {
  const handled = [...cli.matchAll(/^ {4}case "([a-z0-9-]+)":/gm)].map((m) => m[1]!);
  const listLine = launcher.split("\n").find((l) => /^\s+setup\|up\|/.test(l)) ?? "";
  const allowed = listLine.trim().replace(/\)\s*;;\s*$/, "").split("|");
  it("passes on every command the CLI handles", () => {
    expect(handled.length).toBeGreaterThan(10);
    for (const c of handled) expect(allowed, `launcher list is missing "${c}"`).toContain(c);
  });
  it("names every command in its usage", () => {
    for (const c of handled) expect(launcher, `usage is missing "${c}"`).toMatch(new RegExp(`\\n  ${c}\\b`));
  });
});
