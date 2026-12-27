// [automapal-orcie-be-2] Store setup runs at synchronous=NORMAL and every store is back at FULL before use.
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import { beginSetup, runLevel } from "../../src/adapters/sqlite-setup.js";

const sync = (db: DatabaseSync) => (db.prepare("PRAGMA synchronous").get() as { synchronous: number }).synchronous;
let dir: string | undefined;
afterEach(() => { vi.unstubAllEnvs(); if (dir) rmSync(dir, { recursive: true, force: true }); dir = undefined; });

describe("beginSetup", () => {
  it("lowers synchronous to NORMAL for setup and restores FULL when done, keeping the setup's writes", () => {
    vi.stubEnv("ORCIE_TEST_SQLITE_SYNC", "");
    dir = mkdtempSync(join(tmpdir(), "orcie-setup-"));
    const db = new DatabaseSync(join(dir, "orcie.db"));
    db.exec("PRAGMA journal_mode = WAL");
    expect(sync(db)).toBe(2);
    const done = beginSetup(db);
    expect(sync(db)).toBe(1);
    db.exec("CREATE TABLE IF NOT EXISTS t (x INTEGER)");
    db.exec("INSERT INTO t VALUES (1)");
    done();
    expect(sync(db)).toBe(2);
    db.close();
    const again = new DatabaseSync(join(dir, "orcie.db"));
    expect(again.prepare("SELECT x FROM t").all()).toEqual([{ x: 1 }]);
    again.close();
  });
});

describe("runLevel", () => {
  it("is FULL unless both ORCIE_TEST_SQLITE_SYNC=OFF and vitest are set, and only OFF is honoured", () => {
    expect(runLevel({})).toBe("FULL");
    expect(runLevel({ ORCIE_TEST_SQLITE_SYNC: "OFF" })).toBe("FULL"); // a real server with a stray variable
    expect(runLevel({ VITEST: "true" })).toBe("FULL");
    expect(runLevel({ ORCIE_TEST_SQLITE_SYNC: "NORMAL", VITEST: "true" })).toBe("FULL");
    expect(runLevel({ ORCIE_TEST_SQLITE_SYNC: "OFF; DROP TABLE x", VITEST: "true" })).toBe("FULL");
    expect(runLevel({ ORCIE_TEST_SQLITE_SYNC: "OFF", VITEST: "true" })).toBe("OFF");
  });
  it("setupDone restores the run level: OFF in this suite", () => {
    dir = mkdtempSync(join(tmpdir(), "orcie-setup-"));
    const db = new DatabaseSync(join(dir, "orcie.db"));
    beginSetup(db)();
    expect(sync(db)).toBe(runLevel() === "OFF" ? 0 : 2);
    expect(runLevel()).toBe("OFF");
    db.close();
  });
});

describe("every orcie.db store restores FULL before it is used", () => {
  const srcDir = new URL("../../src/adapters/", import.meta.url);
  const files = readdirSync(srcDir).filter((f) => f.startsWith("sqlite-") && f.endsWith(".ts") && f !== "sqlite-setup.ts");
  it("finds the stores", () => { expect(files.length).toBeGreaterThan(25); });
  for (const f of files) {
    const src = readFileSync(new URL(f, srcDir), "utf8");
    const begins = (src.match(/beginSetup\(db\)/g) ?? []).length;
    const ends = (src.match(/^\s*setupDone\(\);/gm) ?? []).length;
    it(`${f}: each beginSetup is paired with setupDone`, () => { expect(ends).toBe(begins); });
  }
});
