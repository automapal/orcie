// D119: agentShareable, the one check every path that could put an agent of ours into a shared room calls (lead, 8ef1a971).
import { describe, expect, it } from "vitest";
import { agentShareable } from "../../src/domain/shareable.js";

const agents: Record<string, { name: string; noSharedRooms?: boolean }> = { a: { name: "Ada" }, b: { name: "Bea", noSharedRooms: true }, c: { name: "Cy", noSharedRooms: false } };
const look = (id: string) => agents[id];

describe("D119 agentShareable", () => {
  it("allows agents without the flag, unknown ids (the route answers those), and an empty list", () => {
    expect(agentShareable(["a", "c"], look)).toEqual({ ok: true });
    expect(agentShareable(["nope"], look)).toEqual({ ok: true });
    expect(agentShareable([], look)).toEqual({ ok: true });
  });
  it("refuses by name the first agent set to Don't add to shared rooms, wherever it is in the list", () => {
    expect(agentShareable(["b"], look)).toEqual({ ok: false, code: "agent_not_shareable", agent: "Bea" });
    expect(agentShareable(["a", "c", "b"], look)).toEqual({ ok: false, code: "agent_not_shareable", agent: "Bea" });
  });
});
