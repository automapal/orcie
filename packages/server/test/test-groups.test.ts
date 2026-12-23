// [automapal-orcie-be-2] #680 slice 1: the three server projects of the root vitest.config.mts cover packages/server/test once.
// #680 step 4 [automapal-orcie-fe-2]: server/peers is the test/peers/ folder; the flat test/ splits by content.
import { readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { SERVER_GROUPS, groupOf, serverTestGroups } from "./test-groups.js";

const serverDir = new URL("../", import.meta.url).pathname;
// Built from pieces so this file's own source doesn't look like a listener test and stays in units.
const START = "start" + "Server";
const CREATE = "create" + "Server(";

describe("server test groups", () => {
  it("puts every test file under test/ in exactly one group, and every group has files", () => {
    const groups = serverTestGroups(serverDir);
    const all = SERVER_GROUPS.flatMap((g) => groups[g]);
    // Recursive: a test in a new folder that no group reads would run in no project of the root config.
    const files = readdirSync(new URL("./", import.meta.url), { recursive: true }).map(String)
      .filter((f) => f.endsWith(".test.ts")).map((f) => `test/${f}`).sort();
    expect([...all].sort()).toEqual(files);
    expect(new Set(all).size).toBe(all.length);
    for (const g of SERVER_GROUPS) expect(groups[g].length, g).toBeGreaterThan(0);
  });

  it("server/peers is the test/peers/ folder, and no c3-*/c4-* file is left in the flat test/", () => {
    const groups = serverTestGroups(serverDir);
    expect(groups.peers.every((f) => f.startsWith("test/peers/"))).toBe(true);
    expect([...groups.listeners, ...groups.units].filter((f) => /^test\/c[34]-/.test(f))).toEqual([]);
  });

  it("sorts a flat test/ file by whether it starts a listener", () => {
    expect(groupOf(`const s = await ${START}({})`)).toBe("listeners");
    expect(groupOf(`const h = ${CREATE}handler); h.lis` + "ten(0)")).toBe("listeners");
    expect(groupOf("new DatabaseSync(path)")).toBe("units");
    expect(groupOf("restartServerish()")).toBe("units");
  });

  it("keeps this file itself in units", () => {
    expect(serverTestGroups(serverDir).units).toContain("test/test-groups.test.ts");
  });
});
