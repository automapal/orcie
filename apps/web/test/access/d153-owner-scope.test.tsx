// D153 (owner #1704) [automapal-orcie-fe-2]: scoped co-owners in the UI. The invite and link pickers offer "all of this Orcie",
// "only the agents I choose" or "an org group", send be's ownerScope contract (PR 1273), and the invite row, link row and People
// say what a co-owner owns, in en and zh-CN.
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Invites } from "../../src/Invites";
import { InviteLinks } from "../../src/InviteLinks";
import { PeoplePage } from "../../src/PeoplePage";
import { Api as ApiClient, ApiError, parseInviteLinks, type Api, type InviteLinkRow } from "../../src/api";
import type { PersonView } from "../../src/contract";
import { setLocale } from "../../src/i18n";
import { ownerScopeLine } from "../../src/ownerScopeText";

afterEach(() => { act(() => setLocale("en")); localStorage.clear(); });

const when = (ms: number) => new Date(Date.now() + ms).toISOString();
const inv = (id: string, over: Record<string, unknown> = {}) => ({ id, email: `${id}@example.test`, status: "open", createdAt: when(-86_400_000), expiresAt: when(13 * 86_400_000), ...over });
const rooms = [{ id: "room1", title: "Team" }];
// Lead heads a group with Dev under it; Solo stands alone.
const agents = [{ id: "a_lead", name: "Lead" }, { id: "a_dev", name: "Dev", org: { manager: "a_lead" } }, { id: "a_solo", name: "Solo" }];
const mountInvites = (api: Record<string, unknown>) => render(<Invites api={{ firstOwner: true, ...api } as unknown as Api} rooms={rooms} agents={agents} onSignedOut={() => undefined} />);
const box = (testid: string, id: string) => screen.getAllByTestId(testid).find((b) => b.getAttribute("data-id") === id)!;

describe("D153 invite picker", () => {
  it("agents kind sends the ticked agents; create waits for one", async () => {
    const createInvite = vi.fn(async () => inv("dd44dd44dd44dd44"));
    mountInvites({ invites: vi.fn(async () => []), createInvite });
    fireEvent.click(await screen.findByTestId("invite-new"));
    fireEvent.change(screen.getByTestId("invite-email"), { target: { value: "max@example.test" } });
    fireEvent.click(screen.getByTestId("access-role-owner"));
    expect(screen.getByTestId("access-owner-kind-full")).toBeChecked();
    fireEvent.click(screen.getByTestId("access-owner-kind-agents"));
    expect(screen.getByTestId("access-scope-empty")).toHaveTextContent("Tick at least one agent.");
    expect(screen.getByTestId("invite-create")).toBeDisabled();
    fireEvent.click(box("access-scope-agent", "a_solo"));
    expect(screen.queryByTestId("access-scope-empty")).toBeNull();
    expect(screen.getByTestId("access-warning-live")).toHaveTextContent("A scoped co-owner runs only the agents you pick here");
    fireEvent.click(screen.getByTestId("invite-create"));
    await waitFor(() => expect(createInvite).toHaveBeenCalledWith({ email: "max@example.test", role: "owner", rooms: [], ownerScope: { agents: ["a_solo"], orgNodes: [], vault: [] } }));
  });
  it("group kind sends orgNodes; full sends no scope", async () => {
    const createInvite = vi.fn(async () => inv("dd44dd44dd44dd44"));
    mountInvites({ invites: vi.fn(async () => []), createInvite });
    fireEvent.click(await screen.findByTestId("invite-new"));
    fireEvent.change(screen.getByTestId("invite-email"), { target: { value: "g@example.test" } });
    fireEvent.click(screen.getByTestId("access-role-owner"));
    fireEvent.click(screen.getByTestId("access-owner-kind-group"));
    expect(screen.getByTestId("invite-create")).toBeDisabled();
    expect(box("access-scope-group", "a_lead").closest("label")).toHaveTextContent("Lead and everyone under them");
    fireEvent.click(box("access-scope-group", "a_lead"));
    fireEvent.click(screen.getByTestId("invite-create"));
    await waitFor(() => expect(createInvite).toHaveBeenCalledWith({ email: "g@example.test", role: "owner", rooms: [], ownerScope: { agents: [], orgNodes: ["a_lead"], vault: [] } }));
    fireEvent.click(await screen.findByTestId("invite-new"));
    fireEvent.change(screen.getByTestId("invite-email"), { target: { value: "f@example.test" } });
    // The picker keeps the last choice, so the full kind is picked again here.
    fireEvent.click(screen.getByTestId("access-owner-kind-full"));
    fireEvent.click(screen.getByTestId("invite-create"));
    await waitFor(() => expect(createInvite).toHaveBeenLastCalledWith({ email: "f@example.test", role: "owner", rooms: [] }));
  });
  it("bad_scope says the agents are gone", async () => {
    mountInvites({ invites: vi.fn(async () => []), createInvite: vi.fn(async () => { throw new ApiError(400, "bad_scope"); }) });
    fireEvent.click(await screen.findByTestId("invite-new"));
    fireEvent.change(screen.getByTestId("invite-email"), { target: { value: "x@example.test" } });
    fireEvent.click(screen.getByTestId("access-role-owner"));
    fireEvent.click(screen.getByTestId("access-owner-kind-agents"));
    fireEvent.click(box("access-scope-agent", "a_dev"));
    fireEvent.click(screen.getByTestId("invite-create"));
    expect(await screen.findByTestId("invite-error")).toHaveTextContent("Some of those agents no longer exist.");
  });
});

