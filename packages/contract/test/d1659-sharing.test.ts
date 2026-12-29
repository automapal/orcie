// #1659 slice 1 [automapal-orcie-be-4] (docs/design/d1659-agent-sharing.md §3, §4, §5, §10): the sharing contract.
// Contract only: the server reads none of this yet (slice 2).
import { describe, expect, it } from "vitest";
import {
  GRANT_NEEDS,
  IMPLICIT_ONLY_VERBS,
  LEGACY_KEY,
  M1_ROUTES,
  NEW_VERBS,
  PERMISSIONS,
  PERMISSION_KEYS,
  RESOURCE_SCOPES,
  SHARER_WRITABLE_VERBS,
  SHARING_ERRORS,
  SHARING_MAX_ROWS,
  addsExecute,
  isPermission,
  parseAgentSharingUpdate,
  parsePrincipal,
  parseResource,
  principalInContext,
  resourceFits,
  type AgentSharingUpdate,
} from "../src/index.js";

const row = (id: string, see = true, talk = false, execute = false) => ({ id, see, talk, execute });
const body = (over: Record<string, unknown> = {}) => ({ people: [row("p-ben", true, true)], rooms: [], workspace: null, ...over });

describe("#1659 verbs (§3)", () => {
  it("adds agent.talk, agent.execute and agent.share as agent permissions", () => {
    for (const p of ["agent.talk", "agent.execute", "agent.share"]) {
      expect(isPermission(p), p).toBe(true);
      expect(PERMISSIONS[p as "agent.talk"].resourceKinds, p).toEqual(["agent"]);
      expect(PERMISSIONS[p as "agent.talk"].area, p).toBe("agents");
    }
    expect(resourceFits("agent.talk", "agent:ada")).toBe(true);
    expect(resourceFits("agent.talk", "room:general")).toBe(false);
  });

  it("talk needs view and execute needs talk; share is implicit only; sharers write view, talk, execute", () => {
    expect(GRANT_NEEDS).toEqual({ "agent.talk": "agent.view", "agent.execute": "agent.talk" });
    expect(IMPLICIT_ONLY_VERBS).toEqual(["agent.share"]);
    expect([...SHARER_WRITABLE_VERBS]).toEqual(["agent.view", "agent.talk", "agent.execute"]);
    expect(SHARER_WRITABLE_VERBS).not.toContain("agent.share");
  });

  it("no stored key becomes talk or execute; agents.manage covers share", () => {
    expect(NEW_VERBS).toEqual(["agent.talk", "agent.execute"]);
    for (const k of PERMISSION_KEYS) for (const v of NEW_VERBS) expect(LEGACY_KEY[k], k).not.toContain(v);
    expect(LEGACY_KEY["agents.manage"]).toContain("agent.share");
  });
});

describe("#1659 agent:in-room scope (§4)", () => {
  it("parses the scope and refuses in-room as an id", () => {
    expect(RESOURCE_SCOPES).toContain("agent:in-room");
    expect(parseResource("agent:in-room")).toEqual({ kind: "agent", scope: "in-room" });
    expect(resourceFits("agent.talk", "agent:in-room")).toBe(true);
    expect(parseResource("room:in-room")).toBeNull();
  });
});

describe("#1659 room and workspace principals (§4)", () => {
  it("parses room:<id> and workspace:*", () => {
    expect(parsePrincipal("room:general")).toEqual({ kind: "room", id: "general" });
    expect(parsePrincipal("workspace:*")).toEqual({ kind: "workspace", id: "*" });
    for (const v of ["room:", "room:a b", "room:a/b", `room:${"x".repeat(65)}`, "workspace:x", "workspace:", "workspace:**", "workspace", "rooms:x"]) {
      expect(parsePrincipal(v), v).toBeNull();
    }
  });

  it("a room principal matches only when the context is that room", () => {
    expect(principalInContext("room:general")).toBe(false);
    expect(principalInContext("room:general", {})).toBe(false);
    expect(principalInContext("room:general", { conversation: { id: "general", kind: "room" } })).toBe(true);
    expect(principalInContext("room:general", { conversation: { id: "other", kind: "room" } })).toBe(false);
    expect(principalInContext("room:general", { conversation: { id: "general", kind: "dm" } })).toBe(false);
  });

  it("other kinds do not depend on the context; bad principals never match", () => {
    for (const p of ["person:p-ben", "role:member", "workspace:*", "group:okta-1:Eng"]) {
      expect(principalInContext(p), p).toBe(true);
      expect(principalInContext(p, { conversation: { id: "d1", kind: "dm" } }), p).toBe(true);
    }
    for (const p of ["workspace:x", "team:x", ""]) expect(principalInContext(p, { conversation: { id: "x", kind: "room" } }), p).toBe(false);
  });
});

