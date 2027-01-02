// #224, GAPS scenario 13: with relaxed mode off, every gated tool refuses a tainted turn, the refusal is audited, and the tool
// itself never runs. One test per tool (generated from the pinned list below, so a tool added to GATED without a row here fails
// the pin). Refused at the gate (tool-gate.ts), agent-wide (another turn of the agent tainted), and again by the handler if the
// gate is ever bypassed (agent-tools.ts). Browser help stays open by design (D45). D145 relaxed mode is the one exception.
// Author: automapal-orcie-be-2
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createToolGate, APPROVAL_TAINTED } from "../../src/domain/tool-gate.js";
import { createToolHandlers, GATED, MEMBER_DM_TOOLS } from "../../src/domain/agent-tools.js";
import { openSqliteAudit } from "../../src/adapters/sqlite-audit.js";
import type { MemoryStore, ToolContext } from "../../src/ports.js";

/** Every tool scenario 13 names, by its area: vault, hire, reminders, promises, memory, rooms, upload, approvals. */
const SCENARIO_13 = [
  "vault_list", "vault_get", "vault_request", // vault
  "hire_agent", "set_agent_org", // hire
  "remind_me", "still_working", "list_reminders", "cancel_reminder", // reminders
  "promise_add", "promise_list", "promise_done", "promise_cancel", // promises
  "remember", "recall", // memory
  "read_room", "list_rooms", "create_room", // rooms
  "room_members", "manage_room", // room owner actions (D3667 slice 6, Q197) [automapal-orcie-be]
  "share_file", // upload (D63)
  "use_approval", // approvals
] as const;

let dir: string; let audit: ReturnType<typeof openSqliteAudit>;
const clock = { now: () => new Date(Date.UTC(2026, 11, 18, 12)) };
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "orcie-d224-")); audit = openSqliteAudit(dir, "w"); });
afterEach(() => { audit.close(); rmSync(dir, { recursive: true, force: true }); });

const tainted: ToolContext = { agentId: "ada", conversationId: "room-1", tainted: true } as ToolContext;
const clean: ToolContext = { agentId: "ada", conversationId: "room-1", tainted: false } as ToolContext;
const refusals = () => audit.recent(50).filter((e) => e.kind === "tool.refused");
const refusalText = (tool: string) => (tool === "use_approval" ? APPROVAL_TAINTED : "not available while handling untrusted input");

it("the gated list is exactly scenario 13's tools: a new gated tool needs its row here", () => {
  expect([...GATED].sort()).toEqual([...SCENARIO_13].sort());
});

describe.each(SCENARIO_13)("%s with relaxed mode off", (tool) => {
  it("is refused in a tainted turn, audited tool.refused with the tool's name, and never runs", async () => {
    let ran = false;
    const call = createToolGate({ clock, audit }).begin(tainted).wrap(async () => { ran = true; return "ran"; });
    await expect(call(tool, {})).rejects.toThrow(refusalText(tool));
    expect(ran).toBe(false);
    expect(refusals().map((e) => [e.agentId, e.conversationId, e.detail])).toEqual([["ada", "room-1", `${tool}: ${refusalText(tool)}`]]);
  });
  it("is refused in a clean turn while another turn of the same agent is tainted (D30, agent-wide)", async () => {
    let ran = false;
    const call = createToolGate({ clock, audit, agentTainted: (id) => id === "ada" }).begin(clean).wrap(async () => { ran = true; return "ran"; });
    await expect(call(tool, {})).rejects.toThrow(refusalText(tool));
    expect(ran).toBe(false);
    expect(refusals()).toHaveLength(1);
  });
  it("is refused by the handler too if the gate is bypassed (defence in depth), before any store is touched", async () => {
    const untouched = new Proxy({}, { get: () => { throw new Error("the memory store was touched"); } }) as MemoryStore;
    await expect(createToolHandlers(untouched, clock)(tainted)(tool, {}, undefined as never)).rejects.toThrow("not available while handling untrusted input");
  });
  it("D145: runs when relaxed mode is on for the turn (the only exception)", async () => {
    const call = createToolGate({ clock, audit }).begin({ ...tainted, relaxed: true } as ToolContext).wrap(async () => "ran");
    await expect(call(tool, {})).resolves.toBe("ran");
    expect(refusals()).toHaveLength(0);
  });
});

it("D45: request_browser_help is not gated; it reaches its handler in a tainted turn (the owner gets no agent words)", async () => {
  expect(GATED.has("request_browser_help")).toBe(false);
  const call = createToolGate({ clock, audit }).begin(tainted).wrap(async (name) => `ran ${name}`);
  await expect(call("request_browser_help", { reason: "x" })).resolves.toBe("ran request_browser_help");
  expect(refusals()).toHaveLength(0);
});

it("D116: a member's own DM turn keeps its three memory tools; every other gated tool is still refused there", async () => {
  const memberDm = { ...tainted, memberDm: true } as ToolContext;
  for (const tool of SCENARIO_13) {
    const call = createToolGate({ clock, audit }).begin(memberDm).wrap(async () => "ran");
    if (MEMBER_DM_TOOLS.has(tool)) await expect(call(tool, {}), tool).resolves.toBe("ran");
    else await expect(call(tool, {}), tool).rejects.toThrow(refusalText(tool));
  }
});
