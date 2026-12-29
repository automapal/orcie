// #1632 slice 4 [automapal-orcie-frontend]: Settings → Sign-in, each source's group-to-role map (design d1632 §3). The editor reads
// GET /api/settings/signin/:id/groups, adds/removes {group, role} rows (at most 200), checks names before sending, and Save sends
// the whole list with PUT; two-step, a gone source and a refused list are said in words. People shows a role set by hand and hands
// it back to groups with DELETE /api/people/:id/role-by-hand. en + zh-CN.
// Fails before slice 4: there is no group editor, no Api.signinGroups/setSigninGroups/clearRoleByHand and no role-by-hand marker.
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Api } from "../../src/api";
import type { PersonView, SigninGroupRole } from "../../src/contract";
import { setLocale, t } from "../../src/i18n";
import { PeoplePage } from "../../src/PeoplePage";
import { SigninSourcesSection } from "../../src/SigninSourcesSection";

afterEach(() => { act(() => setLocale("en")); });
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const SOURCES = [
  { id: "acme--main", kind: "plugin", label: "Acme SSO", state: "ok", enabled: true, reachesOwner: false },
  { id: "google", kind: "google", label: "Google", state: "ok", enabled: true, reachesOwner: true },
];

type Put = { id: string; body: unknown };
/** `put`: what PUT answers: a status + code to refuse, or nothing to echo the list back. */
async function mount(start: SigninGroupRole[], put?: { status: number; code: string }) {
  const puts: Put[] = [];
  const gets: string[] = [];
  const api = new Api({ fetch: (async (url: string | URL | Request, init?: RequestInit) => {
    const u = String(url), method = init?.method ?? "GET";
    if (u === "/api/session") return json({ personId: "owner", displayName: "O", role: "owner", secondFactorPassed: true, csrfToken: "tok" });
    if (u === "/api/settings/signin" && method === "GET") return json({ sources: SOURCES });
    const m = /^\/api\/settings\/signin\/([^/]+)\/groups$/.exec(u);
    if (m && method === "GET") { gets.push(decodeURIComponent(m[1]!)); return json({ groups: start }); }
    if (m && method === "PUT") {
      const body = JSON.parse(String(init?.body));
      puts.push({ id: decodeURIComponent(m[1]!), body });
      return put ? json({ code: put.code, error: put.code }, put.status) : json(body);
    }
    return json({ error: "missing" }, 404);
  }) as unknown as typeof fetch });
  await api.session();
  render(<SigninSourcesSection api={api} onSignedOut={vi.fn()} />);
  fireEvent.click(await screen.findByTestId("signin-groups-open-acme--main"));
  const box = await screen.findByTestId("signin-groups-acme--main");
  await waitFor(() => expect(within(box).getByTestId("signin-groups-count")).toBeInTheDocument());
  return { box, puts, gets };
}
const rows = (box: HTMLElement) => within(box).queryAllByTestId("signin-group-row");

