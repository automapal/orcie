// #1672 slice 1 [automapal-orcie-be-3] (docs/design/d1672-policies.md §3, §4, §12.1): the policy contract and the
// route table's resource/verb columns. Contract only: the server does not read these yet.
import { describe, expect, it } from "vitest";
import {
  BUILTIN_ROLES,
  LEGACY_KEY,
  M1_ROUTES,
  NEW_VERBS,
  OWNER_ONLY_PERMISSIONS,
  OWNER_ONLY_VERBS,
  PERMISSIONS,
  PERMISSION_KEYS,
  PERMISSION_VERBS,
  ROUTE_RESOURCES,
  isCustomRoleName,
  isPermission,
  parsePrincipal,
  parseResource,
  resourceFits,
  type RoutePolicy,
} from "../src/index.js";

const label = (r: RoutePolicy) => `${r.method} ${r.pattern}`;
const route = (method: string, pattern: string) => {
  const r = M1_ROUTES.find((x) => x.method === method && x.pattern === pattern);
  if (!r) throw new Error(`no route ${method} ${pattern}`);
  return r;
};

/** The path prefix decides which id the `:id` is; a request, task, to-do or file id is never an agent or room id. */
const PREFIX_RESOURCE: readonly (readonly [string, string])[] = [
  ["/api/org/agents/:id", "agent:id"],
  ["/api/agents/:id", "agent:id"],
  ["/api/conversations/:id", "conv:id"],
  ["/api/rooms/:id", "room:id"],
  ["/api/requests/:id", "request:id"],
  ["/api/tasks/:id", "task:id"],
  ["/api/todos/:id", "todo:id"],
  ["/api/files/:id", "file:id"],
];

describe("#1672 permissions and LEGACY_KEY", () => {
  it("lists the §3 permissions once each, with resource kinds", () => {
    expect(new Set(PERMISSION_VERBS).size).toBe(PERMISSION_VERBS.length);
    expect(Object.keys(PERMISSIONS).sort()).toEqual([...PERMISSION_VERBS].sort());
    for (const p of ["room.read", "room.post", "room.manage"] as const) expect(PERMISSIONS[p].resourceKinds).toEqual(["room"]);
    for (const p of ["agent.view", "agent.configure", "agent.run", "agent.talk", "agent.execute", "agent.share"] as const) expect(PERMISSIONS[p].resourceKinds).toEqual(["agent"]);
    for (const p of PERMISSION_VERBS.filter((p) => !p.startsWith("room.") && !p.startsWith("agent."))) {
      expect(PERMISSIONS[p].resourceKinds, p).toEqual(["workspace"]);
    }
    expect(isPermission("agent.run")).toBe(true);
    for (const v of ["agents.manage", "rooms.read", "agent.chat", "", null, "toString"]) expect(isPermission(v)).toBe(false);
  });

  it("maps every stored key to known permissions; agents.manage splits into configure, run and room.manage", () => {
    expect(Object.keys(LEGACY_KEY).sort()).toEqual([...PERMISSION_KEYS].sort());
    for (const k of PERMISSION_KEYS) {
      expect(LEGACY_KEY[k].length, k).toBeGreaterThan(0);
      for (const p of LEGACY_KEY[k]) expect(isPermission(p), `${k} -> ${p}`).toBe(true);
    }
    expect(LEGACY_KEY["rooms.read"]).toEqual(["room.read"]);
    expect(LEGACY_KEY["rooms.post"]).toEqual(["room.post"]);
    expect(LEGACY_KEY["agents.view"]).toEqual(["agent.view"]);
    expect([...LEGACY_KEY["agents.manage"]].sort()).toEqual(["agent.configure", "agent.run", "agent.share", "room.manage"]);
    // Every permission comes from exactly one key, so a role_perms_off row migrates without overlap. #1659 slice 1
    // [automapal-orcie-be-4]: agent.talk and agent.execute (NEW_VERBS) come from no key.
    const all = PERMISSION_KEYS.flatMap((k) => LEGACY_KEY[k]);
    expect([...all].sort()).toEqual(PERMISSION_VERBS.filter((p) => !NEW_VERBS.includes(p)).sort());
  });

  it("owner-only keys stay owner-only and take `*` only (§13 item 4)", () => {
    expect(OWNER_ONLY_VERBS.length).toBe(OWNER_ONLY_PERMISSIONS.length);
    for (const p of OWNER_ONLY_VERBS) {
      expect(PERMISSIONS[p].resourceKinds, p).toEqual(["workspace"]);
      expect(resourceFits(p, "*")).toBe(true);
      expect(resourceFits(p, "room:general")).toBe(false);
    }
  });
});

