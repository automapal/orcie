// #1672 slice 5 web part 2 [automapal-orcie-fe-2]: the access parsers and grid, the api methods, "Who can do what here",
// Person → Access, the gate helper, and en/zh-CN key parity for the new keys.
import { describe, expect, it, vi, afterEach } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { Api } from "../../src/api";
import { accessGrid, accessResource, missingNeed, parseAccessMe, parseAccessRows, personAccessRows, tableVerbs, writableVerbs } from "../../src/access";
import { AccessTable } from "../../src/AccessTable";
import { PersonAccess } from "../../src/PersonAccess";
import { holds } from "../../src/useAccessMe";
import { setLocale } from "../../src/i18n";
import type { AccessRow, PersonView, Policy } from "../../src/contract";
import en from "../../src/i18n/en.json";
import zh from "../../src/i18n/zh-CN.json";

afterEach(() => { cleanup(); setLocale("en"); });

const json = (body: unknown, status = 200) => new Response(status === 204 ? null : JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
type Call = [string, string, unknown];
async function fakeApi(handler: (method: string, url: string, body: unknown) => Response) {
  const calls: Call[] = [];
  const f = vi.fn(async (url: string, i?: RequestInit) => {
    const method = i?.method ?? "GET"; const body = i?.body ? JSON.parse(String(i.body)) : undefined;
    if (url === "/api/session") return json({ csrfToken: "t" });
    calls.push([method, url, body]);
    return handler(method, url, body);
  });
  const api = new Api({ fetch: f as unknown as typeof fetch });
  await api.session();
  return { api, calls };
}

const person = (id: string, name: string, role: PersonView["role"] = "member", extra: Partial<PersonView> = {}): PersonView =>
  ({ id, displayName: name, email: `${id}@x.test`, role, state: "approved", ...extra } as PersonView);

describe("access.ts", () => {
  it("table verbs leave out owner-only and implicit verbs; any is agent then room", () => {
    expect(tableVerbs("agent")).toEqual(expect.arrayContaining(["agent.view", "agent.talk"]));
    expect(tableVerbs("room")).toEqual(expect.arrayContaining(["room.read", "room.post", "room.manage"]));
    expect(tableVerbs("agent").every((v) => v.startsWith("agent."))).toBe(true);
    expect(writableVerbs("any")).toEqual([...tableVerbs("agent"), ...tableVerbs("room")]);
  });
  it("accessResource refuses an id the server would", () => {
    expect(accessResource("agent", "a-1")).toBe("agent:a-1");
    expect(accessResource("room", "bad/id")).toBeUndefined();
    expect(accessResource("room", "")).toBeUndefined();
  });
  it("parseAccessMe: undefined for no list, drops unknown verbs and repeats", () => {
    expect(parseAccessMe({})).toBeUndefined();
    expect(parseAccessMe(null)).toBeUndefined();
    expect(parseAccessMe({ perms: ["agent.view", "nope", "agent.view"] })).toEqual(["agent.view"]);
  });
  it("parseAccessRows drops rows with an unknown verb, effect, via or principal", () => {
    const rows = parseAccessRows({ rows: [
      { principal: "person:p1", name: "Ann", perm: "agent.view", effect: "allow", via: "person", policyId: "x1" },
      { principal: "person:p1", name: "Ann", perm: "agent.fly", effect: "allow", via: "person" },
      { principal: "person:p1", name: "Ann", perm: "agent.view", effect: "maybe", via: "person" },
      { principal: "person:p1", name: "Ann", perm: "agent.view", effect: "allow", via: "magic" },
      { principal: "nobody", name: "Ann", perm: "agent.view", effect: "allow", via: "person" },
    ] });
    expect(rows).toEqual([{ principal: "person:p1", name: "Ann", perm: "agent.view", effect: "allow", via: "person", policyId: "x1" }]);
  });
  it("accessGrid: owner first, then by name; a deny wins; other verbs dropped", () => {
    const rows: AccessRow[] = [
      { principal: "person:b", name: "Bea", perm: "agent.view", effect: "allow", via: "role" },
      { principal: "person:b", name: "Bea", perm: "agent.view", effect: "deny", via: "person", policyId: "d1" },
      { principal: "person:a", name: "Ann", perm: "agent.view", effect: "allow", via: "person" },
      { principal: "role:owner", name: "Owner", perm: "agent.view", effect: "allow", via: "owner" },
      { principal: "person:a", name: "Ann", perm: "room.read", effect: "allow", via: "person" },
    ];
    const g = accessGrid(rows, tableVerbs("agent"));
    expect(g.map((l) => l.principal)).toEqual(["role:owner", "person:a", "person:b"]);
    expect(g[2]!.cells["agent.view"]).toEqual({ effect: "deny", via: "person", policyId: "d1" });
    expect(g[1]!.cells["room.read"]).toBeUndefined();
  });
  it("missingNeed: talk without view needs view", () => {
    expect(missingNeed({ "agent.talk": { effect: "allow", via: "person" } }, "agent.talk")).toBe("agent.view");
    expect(missingNeed({ "agent.talk": { effect: "allow", via: "person" }, "agent.view": { effect: "allow", via: "role" } }, "agent.talk")).toBeUndefined();
  });
  it("personAccessRows: own rows, then the role's marked from role", () => {
    const own: Policy[] = [{ id: "1", principal: "person:a", effect: "allow", perm: "agent.view", resource: "agent:x" }];
    const role: Policy[] = [{ principal: "role:member", effect: "allow", perm: "room.read", resource: "room:granted", builtin: true }];
    expect(personAccessRows(own, role, "Member")).toEqual([{ policy: own[0] }, { policy: role[0], fromRole: "Member" }]);
  });
  it("holds: the verb when known, else the fallback", () => {
    expect(holds(undefined, "agent.run", true)).toBe(true);
    expect(holds([], "agent.run", true)).toBe(false);
    expect(holds(["agent.run"], "agent.run", false)).toBe(true);
  });
});

describe("api", () => {
  it("accessMe: [] on 404, undefined on another failure, the verbs otherwise", async () => {
    let status = 200;
    const { api, calls } = await fakeApi(() => (status === 200 ? json({ perms: ["agent.run"] }) : json({ error: "x" }, status)));
    expect(await api.accessMe("agent:a1")).toEqual(["agent.run"]);
    expect(calls[0]![1]).toBe("/api/access/me?resource=agent%3Aa1");
    status = 404; expect(await api.accessMe("agent:a1")).toEqual([]);
    status = 500; expect(await api.accessMe("agent:a1")).toBeUndefined();
    await expect(api.accessMe("agent:../x")).rejects.toThrow();
  });
});

const tableRows = { rows: [
  { principal: "role:owner", name: "Owner", perm: "agent.view", effect: "allow", via: "owner" },
  { principal: "person:p1", name: "Ann", perm: "agent.talk", effect: "allow", via: "person", policyId: "pol1" },
] };

describe("AccessTable", () => {
  it("closed until asked; opened, it reads the table and the owner can remove a person's row", async () => {
    const { api, calls } = await fakeApi((m, u) => {
      if (u.startsWith("/api/access?")) return json(tableRows);
      if (u === "/api/people") return json({ people: [person("p1", "Ann")] });
      if (m === "DELETE") return json(null, 204);
      return json({}, 500);
    });
    render(<AccessTable api={api} kind="agent" id="a1" isOwner onSignedOut={vi.fn()} />);
    expect(calls).toHaveLength(0);
    const toggle = screen.getByTestId("access-who-toggle");
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(toggle);
    const cell = await screen.findByTestId("access-cell-person:p1-agent.talk");
    expect(cell).toHaveAttribute("data-effect", "allow");
    expect(cell).toHaveTextContent(/needs/i);
    expect(screen.getByTestId("access-cell-person:p1-agent.view")).toHaveAttribute("data-effect", "none");
    expect(screen.getAllByTestId(/^access-row-/)[0]).toHaveAttribute("data-testid", "access-row-role:owner");
    fireEvent.click(within(cell).getByTestId("access-remove"));
    await waitFor(() => expect(calls.some(([m, u]) => m === "DELETE" && u === "/api/policies/pol1")).toBe(true));
    expect(await screen.findByTestId("access-status")).toHaveTextContent(/removed/i);
  });
  it("owner adds a person's verb here", async () => {
    const { api, calls } = await fakeApi((m, u) => {
      if (u.startsWith("/api/access?")) return json(tableRows);
      if (u === "/api/people") return json({ people: [person("p1", "Ann"), person("p2", "Bo", "member")] });
      if (m === "POST") return json({ id: "n" }, 201);
      return json({}, 500);
    });
    render(<AccessTable api={api} kind="room" id="r1" isOwner onSignedOut={vi.fn()} />);
    fireEvent.click(screen.getByTestId("access-who-toggle"));
    fireEvent.change(await screen.findByTestId("access-add-person"), { target: { value: "p2" } });
    fireEvent.change(screen.getByTestId("access-add-perm"), { target: { value: "room.post" } });
    fireEvent.change(screen.getByTestId("access-add-effect"), { target: { value: "deny" } });
    fireEvent.click(screen.getByTestId("access-add"));
    await waitFor(() => expect(calls.find(([m]) => m === "POST")?.[2]).toEqual({ principal: "person:p2", effect: "deny", perm: "room.post", resource: "room:r1" }));
  });
  it("an allow that needs a verb the person lacks says it has no effect yet", async () => {
    const { api } = await fakeApi((m, u) => {
      if (u.startsWith("/api/access?")) return json(tableRows);
      if (u === "/api/people") return json({ people: [person("p2", "Bo")] });
      if (m === "POST") return json({ id: "n" }, 201);
      return json({}, 500);
    });
    render(<AccessTable api={api} kind="agent" id="a1" isOwner onSignedOut={vi.fn()} />);
    fireEvent.click(screen.getByTestId("access-who-toggle"));
    fireEvent.change(await screen.findByTestId("access-add-perm"), { target: { value: "agent.talk" } });
    fireEvent.click(screen.getByTestId("access-add"));
    expect(await screen.findByText(/no effect until/i)).toHaveTextContent("See the agent");
  });
  it("inside the profile form, adding does not submit that form", async () => {
    const { api, calls } = await fakeApi((m, u) => {
      if (u.startsWith("/api/access?")) return json(tableRows);
      if (u === "/api/people") return json({ people: [person("p2", "Bo")] });
      if (m === "POST") return json({ id: "n" }, 201);
      return json({}, 500);
    });
    const outer = vi.fn((e: { preventDefault: () => void }) => e.preventDefault());
    render(<form onSubmit={outer}><AccessTable api={api} kind="agent" id="a1" isOwner onSignedOut={vi.fn()} /></form>);
    fireEvent.click(screen.getByTestId("access-who-toggle"));
    await screen.findByTestId("access-add-person");
    fireEvent.click(screen.getByTestId("access-add"));
    await waitFor(() => expect(calls.some(([m]) => m === "POST")).toBe(true));
    expect(outer).not.toHaveBeenCalled();
    expect(screen.getByTestId("access-add").closest("form")).not.toBeNull();
    expect(screen.getByTestId("access-add")).toHaveAttribute("type", "button");
  });
  it("read-only for a non-owner: no people read, no add or remove", async () => {
    const { api, calls } = await fakeApi((_m, u) => (u.startsWith("/api/access?") ? json(tableRows) : json({}, 500)));
    render(<AccessTable api={api} kind="agent" id="a1" isOwner={false} onSignedOut={vi.fn()} />);
    fireEvent.click(screen.getByTestId("access-who-toggle"));
    await screen.findByTestId("access-cell-person:p1-agent.talk");
    expect(screen.queryByTestId("access-remove")).toBeNull();
    expect(screen.queryByTestId("access-add")).toBeNull();
    expect(calls.some(([, u]) => u === "/api/people")).toBe(false);
  });
  it("a refusal for want of the two-step says so", async () => {
    const { api } = await fakeApi(() => json({ error: "2fa_setup_required", code: "2fa_setup_required" }, 403));
    render(<AccessTable api={api} kind="agent" id="a1" isOwner onSignedOut={vi.fn()} />);
    fireEvent.click(screen.getByTestId("access-who-toggle"));
    expect(await screen.findByTestId("access-error")).toHaveTextContent(/two-step/i);
  });
});

describe("PersonAccess", () => {
  it("lists own rows, then the role's (greyed, no remove); adds on one agent", async () => {
    const { api, calls } = await fakeApi((m, u) => {
      if (m === "GET" && u === "/api/policies") return json({ version: 3, policies: [
        { id: "x1", principal: "person:p1", effect: "deny", perm: "agent.talk", resource: "agent:a1" },
        { id: "x2", principal: "person:p2", effect: "allow", perm: "agent.view", resource: "*" },
        { principal: "role:member", effect: "allow", perm: "room.read", resource: "room:granted", builtin: true },
        { principal: "role:viewer", effect: "allow", perm: "agent.view", resource: "agent:granted", builtin: true },
      ] });
      if (m === "POST") return json({ id: "n" }, 201);
      return json({}, 500);
    });
    render(<PersonAccess api={api} person={person("p1", "Ann")} agents={[{ id: "a1", name: "Scout" }]} rooms={[{ id: "r1", name: "Lobby" }]} onSignedOut={vi.fn()} />);
    const rows = await screen.findAllByTestId("person-access-row");
    expect(rows).toHaveLength(2);
    expect(rows[0]).toHaveAttribute("data-effect", "deny");
    expect(rows[0]).toHaveTextContent("Scout");
    expect(within(rows[0]!).getByTestId("person-access-remove")).toBeInTheDocument();
    expect(rows[1]).toHaveAttribute("data-from-role", "true");
    expect(within(rows[1]!).queryByTestId("person-access-remove")).toBeNull();
    fireEvent.change(screen.getByTestId("person-access-perm"), { target: { value: "agent.view" } });
    const res = screen.getByTestId("person-access-resource") as HTMLSelectElement;
    expect([...res.options].map((o) => o.value)).toContain("agent:a1");
    expect([...res.options].map((o) => o.value)).not.toContain("room:r1");
    fireEvent.change(res, { target: { value: "agent:a1" } });
    fireEvent.click(screen.getByTestId("person-access-add"));
    await waitFor(() => expect(calls.find(([m]) => m === "POST")?.[2]).toEqual({ principal: "person:p1", effect: "allow", perm: "agent.view", resource: "agent:a1" }));
  });
});

describe("i18n", () => {
  const flat = (o: Record<string, unknown>, pre = ""): string[] => Object.entries(o).flatMap(([k, v]) => (v && typeof v === "object" ? flat(v as Record<string, unknown>, `${pre}${k}.`) : [`${pre}${k}`]));
  const mine = (keys: string[]) => keys.filter((k) => k.startsWith("access.who.") || k.startsWith("access.person.") || k.startsWith("perm.")).sort();
  it("en and zh-CN have the same access.who, access.person and perm keys, and every table verb has a label", () => {
    const e = mine(flat(en as Record<string, unknown>)); const z = mine(flat(zh as Record<string, unknown>));
    expect(z).toEqual(e);
    for (const v of writableVerbs("any")) expect(e).toContain(`perm.${v}`);
  });
});