describe.each(["en", "zh-CN"] as const)("#1632 slice 4: the group-to-role map (%s)", (locale) => {
  it("reads the source's map when opened, one editor per source", async () => {
    act(() => setLocale(locale));
    const { box, gets } = await mount([{ group: "eng", role: "member" }, { group: "guests", role: "viewer" }]);
    expect(gets).toEqual(["acme--main"]);
    expect(screen.getByTestId("signin-groups-open-acme--main")).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByTestId("signin-groups-open-google")).toHaveAttribute("aria-expanded", "false");
    expect(rows(box).map((r) => within(r).getByTestId<HTMLInputElement>("signin-group-name").value)).toEqual(["eng", "guests"]);
    expect(rows(box).map((r) => within(r).getByTestId<HTMLSelectElement>("signin-group-role").value)).toEqual(["member", "viewer"]);
    expect(within(rows(box)[1]!).getByRole("option", { name: t("people.roles.role.viewer") })).toBeInTheDocument();
    expect(within(box).getByTestId("signin-groups-count").textContent).toBe(t("settings.signin.groups.count", { count: 2, max: 200 }));
  });

  it("adds, edits and removes rows, then PUTs the whole list (trimmed) and says it saved", async () => {
    act(() => setLocale(locale));
    const { box, puts } = await mount([{ group: "eng", role: "member" }, { group: "old", role: "viewer" }]);
    fireEvent.click(within(rows(box)[1]!).getByTestId("signin-group-remove"));
    fireEvent.click(within(box).getByTestId("signin-groups-add"));
    const added = rows(box)[1]!;
    await waitFor(() => expect(within(added).getByTestId("signin-group-name")).toHaveFocus());
    fireEvent.change(within(added).getByTestId("signin-group-name"), { target: { value: "  contractors " } });
    fireEvent.change(within(added).getByTestId("signin-group-role"), { target: { value: "viewer" } });
    fireEvent.click(within(box).getByTestId("signin-groups-save"));
    await waitFor(() => expect(within(box).getByTestId("signin-groups-note").textContent).toBe(t("settings.signin.groups.saved", { label: "Acme SSO" })));
    expect(within(box).getByTestId("signin-groups-note")).toHaveAttribute("role", "status");
    expect(puts).toEqual([{ id: "acme--main", body: { groups: [{ group: "eng", role: "member" }, { group: "contractors", role: "viewer" }] } }]);
  });

  it("sends an empty list when every row is removed, and says no groups are mapped", async () => {
    act(() => setLocale(locale));
    const { box, puts } = await mount([{ group: "eng", role: "member" }]);
    fireEvent.click(within(rows(box)[0]!).getByTestId("signin-group-remove"));
    expect(within(box).getByTestId("signin-groups-none").textContent).toBe(t("settings.signin.groups.none"));
    fireEvent.click(within(box).getByTestId("signin-groups-save"));
    await waitFor(() => expect(puts).toEqual([{ id: "acme--main", body: { groups: [] } }]));
  });

  it.each([
    ["an empty name", ["eng", "  "], "settings.signin.groups.empty", {}],
    ["a name twice", ["eng", " eng"], "settings.signin.groups.twice", { group: "eng" }],
    ["a name with a tab", ["a\tb"], "settings.signin.groups.badName", { len: 128 }],
    ["a name too long", ["x".repeat(129)], "settings.signin.groups.badName", { len: 128 }],
  ] as const)("does not send %s, and marks the row", async (_, names, key, vars) => {
    act(() => setLocale(locale));
    const { box, puts } = await mount([]);
    for (const n of names) {
      fireEvent.click(within(box).getByTestId("signin-groups-add"));
      fireEvent.change(within(rows(box).at(-1)!).getByTestId("signin-group-name"), { target: { value: n } });
    }
    fireEvent.click(within(box).getByTestId("signin-groups-save"));
    const note = within(box).getByTestId("signin-groups-note");
    expect(note.textContent).toBe(t(key, vars));
    expect(note).toHaveAttribute("role", "alert");
    expect(within(rows(box).at(-1)!).getByTestId("signin-group-name")).toHaveAttribute("aria-invalid", "true");
    expect(puts).toEqual([]);
  });

  it("stops adding at 200 groups and says why", async () => {
    act(() => setLocale(locale));
    const full = Array.from({ length: 200 }, (_, i) => ({ group: `g${i}`, role: "member" as const }));
    const { box } = await mount(full);
    const add = within(box).getByTestId("signin-groups-add");
    expect(add).toHaveAttribute("aria-disabled", "true");
    expect(add).toHaveAccessibleDescription(t("settings.signin.groups.tooMany", { max: 200 }));
    fireEvent.click(add);
    expect(rows(box)).toHaveLength(200);
  });

  it.each([
    [403, "2fa_setup_required", "settings.signin.groups.needs2fa"],
    [404, "not_found", "settings.signin.groups.gone"],
    [400, "bad_request", "settings.signin.groups.refused"],
  ] as const)("says a %i %s in words and keeps the rows", async (status, code, key) => {
    act(() => setLocale(locale));
    const { box } = await mount([{ group: "eng", role: "member" }], { status, code });
    fireEvent.change(within(rows(box)[0]!).getByTestId("signin-group-role"), { target: { value: "viewer" } });
    fireEvent.click(within(box).getByTestId("signin-groups-save"));
    await waitFor(() => expect(within(box).getByTestId("signin-groups-note").textContent).toBe(t(key, { max: 200, len: 128 })));
    expect(within(box).getByTestId("signin-groups-note")).toHaveAttribute("role", "alert");
    expect(within(rows(box)[0]!).getByTestId<HTMLSelectElement>("signin-group-role").value).toBe("viewer");
  });

  it("Cancel closes and drops the unsaved edits", async () => {
    act(() => setLocale(locale));
    const { box } = await mount([{ group: "eng", role: "member" }]);
    fireEvent.click(within(box).getByTestId("signin-groups-add"));
    fireEvent.click(within(box).getByTestId("signin-groups-cancel"));
    expect(screen.queryByTestId("signin-groups-acme--main")).toBeNull();
    fireEvent.click(screen.getByTestId("signin-groups-open-acme--main"));
    expect(rows(screen.getByTestId("signin-groups-acme--main"))).toHaveLength(1);
  });
});

