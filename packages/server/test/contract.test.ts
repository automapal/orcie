import { describe, expect, it } from "vitest";
import { M1_ROUTES, isValidId, isValidSeq, type StreamEvent, assertNever } from "@orcie/contract";
import { createRouteRegistry } from "../src/route-registry.js";

describe("M1 route table", () => {
  it("registers cleanly: no duplicates, no crossing patterns", () => {
    const r = createRouteRegistry();
    for (const p of M1_ROUTES) r.register(p);
    r.assertCovers(M1_ROUTES);
  });

  it("leaves unlisted routes owner-only", () => {
    const r = createRouteRegistry();
    for (const p of M1_ROUTES) r.register(p);
    expect(r.resolve("GET", "/api/vault")).toEqual({ access: "owner", registered: false });
    expect(r.resolve("DELETE", "/api/conversations/abc")).toEqual({ access: "owner", registered: false });
  });

  it("only the health route is public", () => {
    expect(M1_ROUTES.filter((p) => p.access === "health").map((p) => p.pattern)).toEqual(["/api/health"]);
  });

  it("requires a send grant to post and owner to upload", () => {
    const r = createRouteRegistry();
    for (const p of M1_ROUTES) r.register(p);
    expect(r.resolve("POST", "/api/conversations/abc/messages").access).toBe("member");
    expect(r.resolve("POST", "/api/files").access).toBe("owner");
  });
});

describe("id rules", () => {
  it("accepts the contract id format only", () => {
    expect(isValidId("room-1_A")).toBe(true);
    for (const bad of ["", "..", "a/b", "a b", "a%2fb", "x".repeat(65), 7, null]) {
      expect(isValidId(bad), String(bad)).toBe(false);
    }
  });
  it("accepts positive safe integers as message numbers", () => {
    expect(isValidSeq(1)).toBe(true);
    for (const bad of [0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1, "1", NaN]) {
      expect(isValidSeq(bad), String(bad)).toBe(false);
    }
  });
});

describe("stream events", () => {
  it("can be handled exhaustively on the type field", () => {
    const describeEvent = (ev: StreamEvent): string => {
      switch (ev.type) {
        case "message": return `m${ev.message.seq}`;
        case "conversation": return `c${ev.unread}`;
        case "agent": return ev.status;
        case "session-revoked": return "revoked";
        case "resync": return "resync";
        default: return assertNever(ev);
      }
    };
    expect(describeEvent({ id: 1, type: "resync" })).toBe("resync");
  });
});
