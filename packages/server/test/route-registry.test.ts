import { describe, expect, it } from "vitest";
import { createRouteRegistry, isLocalRequest } from "../src/route-registry.js";

describe("default-deny route registry", () => {
  it("answers owner-only for a route nobody registered", () => {
    const r = createRouteRegistry();
    expect(r.resolve("GET", "/api/anything").access).toBe("owner");
    expect(r.resolve("DELETE", "/nope").access).toBe("owner");
  });

  it("returns the registered policy, matching path parameters", () => {
    const r = createRouteRegistry();
    r.register({ method: "GET", pattern: "/api/conversations/:id", access: "member" });
    expect(r.resolve("GET", "/api/conversations/42").access).toBe("member");
  });

  it("does not let a policy for one method cover another", () => {
    const r = createRouteRegistry();
    r.register({ method: "GET", pattern: "/api/conversations/:id", access: "member" });
    expect(r.resolve("POST", "/api/conversations/42").access).toBe("owner");
  });

  it("refuses duplicate registrations", () => {
    const r = createRouteRegistry();
    r.register({ method: "GET", pattern: "/api/x", access: "owner" });
    expect(() => r.register({ method: "GET", pattern: "/api/x", access: "member" })).toThrow();
  });

  it("fails the coverage check when a mounted route has no policy entry", () => {
    const r = createRouteRegistry();
    r.register({ method: "GET", pattern: "/api/a", access: "owner" });
    expect(() =>
      r.assertCovers([
        { method: "GET", pattern: "/api/a" },
        { method: "POST", pattern: "/api/b" },
      ]),
    ).toThrow(/POST \/api\/b/);
  });

  it("passes the coverage check when every route has an entry", () => {
    const r = createRouteRegistry();
    r.register({ method: "GET", pattern: "/api/a", access: "owner" });
    expect(() => r.assertCovers([{ method: "GET", pattern: "/api/a" }])).not.toThrow();
  });
});

describe("local request test (04 section 4)", () => {
  const base = { remoteAddress: "127.0.0.1", host: "localhost:8080", headers: {} };
  it("accepts loopback socket, local host, no proxy headers", () => {
    expect(isLocalRequest(base)).toBe(true);
    expect(isLocalRequest({ ...base, remoteAddress: "::1", host: "127.0.0.1" })).toBe(true);
  });
  it("rejects a non-loopback socket", () => {
    expect(isLocalRequest({ ...base, remoteAddress: "10.0.0.5" })).toBe(false);
  });
  it("rejects a public Host header even on a loopback socket (tunnel case)", () => {
    expect(isLocalRequest({ ...base, host: "chat.example.org" })).toBe(false);
  });
  it("rejects any proxy or forwarded header", () => {
    for (const h of ["x-forwarded-for", "forwarded", "x-real-ip", "via", "x-forwarded-host"]) {
      expect(isLocalRequest({ ...base, headers: { [h]: "x" } })).toBe(false);
    }
  });
  it("rejects a missing Host header", () => {
    expect(isLocalRequest({ ...base, host: undefined })).toBe(false);
  });
});
