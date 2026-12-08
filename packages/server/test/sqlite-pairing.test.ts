import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { openSqliteAudit } from "../src/adapters/sqlite-audit.js";
import { openSqlitePairing } from "../src/adapters/sqlite-pairing.js";
import type { InviteRow } from "../src/ports.js";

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

it("the first pin wins; a different fingerprint never replaces it and pin reports the conflict", () => {
  const p = openSqlitePairing(dir, "w");
  expect(p.pinned("alpha")).toBeUndefined();
  expect(p.pin("alpha", "fp-1", t(0))).toBe(true);
  expect(p.pin("alpha", "fp-1", t(1))).toBe(true); // the same key again is not a conflict
  expect(p.pin("alpha", "fp-2", t(2))).toBe(false);
  expect(p.pinned("alpha")).toBe("fp-1");
  const again = openSqlitePairing(dir, "w"); // a second handle (the race is across connections too)
  expect(again.pin("alpha", "fp-3", t(3))).toBe(false);
  expect(again.pinned("alpha")).toBe("fp-1");
});

it("approved moves the receiver from confirming to paired and pins, and writes no audit row", () => {
  const p = openSqlitePairing(dir, "w"); const audit = openSqliteAudit(dir, "w");
  p.put(row({ state: "confirming" }));
  expect(p.approved("i1", "fp-1", t(9))).toBe(true);
  expect(p.get("i1")).toMatchObject({ state: "paired", updatedAt: t(9).toISOString() });
  expect(p.pinned("alpha")).toBe("fp-1");
  expect(audit.page({ limit: 10 })).toHaveLength(0); // pairing_approved is the Accept route's row, not the store's
  expect(p.approved("i1", "fp-1", t(10))).toBe(false); // a second approved: false, and nothing changes
  expect(p.get("i1")?.updatedAt).toBe(t(9).toISOString());
  expect(audit.page({ limit: 10 })).toHaveLength(0);
});

it("approved moves the sender from code to paired; not from waiting", () => {
  const p = openSqlitePairing(dir, "w");
  p.put(row({ id: "o1", direction: "out", state: "waiting", code: undefined }));
  expect(p.approved("o1", "fp-1", t(1))).toBe(false);
  expect(p.setState("o1", "waiting", "code", t(2), { code: "111222" })).toBe(true);
  expect(p.approved("o1", "fp-1", t(3))).toBe(true);
  expect(p.get("o1")?.state).toBe("paired");
  expect(p.pinned("alpha")).toBe("fp-1");
});

it("approved refuses a state other than confirming and records nothing", () => {
  const p = openSqlitePairing(dir, "w"); const audit = openSqliteAudit(dir, "w");
  p.put(row({ state: "code" }));
  expect(p.approved("i1", "fp-1", t(1))).toBe(false);
  expect(p.approved("missing", "fp-1", t(1))).toBe(false);
  expect(p.get("i1")?.state).toBe("code");
  expect(p.pinned("alpha")).toBeUndefined();
  expect(audit.page({ limit: 10 })).toHaveLength(0);
});

it("approved with a fingerprint that differs from the pin leaves the invite confirming and writes nothing", () => {
  const p = openSqlitePairing(dir, "w"); const audit = openSqliteAudit(dir, "w");
  p.pin("alpha", "fp-1", t(0)); p.put(row({ state: "confirming" }));
  expect(p.approved("i1", "fp-2", t(1))).toBe(false);
  expect(p.get("i1")?.state).toBe("confirming");
  expect(p.pinned("alpha")).toBe("fp-1");
  expect(audit.page({ limit: 10 })).toHaveLength(0);
});

it("refuses a state that does not belong to the direction (no internal handshake state reaches disk)", () => {
  const p = openSqlitePairing(dir, "w");
  expect(() => p.put(row({ state: "waiting" }))).toThrow(/no state/); // in has no waiting
  expect(() => p.put(row({ direction: "out", state: "confirming" }))).toThrow(/no state/);
  expect(() => p.put(row({ state: "responded" as InviteRow["state"] }))).toThrow(/no state/);
  p.put(row());
  expect(() => p.setState("i1", "code", "acked" as InviteRow["state"], t(1))).toThrow(/no state/);
  expect(p.get("i1")?.state).toBe("code");
});

it("endUnfinished ends every open handshake at start and returns the outgoing ids to withdraw", () => {
  const p = openSqlitePairing(dir, "w");
  const at = new Date("2026-12-16T00:00:00.000Z");
  p.put(row({ id: "in-code", state: "code" }));
  p.put(row({ id: "in-conf", state: "confirming", peerName: "b" }));
  p.put(row({ id: "in-paired", state: "paired", peerName: "c", code: undefined }));
  p.put(row({ id: "in-declined", state: "declined", peerName: "d", code: undefined }));
  p.put(row({ id: "out-live", direction: "out", state: "waiting", peerName: "e", code: undefined, expiresAt: "2026-12-20T00:00:00.000Z" }));
  p.put(row({ id: "out-old", direction: "out", state: "code", peerName: "f", expiresAt: "2026-12-15T00:00:00.000Z" }));
  p.put(row({ id: "out-cancelled", direction: "out", state: "cancelled", peerName: "g", code: undefined }));
  expect(p.endUnfinished(at).sort()).toEqual(["out-live", "out-old"]);
  const st = Object.fromEntries(p.list().map((r) => [r.id, r.state]));
  expect(st).toEqual({ "in-code": "failed", "in-conf": "failed", "in-paired": "paired", "in-declined": "declined", "out-live": "failed", "out-old": "not_accepted", "out-cancelled": "cancelled" });
  expect(p.get("in-code")?.code).toBeUndefined(); // a code never outlives its handshake
  expect(p.get("out-old")?.code).toBeUndefined();
  expect(p.endUnfinished(at)).toEqual([]); // a second start finds nothing open
});

it("survives a reopen and keeps workspaces apart", () => {
  const a = openSqlitePairing(dir, "w1"); a.put(row()); a.pin("alpha", "fp-1", t(0)); a.close();
  const b = openSqlitePairing(dir, "w1"); const c = openSqlitePairing(dir, "w2");
  expect(b.get("i1")).toBeDefined(); expect(b.pinned("alpha")).toBe("fp-1");
  expect(c.get("i1")).toBeUndefined(); expect(c.pinned("alpha")).toBeUndefined();
});
