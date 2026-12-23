import { mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openSqliteSessions } from "../../src/adapters/sqlite-sessions.js";

// D100: an agent can switch provider after the hire. Each provider keeps its own session per conversation, so switching back
// resumes the earlier one; taint stays on the row it was set on.
let dir: string;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "orcie-d100-")); });
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("D100 sessions: one row per provider", () => {
  it("Claude and Codex keep their own session for the same conversation; switching back finds the first", () => {
    const s = openSqliteSessions(dir, "w");
    s.put("ag", "dm", { providerId: "claude", value: "c-1" }, false, "h");
    s.put("ag", "dm", { providerId: "codex", value: "x-1" }, false, "h");
    expect(s.get("ag", "dm", "claude")?.ref).toEqual({ providerId: "claude", value: "c-1" });
    expect(s.get("ag", "dm", "codex")?.ref).toEqual({ providerId: "codex", value: "x-1" });
    expect(s.get("ag", "dm", "other")).toBeUndefined();
    s.close();
  });

  it("taint on one provider's row neither leaks into nor vanishes from the other", () => {
    const s = openSqliteSessions(dir, "w");
    s.put("ag", "room", { providerId: "claude", value: "c-1" }, true, "", ["peer-acme"]);
    s.put("ag", "room", { providerId: "codex", value: "x-1" }, false);
    expect(s.get("ag", "room", "claude")).toMatchObject({ taintFresh: true, taintOrgs: ["peer-acme"] });
    expect(s.get("ag", "room", "codex")?.taintFresh).toBe(false);
    s.put("ag", "room", { providerId: "codex", value: "x-2" }, false); // a clean Codex turn doesn't clear Claude's taint
    expect(s.get("ag", "room", "claude")?.taintFresh).toBe(true);
    s.close();
  });

  it("ending a conversation's session ends it on every provider, keeping each row's taint", () => {
    const s = openSqliteSessions(dir, "w");
    s.put("ag", "room", { providerId: "claude", value: "c-1" }, true);
    s.put("ag", "room", { providerId: "codex", value: "x-1" }, false);
    s.end("ag", "room");
    expect(s.get("ag", "room", "claude")).toEqual({ taintFresh: true, profileHash: "" });
    expect(s.get("ag", "room", "codex")).toBeUndefined();
    s.close();
  });

  it("seen records the newest message per provider row; a new session ref starts without one", () => {
    const s = openSqliteSessions(dir, "w");
    s.put("ag", "dm", { providerId: "claude", value: "c-1" }, false);
    expect(s.get("ag", "dm", "claude")?.lastSeq).toBeUndefined();
    s.seen?.("ag", "dm", "claude", 7);
    s.put("ag", "dm", { providerId: "claude", value: "c-1" }, true); // marking the same session tainted keeps it
    expect(s.get("ag", "dm", "claude")?.lastSeq).toBe(7);
    s.seen?.("ag", "dm", "codex", 9); // no codex row: nothing made
    expect(s.get("ag", "dm", "codex")).toBeUndefined();
    s.put("ag", "dm", { providerId: "claude", value: "c-2" }, false); // a new session has seen nothing of the old one's
    expect(s.get("ag", "dm", "claude")?.lastSeq).toBeUndefined();
    s.close();
  });

  it("endForProvider ends only that provider's rows", () => {
    const s = openSqliteSessions(dir, "w");
    s.put("ag", "dm", { providerId: "claude", value: "c-1" }, false);
    s.put("ag", "dm", { providerId: "codex", value: "x-1" }, false);
    expect(s.endForProvider("codex")).toBe(1);
    expect(s.get("ag", "dm", "claude")?.ref?.value).toBe("c-1");
    expect(s.get("ag", "dm", "codex")).toBeUndefined();
    s.close();
  });

  it("upgrade: the key gains provider_id; existing rows keep their provider, ref and taint columns", () => {
    const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");
    const old = new DatabaseSync(join(dir, "orcie.db"));
    old.exec(`CREATE TABLE sessions (workspace_id TEXT NOT NULL, agent_id TEXT NOT NULL, conversation_id TEXT NOT NULL,
      provider_id TEXT NOT NULL, session_ref TEXT NOT NULL, taint_fresh INTEGER NOT NULL DEFAULT 0,
      profile_hash TEXT NOT NULL DEFAULT '', taint_tracked INTEGER NOT NULL DEFAULT 1, taint_orgs TEXT,
      PRIMARY KEY (workspace_id, agent_id, conversation_id));
      INSERT INTO sessions VALUES ('w','ag','room','claude','c-old',1,'h1',1,'["peer-acme"]');
      INSERT INTO sessions VALUES ('w','ag','dm','claude','c-dm',0,'h2',1,NULL);`);
    old.close();
    const s = openSqliteSessions(dir, "w");
    expect(s.get("ag", "room", "claude")).toEqual({ ref: { providerId: "claude", value: "c-old" }, taintFresh: true, profileHash: "h1", taintOrgs: ["peer-acme"] });
    expect(s.get("ag", "dm", "claude")).toEqual({ ref: { providerId: "claude", value: "c-dm" }, taintFresh: false, profileHash: "h2" });
    s.put("ag", "dm", { providerId: "codex", value: "x-1" }, false); // the new key holds a second provider's row
    expect(s.get("ag", "dm", "claude")?.ref?.value).toBe("c-dm");
    s.close();
    const raw = new DatabaseSync(join(dir, "orcie.db"));
    const pk = (raw.prepare("PRAGMA table_info(sessions)").all() as Array<{ name: string; pk: number }>).filter((c) => c.pk > 0).sort((a, b) => a.pk - b.pk).map((c) => c.name);
    raw.close();
    expect(pk).toEqual(["workspace_id", "agent_id", "conversation_id", "provider_id"]);
    const again = openSqliteSessions(dir, "w"); // runs once: a reopen keeps both rows
    expect(again.get("ag", "dm", "codex")?.ref?.value).toBe("x-1");
    again.close();
  });
});
