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

import { parseApplyBody, parseInviteByIdentifierBody, parseRoomAnswerBody } from "../src/room-views.js";
describe("C4 r2 bodies", () => {
  it("apply: exactly {identifier, roomId}", () => {
    expect(parseApplyBody({ identifier: "alice.user.orcie.automapal.com", roomId: "r_1" })).toEqual({ identifier: "alice.user.orcie.automapal.com", name: "alice", roomId: "r_1" });
    expect(parseApplyBody({ identifier: "alice.user.orcie.automapal.com" })).toBeUndefined();
    expect(parseApplyBody({ identifier: "alice.user.orcie.automapal.com", roomId: "a b" })).toBeUndefined();
    expect(parseApplyBody({ identifier: "x", roomId: "r_1" })).toBeUndefined();
  });
  it("answer: exactly {accept:boolean}", () => {
    expect(parseRoomAnswerBody({ accept: true })).toEqual({ accept: true });
    expect(parseRoomAnswerBody({ accept: "yes" })).toBeUndefined();
    expect(parseRoomAnswerBody({ accept: false, x: 1 })).toBeUndefined();
    expect(parseRoomAnswerBody({})).toBeUndefined();
  });
});
describe("C4 r2 invite by identifier body", () => {
  it("exactly {identifier}, a valid identifier", () => {
    expect(parseInviteByIdentifierBody({ identifier: "alice.user.orcie.automapal.com" })).toEqual({ identifier: "alice.user.orcie.automapal.com", name: "alice" });
    expect(parseInviteByIdentifierBody({ identifier: "alice.user.orcie.automapal.com", peerId: "p" })).toBeUndefined();
    expect(parseInviteByIdentifierBody({ identifier: "Alice.user.orcie.automapal.com" })).toBeUndefined();
    expect(parseInviteByIdentifierBody({ identifier: "x.example.com" })).toBeUndefined();
    expect(parseInviteByIdentifierBody({})).toBeUndefined();
    expect(parseInviteByIdentifierBody(null)).toBeUndefined();
  });
});
