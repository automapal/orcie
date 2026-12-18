// #224, GAPS scenario 13: with relaxed mode off, every gated tool refuses a tainted turn, and the refusal is audited.
// One test per gated tool, at both layers: the turn's gate (audited, D30 agent-wide) and the tool handlers' own check (defence in
// depth). D145 changes only relaxed mode; browser help stays open by D45 and fetch_file is not gated (D63).
// Author: automapal-orcie-be.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createToolGate } from "../src/domain/tool-gate.js";
import { createToolHandlers, GATED, MEMBER_DM_TOOLS } from "../src/domain/agent-tools.js";
import { openSqliteAudit } from "../src/adapters/sqlite-audit.js";
import type { MemoryStore, ToolContext } from "../src/ports.js";

/** Scenario 13's list (vault, hire, reminders, promises, memory, rooms, upload, approvals), by tool. */
const SCENARIO_13 = [
  "vault_list", "vault_get", "vault_request",
  "hire_agent", "create_room", "set_agent_org",
  "remind_me", "still_working", "list_reminders", "cancel_reminder",
  "promise_add", "promise_list", "promise_done", "promise_cancel",
  "remember", "recall", "read_room", "list_rooms",
  "share_file",
  "use_approval",
] as const;

let dir: string; let audit: ReturnType<typeof openSqliteAudit>;
const clock = { now: () => new Date(Date.UTC(2026, 11, 18, 12)) };
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "orcie-224-")); audit = openSqliteAudit(dir, "w"); });
afterEach(() => { audit.close(); rmSync(dir, { recursive: true, force: true }); });
const refusals = () => audit.recent(100).filter((e) => e.kind === "tool.refused").map((e) => [e.agentId, e.conversationId, e.detail]);
const tainted: ToolContext = { agentId: "ada", conversationId: "room-1", tainted: true };

describe("#224 scenario 13: the gated list", () => {
  it("is exactly scenario 13's tools, so adding or dropping one is a reviewed change here too", () => {
    expect([...GATED].sort()).toEqual([...SCENARIO_13].sort());
  });
  it("leaves browser help open (D45) and fetch_file ungated (D63)", () => {
    expect(GATED.has("request_browser_help")).toBe(false);
    expect(GATED.has("fetch_file")).toBe(false);
  });
});

describe("#224 scenario 13: the turn's gate refuses each gated tool in a tainted turn, relaxed off, and audits it", () => {
  for (const tool of SCENARIO_13) {
    it(tool, async () => {
      const gate = createToolGate({ clock, audit });
      let ran = 0;
      const inner = async () => { ran++; return "done"; };
      for (const relaxed of [undefined, false]) {
        await expect(gate.begin({ ...tainted, ...(relaxed === undefined ? {} : { relaxed }) }).wrap(inner)(tool, {})).rejects.toThrow(/not available while handling untrusted input/);
      }
      // D30: a clean turn of an agent with another tainted turn in flight is refused the same way
      const agentWide = createToolGate({ clock, audit, agentTainted: (id) => id === "ada" });
      await expect(agentWide.begin({ ...tainted, tainted: false }).wrap(inner)(tool, {})).rejects.toThrow(/not available while handling untrusted input/);
      expect(ran).toBe(0);
      const want = ["ada", "room-1", expect.stringMatching(new RegExp(`^${tool}: not available while handling untrusted input`))];
      expect(refusals()).toEqual([want, want, want]);
    });
  }
  it("relaxed on lets them through (D145 changes only relaxed mode)", async () => {
    const gate = createToolGate({ clock, audit });
    for (const tool of SCENARIO_13) await expect(gate.begin({ ...tainted, relaxed: true }).wrap(async () => "done")(tool, {})).resolves.toBe("done");
    expect(refusals()).toEqual([]);
  });
});

describe("#224 scenario 13: the tool handlers refuse each gated tool on their own (defence in depth)", () => {
  /** A memory store that fails the test if a refused call reaches it. */
  const untouched = new Proxy({}, { get: (_t, k) => { throw new Error(`memory.${String(k)} was reached`); } }) as MemoryStore;
  for (const tool of SCENARIO_13) {
    it(tool, async () => {
      const handlers = createToolHandlers(untouched, clock);
      await expect(handlers(tainted)(tool, {}, undefined as never)).rejects.toThrow(/^not available while handling untrusted input$/);
      // A member's own DM opens only the member-scoped memory tools (D116), never the rest of the list
      if (!MEMBER_DM_TOOLS.has(tool)) await expect(handlers({ ...tainted, memberDm: true })(tool, {}, undefined as never)).rejects.toThrow(/^not available while handling untrusted input$/);
    });
  }
});
