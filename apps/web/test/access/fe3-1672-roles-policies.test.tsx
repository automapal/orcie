// @vitest-environment jsdom
// #1672 slice 5 (d1672 §9, §12 item 5): Settings → People → Roles & policies, and the policy and custom-role calls. [automapal-orcie-fe-3]
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, render, screen, fireEvent, waitFor, within } from "@testing-library/react";
import { Api as ApiClient, ApiError, type Api } from "../../src/api";
import { POLICY_VERBS, RolesPoliciesSection } from "../../src/RolesPoliciesSection";
import { IMPLICIT_ONLY_VERBS, OWNER_ONLY_VERBS, PERMISSION_VERBS, type CustomRole, type Policy } from "../../src/contract";
import { setLocale } from "../../src/i18n";

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const session = { personId: "owner", displayName: "Owner", role: "owner", secondFactorPassed: true, csrfToken: "tok_1" };

afterEach(() => { act(() => setLocale("en")); vi.restoreAllMocks(); });

describe("#1672 slice 5 Api: policies and custom roles", () => {
  const client = (route: (u: string, init?: RequestInit) => Response) =>
    new ApiClient({ fetch: (async (u: string, init?: RequestInit) => route(String(u), init)) as unknown as typeof fetch });

  it("reads policy rows, dropping a malformed one, and built-in rows carry no id", async () => {
    const a = client(() => json({ version: 3, policies: [
      { principal: "role:member", effect: "allow", perm: "room.read", resource: "room:granted", builtin: true },
      { id: "pol_1", principal: "role:viewer", effect: "deny", perm: "agent.view", resource: "*" },
      { id: "pol_2", principal: "role:viewer", effect: "allow", perm: "nope", resource: "*" },
      { id: "pol_3", principal: "role:viewer", effect: "allow", perm: "people.view", resource: "room:r1" },
      { principal: "role:viewer", effect: "allow", perm: "room.read", resource: "*" },
    ] }));
    const v = await a.policies();
    expect(v.version).toBe(3);
    expect(v.policies).toEqual([
      { principal: "role:member", effect: "allow", perm: "room.read", resource: "room:granted", builtin: true },
      { id: "pol_1", principal: "role:viewer", effect: "deny", perm: "agent.view", resource: "*" },
    ]);
  });

  it("adds a row with exactly four fields, refuses a misfit locally, and removes by id", async () => {
    const sent: { method: string | undefined; url: string; body: unknown }[] = [];
    const a = client((u, init) => {
      if (u.endsWith("/api/session")) return json(session);
      sent.push({ method: init?.method, url: u, body: init?.body ? JSON.parse(String(init.body)) : undefined });
      return init?.method === "DELETE" ? new Response(null, { status: 204 }) : json({ id: "pol_9", principal: "role:member", effect: "deny", perm: "room.post", resource: "*" }, 201);
    });
    await a.session();
    await expect(a.addPolicy({ principal: "role:member", effect: "deny", perm: "room.post", resource: "*" })).resolves.toMatchObject({ id: "pol_9" });
    await expect(a.addPolicy({ principal: "role:member", effect: "allow", perm: "people.view", resource: "room:r1" })).rejects.toMatchObject({ code: "bad_request" });
    await a.deletePolicy("pol_9");
    expect(sent).toEqual([
      { method: "POST", url: expect.stringMatching(/\/api\/policies$/), body: { principal: "role:member", effect: "deny", perm: "room.post", resource: "*" } },
      { method: "DELETE", url: expect.stringMatching(/\/api\/policies\/pol_9$/), body: undefined },
    ]);
  });

  it("custom roles: no list means none yet; a list is read, created and deleted; role_in_use counts who has it", async () => {
    const none = client(() => json({ roles: [] }));
    await expect(none.customRoles()).resolves.toEqual({ custom: undefined });
    const sent: unknown[] = [];
    const a = client((u, init) => {
      if (u.endsWith("/api/session")) return json(session);
      if (init?.method === "POST") { sent.push(JSON.parse(String(init.body))); return json({ name: "support", label: "Support", base: "viewer" }, 201); }
      if (init?.method === "DELETE") return json({ code: "role_in_use", people: ["p1", "p2"], groups: [{ source: "oidc", group: "g" }] }, 409);
      return json({ roles: [], defaultRole: "member", custom: [{ name: "support", label: " Support ", base: "viewer" }, { name: "Bad", label: "x", base: "member" }, { name: "ops", base: "owner" }] });
    });
    await a.session();
    await expect(a.customRoles()).resolves.toEqual({ custom: [{ name: "support", label: "Support", base: "member" }], defaultRole: "member" });
    await expect(a.createRole({ name: "support", label: "  Support ", base: "member" })).resolves.toEqual({ name: "support", label: "Support", base: "member" });
    expect(sent).toEqual([{ name: "support", label: "Support", base: "member" }]);
    await expect(a.createRole({ name: "x", label: "X", base: "member" })).rejects.toMatchObject({ code: "bad_request" });
    const err = await a.deleteRole("support").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).code).toBe("role_in_use");
    expect((err as ApiError).extra?.inUse).toEqual({ people: 2, groups: 1 });
  });

  it("never offers agent.share, which comes only with managing an agent", () => {
    expect(POLICY_VERBS).not.toContain("agent.share");
    expect(POLICY_VERBS.length).toBe(PERMISSION_VERBS.length - IMPLICIT_ONLY_VERBS.length);
  });
});

