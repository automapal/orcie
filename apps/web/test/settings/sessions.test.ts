import { describe, expect, it, vi } from "vitest";
import { Api } from "../../src/api";
import { addAccountUrl, heldLabel, parseHeld, parseNext } from "../../src/sessions";

describe("D94 switcher: held sessions", () => {
  it("keeps well-formed rows, one per slot, at most one current", () => {
    const held = parseHeld({ sessions: [
      { slot: "owner", name: "Owner", role: "owner", current: true },
      { slot: "member", name: "Ada", role: "viewer", current: true },
      { slot: "member", name: "Dup", role: "member", current: false },
    ] });
    expect(held).toEqual([{ slot: "owner", name: "Owner", role: "owner", current: true }, { slot: "member", name: "Ada", role: "viewer", current: false }]);
    expect(heldLabel(held[1]!)).toBe("Ada (viewer)");
  });
  it("drops a row whose slot and role disagree, an unknown slot or role, and a blank name", () => {
    expect(parseHeld({ sessions: [
      { slot: "owner", name: "X", role: "member", current: false },
      { slot: "member", name: "X", role: "owner", current: false },
      { slot: "guest", name: "X", role: "viewer", current: false },
      { slot: "member", name: "X", role: "admin", current: false },
      { slot: "member", name: "\u200b ", role: "member", current: false },
    ] })).toEqual([]);
    expect(parseHeld(null)).toEqual([]);
    expect(parseHeld({ sessions: "x" })).toEqual([]);
  });
  it("strips hidden characters and caps a long name", () => {
    const [s] = parseHeld({ sessions: [{ slot: "member", name: `A\u202eda${"x".repeat(200)}`, role: "member", current: false }] });
    expect(s!.name.startsWith("Adax")).toBe(true);
    expect(s!.name.length).toBe(80);
  });
  it("logout's next: a valid held session or null, never current", () => {
    expect(parseNext({ next: { slot: "owner", name: "Owner", role: "owner", current: true } })).toEqual({ slot: "owner", name: "Owner", role: "owner" });
    expect(parseNext({ next: null })).toBeNull();
    expect(parseNext(undefined)).toBeNull();
    expect(parseNext({ next: { slot: "owner", name: "X", role: "viewer" } })).toBeNull();
  });
  it("Add another account stays on this site", () => {
    expect(addAccountUrl("member", "/r/ops")).toBe("/api/auth/google/start?slot=member&return=%2Fr%2Fops");
    for (const bad of ["//evil.example", "https://evil.example", "/\\evil.example", "javascript:x"]) expect(addAccountUrl("member", bad)).toBe("/api/auth/google/start?slot=member&return=%2F");
  });
});

describe("D94 switcher: api", () => {
  const json = (b: unknown, status = 200) => new Response(b === undefined ? null : JSON.stringify(b), { status, headers: { "Content-Type": "application/json" } });
  it("lists held sessions, switches with the slot, and logout answers the next session (or null on 204)", async () => {
    const calls: string[] = [];
    let logoutBody: unknown = { next: { slot: "owner", name: "Owner", role: "owner" } };
    const f = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      const key = `${init?.method ?? "GET"} ${String(url)}`; calls.push(`${key} ${init?.body ?? ""}`);
      if (key === "GET /api/session") return json({ personId: "m", displayName: "Ada", role: "member", status: "approved", csrfToken: "t" });
      if (key === "GET /api/session/held") return json({ sessions: [{ slot: "member", name: "Ada", role: "member", current: true }] });
      if (key === "POST /api/session/switch") return new Response(null, { status: 204 });
      if (key === "POST /api/session/logout") return logoutBody === undefined ? new Response(null, { status: 204 }) : json(logoutBody);
      return json({ error: "x" }, 404);
    });
    const api = new Api({ fetch: f as unknown as typeof fetch });
    await api.session();
    expect(await api.heldSessions()).toEqual([{ slot: "member", name: "Ada", role: "member", current: true }]);
    await api.switchSession("owner");
    expect(calls).toContain('POST /api/session/switch {"slot":"owner"}');
    expect(await api.logout()).toEqual({ slot: "owner", name: "Owner", role: "owner" });
    logoutBody = undefined;
    await api.session();
    expect(await api.logout()).toBeNull();
  });
});
