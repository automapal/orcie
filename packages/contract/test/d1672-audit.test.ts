// #1672 acceptance audit [automapal-orcie-be] (lead #613; d1672-policies.md §3, §12.1), criterion 2: every route a member or
// viewer can reach goes through one permission check, so each such row in the route table names its perm, and any verb it
// names is a policy verb. Owner, session, local and public routes are outside the policy model by design.
import { describe, expect, it } from "vitest";
import { M1_ROUTES, PERMISSION_VERBS } from "../src/index.js";

describe("#1672 audit: criterion 2, one check for every member route", () => {
  const reachable = M1_ROUTES.filter((r) => r.access === "member" || r.access === "viewer");
  it("every member or viewer route names a perm", () => {
    expect(reachable.length).toBeGreaterThan(0);
    expect(reachable.filter((r) => !r.perm).map((r) => `${r.method} ${r.pattern}`)).toEqual([]);
  });
  it("every verb a route names is a policy verb", () => {
    expect(M1_ROUTES.filter((r) => r.verb && !(PERMISSION_VERBS as readonly string[]).includes(r.verb)).map((r) => `${r.method} ${r.pattern}`)).toEqual([]);
  });
});
