import { describe, expect, it } from "vitest";
import { inviteRequestHeaders, inviteRequestMessage } from "../src/invite-request.js";

describe("invite request signing input", () => {
  it("is pinned byte for byte, so the instance and the cloud cannot drift", () => {
    const m = inviteRequestMessage({ method: "POST", path: "/api/v1/invites", iat: 1800000000, nonce: "AAAAAAAAAAAAAAAAAAAAAA", body: new TextEncoder().encode('{"a":1}') });
    expect(new TextDecoder().decode(m)).toBe('orcie-d98-invites\nPOST\n/api/v1/invites\n1800000000\nAAAAAAAAAAAAAAAAAAAAAA\n{"a":1}');
  });
  it("an empty body adds nothing, and the headers carry the four fields", () => {
    expect(new TextDecoder().decode(inviteRequestMessage({ method: "GET", path: "/api/v1/mailbox", iat: "5", nonce: "n".repeat(16), body: new Uint8Array() }))).toBe(`orcie-d98-invites\nGET\n/api/v1/mailbox\n5\n${"n".repeat(16)}\n`);
    expect(inviteRequestHeaders("inst", { iat: 5, nonce: "x" }, "sig")).toEqual({ "orcie-instance-id": "inst", "orcie-iat": "5", "orcie-nonce": "x", "orcie-instance-signature": "sig" });
  });
});