describe("#1659 PUT /api/agents/:id/sharing body (§10)", () => {
  it("accepts the closed body", () => {
    const r = parseAgentSharingUpdate(body({ rooms: [row("general", true, true, true)], workspace: { see: true, talk: false, execute: false } }));
    expect(r).toEqual({ ok: true, value: { people: [row("p-ben", true, true)], rooms: [row("general", true, true, true)], workspace: { see: true, talk: false, execute: false } } });
    expect(parseAgentSharingUpdate({ people: [], rooms: [], workspace: null })).toEqual({ ok: true, value: { people: [], rooms: [], workspace: null } });
  });

  it("refuses unknown and missing keys, including the answer-only peers and canEdit", () => {
    const bad: unknown[] = [
      null, [], "x", {},
      { people: [], rooms: [] },
      { people: [], workspace: null },
      body({ peers: [] }),
      body({ canEdit: true }),
      body({ people: [{ ...row("p-ben"), name: "Ben" }] }),
      body({ people: [{ id: "p-ben", see: true, talk: false }] }),
      body({ workspace: { see: true, talk: false, execute: false, id: "x" } }),
      body({ workspace: { see: true } }),
    ];
    for (const b of bad) expect(parseAgentSharingUpdate(b), JSON.stringify(b)).toMatchObject({ ok: false, error: "bad_request" });
  });

  it("talk needs see and execute needs talk, in rows and workspace", () => {
    expect(parseAgentSharingUpdate(body({ people: [row("p-ben", false, true)] }))).toMatchObject({ ok: false, reason: "people: talk needs see" });
    expect(parseAgentSharingUpdate(body({ rooms: [row("general", true, false, true)] }))).toMatchObject({ ok: false, reason: "rooms: execute needs talk" });
    expect(parseAgentSharingUpdate(body({ workspace: { see: false, talk: true, execute: false } }))).toMatchObject({ ok: false, reason: "workspace: talk needs see" });
  });

  it("refuses non-booleans, bad and duplicate ids, and too many rows", () => {
    expect(parseAgentSharingUpdate(body({ people: [{ id: "p-ben", see: "yes", talk: false, execute: false }] }))).toMatchObject({ ok: false });
    for (const id of ["", "a b", "a/b", "x".repeat(65), 3, null]) expect(parseAgentSharingUpdate(body({ people: [{ ...row("x"), id }] })), String(id)).toMatchObject({ ok: false, reason: "people: bad id" });
    expect(parseAgentSharingUpdate(body({ people: [row("p-ben"), row("p-ben", true, true)] }))).toMatchObject({ ok: false, reason: "people: duplicate id" });
    // The same id as a person and as a room is two principals, not a duplicate.
    expect(parseAgentSharingUpdate(body({ people: [row("x1")], rooms: [row("x1")] }))).toMatchObject({ ok: true });
    const many = Array.from({ length: SHARING_MAX_ROWS + 1 }, (_, i) => row(`p${i}`));
    expect(parseAgentSharingUpdate(body({ people: many }))).toMatchObject({ ok: false });
    expect(parseAgentSharingUpdate(body({ people: many.slice(0, SHARING_MAX_ROWS) }))).toMatchObject({ ok: true });
    expect(parseAgentSharingUpdate(body({ rooms: {} }))).toMatchObject({ ok: false });
  });

  it("addsExecute is true only when an execute cell is new (§5 second factor)", () => {
    const none: AgentSharingUpdate = { people: [row("p-ben", true, true)], rooms: [], workspace: null };
    const benX: AgentSharingUpdate = { people: [row("p-ben", true, true, true)], rooms: [], workspace: null };
    expect(addsExecute(none, benX)).toBe(true);
    expect(addsExecute(benX, benX)).toBe(false);
    expect(addsExecute(benX, none)).toBe(false);
    expect(addsExecute(none, { ...none, rooms: [row("general", true, true, true)] })).toBe(true);
    expect(addsExecute(none, { ...none, workspace: { see: true, talk: true, execute: true } })).toBe(true);
    expect(addsExecute({ ...none, workspace: { see: true, talk: true, execute: true } }, { ...none, workspace: { see: true, talk: true, execute: true } })).toBe(false);
    // Moving execute from one person to another adds one.
    expect(addsExecute(benX, { people: [row("p-cy", true, true, true)], rooms: [], workspace: null })).toBe(true);
  });

  it("names the §10 error codes", () => {
    expect(SHARING_ERRORS).toEqual({ agentNotShared: "agent_not_shared", agentRoomsOnly: "agent_rooms_only", viewerCannotAdmin: "viewer_cannot_admin", creator: "creator" });
  });
});

describe("#1659 route entries (§10)", () => {
  const find = (method: string, pattern: string) => M1_ROUTES.find((r) => r.method === method && r.pattern === pattern);
  it("lists the sharing and room-admin routes with their verbs", () => {
    expect(find("GET", "/api/agents/:id/sharing")).toMatchObject({ access: "viewer", perm: "agents.view", resource: "agent:id" });
    expect(find("PUT", "/api/agents/:id/sharing")).toMatchObject({ access: "member", perm: "agents.manage", verb: "agent.share", resource: "agent:id" });
    expect(find("GET", "/api/agents/shared-with-me")).toMatchObject({ access: "viewer", perm: "agents.view" });
    expect(find("GET", "/api/rooms/:id/admins")).toMatchObject({ access: "viewer", perm: "rooms.read", resource: "room:id" });
    for (const m of ["PUT", "DELETE"]) {
      expect(find(m, "/api/rooms/:id/admins/:personId"), m).toMatchObject({ access: "member", perm: "agents.manage", verb: "room.manage", resource: "room:id" });
    }
  });
});
