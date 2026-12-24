import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { openSqliteStore } from "../../src/adapters/sqlite-store.js";
import { openSqliteMemory } from "../../src/adapters/sqlite-memory.js";
import type { MemoryStore, Store } from "../../src/ports.js";

let dir: string; let store: Store; let mem: MemoryStore & { close(): void }; let t = 0;
const clock = { now: () => new Date(Date.UTC(2026, 11, 3, 0, 0, t++)) };
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "orcie-recall-")); store = openSqliteStore(dir, clock, "w"); mem = openSqliteMemory(dir, "w"); });
afterEach(() => { mem.close(); store.close(); rmSync(dir, { recursive: true, force: true }); });

const say = (conversationId: string, text: string, role: "owner" | "system" = "owner") =>
  store.append({ conversationId, senderId: role, senderName: role, senderRole: role, text });
const agent = (name = "Ada") => store.createAgent({ name, providerId: "fake", model: "m" });
const texts = (id: string, q: string, limit = 10) => mem.recall(id, q, limit).messages.map((m) => m.text);

it("finds a match older than 2000 newer non-matching messages", () => {
  const ada = agent();
  say(ada.dmId, "the vault door code is pineapple");
  for (let i = 0; i < 2100; i++) say(ada.dmId, `filler ${i} about nothing`);
  expect(texts(ada.id, "pineapple")).toEqual(["the vault door code is pineapple"]);
}, 90_000); // about 2100 SQLite commits: fixed work, 30 s+ at load 28 (full release run), not a race

it("ranks by keywords matched, then newest", () => {
  const ada = agent();
  say(ada.dmId, "alpha only, oldest");
  say(ada.dmId, "alpha and beta together");
  say(ada.dmId, "alpha only, newest");
  say(ada.dmId, "nothing relevant");
  expect(texts(ada.id, "alpha beta")).toEqual(["alpha and beta together", "alpha only, newest", "alpha only, oldest"]);
  expect(texts(ada.id, "alpha beta", 2)).toEqual(["alpha and beta together", "alpha only, newest"]);
});

it("never returns another agent's conversations, another workspace's rows, or system notices", () => {
  const ada = agent(); const bo = agent("Bo");
  say(ada.dmId, "budget for Ada"); say(bo.dmId, "budget for Bo only"); say(ada.dmId, "budget notice", "system");
  expect(texts(ada.id, "budget")).toEqual(["budget for Ada"]);
  const other = openSqliteMemory(dir, "other");
  expect(other.recall(ada.id, "budget", 10).messages).toEqual([]);
  other.close();
});

it("treats % and _ in a query as literal, so they never act as wildcards, and folds Unicode case", () => {
  const ada = agent();
  say(ada.dmId, "discount is 50 percent"); say(ada.dmId, "the fileXname rule"); say(ada.dmId, "Ärger mit ÜBERRASCHUNG");
  expect(texts(ada.id, "%%%")).toEqual([]);   // a wildcard-only query matches nothing, not everything
  expect(texts(ada.id, "___")).toEqual([]);
  expect(texts(ada.id, "überraschung")).toEqual(["Ärger mit ÜBERRASCHUNG"]);
});
