import { test } from "node:test";
import assert from "node:assert/strict";
import { hasProxyHeaders, parseCookies, sessionCookie, cookieName, serviceTokenOk, mutationOk, csrfOk } from "../src/http-auth.ts";

const base = { token: "t0ken", authorization: "Bearer t0ken", host: "127.0.0.1:8080", peer: "127.0.0.1", headers: {}, port: 8080 };

test("service token: accepted only for a direct loopback request", () => {
  assert.equal(serviceTokenOk(base), true);
  assert.equal(serviceTokenOk({ ...base, authorization: "Bearer nope" }), false);
  assert.equal(serviceTokenOk({ ...base, authorization: undefined }), false);
  assert.equal(serviceTokenOk({ ...base, token: null }), false);
});
test("service token: refused when any proxy/tunnel header is present, even if valid", () => {
  for (const h of ["cf-connecting-ip", "CF-Ray", "x-forwarded-for", "X-Forwarded-Host", "forwarded", "x-real-ip", "true-client-ip", "via"])
    assert.equal(serviceTokenOk({ ...base, headers: { [h]: "1.2.3.4" } }), false, h);
});
test("service token: refused for non-loopback peers and foreign Host", () => {
  assert.equal(serviceTokenOk({ ...base, peer: "10.0.0.5" }), false);
  assert.equal(serviceTokenOk({ ...base, host: "orcie.example.com" }), false);
  assert.equal(serviceTokenOk({ ...base, host: "localhost:9999" }), false);
});
test("hasProxyHeaders ignores ordinary headers", () => { assert.equal(hasProxyHeaders({ host: "x", cookie: "a=b", "content-type": "application/json" }), false); });
test("cookie flags: HttpOnly, SameSite, Path; __Host- and Secure only in public mode", () => {
  const local = sessionCookie("abc", false), pub = sessionCookie("abc", true);
  assert.match(local, /^orcie_sid=abc; Path=\/; HttpOnly; SameSite=Lax/); assert.doesNotMatch(local, /Secure/);
  assert.match(pub, /^__Host-orcie_sid=abc; Path=\/; HttpOnly; SameSite=Lax.*; Secure$/); assert.doesNotMatch(pub, /Domain=/);
  assert.equal(cookieName(true), "__Host-orcie_sid");
});
test("parseCookies: first value wins, junk ignored", () => {
  assert.deepEqual(parseCookies("a=1; orcie_sid=x; orcie_sid=y; =bad; novalue"), { a: "1", orcie_sid: "x" });
});
test("mutations need Origin and a matching CSRF token; service token is exempt", () => {
  const m = { method: "POST", origin: "http://localhost:8080", sessionCsrf: "c-1", csrfHeader: "c-1", service: false };
  assert.equal(mutationOk(m), null);
  assert.equal(mutationOk({ ...m, origin: undefined })?.status, 403);
  const ao = ["http://localhost:8080", "http://127.0.0.1:8080"];
  assert.equal(mutationOk({ ...m, allowedOrigins: ao }), null); assert.equal(mutationOk({ ...m, origin: "HTTP://LOCALHOST:8080", allowedOrigins: ao }), null);
  for (const o of ["null", "https://evil.example", "http://localhost:8080.evil.example", "http://evil.localhost:8080", "https://localhost:8080"]) assert.equal(mutationOk({ ...m, origin: o, allowedOrigins: ao })?.status, 403, o);
  assert.equal(mutationOk({ ...m, csrfHeader: undefined })?.status, 403);
  assert.equal(mutationOk({ ...m, csrfHeader: "c-2" })?.status, 403);
  assert.equal(mutationOk({ ...m, csrfHeader: "" })?.status, 403);
  assert.equal(mutationOk({ ...m, origin: undefined, csrfHeader: undefined, service: true }), null);
  assert.equal(mutationOk({ ...m, method: "GET", csrfHeader: undefined }), null);
  assert.equal(csrfOk("a", ["a"]), false);
});
