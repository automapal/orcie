import { describe, expect, it } from "vitest";
import { parseMirrorAddAgentBody, parseMirrorLeaveBody, parseSharePeerBody } from "../src/room-views.js";

describe("C4 room route bodies (strict)", () => {
  it("share takes exactly {peerId}", () => {
    expect(parseSharePeerBody({ peerId: "p_1" })).toEqual({ peerId: "p_1" });
    expect(parseSharePeerBody({ peerId: "p_1", agentId: "a" })).toBeUndefined();
    expect(parseSharePeerBody({ peerId: "" })).toBeUndefined();
    expect(parseSharePeerBody({ peerId: "../x" })).toBeUndefined();
    expect(parseSharePeerBody({ peerId: 1 })).toBeUndefined();
    expect(parseSharePeerBody([])).toBeUndefined();
    expect(parseSharePeerBody(null)).toBeUndefined();
  });
  it("add-agent takes exactly {agentId}", () => {
    expect(parseMirrorAddAgentBody({ agentId: "a_1" })).toEqual({ agentId: "a_1" });
    expect(parseMirrorAddAgentBody({ agentId: "a_1", org: "x" })).toBeUndefined();
    expect(parseMirrorAddAgentBody({ agentId: "x".repeat(101) })).toBeUndefined();
    expect(parseMirrorAddAgentBody({})).toBeUndefined();
  });
  it("leave takes an empty object only", () => {
    expect(parseMirrorLeaveBody({})).toEqual({});
    expect(parseMirrorLeaveBody({ agentId: "a" })).toBeUndefined();
    expect(parseMirrorLeaveBody(undefined)).toBeUndefined();
  });
});