const builtin = (role: string, perm: Policy["perm"], resource = "*"): Policy => ({ principal: `role:${role}` as Policy["principal"], effect: "allow", perm, resource: resource as Policy["resource"], builtin: true });

function fake(opts: { policies?: Policy[]; custom?: CustomRole[] | undefined; over?: Record<string, unknown> } = {}) {
  let rows: Policy[] = opts.policies ?? [
    builtin("member", "room.read", "room:granted"), builtin("member", "room.post", "room:granted"),
    builtin("viewer", "room.read", "room:granted"),
  ];
  let custom = opts.custom;
  let n = 0;
  const api = {
    policies: vi.fn(async () => ({ policies: rows, version: 1 })),
    customRoles: vi.fn(async () => ({ custom })),
    addPolicy: vi.fn(async (p: Policy) => { const row = { ...p, id: `pol_${++n}` }; rows = [...rows, row]; return row; }),
    deletePolicy: vi.fn(async (id: string) => { rows = rows.filter((r) => r.id !== id); }),
    createRole: vi.fn(async (r: CustomRole) => { custom = [...(custom ?? []), r]; return r; }),
    deleteRole: vi.fn(async (name: string) => { custom = custom?.filter((c) => c.name !== name); }),
    ...opts.over,
  };
  return api as typeof api & Api;
}

