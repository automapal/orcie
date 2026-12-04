import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// Every test-only route must be on tools/check-release-package.sh's list, which checks that a packaged build refuses each one
// (QA: the list went stale twice). This compares the routes declared in server.ts with the script's list.
const root = join(__dirname, "..", "..", "..");
describe("release check covers every /api/test route", () => {
  it("lists each one", () => {
    const server = readFileSync(join(root, "packages/server/src/adapters/http/server.ts"), "utf8");
    const declared = new Set([...server.matchAll(/method: "([A-Z]+)", pattern: "(\/api\/test\/[^"]+)"/g)].map((m) => `${m[1]} ${m[2]}`));
    const script = readFileSync(join(root, "tools/check-release-package.sh"), "utf8");
    const listed = new Set([...script.matchAll(/"([A-Z]+) (\/api\/test\/[^"?]+)[^"]*"/g)].map((m) => `${m[1]} ${m[2]}`));
    expect(declared.size).toBeGreaterThan(5);
    expect([...declared].filter((r) => !listed.has(r))).toEqual([]);
  });
});