describe("D153 invite rows and edit", () => {
  const scoped = { agents: ["a_dev", "a_solo"], orgNodes: [], vault: ["v_1"] };
  const list = () => [
    inv("aa11aa11aa11aa11", { grants: { choice: "owner", rooms: [] }, coOwner: true, ownerScope: scoped }),
    inv("bb22bb22bb22bb22", { grants: { choice: "owner", rooms: [] }, coOwner: true }),
    inv("cc33cc33cc33cc33", { grants: { choice: "member", rooms: [] } }),
  ];
  it("each co-owner row says what it owns; a member row says nothing", async () => {
    mountInvites({ invites: vi.fn(async () => list()) });
    const rows = await screen.findAllByTestId("invite-row");
    expect(within(rows[0]!).getByTestId("invite-owner-scope")).toHaveTextContent("Co-owner: Owns 2 agents: Dev, Solo");
    expect(within(rows[1]!).getByTestId("invite-owner-scope")).toHaveTextContent("Co-owner: Owns all of this Orcie");
    expect(within(rows[2]!).queryByTestId("invite-owner-scope")).toBeNull();
  });
  it("edit starts from the scope, keeps vault ids, and full sends ownerScope null", async () => {
    const editInvite = vi.fn(async () => undefined);
    mountInvites({ invites: vi.fn(async () => list()), editInvite });
    const rows = await screen.findAllByTestId("invite-row");
    fireEvent.click(within(rows[0]!).getByTestId("invite-edit"));
    expect(screen.getByTestId("access-owner-kind-agents")).toBeChecked();
    expect(box("access-scope-agent", "a_dev")).toBeChecked();
    fireEvent.click(box("access-scope-agent", "a_dev"));
    fireEvent.click(screen.getByTestId("invite-edit-save"));
    await waitFor(() => expect(editInvite).toHaveBeenCalledWith("aa11aa11aa11aa11", { role: "owner", rooms: [], ownerScope: { agents: ["a_solo"], orgNodes: [], vault: ["v_1"] } }));
    fireEvent.click(within((await screen.findAllByTestId("invite-row"))[0]!).getByTestId("invite-edit"));
    fireEvent.click(screen.getByTestId("access-owner-kind-full"));
    fireEvent.click(screen.getByTestId("invite-edit-save"));
    await waitFor(() => expect(editInvite).toHaveBeenLastCalledWith("aa11aa11aa11aa11", { role: "owner", rooms: [], ownerScope: null }));
  });
  it("a member invite can be made a group co-owner, and an emptied scope can't be saved", async () => {
    const editInvite = vi.fn(async () => undefined);
    mountInvites({ invites: vi.fn(async () => list()), editInvite });
    fireEvent.click(within((await screen.findAllByTestId("invite-row"))[2]!).getByTestId("invite-edit"));
    fireEvent.click(screen.getByTestId("access-role-owner"));
    fireEvent.click(screen.getByTestId("access-owner-kind-group"));
    expect(screen.getByTestId("invite-edit-save")).toBeDisabled();
    fireEvent.click(box("access-scope-group", "a_lead"));
    fireEvent.click(screen.getByTestId("invite-edit-save"));
    await waitFor(() => expect(editInvite).toHaveBeenCalledWith("cc33cc33cc33cc33", { role: "owner", rooms: [], ownerScope: { agents: [], orgNodes: ["a_lead"], vault: [] } }));
  });
  it("the api reads coOwner and ownerScope off GET /api/invites", async () => {
    const body = [
      { id: "aa11aa11aa11aa11", email: "a@example.test", status: "open", createdAt: when(0), expiresAt: when(86_400_000), grants: { role: "owner", rooms: [], ownerScope: { agents: ["a_dev"], orgNodes: [], vault: [] } } },
      { id: "bb22bb22bb22bb22", email: "b@example.test", status: "open", createdAt: when(0), expiresAt: when(86_400_000), grants: { role: "owner", rooms: [] } },
    ];
    const json = (v: unknown) => new Response(JSON.stringify(v), { status: 200, headers: { "Content-Type": "application/json" } });
    const f = (async (u: string | URL | Request) => String(u) === "/api/session"
      ? json({ personId: "owner", displayName: "Owner", role: "owner", firstOwner: true, secondFactorPassed: true, csrfToken: "c_1" })
      : json({ invites: body })) as typeof fetch;
    const api = new ApiClient({ fetch: f });
    await api.session();
    const [a, b] = await api.invites();
    expect(a).toMatchObject({ coOwner: true, ownerScope: { agents: ["a_dev"], orgNodes: [], vault: [] }, grants: { choice: "owner", rooms: [] } });
    expect(b).toMatchObject({ coOwner: true, grants: { choice: "owner", rooms: [] } });
    expect(b).not.toHaveProperty("ownerScope");
  });
});