describe("#1672 slice 5 Settings → People → Roles & policies", () => {
  it("one tab per role with arrow, Home and End keys; only the shown panel is in the page", async () => {
    render(<RolesPoliciesSection api={fake({ custom: [{ name: "support", label: "Support", base: "member" }] })} onSignedOut={() => {}} />);
    const member = await screen.findByTestId("roles-policies-tab-member");
    const tabs = within(screen.getByTestId("roles-policies-tabs")).getAllByRole("tab");
    expect(tabs.map((t) => t.textContent)).toEqual(["Member", "Support", "Sign-in groups"]);
    expect(member.getAttribute("aria-selected")).toBe("true");
    expect(tabs.map((t) => t.tabIndex)).toEqual([0, -1, -1]); // D3667 slice 1 (Q192) [automapal-orcie-fe]: no Viewer tab
    fireEvent.keyDown(member, { key: "ArrowRight" });
    expect(document.activeElement).toBe(screen.getByTestId("roles-policies-tab-support"));
    expect(screen.getByTestId("roles-policies-panel-member").hidden).toBe(true);
    expect(screen.getByTestId("roles-policies-panel-support").hidden).toBe(false);
    fireEvent.keyDown(document.activeElement!, { key: "End" });
    expect(document.activeElement).toBe(screen.getByTestId("roles-policies-groups-tab"));
    fireEvent.keyDown(document.activeElement!, { key: "ArrowLeft" });
    expect(document.activeElement).toBe(screen.getByTestId("roles-policies-tab-support"));
    fireEvent.keyDown(document.activeElement!, { key: "ArrowRight" });
    fireEvent.keyDown(document.activeElement!, { key: "ArrowRight" });
    expect(document.activeElement).toBe(member);
    fireEvent.keyDown(member, { key: "ArrowLeft" });
    expect(document.activeElement).toBe(screen.getByTestId("roles-policies-groups-tab"));
    fireEvent.keyDown(document.activeElement!, { key: "Home" });
    expect(document.activeElement).toBe(member);
    const panel = screen.getByTestId("roles-policies-panel-member");
    expect(panel.getAttribute("role")).toBe("tabpanel");
    expect(panel.getAttribute("aria-labelledby")).toBe(member.id);
  });

  it("built-in rows are locked; Turn off stores a * deny and shows Off, Turn on removes it", async () => {
    const api = fake();
    render(<RolesPoliciesSection api={api} onSignedOut={() => {}} />);
    const row = await screen.findByTestId("roles-policies-builtin-room.post");
    expect(row.textContent).toContain("Built in");
    expect(row.getAttribute("data-off")).toBeNull();
    fireEvent.click(screen.getByTestId("roles-policies-off-room.post"));
    await waitFor(() => expect(screen.getByTestId("roles-policies-builtin-room.post").getAttribute("data-off")).toBe("true"));
    expect(api.addPolicy).toHaveBeenCalledWith({ principal: "role:member", effect: "deny", perm: "room.post", resource: "*" });
    expect(screen.getByTestId("roles-policies-status").textContent).toMatch(/turned off/);
    // the off mark shows on its row, never again among the stored rows
    expect(screen.getByTestId("roles-policies-stored-empty")).toBeTruthy();
    fireEvent.click(screen.getByTestId("roles-policies-on-room.post"));
    await waitFor(() => expect(screen.getByTestId("roles-policies-builtin-room.post").getAttribute("data-off")).toBeNull());
    expect(api.deletePolicy).toHaveBeenCalledWith("pol_1");
  });

  it("a deny on one room for a built-in verb is a stored row, not Off on the built-in row", async () => {
    const api = fake({ policies: [
      builtin("member", "room.post", "room:granted"),
      { id: "pol_7", principal: "role:member", effect: "deny", perm: "room.post", resource: "room:r1" },
    ] });
    render(<RolesPoliciesSection api={api} onSignedOut={() => {}} rooms={[{ id: "r1", title: "General" }]} />);
    const row = await screen.findByTestId("roles-policies-row-pol_7");
    expect(row.textContent).toContain("Room General");
    expect(screen.getByTestId("roles-policies-remove-pol_7")).toBeTruthy();
    expect(screen.queryByTestId("roles-policies-stored-empty")).toBeNull();
    expect(screen.getByTestId("roles-policies-builtin-room.post").getAttribute("data-off")).toBeNull();
    expect(screen.getByTestId("roles-policies-off-room.post")).toBeTruthy();
    expect(screen.queryByTestId("roles-policies-on-room.post")).toBeNull();
  });

  it("adds a row for a room, lists it, and removes it", async () => {
    const api = fake();
    render(<RolesPoliciesSection api={api} onSignedOut={() => {}} rooms={[{ id: "r1", title: "General" }]} />);
    await screen.findByTestId("roles-policies-add");
    fireEvent.change(screen.getByTestId("roles-policies-add-perm"), { target: { value: "room.manage" } });
    fireEvent.change(screen.getByTestId("roles-policies-add-resource"), { target: { value: "room:r1" } });
    fireEvent.click(screen.getByTestId("roles-policies-add-submit"));
    const row = await screen.findByTestId("roles-policies-row-pol_1");
    expect(api.addPolicy).toHaveBeenCalledWith({ principal: "role:member", effect: "allow", perm: "room.manage", resource: "room:r1" });
    expect(row.textContent).toContain("Room General");
    const remove = screen.getByTestId("roles-policies-remove-pol_1");
    expect(remove.getAttribute("aria-label")).toContain("Room General");
    fireEvent.click(remove);
    await waitFor(() => expect(screen.queryByTestId("roles-policies-row-pol_1")).toBeNull());
    expect(screen.getByTestId("roles-policies-status").textContent).toMatch(/removed/);
  });

  it("a verb only owners may hold is offered but blocked, and says why", async () => {
    const api = fake();
    render(<RolesPoliciesSection api={api} onSignedOut={() => {}} />);
    await screen.findByTestId("roles-policies-add");
    const verb = OWNER_ONLY_VERBS[0]!;
    const select = screen.getByTestId("roles-policies-add-perm") as HTMLSelectElement;
    expect([...select.options].find((o) => o.value === verb)?.textContent).toMatch(/owners only/);
    fireEvent.change(select, { target: { value: verb } });
    const submit = screen.getByTestId("roles-policies-add-submit");
    const why = screen.getByTestId("roles-policies-ceiling");
    expect(submit.getAttribute("aria-disabled")).toBe("true");
    expect(submit.getAttribute("aria-describedby")).toBe(why.id);
    fireEvent.click(submit);
    expect(api.addPolicy).not.toHaveBeenCalled();
  });

  it("a server refusal is an alert in words, and a row already there says so", async () => {
    const api = fake({ over: { addPolicy: vi.fn(async () => { throw new ApiError(409, "exists"); }) } });
    render(<RolesPoliciesSection api={api} onSignedOut={() => {}} />);
    await screen.findByTestId("roles-policies-add");
    fireEvent.click(screen.getByTestId("roles-policies-add-submit"));
    const err = await screen.findByTestId("roles-policies-error");
    expect(err.getAttribute("role")).toBe("alert");
    expect(err.textContent).toMatch(/already/i);
  });

  it("without the second step set up it says so and offers to set it up", async () => {
    const onSetUp = vi.fn();
    const api = fake({ over: { policies: vi.fn(async () => { throw new ApiError(403, "2fa_setup_required"); }) } });
    render(<RolesPoliciesSection api={api} onSignedOut={() => {}} onSetUpTwoFactor={onSetUp} />);
    const note = await screen.findByTestId("roles-policies-needs2fa");
    expect(note.getAttribute("role")).toBe("note");
    expect(screen.queryByTestId("roles-policies-tabs")).toBeNull();
    fireEvent.click(screen.getByTestId("roles-policies-setup-2fa"));
    expect(onSetUp).toHaveBeenCalled();
  });

  it("known to have no second step, it says so without asking the server; once set up it loads", async () => {
    // #1775 follow-up [automapal-orcie-fe-3]: the refused GET was a console error on People (screens.spec)
    const api = fake();
    const { rerender } = render(<RolesPoliciesSection api={api} onSignedOut={() => {}} twoFactor={false} onSetUpTwoFactor={() => {}} />);
    expect(screen.getByTestId("roles-policies-needs2fa").getAttribute("role")).toBe("note");
    expect(screen.getByTestId("roles-policies-setup-2fa")).toBeTruthy();
    await act(async () => { await Promise.resolve(); });
    expect(api.policies).not.toHaveBeenCalled();
    expect(api.customRoles).not.toHaveBeenCalled();
    rerender(<RolesPoliciesSection api={api} onSignedOut={() => {}} twoFactor={true} onSetUpTwoFactor={() => {}} />);
    await screen.findByTestId("roles-policies-tabs");
    expect(api.policies).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId("roles-policies-needs2fa")).toBeNull();
  });

  it("when the second step needs passing again the app's prompt asks; the section adds no error", async () => {
    const api = fake({ over: { addPolicy: vi.fn(async () => { throw new ApiError(403, "2fa_required"); }) } });
    render(<RolesPoliciesSection api={api} onSignedOut={() => {}} />);
    await screen.findByTestId("roles-policies-add");
    fireEvent.click(screen.getByTestId("roles-policies-add-submit"));
    await waitFor(() => expect(api.addPolicy).toHaveBeenCalled());
    await waitFor(() => expect(screen.getByTestId("roles-policies-add-submit").textContent).toBe("Add permission"));
    expect(screen.queryByTestId("roles-policies-error")).toBeNull();
  });

  it("a server without custom roles yet shows the two built-in roles and no New role", async () => {
    const api = fake({ over: { customRoles: vi.fn(async () => { throw new ApiError(404, "not_found"); }) } });
    render(<RolesPoliciesSection api={api} onSignedOut={() => {}} />);
    await screen.findByTestId("roles-policies-tab-member");
    expect(within(screen.getByTestId("roles-policies-tabs")).getAllByRole("tab").map((t) => t.textContent)).toEqual(["Member", "Sign-in groups"]);
    expect(screen.queryByTestId("roles-policies-new")).toBeNull();
  });

  it("new role: checks the short name, creates it and opens its tab with its base's built-in rows", async () => {
    const api = fake({ custom: [{ name: "ops", label: "Ops", base: "member" }] });
    render(<RolesPoliciesSection api={api} onSignedOut={() => {}} />);
    const open = await screen.findByTestId("roles-policies-new");
    expect(open.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(open);
    expect(open.getAttribute("aria-expanded")).toBe("true");
    const name = screen.getByTestId("roles-policies-new-name");
    expect(document.activeElement).toBe(name);
    fireEvent.change(screen.getByTestId("roles-policies-new-label"), { target: { value: "Support" } });
    fireEvent.change(name, { target: { value: "Support!" } });
    fireEvent.click(screen.getByTestId("roles-policies-new-submit"));
    expect(screen.getByTestId("roles-policies-new-error").getAttribute("role")).toBe("alert");
    expect(name.getAttribute("aria-invalid")).toBe("true");
    expect(api.createRole).not.toHaveBeenCalled();
    fireEvent.change(name, { target: { value: "viewer" } });
    fireEvent.click(screen.getByTestId("roles-policies-new-submit"));
    expect(screen.getByTestId("roles-policies-new-error").textContent).toMatch(/already exists/);
    fireEvent.change(name, { target: { value: "ops" } });
    fireEvent.click(screen.getByTestId("roles-policies-new-submit"));
    expect(screen.getByTestId("roles-policies-new-error").textContent).toMatch(/already exists/);
    fireEvent.change(name, { target: { value: "support" } });
    fireEvent.change(screen.getByTestId("roles-policies-new-base"), { target: { value: "member" } });
    fireEvent.click(screen.getByTestId("roles-policies-new-submit"));
    const tab = await screen.findByTestId("roles-policies-tab-support");
    await waitFor(() => expect(tab.getAttribute("aria-selected")).toBe("true"));
    expect(api.createRole).toHaveBeenCalledWith({ name: "support", label: "Support", base: "member" });
    expect(screen.queryByTestId("roles-policies-new-form")).toBeNull();
    expect(screen.getByTestId("roles-policies-builtin-room.read").textContent).toContain("From role Member");
  });

  it("Escape closes the new-role form and focus goes back to New role", async () => {
    render(<RolesPoliciesSection api={fake({ custom: [] })} onSignedOut={() => {}} />);
    const open = await screen.findByTestId("roles-policies-new");
    fireEvent.click(open);
    fireEvent.keyDown(screen.getByTestId("roles-policies-new-name"), { key: "Escape" });
    expect(screen.queryByTestId("roles-policies-new-form")).toBeNull();
    expect(document.activeElement).toBe(open);
  });

  it("deleting a role people still have says how many; deleting a free one goes back to Member", async () => {
    let refuse = true;
    const api = fake({ custom: [{ name: "support", label: "Support", base: "member" }] });
    const del = api.deleteRole;
    api.deleteRole = vi.fn(async (n: string) => {
      if (refuse) throw new ApiError(409, "role_in_use", undefined, undefined, undefined, { inUse: { people: 2, groups: 1 } });
      return del(n);
    }) as typeof api.deleteRole;
    render(<RolesPoliciesSection api={api} onSignedOut={() => {}} />);
    fireEvent.click(await screen.findByTestId("roles-policies-tab-support"));
    expect(screen.queryByTestId("roles-policies-delete")).toBeTruthy();
    fireEvent.click(screen.getByTestId("roles-policies-delete"));
    fireEvent.click(screen.getByTestId("roles-policies-delete-confirm"));
    const err = await screen.findByTestId("roles-policies-error");
    expect(err.textContent).toBe("2 people still have this role. 1 sign-in groups still give it.");
    refuse = false;
    fireEvent.click(screen.getByTestId("roles-policies-delete"));
    fireEvent.click(screen.getByTestId("roles-policies-delete-confirm"));
    await waitFor(() => expect(screen.queryByTestId("roles-policies-tab-support")).toBeNull());
    expect(document.activeElement).toBe(screen.getByTestId("roles-policies-tab-member"));
    expect(screen.getByTestId("roles-policies-status").textContent).toMatch(/deleted/);
  });

  it("built-in roles have no Delete", async () => {
    render(<RolesPoliciesSection api={fake({ custom: [] })} onSignedOut={() => {}} />);
    await screen.findByTestId("roles-policies-add");
    expect(screen.queryByTestId("roles-policies-delete")).toBeNull();
  });

  it("reads in zh-CN", async () => {
    act(() => setLocale("zh-CN"));
    render(<RolesPoliciesSection api={fake({ custom: [] })} onSignedOut={() => {}} />);
    await screen.findByTestId("roles-policies-tab-member");
    expect(screen.getByRole("heading", { level: 2 }).textContent).toBe("角色和策略");
    expect(screen.getByTestId("roles-policies-tab-member").textContent).toBe("成员");
    expect(screen.getByTestId("roles-policies-builtin-room.read").textContent).not.toMatch(/Read the room/);
  });

  it("zh-CN joins the two in-use sentences with no space", async () => {
    act(() => setLocale("zh-CN"));
    const api = fake({ custom: [{ name: "support", label: "Support", base: "member" }], over: { deleteRole: vi.fn(async () => { throw new ApiError(409, "role_in_use", undefined, undefined, undefined, { inUse: { people: 2, groups: 1 } }); }) } });
    render(<RolesPoliciesSection api={api} onSignedOut={() => {}} />);
    fireEvent.click(await screen.findByTestId("roles-policies-tab-support"));
    fireEvent.click(screen.getByTestId("roles-policies-delete"));
    fireEvent.click(screen.getByTestId("roles-policies-delete-confirm"));
    expect((await screen.findByTestId("roles-policies-error")).textContent).toBe("仍有 2 人拥有此角色。仍有 1 个登录组授予此角色。");
  });
});
