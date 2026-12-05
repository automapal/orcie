import { describe, expect, it } from "vitest";
import { createRouteRegistry, isLocalRequest, isSafePath } from "../src/route-registry.js";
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
    it("looks up the matching policy with its path parameters", () => {
        const r = createRouteRegistry();
        r.register({ method: "GET", pattern: "/api/conversations/:id/threads/:seq", access: "viewer" });
        const hit = r.lookup("GET", "/api/conversations/c1/threads/4");
        expect(hit?.params).toEqual({ id: "c1", seq: "4" });
        expect(hit?.policy.access).toBe("viewer");
        expect(r.lookup("GET", "/api/other")).toBeUndefined();
        expect(r.lookup("GET", "/api/conversations/../threads/4")).toBeUndefined();
    });
    it("refuses duplicate registrations", () => {
        const r = createRouteRegistry();
        r.register({ method: "GET", pattern: "/api/x", access: "owner" });
        expect(() => r.register({ method: "GET", pattern: "/api/x", access: "member" })).toThrow();
    });
    it("lets a literal segment win over a parameter, whatever the registration order", () => {
        const a = createRouteRegistry();
        a.register({ method: "GET", pattern: "/api/conversations/:id", access: "member" });
        a.register({ method: "GET", pattern: "/api/conversations/audit", access: "owner" });
        expect(a.resolve("GET", "/api/conversations/audit").access).toBe("owner");
        expect(a.resolve("GET", "/api/conversations/7").access).toBe("member");
        const b = createRouteRegistry();
        b.register({ method: "GET", pattern: "/api/conversations/audit", access: "owner" });
        b.register({ method: "GET", pattern: "/api/conversations/:id", access: "member" });
        expect(b.resolve("GET", "/api/conversations/audit").access).toBe("owner");
    });
    it("refuses two patterns of the same shape that differ only in parameter names", () => {
        const r = createRouteRegistry();
        r.register({ method: "GET", pattern: "/api/rooms/:id", access: "member" });
        expect(() => r.register({ method: "GET", pattern: "/api/rooms/:name", access: "owner" })).toThrow();
    });
    it("treats dot segments and encoded separators as unregistered, never as a parameter", () => {
        const r = createRouteRegistry();
        r.register({ method: "GET", pattern: "/api/conversations/:id", access: "member" });
        for (const bad of [
            "/api/conversations/..",
            "/api/conversations/.",
            "/api/conversations/%2e%2e",
            "/api/conversations/%2E%2e",
            "/api/conversations/a%2fb",
            "/api/conversations/a%5cb",
            "/api/conversations/a\\b",
            "/api/conversations/a%00b",
            "/api/conversations/%zz",
        ]) {
            expect(isSafePath(bad), bad).toBe(false);
            expect(r.resolve("GET", bad), bad).toEqual({ access: "owner", registered: false });
        }
        expect(isSafePath("/api/conversations/abc-123")).toBe(true);
    });
    it("refuses crossing patterns with different access, in either order", () => {
        const owner = { method: "GET", pattern: "/a/:x/audit", access: "owner" };
        const member = { method: "GET", pattern: "/a/mine/:y", access: "member" };
        const r1 = createRouteRegistry();
        r1.register(owner);
        expect(() => r1.register(member)).toThrow(/crossing/);
        const r2 = createRouteRegistry();
        r2.register(member);
        expect(() => r2.register(owner)).toThrow(/crossing/);
    });
    it("allows crossing patterns that grant the same access, and nested ones", () => {
        const r = createRouteRegistry();
        r.register({ method: "GET", pattern: "/a/:x/audit", access: "member" });
        expect(() => r.register({ method: "GET", pattern: "/a/mine/:y", access: "member" })).not.toThrow();
        r.register({ method: "GET", pattern: "/b/:x", access: "member" });
        expect(() => r.register({ method: "GET", pattern: "/b/audit", access: "owner" })).not.toThrow();
    });
    it("fails the coverage check when a mounted route has no policy entry", () => {
        const r = createRouteRegistry();
        r.register({ method: "GET", pattern: "/api/a", access: "owner" });
        expect(() => r.assertCovers([
            { method: "GET", pattern: "/api/a" },
            { method: "POST", pattern: "/api/b" },
        ])).toThrow(/POST \/api\/b/);
    });
    it("passes the coverage check when every route has an entry", () => {
        const r = createRouteRegistry();
        r.register({ method: "GET", pattern: "/api/a", access: "owner" });
        expect(() => r.assertCovers([{ method: "GET", pattern: "/api/a" }])).not.toThrow();
    });
});
describe("local request test (04 section 4)", () => {
    const base = {
        remoteAddress: "127.0.0.1",
        host: "localhost:8080",
        headers: {},
        rawHeaders: ["Host", "localhost:8080"],
        requestTarget: "/api/status",
    };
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
        const names = [
            "x-forwarded-for", "forwarded", "x-real-ip", "via", "x-forwarded-host",
            "x-forwarded-anything", "cf-connecting-ip", "true-client-ip", "x-original-host",
        ];
        for (const h of names) {
            expect(isLocalRequest({ ...base, headers: { [h]: "x" } })).toBe(false);
        }
    });
    it("rejects a duplicate Host header, read from the raw headers", () => {
        expect(isLocalRequest({ ...base, rawHeaders: ["Host", "localhost", "Accept", "*/*", "host", "chat.example.org"] })).toBe(false);
        expect(isLocalRequest({ ...base, rawHeaders: ["Host", "localhost"] })).toBe(true);
    });
    it("rejects an absolute-URI request target", () => {
        expect(isLocalRequest({ ...base, requestTarget: "http://chat.example.org/api/status" })).toBe(false);
        expect(isLocalRequest({ ...base, requestTarget: "/api/status" })).toBe(true);
    });
    it("fails closed when the request target or raw headers are not supplied", () => {
        const { requestTarget: _t, ...noTarget } = base;
        const { rawHeaders: _r, ...noRaw } = base;
        expect(isLocalRequest(noTarget)).toBe(false);
        expect(isLocalRequest(noRaw)).toBe(false);
    });
    it("rejects a missing Host header", () => {
        expect(isLocalRequest({ ...base, host: undefined })).toBe(false);
    });
});
