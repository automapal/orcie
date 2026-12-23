import { describe, expect, it } from "vitest";
import { formatLocation, parseLocation } from "../../src/routes";

describe("deep links", () => {
  it("parses a conversation address", () => {
    expect(parseLocation("/c/room-1")).toEqual({ kind: "conversation", id: "room-1", seq: undefined });
  });
  it("parses a message number in the address", () => {
    expect(parseLocation("/c/room-1/m/42")).toEqual({ kind: "conversation", id: "room-1", seq: 42 });
  });
  it("treats the root as home", () => {
    expect(parseLocation("/")).toEqual({ kind: "home" });
  });
  it("falls back for anything unrecognised instead of throwing", () => {
    expect(parseLocation("/nope/x")).toEqual({ kind: "unknown" });
    expect(parseLocation("/c/room-1/m/abc")).toEqual({ kind: "unknown" });
    expect(parseLocation("/c/room-1/m/0")).toEqual({ kind: "unknown" });
  });
  it("round-trips", () => {
    expect(formatLocation({ kind: "conversation", id: "room_1-a", seq: 7 })).toBe("/c/room_1-a/m/7");
    expect(parseLocation("/c/room_1-a/m/7")).toEqual({ kind: "conversation", id: "room_1-a", seq: 7 });
  });
});

describe("address validation (the id ends up in API paths)", () => {
  it.each(["/c/../x", "/c/./x", "/c/%2e%2e", "/c/a%2Fb", "/c/a%5Cb", "/c/a%00b", "/c/a b", "/c/%E4%B8%AD", "/c/%zz"])(
    "rejects the id in %s",
    (path) => {
      expect(parseLocation(path)).toEqual({ kind: "unknown" });
    },
  );
  it("rejects empty segments", () => {
    expect(parseLocation("/c//m/3")).toEqual({ kind: "unknown" });
    expect(parseLocation("/c/room-1//m/3")).toEqual({ kind: "unknown" });
    expect(parseLocation("//c/room-1")).toEqual({ kind: "unknown" });
  });
  it("caps the id length at 64 characters", () => {
    expect(parseLocation(`/c/${"a".repeat(64)}`).kind).toBe("conversation");
    expect(parseLocation(`/c/${"a".repeat(65)}`)).toEqual({ kind: "unknown" });
  });
  it("accepts the contract id characters", () => {
    expect(parseLocation("/c/Room_1-x")).toEqual({ kind: "conversation", id: "Room_1-x", seq: undefined });
  });
  it("caps the message number to a safe integer", () => {
    expect(parseLocation("/c/r/m/9007199254740991").kind).toBe("conversation");
    expect(parseLocation("/c/r/m/9007199254740992")).toEqual({ kind: "unknown" });
    expect(parseLocation("/c/r/m/99999999999999999999")).toEqual({ kind: "unknown" });
  });
  it("accepts one trailing slash", () => {
    expect(parseLocation("/c/room-1/")).toEqual({ kind: "conversation", id: "room-1", seq: undefined });
  });
  it("only formats ids that would parse", () => {
    expect(() => formatLocation({ kind: "conversation", id: "..", seq: undefined })).toThrow();
  });
  it("gives two-factor set-up its own address", () => {
    expect(parseLocation("/settings/two-factor")).toEqual({ kind: "twofa" });
    expect(parseLocation("/settings/two-factor/")).toEqual({ kind: "twofa" });
    expect(formatLocation({ kind: "twofa" })).toBe("/settings/two-factor");
    expect(parseLocation("/settings/two-factor/x")).toEqual({ kind: "unknown" });
  });
});
