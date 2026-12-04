import { test } from "node:test";
import assert from "node:assert/strict";
import { authorize, classify, canSeeConv, safePath, type User } from "../src/authz.ts";

const base = { status: "approved", readOnly: false, agents: ["alice"], rooms: ["room1"], mfaOk: false } as const;
const member: User = { id: 2, role: "member", ...base };
const ro: User = { ...member, readOnly: true };
const owner: User = { id: 1, role: "owner", ...base, agents: [], rooms: [], mfaOk: true };
const pending: User = { ...member, status: "pending" };
const v = (u: User | null, method: string, url: string) => authorize(u, classify(method, url));

test("anonymous gets 401 on every api route, public paths stay open", () => {
  for (const [m, u] of [["GET", "/api/state"], ["GET", "/api/events"], ["POST", "/dm"], ["GET", "/agents"], ["GET", "/api/vault"]]) assert.equal((v(null, m, u) as any).status, 401);
  for (const u of ["/manifest.webmanifest", "/sw.js", "/icons/icon-192.png", "/login", "/"]) assert.equal(v(null, "GET", u).ok, true);
});
test("public paths are exact: no prefix, no traversal, no trailing slash", () => {
  for (const u of ["/sw.js/", "/icons/x", "/icons/../api/state", "/icons/a/b.png", "/manifest.webmanifest/x", "/api/me2"]) assert.notEqual((v(null, "GET", u) as any).ok, true, u);
});
test("pending user sees nothing but /api/me", () => {
  assert.equal(v(pending, "GET", "/api/me").ok, true);
  for (const u of ["/api/state", "/api/events", "/api/conversations/room1"]) assert.equal((v(pending, "GET", u) as any).status, 403);
});
test("default-deny: unknown routes are owner-only", () => {
  for (const [m, u] of [["GET", "/api/whatever"], ["POST", "/api/newroute"], ["DELETE", "/agents/alice"]]) assert.equal((v(member, m, u) as any).status, 403, u);
  assert.equal(v(owner, "GET", "/api/whatever").ok, true);
});
test("members never reach manage, vault, resources, delete, restart, apps, passwords", () => {
  const routes: [string, string][] = [["GET", "/api/vault"], ["POST", "/api/vault"], ["DELETE", "/api/vault/1"], ["POST", "/api/agents/alice/restart"], ["POST", "/api/agents/alice/resources"],
    ["GET", "/api/agents/alice/apps"], ["POST", "/api/agents/alice/apps/wechat"], ["DELETE", "/api/rooms/room1"], ["DELETE", "/agents/alice"], ["POST", "/agents"], ["POST", "/api/rooms"],
    ["POST", "/api/agents/alice/recreate"], ["GET", "/api/agents/alice/browser/state"], ["GET", "/api/agents/alice/archive"], ["GET", "/api/stats"], ["POST", "/api/agents/alice/profile"], ["GET", "/api/users"]];
  for (const [m, u] of routes) assert.equal((v(member, m, u) as any).status, 403, `${m} ${u}`);
});
test("IDOR: ungranted and nonexistent ids are indistinguishable (404)", () => {
  const a = v(member, "GET", "/api/conversations/room2"), b = v(member, "GET", "/api/conversations/nope");
  assert.deepEqual(a, b); assert.equal((a as any).status, 404);
  assert.equal((v(member, "POST", "/api/conversations/dm:bob/messages") as any).status, 404);
  assert.equal((v(member, "POST", "/api/agents/bob/cancel") as any).status, 404);
});
test("granted conversations and agents work; dm:<agent> is the owner's alone, only agent-to-agent pairs follow the grants", () => {
  assert.equal(v(member, "GET", "/api/conversations/room1").ok, true);
  assert.equal(v(member, "POST", "/api/conversations/dm:alice/messages").ok, false); assert.equal(v(member, "GET", "/api/conversations/dm:alice").ok, false); assert.equal(canSeeConv(member, "dm:alice"), false);
  assert.equal(v(member, "POST", "/api/agents/alice/cancel").ok, true);
  assert.equal(canSeeConv(member, "dm:bob"), false);
});
test("read-only members can read but not send or stop", () => {
  assert.equal(v(ro, "GET", "/api/conversations/room1").ok, true);
  assert.equal((v(ro, "POST", "/api/conversations/room1/messages") as any).status, 403);
  assert.equal((v(ro, "POST", "/api/agents/alice/cancel") as any).status, 403);
});
test("owner without 2FA is denied every non-public route", () => {
  const o = { ...owner, mfaOk: false };
  for (const u of ["/api/state", "/api/vault", "/api/users"]) assert.equal((v(o, "GET", u) as any).status, 403);
  assert.equal(v(o, "GET", "/api/me").ok, true);
});
test("disabled users are denied", () => { assert.equal((v({ ...member, status: "disabled" }, "GET", "/api/state") as any).status, 403); });

