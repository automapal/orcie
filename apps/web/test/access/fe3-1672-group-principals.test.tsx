// @vitest-environment jsdom
// #1672 criterion 5 [automapal-orcie-fe-3]: a sign-in group as a policy principal, group:<sourceId>:<group>, on Roles &
// policies (a Groups tab) and in "Who can do what here". A fake API until POST /api/policies takes groups (be3/1672-groups).
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { Api } from "../../src/api";
import { AccessTable } from "../../src/AccessTable";
import { RolesPoliciesSection } from "../../src/RolesPoliciesSection";
import { groupOf, groupPrincipal, groupSources } from "../../src/GroupPicker";
import { parseAccessRows } from "../../src/access";
import type { PersonView, Policy } from "../../src/contract";
import { setLocale } from "../../src/i18n";
import en from "../../src/i18n/en.json";
import zh from "../../src/i18n/zh-CN.json";

afterEach(() => { cleanup(); act(() => setLocale("en")); vi.restoreAllMocks(); });

const json = (body: unknown, status = 200) => new Response(status === 204 ? null : JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const SIGNIN = { sources: [
  { id: "acme--sso", kind: "plugin", label: "Acme SSO", state: "ok", enabled: true },
  { id: "google", kind: "google", label: "Google", state: "ok", enabled: true },
] };
const NO_PLUGIN = { sources: [{ id: "google", kind: "google", label: "Google", state: "ok", enabled: true }] };

type Call = [string, string, unknown];
/** The real client over a fake server: policies in memory, POST takes any principal the contract parses (group included). */
async function server(opts: { signin?: unknown; access?: unknown; people?: PersonView[]; policies?: Policy[] } = {}) {
  const calls: Call[] = [];
  let rows: Policy[] = opts.policies ?? [];
  let n = 0;
  const f = vi.fn(async (url: string, i?: RequestInit) => {
    const method = i?.method ?? "GET"; const body = i?.body ? JSON.parse(String(i.body)) : undefined;
    if (url === "/api/session") return json({ csrfToken: "t" });
    calls.push([method, url, body]);
    if (url === "/api/settings/signin") return json(opts.signin ?? SIGNIN);
    if (url === "/api/policies" && method === "GET") return json({ version: 1, policies: rows });
    if (url === "/api/policies" && method === "POST") { const row = { ...(body as Policy), id: `pol_${++n}` }; rows = [...rows, row]; return json(row, 201); }
    if (url.startsWith("/api/policies/") && method === "DELETE") { rows = rows.filter((r) => r.id !== url.slice(14)); return json(null, 204); }
    if (url.startsWith("/api/roles")) return json({ roles: [], custom: [] });
    if (url.startsWith("/api/access?")) return json(opts.access ?? { rows: [] });
    if (url === "/api/people") return json({ people: opts.people ?? [] });
    return json({}, 500);
  });
  const api = new Api({ fetch: f as unknown as typeof fetch });
  await api.session();
  return { api, calls };
}
const posts = (calls: Call[]) => calls.filter(([m, u]) => m === "POST" && u === "/api/policies").map(([, , b]) => b);
const person = (id: string, name: string): PersonView => ({ id, displayName: name, email: `${id}@x.test`, role: "member", state: "approved" } as PersonView);

describe("#1672 criterion 5 group principals: helpers", () => {
  it("only plugin sources report groups; a group is group:<source>:<name>, refused when the server would refuse it", () => {
    expect(groupSources(SIGNIN.sources as never)).toEqual([{ id: "acme--sso", label: "Acme SSO" }]);
    expect(groupSources(undefined)).toEqual([]);
    expect(groupPrincipal({ source: "acme--sso", group: " eng " })).toBe("group:acme--sso:eng");
    expect(groupPrincipal({ source: "acme--sso", group: "" })).toBeUndefined();
    expect(groupPrincipal({ source: "acme--sso", group: "big team" })).toBeUndefined();
    expect(groupPrincipal({ source: "acme--sso", group: "x".repeat(129) })).toBeUndefined();
    expect(groupOf("group:acme--sso:eng:ops")).toEqual({ source: "acme--sso", group: "eng:ops" });
    expect(groupOf("role:member")).toBeUndefined();
  });
  it("an access row given to a group, via group, is read", () => {
    expect(parseAccessRows({ rows: [{ principal: "group:acme--sso:eng", name: "eng", perm: "agent.talk", effect: "allow", via: "group", policyId: "pol_1" }] }))
      .toEqual([{ principal: "group:acme--sso:eng", name: "eng", perm: "agent.talk", effect: "allow", via: "group", policyId: "pol_1" }]);
  });
  it("en and zh-CN both have every new key", () => {
    const keys = (o: object) => Object.keys(o).filter((k) => /^(access\.group\.|roles\.groups\.|access\.who\.(via\.group|addWho|addKind\.))/.test(k)).sort();
    expect(keys(en).length).toBeGreaterThanOrEqual(17);
    expect(keys(zh)).toEqual(keys(en));
  });
});

describe("#1672 criterion 5 Roles & policies: the Sign-in groups tab", () => {
  it("adds a group row, shows it labelled Group (not Role), and removes it", async () => {
    const { api, calls } = await server();
    render(<RolesPoliciesSection api={api} onSignedOut={() => {}} />);
    const tab = await screen.findByTestId("roles-policies-groups-tab");
    expect(tab).toHaveTextContent("Sign-in groups");
    fireEvent.click(tab);
    const panel = screen.getByTestId("roles-policies-groups-panel");
    expect(panel.getAttribute("role")).toBe("tabpanel");
    expect(panel.getAttribute("aria-labelledby")).toBe(tab.id);
    expect(tab.getAttribute("aria-controls")).toBe(panel.id);
    expect(screen.getByTestId("roles-policies-groups-empty")).toBeTruthy();
    const source = screen.getByTestId("roles-policies-add-source") as HTMLSelectElement;
    expect([...source.options].map((o) => o.textContent)).toEqual(["Acme SSO"]);
    expect(screen.getByLabelText("Sign-in source")).toBe(source);
    const name = screen.getByLabelText("Group name");
    expect(name).toBe(screen.getByTestId("roles-policies-add-group"));
    fireEvent.change(name, { target: { value: "eng" } });
    fireEvent.change(screen.getByTestId("roles-policies-add-perm"), { target: { value: "agent.view" } });
    fireEvent.click(screen.getByTestId("roles-policies-add-submit"));
    const row = await screen.findByTestId("roles-policies-row-pol_1");
    expect(posts(calls)).toEqual([{ principal: "group:acme--sso:eng", effect: "allow", perm: "agent.view", resource: "*" }]);
    expect(row.getAttribute("data-principal")).toBe("group:acme--sso:eng");
    expect(within(row).getByTestId("roles-policies-row-group-label")).toHaveTextContent(/^Group$/);
    // a table like the who-can view: a header per column, the group as the row header, the source in its own cell
    const table = screen.getByTestId("roles-policies-groups");
    expect(table.tagName).toBe("TABLE");
    expect([...table.querySelectorAll("thead th")].map((th) => th.textContent)).toEqual(["Who", "Sign-in source", "Permission", "On", "Allow or deny", "Remove"]);
    expect(within(row).getByRole("rowheader")).toHaveTextContent(/^Group\s*eng$/);
    expect(row.querySelector(".roles-row-source")).toHaveTextContent(/^Acme SSO$/);
    expect(within(row).getByTestId("roles-policies-remove-pol_1").closest("td")).toBe(row.lastElementChild);
    expect(row.textContent).not.toMatch(/\bRole\b/);
    expect(screen.getByTestId("roles-policies-status").textContent).toMatch(/group eng/);
    const remove = screen.getByTestId("roles-policies-remove-pol_1");
    expect(remove.getAttribute("aria-label")).toMatch(/for group eng/);
    fireEvent.click(remove);
    await waitFor(() => expect(screen.queryByTestId("roles-policies-row-pol_1")).toBeNull());
    expect(calls.some(([m, u]) => m === "DELETE" && u === "/api/policies/pol_1")).toBe(true);
  });

  it("a group name the server would refuse is never sent: an alert, and focus back on the name", async () => {
    const { api, calls } = await server();
    render(<RolesPoliciesSection api={api} onSignedOut={() => {}} />);
    fireEvent.click(await screen.findByTestId("roles-policies-groups-tab"));
    const name = screen.getByTestId("roles-policies-add-group");
    fireEvent.change(name, { target: { value: "big team" } });
    fireEvent.click(screen.getByTestId("roles-policies-add-submit"));
    const err = await screen.findByTestId("roles-policies-add-group-error");
    expect(err.getAttribute("role")).toBe("alert");
    expect(name.getAttribute("aria-invalid")).toBe("true");
    expect(name.getAttribute("aria-describedby")).toContain(err.id);
    expect(document.activeElement).toBe(name);
    expect(posts(calls)).toEqual([]);
  });

  it("with no source that reports groups it says so, and still lists a stored group row", async () => {
    const { api } = await server({ signin: NO_PLUGIN, policies: [{ id: "pol_9", principal: "group:old--idp:ops", effect: "deny", perm: "room.post", resource: "*" }] });
    render(<RolesPoliciesSection api={api} onSignedOut={() => {}} />);
    fireEvent.click(await screen.findByTestId("roles-policies-groups-tab"));
    expect(screen.getByTestId("roles-policies-groups-none").getAttribute("role")).toBe("note");
    expect(screen.queryByTestId("roles-policies-add-group")).toBeNull();
    // an unknown source reads by its id
    const old = screen.getByTestId("roles-policies-row-pol_9");
    expect(within(old).getByRole("rowheader")).toHaveTextContent(/^Group\s*ops$/);
    expect(old.querySelector(".roles-row-source")).toHaveTextContent(/^old--idp$/);
  });

  it("group rows never show on a role's tab", async () => {
    const { api } = await server({ policies: [{ id: "pol_9", principal: "group:acme--sso:eng", effect: "allow", perm: "agent.view", resource: "*" }] });
    render(<RolesPoliciesSection api={api} onSignedOut={() => {}} />);
    await screen.findByTestId("roles-policies-tab-member");
    expect(screen.queryByTestId("roles-policies-row-pol_9")).toBeNull();
  });

  it("reads in zh-CN", async () => {
    act(() => setLocale("zh-CN"));
    const { api } = await server({ policies: [{ id: "pol_9", principal: "group:acme--sso:eng", effect: "allow", perm: "agent.view", resource: "*" }] });
    render(<RolesPoliciesSection api={api} onSignedOut={() => {}} />);
    const tab = await screen.findByTestId("roles-policies-groups-tab");
    expect(tab).toHaveTextContent("登录群组");
    fireEvent.click(tab);
    expect(screen.getByTestId("roles-policies-row-group-label")).toHaveTextContent(/^群组$/);
    const row = screen.getByTestId("roles-policies-row-pol_9");
    expect(within(row).getByRole("rowheader")).toHaveTextContent(/^群组\s*eng$/);
    expect(row.querySelector(".roles-row-source")).toHaveTextContent(/^Acme SSO$/);
    expect(screen.getByTestId("roles-policies-groups").querySelector("thead th")).toHaveTextContent(zh["access.who.who"]);
    expect(screen.getByLabelText("群组名称")).toBe(screen.getByTestId("roles-policies-add-group"));
  });

  it("zh-CN: a refused group name is an alert tied to the input by aria-invalid and aria-describedby", async () => {
    act(() => setLocale("zh-CN"));
    const { api, calls } = await server();
    render(<RolesPoliciesSection api={api} onSignedOut={() => {}} />);
    fireEvent.click(await screen.findByTestId("roles-policies-groups-tab"));
    const name = screen.getByLabelText("群组名称");
    fireEvent.change(name, { target: { value: "big team" } });
    fireEvent.click(screen.getByTestId("roles-policies-add-submit"));
    const err = await screen.findByTestId("roles-policies-add-group-error");
    expect(err).toHaveTextContent(zh["access.group.err.name"]);
    expect(err.getAttribute("role")).toBe("alert");
    expect(name.getAttribute("aria-invalid")).toBe("true");
    expect((name.getAttribute("aria-describedby") ?? "").split(" ")).toContain(err.id);
    expect(document.activeElement).toBe(name);
    expect(posts(calls)).toEqual([]);
  });
});

const groupAccess = { rows: [
  { principal: "role:owner", name: "Owner", perm: "agent.view", effect: "allow", via: "owner" },
  { principal: "group:acme--sso:eng", name: "eng", perm: "agent.view", effect: "allow", via: "group", policyId: "pol_5" },
  { principal: "person:p1", name: "Ann", perm: "agent.view", effect: "allow", via: "group" },
] };

describe("#1672 criterion 5 Who can do what here: groups", () => {
  it("a group's row says Group and Set for this group, and the owner can remove it; a member says where theirs comes from", async () => {
    const { api, calls } = await server({ access: groupAccess, people: [person("p1", "Ann")] });
    render(<AccessTable api={api} kind="agent" id="a1" isOwner onSignedOut={vi.fn()} />);
    fireEvent.click(screen.getByTestId("access-who-toggle"));
    const row = await screen.findByTestId("access-row-group:acme--sso:eng");
    expect(row.getAttribute("data-kind")).toBe("group");
    expect(within(row).getByTestId("access-row-group-label")).toHaveTextContent(/^Group$/);
    expect(within(row).getByRole("rowheader")).toHaveTextContent("Group eng (Acme SSO)");
    const cell = screen.getByTestId("access-cell-group:acme--sso:eng-agent.view");
    expect(cell).toHaveTextContent("Set for this group");
    expect(cell).not.toHaveTextContent(/role/i);
    expect(screen.getByTestId("access-cell-person:p1-agent.view")).toHaveTextContent("From a sign-in group they are in");
    expect(within(screen.getByTestId("access-row-person:p1")).queryByTestId("access-remove")).toBeNull();
    const remove = within(cell).getByTestId("access-remove");
    expect(remove.getAttribute("aria-label")).toContain("eng (Acme SSO)");
    fireEvent.click(remove);
    await waitFor(() => expect(calls.some(([m, u]) => m === "DELETE" && u === "/api/policies/pol_5")).toBe(true));
  });

  it("the owner picks A sign-in group, types its name and adds it here", async () => {
    const { api, calls } = await server({ people: [person("p1", "Ann")] });
    render(<AccessTable api={api} kind="room" id="r1" isOwner onSignedOut={vi.fn()} />);
    fireEvent.click(screen.getByTestId("access-who-toggle"));
    const who = await screen.findByTestId("access-add-who");
    expect(screen.getByLabelText("Give to")).toBe(who);
    expect(screen.queryByTestId("access-add-group")).toBeNull();
    fireEvent.change(who, { target: { value: "group" } });
    expect(screen.queryByTestId("access-add-person")).toBeNull();
    const name = screen.getByLabelText("Group name");
    fireEvent.change(name, { target: { value: "eng" } });
    fireEvent.change(screen.getByTestId("access-add-perm"), { target: { value: "room.post" } });
    fireEvent.keyDown(name, { key: "Enter" });
    await waitFor(() => expect(posts(calls)).toEqual([{ principal: "group:acme--sso:eng", effect: "allow", perm: "room.post", resource: "room:r1" }]));
    expect(await screen.findByTestId("access-status")).toHaveTextContent(/added/i);
    expect((screen.getByTestId("access-add-group") as HTMLInputElement).value).toBe("");
  });

  it("a bad group name is not sent; the alert names it and focus goes back to the name", async () => {
    const { api, calls } = await server();
    render(<AccessTable api={api} kind="agent" id="a1" isOwner onSignedOut={vi.fn()} />);
    fireEvent.click(screen.getByTestId("access-who-toggle"));
    // no person to pick: the form gives to a group, with no Give to choice
    const name = await screen.findByTestId("access-add-group");
    expect(screen.queryByTestId("access-add-who")).toBeNull();
    fireEvent.click(screen.getByTestId("access-add"));
    const err = await screen.findByTestId("access-add-group-error");
    expect(err.getAttribute("role")).toBe("alert");
    expect(name.getAttribute("aria-invalid")).toBe("true");
    expect(document.activeElement).toBe(name);
    fireEvent.change(name, { target: { value: "e" } });
    expect(screen.queryByTestId("access-add-group-error")).toBeNull();
    expect(posts(calls)).toEqual([]);
  });

  it("with no source that reports groups the form is people only, as before", async () => {
    const { api } = await server({ signin: NO_PLUGIN, people: [person("p1", "Ann")] });
    render(<AccessTable api={api} kind="agent" id="a1" isOwner onSignedOut={vi.fn()} />);
    fireEvent.click(screen.getByTestId("access-who-toggle"));
    expect(await screen.findByTestId("access-add-person")).toBeTruthy();
    expect(screen.queryByTestId("access-add-who")).toBeNull();
    expect(screen.queryByTestId("access-add-group")).toBeNull();
  });

  it("a non-owner never reads the sign-in sources", async () => {
    const { api, calls } = await server({ access: groupAccess });
    render(<AccessTable api={api} kind="agent" id="a1" isOwner={false} onSignedOut={vi.fn()} />);
    fireEvent.click(screen.getByTestId("access-who-toggle"));
    expect(await screen.findByTestId("access-row-group-label")).toHaveTextContent("Group");
    expect(calls.some(([, u]) => u === "/api/settings/signin")).toBe(false);
    expect(screen.queryByTestId("access-remove")).toBeNull();
  });

  it("reads in zh-CN", async () => {
    act(() => setLocale("zh-CN"));
    const { api } = await server({ access: groupAccess, people: [person("p1", "Ann")] });
    render(<AccessTable api={api} kind="agent" id="a1" isOwner onSignedOut={vi.fn()} />);
    fireEvent.click(screen.getByTestId("access-who-toggle"));
    expect(await screen.findByTestId("access-row-group-label")).toHaveTextContent(/^群组$/);
    expect(screen.getByTestId("access-cell-group:acme--sso:eng-agent.view")).toHaveTextContent("为此群组设置");
    expect(screen.getByLabelText("授予")).toBe(screen.getByTestId("access-add-who"));
    expect(screen.getByRole("columnheader", { name: zh["access.who.who"] })).toBeTruthy();
  });

  it("zh-CN: a bad group name is an alert tied to the input by aria-invalid and aria-describedby", async () => {
    act(() => setLocale("zh-CN"));
    const { api, calls } = await server();
    render(<AccessTable api={api} kind="agent" id="a1" isOwner onSignedOut={vi.fn()} />);
    fireEvent.click(screen.getByTestId("access-who-toggle"));
    const name = await screen.findByLabelText("群组名称");
    expect(name).toBe(screen.getByTestId("access-add-group"));
    fireEvent.click(screen.getByTestId("access-add"));
    const err = await screen.findByTestId("access-add-group-error");
    expect(err).toHaveTextContent(zh["access.group.err.name"]);
    expect(err.getAttribute("role")).toBe("alert");
    expect(name.getAttribute("aria-invalid")).toBe("true");
    expect((name.getAttribute("aria-describedby") ?? "").split(" ")).toContain(err.id);
    expect(document.activeElement).toBe(name);
    fireEvent.change(name, { target: { value: "eng" } });
    expect(name.getAttribute("aria-invalid")).toBeNull();
    expect(name.getAttribute("aria-describedby") ?? "").not.toContain(err.id);
    expect(posts(calls)).toEqual([]);
  });
});