describe("D153 invite links", () => {
  const ROW: InviteLinkRow = { id: "l1", uses: 1, used: 0, expiresAt: when(6 * 86_400_000), letInWithoutAsking: false, role: "owner", rooms: [] };
  it("a link row says what its co-owner will own", async () => {
    const rows = parseInviteLinks([{ ...ROW, ownerScope: { agents: [], orgNodes: ["a_lead"], vault: [] } }, { ...ROW, id: "l2" }]);
    expect(rows[0]!.ownerScope).toEqual({ agents: [], orgNodes: ["a_lead"], vault: [] });
    render(<InviteLinks api={{ firstOwner: true, inviteLinks: vi.fn(async () => rows), createInviteLink: vi.fn(), revokeInviteLink: vi.fn() } as unknown as Api} rooms={rooms} agents={agents} onSignedOut={() => undefined} />);
    const scopes = await screen.findAllByTestId("link-owner-scope");
    expect(scopes[0]).toHaveTextContent("co-owner: Owns 1 group, under Lead");
    expect(scopes[1]).toHaveTextContent(/^co-owner$/);
  });
});

describe("D153 People", () => {
  const AT = "2026-12-04T10:00:00Z";
  const person = (id: string, over: Partial<PersonView> & { ownerScope?: unknown } = {}): PersonView => ({ id, displayName: id, email: `${id}@example.com`, state: "approved", role: "member", createdAt: AT, googleLinked: true, ...over } as PersonView);
  const api = {
    firstOwner: true,
    people: vi.fn(async () => [
      person("owner", { role: "owner" }),
      person("max", { role: "owner", ownerScope: { agents: ["a_solo", "a_gone"], orgNodes: ["a_lead"], vault: [] } }),
      person("kim", { role: "owner" }),
      person("bo"),
    ]),
    sessions: vi.fn(async () => []),
    invites: vi.fn(async () => []),
    inviteLinks: vi.fn(async () => []),
  } as unknown as Api;
  const scopeOf = (id: string) => screen.getAllByTestId("person-row").find((r) => r.getAttribute("data-id") === id)?.querySelector('[data-testid="person-owner-scope"]')?.textContent;
  it("each co-owner says what they own; the first owner and members say nothing", async () => {
    render(<PeoplePage api={api} onSignedOut={() => undefined} rooms={[]} agents={agents} />);
    await screen.findAllByTestId("person-owner-scope");
    expect(scopeOf("max")).toBe("Owns 1 group, under Lead; Owns 2 agents: Solo and 1 more"); // a_gone is counted, not shown
    expect(scopeOf("kim")).toBe("Owns all of this Orcie");
    expect(scopeOf("owner")).toBeUndefined();
    expect(scopeOf("bo")).toBeUndefined();
  });
  it("in Chinese", async () => {
    act(() => setLocale("zh-CN"));
    render(<PeoplePage api={api} onSignedOut={() => undefined} rooms={[]} agents={agents} />);
    await screen.findAllByTestId("person-owner-scope");
    expect(scopeOf("max")).toBe("拥有 1 个分组：Lead 之下；拥有 2 个智能体：Solo 等另外 1 个");
    expect(scopeOf("kim")).toBe("拥有整个 Orcie");
  });
});

describe("D153 scope line", () => {
  it("never shows an id it can't name, and folds past five", () => {
    expect(ownerScopeLine({ agents: ["x_1", "x_2"], orgNodes: [], vault: [] }, agents)).toBe("Owns 2 agents");
    const many = Array.from({ length: 7 }, (_, i) => ({ id: `m_${i}`, name: `M${i}` }));
    expect(ownerScopeLine({ agents: many.map((m) => m.id), orgNodes: [], vault: [] }, many)).toBe("Owns 7 agents: M0, M1, M2, M3, M4 and 2 more");
    expect(ownerScopeLine(undefined, agents)).toBe("Owns all of this Orcie");
  });
  it("the picker in Chinese", async () => {
    act(() => setLocale("zh-CN"));
    mountInvites({ invites: vi.fn(async () => []) });
    fireEvent.click(await screen.findByTestId("invite-new"));
    fireEvent.click(screen.getByTestId("access-role-owner"));
    expect(screen.getByTestId("access-owner-scope")).toHaveTextContent("只有我选的智能体");
    fireEvent.click(screen.getByTestId("access-owner-kind-group"));
    expect(box("access-scope-group", "a_lead").closest("label")).toHaveTextContent("Lead 及其下属全部");
  });
});
