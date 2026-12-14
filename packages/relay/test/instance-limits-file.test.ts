// D97(a) slice 2, piece 3: the month's count for traffic without a session survives a restart. Author: automapal-backend-dev-2.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { InstanceLimits } from "../src/instance-limits.js";

let dir: string | undefined;
afterEach(() => { if (dir) rmSync(dir, { recursive: true, force: true }); dir = undefined; });
const file = () => join((dir = mkdtempSync(join(tmpdir(), "limits-"))), "sub", "unauth.json");
const MB = 1024 * 1024;

describe("the monthly budget is kept across restarts", () => {
  it("a new run carries on from the saved count, in a 600 file", () => {
    const f = file(); let t = new Date("2026-12-14T10:00:00Z");
    const a = new InstanceLimits({ file: f, now: () => t, monthlyBytes: MB });
    a.add(700 * 1024); a.flush();
    expect(statSync(f).mode & 0o777).toBe(0o600);
    const b = new InstanceLimits({ file: f, now: () => t, monthlyBytes: MB });
    expect(b.open()).toBe(true);
    b.add(400 * 1024);
    expect(b.open()).toBe(false); // 700 KB + 400 KB is over 1 MB: the restart didn't give the budget back
    b.flush();
    expect(new InstanceLimits({ file: f, now: () => t, monthlyBytes: MB }).open()).toBe(false);
    t = new Date("2027-01-01T00:00:01Z");
    expect(new InstanceLimits({ file: f, now: () => t, monthlyBytes: MB }).open()).toBe(true); // a new month starts at zero
  });
  it("writes at most once per interval, and flush writes the rest", () => {
    const f = file(); let t = new Date("2026-12-14T10:00:00Z");
    const a = new InstanceLimits({ file: f, now: () => t, saveMs: 5_000 });
    a.add(10); // first add: written
    a.add(20); // inside the interval: not yet
    expect(JSON.parse(readFileSync(f, "utf8")).used).toBe(10);
    a.flush();
    expect(JSON.parse(readFileSync(f, "utf8")).used).toBe(30);
    t = new Date(t.getTime() + 6_000); a.add(5);
    expect(JSON.parse(readFileSync(f, "utf8")).used).toBe(35);
  });
  it("a file that isn't ours starts from zero instead of failing", () => {
    const f = file(); mkdirSync(dirname(f), { recursive: true });
    for (const junk of ["not json", '{"month":"2026-12","used":-5}', '{"month":"x","used":1}', '{"used":1}']) {
      writeFileSync(f, junk);
      const l = new InstanceLimits({ file: f, now: () => new Date("2026-12-14T10:00:00Z"), monthlyBytes: 10 });
      l.add(5); expect(l.open()).toBe(true);
    }
  });
});
