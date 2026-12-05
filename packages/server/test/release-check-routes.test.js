import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
// tools/check-release-package.sh reads the /api/test routes from the packaged server's route table with one pattern and checks
// that a packaged build refuses each one (QA: a fixed list went stale twice). This checks that pattern still finds every
// /api/test path named in server.ts, so a route written in another shape can't slip past the release check.
const root = join(__dirname, "..", "..", "..");
describe("release check covers every /api/test route", () => {
    it("its pattern finds each one", () => {
        const server = readFileSync(join(root, "packages/server/src/adapters/http/server.ts"), "utf8");
        const named = new Set([...server.matchAll(/"(\/api\/test\/[^"\s]*)"/g)].map((m) => m[1]));
        const script = readFileSync(join(root, "tools/check-release-package.sh"), "utf8");
        expect(script).toContain(`grep -ohE 'method: *"[A-Z]+", *pattern: *"/api/test/[^"]*"'`);
        const found = new Set([...server.matchAll(/method: *"[A-Z]+", *pattern: *"(\/api\/test\/[^"]*)"/g)].map((m) => m[1]));
        expect(named.size).toBeGreaterThan(5);
        expect([...named].filter((r) => !found.has(r))).toEqual([]);
    });
});
