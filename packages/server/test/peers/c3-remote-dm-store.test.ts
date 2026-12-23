// C3 part 3b: the asker's store of messages sent to a shared agent. An answer counts only from the pairing the message went to,
// only once; cutting the pairing ends what still waits as refused `unavailable`. [automapal-orcie-be]
import { createRequire } from "node:module";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openSqliteRemoteDms, type RemoteDmStore } from "../../src/adapters/sqlite-remote-dms.js";

const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");
const taint = (d: string) => { const db = new DatabaseSync(join(d, "orcie.db")); try { return db.prepare("SELECT dm_id, tainted FROM remote_dms ORDER BY dm_id").all(); } finally { db.close(); } };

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

  it("every stored reply is tainted, and rows from before the taint column count as tainted", () => {
    add("d1", "p1"); s.answer("d1", "ok", "2026-12-20T10:00:01.000Z");
    expect(taint(dir)).toEqual([{ dm_id: "d1", tainted: 1 }]);
    expect(s.messages("p1", "r1").map((m) => [m.from, m.tainted])).toEqual([["me", undefined], ["agent", true]]);
    s.close();
    const old = mkdtempSync(join(tmpdir(), "orcie-rdm-old-"));
    try {
      const db = new DatabaseSync(join(old, "orcie.db"));
      db.exec(`CREATE TABLE remote_dms (workspace_id TEXT NOT NULL, dm_id TEXT NOT NULL, peer_id TEXT NOT NULL, ref TEXT NOT NULL, text TEXT NOT NULL,
        at TEXT NOT NULL, state TEXT NOT NULL, reason TEXT, reply_text TEXT, reply_at TEXT, PRIMARY KEY (workspace_id, dm_id));
        INSERT INTO remote_dms VALUES ('default', 'old1', 'p1', 'r1', 'hi', '2026-12-01T00:00:00.000Z', 'answered', NULL, 'from before', '2026-12-01T00:00:01.000Z');`);
      db.close();
      const s2 = openSqliteRemoteDms(old, "default");
      expect(s2.messages("p1", "r1").find((m) => m.from === "agent")).toMatchObject({ text: "from before", tainted: true });
      s2.close();
      expect(taint(old)).toEqual([{ dm_id: "old1", tainted: 1 }]);
    } finally { rmSync(old, { recursive: true, force: true }); }
    s = openSqliteRemoteDms(dir, "default");
  });
});