const person = (id: string, over: Partial<PersonView> = {}): PersonView => ({ id, displayName: id, email: `${id}@example.com`, state: "approved", role: "member", createdAt: "2026-12-04T10:00:00Z", googleLinked: true, canSend: true, grants: { rooms: [], agents: [] }, ...over } as PersonView);

describe.each(["en", "zh-CN"] as const)("#1632 slice 4: People, a role set by hand (%s)", (locale) => {
  it("marks it, and Let groups set the role clears it, reloads and says so", async () => {
    act(() => setLocale(locale));
    let people = [person("mia", { roleByHand: true }), person("sam")];
    const clearRoleByHand = vi.fn(async (id: string) => { people = people.map((p) => (p.id === id ? { ...p, roleByHand: false } : p)); });
    const api = { people: vi.fn(async () => people), sessions: vi.fn(async () => []), invites: vi.fn(async () => []), setAccess: vi.fn(async () => undefined), clearRoleByHand } as unknown as Api;
    render(<PeoplePage api={api} onSignedOut={() => undefined} rooms={[]} />);
    await waitFor(() => expect(screen.getAllByTestId("person-row")).toHaveLength(2));
    const row = (id: string) => screen.getAllByTestId("person-row").find((r) => r.getAttribute("data-id") === id)!;
    expect(within(row("mia")).getByTestId("person-role-by-hand").textContent).toBe(t("people.roleByHand"));
    expect(within(row("sam")).queryByTestId("person-role-by-hand")).toBeNull();
    expect(within(row("sam")).queryByTestId("person-role-to-groups")).toBeNull();
    const btn = within(row("mia")).getByTestId("person-role-to-groups");
    expect(btn.textContent).toBe(t("people.toGroups"));
    fireEvent.click(btn);
    await waitFor(() => expect(screen.getByTestId("people-status").textContent).toBe(t("people.done.toGroups", { name: "mia" })));
    expect(clearRoleByHand).toHaveBeenCalledWith("mia");
    await waitFor(() => expect(within(row("mia")).queryByTestId("person-role-by-hand")).toBeNull());
    expect(within(row("mia")).queryByTestId("person-role-to-groups")).toBeNull();
  });

  it("never marks the owner", async () => {
    act(() => setLocale(locale));
    const api = { people: vi.fn(async () => [person("o", { role: "owner", roleByHand: true })]), sessions: vi.fn(async () => []), invites: vi.fn(async () => []) } as unknown as Api;
    render(<PeoplePage api={api} onSignedOut={() => undefined} rooms={[]} />);
    await screen.findByTestId("person-row");
    expect(screen.queryByTestId("person-role-by-hand")).toBeNull();
    expect(screen.queryByTestId("person-role-to-groups")).toBeNull();
  });
});

describe("#1632 slice 4: the Api calls", () => {
  it("DELETE /api/people/:id/role-by-hand, GET and PUT the groups with the CSRF token", async () => {
    const calls: { u: string; method: string; body?: string; csrf?: string | null }[] = [];
    const api = new Api({ fetch: (async (url: string | URL | Request, init?: RequestInit) => {
      const u = String(url), method = init?.method ?? "GET";
      if (u === "/api/session") return json({ personId: "owner", displayName: "O", role: "owner", secondFactorPassed: true, csrfToken: "tok" });
      calls.push({ u, method, ...(init?.body ? { body: String(init.body) } : {}), csrf: new Headers(init?.headers).get("x-csrf-token") });
      if (u.endsWith("/role-by-hand")) return json({ id: "mia", role: "member", roleByHand: false });
      return json({ groups: [{ group: "eng", role: "member" }, { group: "eng", role: "viewer" }, { group: "x", role: "owner" }, { group: "", role: "member" }] });
    }) as unknown as typeof fetch });
    await api.session();
    await api.clearRoleByHand("mia");
    expect(await api.signinGroups("acme--main")).toEqual([{ group: "eng", role: "member" }]);
    await api.setSigninGroups("acme--main", [{ group: "eng", role: "viewer" }]);
    expect(calls.map((c) => [c.method, c.u])).toEqual([
      ["DELETE", "/api/people/mia/role-by-hand"], ["GET", "/api/settings/signin/acme--main/groups"], ["PUT", "/api/settings/signin/acme--main/groups"],
    ]);
    expect(calls[0]!.csrf).toBe("tok");
    expect(calls[2]!.csrf).toBe("tok");
    expect(JSON.parse(calls[2]!.body!)).toEqual({ groups: [{ group: "eng", role: "viewer" }] });
  });
});
