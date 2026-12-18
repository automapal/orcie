import { describe, expect, it } from "vitest";
import { REPLY_CUT_MARKER, SHARED_AGENT_LIMITS, capReply, isDmId, parseSharedAgentFrame } from "../src/index.js";

const bytes = (s: string) => new TextEncoder().encode(s).length;
describe("C3 contract", () => {
  it("leaves a reply that fits alone", () => { expect(capReply("hello")).toBe("hello"); });
  it("cuts a long reply to the cap with the marker, inside the frame limit", () => {
    const out = capReply("a".repeat(40 * 1024));
    expect(bytes(out)).toBeLessThanOrEqual(SHARED_AGENT_LIMITS.replyMaxBytes);
    expect(out.endsWith(REPLY_CUT_MARKER)).toBe(true);
    expect(SHARED_AGENT_LIMITS.replyMaxBytes).toBeLessThan(SHARED_AGENT_LIMITS.frameMaxBytes);
  });
  it("never cuts inside a multi-byte character or a surrogate pair", () => {
    for (const ch of ["é", "€", "😀"]) {
      const out = capReply(ch.repeat(20000));
      expect(bytes(out)).toBeLessThanOrEqual(SHARED_AGENT_LIMITS.replyMaxBytes);
      expect(out).not.toContain("�");
      expect(out.slice(0, -REPLY_CUT_MARKER.length)).toBe(ch.repeat([...out.slice(0, -REPLY_CUT_MARKER.length)].length));
    }
  });
  it("accepts only UUIDs as dmId", () => {
    expect(isDmId("3f2b8c1e-5a4d-4e7b-9c1a-0d2e4f6a8b1c")).toBe(true);
    for (const bad of ["", "abc", "../x", 5, null, "3f2b8c1e-5a4d-4e7b-9c1a-0d2e4f6a8b1c "]) expect(isDmId(bad)).toBe(false);
  });
});

describe("C3 parseSharedAgentFrame (design §4, tests 3, 7, 14, 15)", () => {
  const b = { seq: 1, ts: 1_700_000_000_000 };
  const ref = "AbCdEfGhIjKlMnOp", dmId = "6f1c2a3b-4d5e-4f60-8a7b-9c0d1e2f3a4b";
  it("takes exactly the §4 frames", () => {
    for (const f of [
      { t: "agents.list", ...b }, { t: "agents.changed", ...b },
      { t: "agents.listed", ...b, agents: [] }, { t: "agents.listed", ...b, agents: [{ ref, name: "Ada", role: "" }, { ref: ref + "x", name: "Bo", role: "Researcher" }] },
      { t: "agent.dm", ...b, ref, dmId, text: "hi\nthere" }, { t: "agent.reply", ...b, dmId, text: "ok" }, { t: "agent.refused", ...b, dmId, reason: "slow_down" },
    ]) expect(parseSharedAgentFrame(f), f.t).toEqual(f);
  });
  it("refuses an extra or missing key, a sender claim, a bad ref, dmId, name or reason, a duplicate ref, an unknown type, an over-size frame", () => {
    const L = SHARED_AGENT_LIMITS;
    for (const f of [
      { t: "agents.list", ...b, sender: "x" }, { t: "agents.changed", seq: 1 }, { t: "agents.nope", ...b }, { t: "room.msg", ...b },
      { t: "agents.listed", ...b, agents: [{ ref, name: "Ada", role: "", agentId: "a1" }] }, { t: "agents.listed", ...b, agents: [{ ref, name: "Ada" }] },
      { t: "agents.listed", ...b, agents: [{ ref: "short", name: "Ada", role: "" }] }, { t: "agents.listed", ...b, agents: [{ ref, name: " Ada", role: "" }] },
      { t: "agents.listed", ...b, agents: [{ ref, name: "A‮da", role: "" }] }, { t: "agents.listed", ...b, agents: [{ ref, name: "Ada", role: "" }, { ref, name: "Bo", role: "" }] },
      { t: "agents.listed", ...b, agents: Array.from({ length: L.sharesPerPeerMax + 1 }, (_, i) => ({ ref: `${ref}${i}`, name: `A${i}`, role: "" })) },
      { t: "agents.listed", ...b, agents: [{ ref, name: "Ada", role: "r".repeat(61) }] }, { t: "agents.listed", ...b, agents: {} },
      { t: "agent.dm", ...b, ref, dmId: "not-a-uuid", text: "hi" }, { t: "agent.dm", ...b, ref, dmId, text: "" }, { t: "agent.dm", ...b, ref, dmId, text: "a".repeat(L.textMaxBytes + 1) },
      { t: "agent.dm", ...b, ref, dmId, text: "hi", org: "Evil" }, { t: "agent.dm", ...b, ref, dmId, text: "a\u0007b" },
      { t: "agent.reply", ...b, dmId, text: "a".repeat(L.replyMaxBytes + 1) }, { t: "agent.refused", ...b, dmId, reason: "because" },
      { t: "agents.list", seq: 0, ts: 1 }, { t: "agents.list", seq: 1, ts: -1 }, [], null, "agents.list",
    ]) expect(parseSharedAgentFrame(f), JSON.stringify(f).slice(0, 80)).toBeUndefined();
    expect(parseSharedAgentFrame({ t: "agent.reply", ...b, dmId, text: "é".repeat(L.replyMaxBytes / 2) })).toBeDefined(); // 16 KiB of 2-byte characters fits 32 KiB
  });
});
