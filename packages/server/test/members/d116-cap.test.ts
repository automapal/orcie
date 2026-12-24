// D116: the daily turn cap's counting. Author: automapal-backend-dev-2
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { openSqlitePeople } from "../../src/adapters/sqlite-people.js";

describe("D116 takeDmTurn", () => {
  it("counts per member and day, notifies once past the cap, and starts fresh the next day", () => {
    const p = openSqlitePeople(mkdtempSync(join(tmpdir(), "orcie-d116c-")), "default", new Date());
    p.setDmCap("owner", 2);
    expect(p.takeDmTurn("owner", "2026-12-13")).toEqual({ ok: true, notify: false });
    expect(p.takeDmTurn("owner", "2026-12-13")).toEqual({ ok: true, notify: false });
    expect(p.takeDmTurn("owner", "2026-12-13")).toEqual({ ok: false, notify: true });
    expect(p.takeDmTurn("owner", "2026-12-13")).toEqual({ ok: false, notify: false });
    expect(p.takeDmTurn("owner", "2026-12-14")).toEqual({ ok: true, notify: false }); // midnight resets it
    expect(p.dmCap("someone-else")).toBe(50);
  });
});
