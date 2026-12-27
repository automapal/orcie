// #198: appliedOfRoom / expireApplied on the netroom store: invites are listed per room, kept past expiry until audited, and kinds stay apart.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openSqliteNetRooms, type NetRoomStore } from "../../src/adapters/sqlite-netrooms.js";

let dir = "", store: (NetRoomStore & { close(): void }) | undefined;
const t0 = Date.parse("2026-12-20T10:00:00Z"), DAY = 86_400_000;
const at = (ms: number) => new Date(t0 + ms);
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "orcie-inv-")); store = openSqliteNetRooms(dir, "w"); });
afterEach(() => { store?.close(); store = undefined; rmSync(dir, { recursive: true, force: true }); });

describe("waiting invites (#198)", () => {
  it("lists only the invites of that room and kind, and not the expired ones", () => {
    store!.addApplied("a.user.orcie.automapal.com", "r1", at(0), 7 * DAY, false, "invite");
    store!.addApplied("b.user.orcie.automapal.com", "r2", at(0), 7 * DAY, false, "invite");
    store!.addApplied("c.user.orcie.automapal.com", "r1", at(0), 7 * DAY, false, "apply");
    expect(store!.appliedOfRoom("r1", at(DAY), "invite").map((i) => i.identifier)).toEqual(["a.user.orcie.automapal.com"]);
    expect(store!.appliedOfRoom("r1", at(8 * DAY), "invite")).toEqual([]);
  });
  it("an expired invite survives later writes until expireApplied returns it once; applies are untouched", () => {
    store!.addApplied("a.user.orcie.automapal.com", "r1", at(0), 7 * DAY, false, "invite");
    store!.addApplied("c.user.orcie.automapal.com", "r1", at(0), 7 * DAY, false, "apply");
    store!.addApplied("d.user.orcie.automapal.com", "r1", at(8 * DAY), 7 * DAY, false, "apply");
    expect(store!.expireApplied(at(8 * DAY), "invite")).toEqual([{ identifier: "a.user.orcie.automapal.com", roomId: "r1" }]);
    expect(store!.expireApplied(at(8 * DAY), "invite")).toEqual([]);
  });
});
