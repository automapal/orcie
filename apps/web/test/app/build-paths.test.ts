import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

// A deep link such as /c/dm-echo is served the same index.html, so asset URLs must not be
// relative to the page, or the browser asks /c/assets/... and gets HTML back.
const root = process.cwd().endsWith("apps/web") ? process.cwd() : resolve(process.cwd(), "apps/web");
describe("build config", () => {
  it("uses absolute same-origin asset paths", () => {
    const cfg = readFileSync(resolve(root, "vite.config.ts"), "utf8");
    expect(cfg).not.toMatch(/base:\s*["']\.\/?["']/);
    expect(cfg).toMatch(/base:\s*"\/"/);
  });
});
