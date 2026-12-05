// QA on #48: a code ended (accepted or spoiled) must be kept by the same clock that purges codes. With the server's clock an hour
// or more ahead of the wall clock, the old new Date() stamp made purge() delete a just-accepted code at once, so polling it gave
// 404 instead of "accepted".
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openSqlitePeers } from "../src/adapters/sqlite-peers.js";

describe("pairing codes under a server clock that is ahead of the wall clock", () => {
  let dir: string;
  let st: ReturnType<typeof openSqlitePeers>;
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "orcie-peer-")); st = openSqlitePeers(dir, "w"); });
  afterEach(() => { st.close(); rmSync(dir, { recursive: true, force: true }); });

  for (const state of ["accepted", "spoiled"] as const) {
    it(`a code just ${state} still reads as ${state}`, () => {
      const now = new Date(Date.now() + 3 * 3600_000); // the test clock, hours ahead
      st.addCode({ id: "c1", label: "", secret: Buffer.alloc(32, 1), expiresAt: new Date(now.getTime() + 600_000).toISOString() });
      expect(st.takeCode("c1", now).ok).toBe(true);
      st.endCode("c1", state, now, state === "accepted" ? "peer_x" : undefined);
      expect(st.codeState("c1", new Date(now.getTime() + 1000))).toMatchObject({ state });
    });
  }
});