test("safePath: one normalization step; ambiguous paths are refused", () => {
  assert.equal(safePath("/api/state?x=1"), "/api/state"); assert.equal(safePath("/api/conversations/dm%3Aalice"), "/api/conversations/dm%3Aalice");
  for (const p of ["/api/conversations/%zz", "/api/%", "/a//b", "/a/../b", "/a/./b", "/a/%2e%2e/b", "/a%2Fb", "/a%5Cb", "/a%00", "/a\\b", "api/state", "/%2E%2E/x"]) assert.equal(safePath(p), null, p);
});
test("classify never throws and never grants on a malformed or ambiguous path", () => {
  for (const p of ["/api/conversations/%zz", "/api/agents/%/cancel", "/icons/../api/state", "/api//state"]) { assert.doesNotThrow(() => classify("GET", p)); assert.equal(classify("GET", p).kind, "owner"); assert.equal((authorize(member, classify("GET", p)) as any).status, 403); }
});
test("no DM is a member's, even the agent-to-agent pair of two agents they are granted; rooms are matched by stable id only", () => {
  const two: User = { ...member, agents: ["alice", "bob"] };
  assert.equal(canSeeConv(member, "dm:alice+bob"), false); assert.equal(canSeeConv(two, "dm:alice+bob"), false, "granted both agents, still not theirs"); assert.equal(canSeeConv(two, "dm:alice+carol"), false); assert.equal(canSeeConv(two, "dm:alice"), false);
  assert.equal(canSeeConv(two, "dm:alice+"), false); assert.equal(canSeeConv(two, "dm:+"), false);
  assert.equal(v(member, "GET", "/api/conversations/dm%3Aalice%2Bbob").ok, false);
  assert.equal(canSeeConv(member, "Room One"), false); assert.equal(canSeeConv({ ...member, rooms: ["room:one"] }, "room:one"), true);
});
test("2FA routes: classified as mfa, allowed for an approved owner before the second factor, never for members or pending users", () => {
  for (const [m, u] of [["GET", "/api/mfa"], ["POST", "/api/mfa/enroll/start"], ["POST", "/api/mfa/enroll/confirm"], ["POST", "/api/mfa/verify"], ["POST", "/api/mfa/disable"]]) assert.equal(classify(m, u).kind, "mfa", u);
  const ownerNoMfa: User = { ...owner, mfaOk: false };
  assert.equal(v(ownerNoMfa, "POST", "/api/mfa/verify").ok, true); assert.equal((v(ownerNoMfa, "GET", "/api/state") as any).error, "2fa required"); assert.equal((v(ownerNoMfa, "GET", "/api/access/users") as any).status, 403); 
  assert.equal((v(member, "POST", "/api/mfa/verify") as any).status, 403); assert.equal((v(pending, "POST", "/api/mfa/verify") as any).status, 403); assert.equal((v(null, "POST", "/api/mfa/verify") as any).status, 401);
  assert.equal(v(ownerNoMfa, "GET", "/api/me").ok, true); assert.equal(v(ownerNoMfa, "POST", "/auth/logout").ok, true);
});

test("POST /auth/app/exchange is public (the code + PKCE verifier are the credential); other methods on it are not", async () => {
  const { classify } = await import("../src/authz.ts");
  assert.equal(classify("POST", "/auth/app/exchange").kind, "public");
  for (const m of ["GET", "PUT", "DELETE", "PATCH"]) assert.notEqual(classify(m, "/auth/app/exchange").kind, "public", m);
});
