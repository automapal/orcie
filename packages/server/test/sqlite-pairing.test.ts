import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRequire } from "node:module";
import { afterEach, beforeEach, expect, it } from "vitest";
import { openSqlitePairing } from "../src/adapters/sqlite-pairing.js";
import type { InviteRow } from "../src/ports.js";

const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");

let dir: string;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "orcie-pair-")); });
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const t = (s: number) => new Date(Date.UTC(2026, 11, 8, 0, 0, s));
const row = (over: Partial<InviteRow> = {}): InviteRow => ({ id: "i1", direction: "in", peerName: "alpha", state: "code", code: "123456", expiresAt: "2026-12-15T00:00:00.000Z", createdAt: t(0).toISOString(), updatedAt: t(0).toISOString(), ...over });

it("stores, reads and lists invites; put replaces by id", () => {
  const p = openSqlitePairing(dir, "w");
  p.put(row()); p.put(row({ id: "i2", direction: "out", peerName: "beta", state: "waiting", code: undefined, createdAt: t(1).toISOString() }));
  expect(p.get("i1")).toEqual(row());
  expect(p.get("i2")?.code).toBeUndefined();
  expect(p.list().map((r) => r.id)).toEqual(["i1", "i2"]);
  p.put(row({ state: "declined" }));
  expect(p.get("i1")?.state).toBe("declined");
  expect(p.get("nope")).toBeUndefined();
});

it("setState is a compare-and-set: the second writer loses", () => {
  const p = openSqlitePairing(dir, "w");
  p.put(row());
  expect(p.setState("i1", "code", "confirming", t(5))).toBe(true);
  expect(p.setState("i1", "code", "declined", t(6))).toBe(false);
  expect(p.get("i1")).toMatchObject({ state: "confirming", updatedAt: t(5).toISOString() });
  expect(p.setState("i1", "confirming", "code", t(7), { code: "654321", expiresAt: "2026-12-20T00:00:00.000Z" })).toBe(true);
  expect(p.get("i1")).toMatchObject({ code: "654321", expiresAt: "2026-12-20T00:00:00.000Z" });
  expect(p.setState("missing", "code", "failed", t(8))).toBe(false);
});

it("pin never replaces: true for a new or identical fingerprint, false for a different one", () => {
  const p = openSqlitePairing(dir, "w");
  expect(p.pinned("alpha")).toBeUndefined();
  expect(p.pin("alpha", "fp-1", t(0))).toBe(true);
  expect(p.pin("alpha", "fp-1", t(1))).toBe(true);
  expect(p.pin("alpha", "fp-2", t(2))).toBe(false);
  expect(p.pinned("alpha")).toBe("fp-1");
});

it("approved moves confirming to paired and pins, once; a second call returns false", () => {
  const p = openSqlitePairing(dir, "w");
  p.put(row({ state: "confirming" }));
  expect(p.approved("i1", "fp-1", t(9))).toBe(true);
  expect(p.get("i1")).toMatchObject({ state: "paired", updatedAt: t(9).toISOString() });
  expect(p.pinned("alpha")).toBe("fp-1");
  expect(p.approved("i1", "fp-1", t(10))).toBe(false);
  expect(p.get("i1")?.updatedAt).toBe(t(9).toISOString());
});

it("approved writes no audit row", () => {
  const p = openSqlitePairing(dir, "w");
  p.put(row({ state: "confirming" }));
  p.approved("i1", "fp-1", t(1));
  const db = new DatabaseSync(join(dir, "orcie.db"));
  const has = db.prepare("SELECT name FROM sqlite_master WHERE name='audit'").get();
  const n = has ? (db.prepare("SELECT COUNT(*) AS n FROM audit").get() as { n: number }).n : 0;
  db.close();
  expect(n).toBe(0);
});

it("approved refuses a state other than confirming and changes nothing", () => {
  const p = openSqlitePairing(dir, "w");
  p.put(row({ state: "code" }));
  expect(p.approved("i1", "fp-1", t(1))).toBe(false);
  expect(p.approved("missing", "fp-1", t(1))).toBe(false);
  expect(p.get("i1")?.state).toBe("code");
  expect(p.pinned("alpha")).toBeUndefined();
});

it("approved with a fingerprint that differs from the pin leaves the invite confirming and the pin unchanged", () => {
  const p = openSqlitePairing(dir, "w");
  p.pin("alpha", "fp-1", t(0)); p.put(row({ state: "confirming" }));
  expect(p.approved("i1", "fp-2", t(1))).toBe(false);
  expect(p.get("i1")?.state).toBe("confirming");
  expect(p.pinned("alpha")).toBe("fp-1");
});

it("survives a reopen and keeps workspaces apart", () => {
  const a = openSqlitePairing(dir, "w1"); a.put(row()); a.pin("alpha", "fp-1", t(0)); a.close();
  const b = openSqlitePairing(dir, "w1"); const c = openSqlitePairing(dir, "w2");
  expect(b.get("i1")).toBeDefined(); expect(b.pinned("alpha")).toBe("fp-1");
  expect(c.get("i1")).toBeUndefined(); expect(c.pinned("alpha")).toBeUndefined();
});