describe("#1672 resource grammar (§4)", () => {
  it("parses ids, scopes and *", () => {
    expect(parseResource("*")).toEqual({ kind: "all" });
    expect(parseResource("room:general")).toEqual({ kind: "room", id: "general" });
    expect(parseResource("agent:a_1-B")).toEqual({ kind: "agent", id: "a_1-B" });
    expect(parseResource("room:granted")).toEqual({ kind: "room", scope: "granted" });
    expect(parseResource("agent:granted")).toEqual({ kind: "agent", scope: "granted" });
    expect(parseResource("agent:managed")).toEqual({ kind: "agent", scope: "managed" });
  });

  it("rejects route-only and later kinds, bad ids and non-strings", () => {
    for (const v of ["todo:t1", "request:r1", "task:t1", "conv:c1", "file:f1", "connector:x", "vault:x", "plugin:x", "room:managed", "room:", "agent:", "room:a/b", "room:a b", `room:${"x".repeat(65)}`, "room:*", "rooms:x", "ROOM:x", "", "**", 1, null, undefined]) {
      expect(parseResource(v), String(v)).toBeNull();
    }
  });

  it("pairs each permission with its own kind only", () => {
    expect(resourceFits("room.read", "room:general")).toBe(true);
    expect(resourceFits("room.read", "room:granted")).toBe(true);
    expect(resourceFits("room.read", "agent:a1")).toBe(false);
    expect(resourceFits("agent.run", "agent:managed")).toBe(true);
    expect(resourceFits("agent.run", "room:general")).toBe(false);
    expect(resourceFits("agent.configure", "*")).toBe(true);
    expect(resourceFits("people.view", "agent:granted")).toBe(false);
    expect(resourceFits("room.post", "todo:t1")).toBe(false);
  });
});

describe("#1672 principals and custom roles (§2, §8)", () => {
  it("parses person, role and group principals", () => {
    expect(parsePrincipal("person:p-1")).toEqual({ kind: "person", id: "p-1" });
    expect(parsePrincipal("role:member")).toEqual({ kind: "role", id: "member" });
    expect(parsePrincipal("role:support-desk")).toEqual({ kind: "role", id: "support-desk" });
    expect(parsePrincipal("group:okta-1:Engineering")).toEqual({ kind: "group", id: "okta-1:Engineering" });
    for (const v of ["person:", "person:a b", "role:Support", "role:x", "group:okta", "team:x", "member", "", 3, null]) expect(parsePrincipal(v), String(v)).toBeNull();
  });

  it("checks custom role names; built-in names are not custom", () => {
    for (const v of ["support", "qa-team", "a1"]) expect(isCustomRoleName(v), v).toBe(true);
    for (const v of [...BUILTIN_ROLES, "a", "1abc", "-abc", "Support", "a_b", "x".repeat(32), "", null]) expect(isCustomRoleName(v), String(v)).toBe(false);
  });
});

describe("#1672 route table: resource and verb columns", () => {
  const withPerm = M1_ROUTES.filter((r) => r.perm !== undefined);

  it("every route with a perm and an :id names its resource, matching the path prefix", () => {
    const idRoutes = withPerm.filter((r) => r.pattern.includes("/:id"));
    expect(idRoutes.length).toBeGreaterThan(30);
    for (const r of idRoutes) {
      const want = PREFIX_RESOURCE.find(([p]) => r.pattern === p || r.pattern.startsWith(`${p}/`))?.[1];
      expect(want, `${label(r)}: no known prefix`).toBeDefined();
      expect(r.resource, label(r)).toBe(want);
    }
  });

  it("resource is only set on routes with a perm and an :id, and is a known kind", () => {
    for (const r of M1_ROUTES.filter((r) => r.resource !== undefined)) {
      expect(r.perm, label(r)).toBeDefined();
      expect(r.pattern, label(r)).toContain("/:id");
      expect(ROUTE_RESOURCES, label(r)).toContain(r.resource);
    }
  });

  it("a verb is one of LEGACY_KEY[perm]; keys that split say which one", () => {
    for (const r of M1_ROUTES.filter((r) => r.verb !== undefined)) {
      expect(r.perm, label(r)).toBeDefined();
      expect(LEGACY_KEY[r.perm!], label(r)).toContain(r.verb);
    }
    for (const r of withPerm.filter((r) => LEGACY_KEY[r.perm!].length > 1)) expect(r.verb, label(r)).toBeDefined();
  });

  it("the verb's resource kind matches the route's resource", () => {
    const kindOf = { "agent:id": "agent", "request:id": "agent", "task:id": "agent", "room:id": "room", "conv:id": "room", "todo:id": "room", "file:id": "room" } as const;
    for (const r of withPerm.filter((r) => r.resource !== undefined)) {
      const verb = r.verb ?? LEGACY_KEY[r.perm!][0]!;
      expect(PERMISSIONS[verb].resourceKinds, label(r)).toContain(kindOf[r.resource!]);
    }
  });

  it("spot checks (§4, §3)", () => {
    expect(route("POST", "/api/rooms/:id/agents")).toMatchObject({ resource: "room:id", verb: "room.manage" });
    expect(route("POST", "/api/requests/:id/answer")).toMatchObject({ resource: "request:id", verb: "agent.run" });
    expect(route("POST", "/api/tasks/:id/cancel")).toMatchObject({ resource: "task:id", verb: "agent.run" });
    expect(route("POST", "/api/todos/:id/complete")).toMatchObject({ resource: "todo:id", perm: "rooms.read" });
    expect(route("POST", "/api/agents/:id/stop")).toMatchObject({ resource: "agent:id", verb: "agent.run" });
    expect(route("POST", "/api/agents/:id/browser/type")).toMatchObject({ resource: "agent:id", verb: "agent.run" });
    expect(route("PUT", "/api/agents/:id/limits")).toMatchObject({ resource: "agent:id", verb: "agent.configure" });
    expect(route("PATCH", "/api/org/agents/:id")).toMatchObject({ resource: "agent:id", verb: "agent.configure" });
    expect(route("POST", "/api/org/agents")).toMatchObject({ verb: "agent.configure" });
    expect(route("POST", "/api/org/agents").resource).toBeUndefined();
    expect(route("GET", "/api/files/:id")).toMatchObject({ resource: "file:id", perm: "rooms.read" });
  });
});
