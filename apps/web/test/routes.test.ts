import { describe, expect, it } from "vitest";
import { formatLocation, parseLocation } from "../src/routes";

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
  it("round-trips and encodes ids", () => {
    expect(formatLocation({ kind: "conversation", id: "a b", seq: 7 })).toBe("/c/a%20b/m/7");
    expect(parseLocation("/c/a%20b/m/7")).toEqual({ kind: "conversation", id: "a b", seq: 7 });
  });
});
