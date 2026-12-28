// D1660 §2 (#1660 slice 2) [automapal-orcie-be-4]: the session policy body check and the field-by-field fallback.
import { describe, expect, it } from "vitest";
import { SESSION_POLICY_DEFAULTS, effectiveSessionPolicy, isPluginSessionSource, validateSessionPolicy } from "../src/session-policy.js";

const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;
const W = { idleMs: 7 * DAY, maxMs: 30 * DAY, renew: true, recheckMs: 15 * MIN, graceMs: HOUR, geo: "off" };
const bad = (body: unknown) => { const r = validateSessionPolicy(body); return r.ok ? "ok" : r.field; };

describe("D1660 session policy check", () => {
  it("accepts a workspace row and overrides, and fills nothing in", () => {
    const r = validateSessionPolicy({ workspace: W, overrides: [{ source: "automapal", idleMs: DAY }, { source: "acme--main", graceMs: 0 }] });
    expect(r).toEqual({ ok: true, value: { workspace: W, overrides: [{ source: "automapal", idleMs: DAY }, { source: "acme--main", graceMs: 0 }] } });
    expect(validateSessionPolicy({ workspace: W })).toEqual({ ok: true, value: { workspace: W, overrides: [] } });
  });

  it("names the first bad field", () => {
    expect(bad(null)).toBe("body");
    expect(bad({ workspace: W, extra: 1 })).toBe("extra");
    expect(bad({ workspace: { ...W, idleMs: 4 * MIN } })).toBe("workspace.idleMs");
    expect(bad({ workspace: { ...W, idleMs: 91 * DAY, maxMs: 100 * DAY } })).toBe("workspace.idleMs");
    expect(bad({ workspace: { ...W, maxMs: 6 * DAY } })).toBe("workspace.maxMs");
    expect(bad({ workspace: { ...W, maxMs: 366 * DAY } })).toBe("workspace.maxMs");
    expect(bad({ workspace: { ...W, renew: "on" } })).toBe("workspace.renew");
    expect(bad({ workspace: { ...W, recheckMs: 25 * HOUR } })).toBe("workspace.recheckMs");
    expect(bad({ workspace: { ...W, graceMs: 8 * DAY } })).toBe("workspace.graceMs");
    expect(bad({ workspace: { ...W, geo: "city" } })).toBe("workspace.geo");
    expect(bad({ workspace: { ...W, idleMs: 1.5 * DAY + 0.5 } })).toBe("workspace.idleMs");
    const { geo: _g, ...noGeo } = W;
    expect(bad({ workspace: noGeo })).toBe("workspace.geo");
    expect(bad({ workspace: W, overrides: [{ source: "google", geo: "local" }] })).toBe("overrides[0].geo");
    expect(bad({ workspace: W, overrides: [{ source: "password", graceMs: 0 }] })).toBe("overrides[0].graceMs");
    expect(bad({ workspace: W, overrides: [{ source: "google" }, { source: "google" }] })).toBe("overrides[1].source");
    for (const source of ["*", "legacy", "nope", "a--", ""]) expect(bad({ workspace: W, overrides: [{ source }] })).toBe("overrides[0].source");
    // The effective max may not fall under the effective idle.
    expect(bad({ workspace: W, overrides: [{ source: "lan", maxMs: 6 * DAY }] })).toBe("overrides[0].maxMs");
    expect(bad({ workspace: W, overrides: [{ source: "lan", idleMs: 31 * DAY }] })).toBe("overrides[0].maxMs");
    expect(bad({ workspace: W, overrides: Array.from({ length: 101 }, (_, i) => ({ source: `p${i}--s` })) })).toBe("overrides");
  });

  it("knows a plugin source id", () => {
    expect([isPluginSessionSource("acme--main"), isPluginSessionSource("google"), isPluginSessionSource("-x--y")]).toEqual([true, false, false]);
  });
});

describe("D1660 effective policy", () => {
  it("falls back field by field: override, workspace row, defaults; geo only from the workspace", () => {
    expect(effectiveSessionPolicy(undefined, undefined)).toEqual(SESSION_POLICY_DEFAULTS);
    const w = { ...W, geo: "local" as const };
    expect(effectiveSessionPolicy(w, { source: "google", idleMs: DAY, renew: false })).toEqual({ ...w, idleMs: DAY, renew: false });
    expect(effectiveSessionPolicy(undefined, { source: "google", maxMs: 3 * DAY })).toEqual({ ...SESSION_POLICY_DEFAULTS, maxMs: 3 * DAY });
  });
});
