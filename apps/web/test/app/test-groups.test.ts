// #680 [automapal-orcie-fe]: the root vitest.config.mts makes each folder of apps/web/test a project (web/<folder>) and runs only
// what is inside one, so a test file left directly in test/ would never run there (only `npm test` in apps/web would see it).
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const TEST = join(__dirname, "..");

describe("web test folders", () => {
  it("keeps every test file in a group folder, with only the shared setup at the top", () => {
    const loose = readdirSync(TEST, { withFileTypes: true }).filter((d) => d.isFile() && d.name !== "setup.ts").map((d) => d.name);
    expect(loose).toEqual([]);
  });

  it("has a test file in every group folder", () => {
    const groups = readdirSync(TEST, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name);
    expect(groups.length).toBeGreaterThan(1);
    for (const g of groups) expect(readdirSync(join(TEST, g)).some((f) => /\.test\.tsx?$/.test(f)), g).toBe(true);
  });
});
