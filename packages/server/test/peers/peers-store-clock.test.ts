// A code ended under the injected clock stays readable: endCode and purge use the same clock (QA, PR #48).
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { openSqlitePeers } from "../../src/adapters/sqlite-peers.js";

let dir: string; let store: ReturnType<typeof openSqlitePeers>;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "orcie-pc-")); store = openSqlitePeers(dir, "w"); });
afterEach(() => { store.close(); rmSync(dir, { recursive: true, force: true }); });

it.each(["accepted", "spoiled"] as const)("a code %s under a clock hours ahead of the wall clock is still there to read", (state) => {
  const now = new Date(Date.now() + 5 * 3600_000); // the test clock, far ahead of the wall clock
  store.addCode({ id: "c1", label: "L", secret: Buffer.alloc(32, 1), expiresAt: new Date(now.getTime() + 600_000).toISOString() });
  expect(store.takeCode("c1", now).ok).toBe(true);
  store.endCode("c1", state, now, state === "accepted" ? "p1" : undefined);
  expect(store.codeState("c1", new Date(now.getTime() + 1000))?.state).toBe(state);
});
