// [automapal-orcie-be-2] #680 slice 1: the three server projects of the root vitest.config.mts cover packages/server/test once.
import { readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { SERVER_GROUPS, groupOf, serverTestGroups } from "./test-groups.js";

const serverDir = new URL("../", import.meta.url).pathname;
// Built from pieces so this file's own source doesn't look like a listener test and stays in units.
const START = "start" + "Server";
const CREATE = "create" + "Server(";

describe("server test groups", () => {
  it("puts every test file in exactly one group, and every group has files", () => {
    const groups = serverTestGroups(serverDir);
    const all = SERVER_GROUPS.flatMap((g) => groups[g]);
    const files = readdirSync(new URL("./", import.meta.url)).filter((f) => f.endsWith(".test.ts")).map((f) => `test/${f}`).sort();
    expect([...all].sort()).toEqual(files);
    expect(new Set(all).size).toBe(all.length);
    for (const g of SERVER_GROUPS) expect(groups[g].length, g).toBeGreaterThan(0);
  });

  it("sorts by name first, then by whether the file starts a listener", () => {
    expect(groupOf("c3-peer-dm.test.ts", "")).toBe("peers");
    expect(groupOf("c4-resend.test.ts", `const s = await ${START}({})`)).toBe("peers");
    expect(groupOf("lan-cloud-link.test.ts", `const s = await ${START}({})`)).toBe("listeners");
    expect(groupOf("x.test.ts", `const h = ${CREATE}handler); h.lis` + "ten(0)")).toBe("listeners");
    expect(groupOf("sqlite-setup.test.ts", "new DatabaseSync(path)")).toBe("units");
    expect(groupOf("c30-later.test.ts", "")).toBe("units");
    expect(groupOf("restartServerish.test.ts", "restartServerish()")).toBe("units");
  });

  it("keeps this file itself in units", () => {
    expect(serverTestGroups(serverDir).units).toContain("test/test-groups.test.ts");
  });
});
