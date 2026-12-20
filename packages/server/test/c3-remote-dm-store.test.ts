// C3 part 3b: the asker's store of messages sent to a shared agent. An answer counts only from the pairing the message went to,
// only once; cutting the pairing ends what still waits as refused `unavailable`. [automapal-orcie-be]
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openSqliteRemoteDms, type RemoteDmStore } from "../src/adapters/sqlite-remote-dms.js";

let dir = ""; let s: RemoteDmStore;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "orcie-rdm-")); s = openSqliteRemoteDms(dir, "default"); });
afterEach(() => { s.close(); rmSync(dir, { recursive: true, force: true }); });
const add = (dmId: string, peerId: string, ref = "r1") => s.add({ dmId, peerId, ref, text: `hi ${dmId}`, at: "2026-12-20T10:00:00.000Z" });

describe("remote DM store", () => {
  it("an answer from the wrong pairing is not pending, so it is dropped", () => {
    add("d1", "p1");
    expect(s.pending("p2", "d1")).toBeUndefined();
    expect(s.pending("p1", "d1")).toEqual({ ref: "r1" });
    expect(s.pending("p1", "unknown")).toBeUndefined();
    expect(s.messages("p1", "r1").map((m) => m.state)).toEqual(["sent"]);
  });

  it("a second answer to the same message is ignored", () => {
    add("d1", "p1");
    s.answer("d1", "first", "2026-12-20T10:00:01.000Z");
    expect(s.pending("p1", "d1")).toBeUndefined();
    s.answer("d1", "second", "2026-12-20T10:00:02.000Z");
    s.refuse("d1", "not_shared", "2026-12-20T10:00:03.000Z");
    expect(s.messages("p1", "r1").map((m) => [m.from, m.text, m.state])).toEqual([["me", "hi d1", "answered"], ["agent", "first", "answered"]]);
  });

  it("cutting a pairing ends only its waiting messages as refused unavailable, keeping answered history", () => {
    add("d1", "p1"); add("d2", "p1", "r2"); add("d3", "p2");
    s.answer("d1", "ok", "2026-12-20T10:00:01.000Z");
    expect(s.endPending("p1", "2026-12-20T10:00:05.000Z")).toEqual([{ dmId: "d2", ref: "r2" }]);
    expect(s.messages("p1", "r2")).toMatchObject([{ state: "refused", reason: "unavailable" }]);
    expect(s.messages("p1", "r1").map((m) => m.state)).toEqual(["answered", "answered"]);
    expect(s.messages("p2", "r1")).toMatchObject([{ state: "sent" }]);
    expect(s.endPending("p1", "2026-12-20T10:00:06.000Z")).toEqual([]);
  });
});
