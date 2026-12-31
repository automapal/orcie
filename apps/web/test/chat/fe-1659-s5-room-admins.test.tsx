// #1659 slice 5 web part 2 [automapal-orcie-fe-3] (d1659 §6, §11): Room settings → Admins and members. The panel reads
// GET /api/rooms/:id/admins, shows the creator's badge, makes and unmakes admins (PUT/DELETE /admins/:personId), says a 409
// `creator` and a 400 `viewer_cannot_admin` in words, adds a person (POST /members {personId}) and says a 403 `agent_not_shared`
// with the agents' names, and greys an agent the server refused with 403 `agent_not_shared` (aria-disabled, described by
// roomAdmins.agentNotShared and the readers it isn't shared with). The routes are mocked. en + zh-CN.
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { App } from "../../src/App";
import { Api, ApiError } from "../../src/api";
import { setLocale, t } from "../../src/i18n";
import { RoomAdminsPanel, roomAdminsErrorText } from "../../src/RoomAdmins";

afterEach(() => { act(() => setLocale("en")); });
const json = (body: unknown, status = 200) => new Response(status === 204 ? null : JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const ROOM = "r1";
const PEOPLE = [
  { id: "ann", displayName: "Ann", state: "approved", role: "member", grants: { rooms: [ROOM], agents: [] } },
  { id: "bo", displayName: "Bo", state: "approved", role: "member", grants: { rooms: [ROOM], agents: [] } },
  { id: "cy", displayName: "Cy", state: "approved", role: "viewer", grants: { rooms: [], agents: [] } },
  { id: "dee", displayName: "Dee", state: "pending", role: "member", grants: { rooms: [], agents: [] } },
  // A viewer who reads the room: in the room's people, never offered as an admin (§11).
  { id: "eve", displayName: "Eve", state: "approved", role: "viewer", grants: { rooms: [ROOM], agents: [] } },
];
type Call = { method: string; url: string; body?: unknown };
type Answer = { status: number; body?: unknown };

async function mount(opts: { isOwner?: boolean; canManage?: boolean; answer?: (c: Call) => Answer | undefined } = {}) {
  const calls: Call[] = [];
  let admins = [{ personId: "zed", name: "Zed", creator: true }, { personId: "ann", name: "Ann", creator: false }];
  const api = new Api({ fetch: (async (url: string | URL | Request, init?: RequestInit) => {
    const u = String(url), method = init?.method ?? "GET";
    if (u === "/api/session") return json({ personId: opts.isOwner === false ? "ann" : "owner", displayName: "O", role: opts.isOwner === false ? "member" : "owner", secondFactorPassed: true, csrfToken: "tok" });
    const call: Call = { method, url: u, ...(init?.body ? { body: JSON.parse(String(init.body)) } : {}) };
    if (method !== "GET") calls.push(call);
    const forced = opts.answer?.(call);
    if (forced) return json(forced.body ?? {}, forced.status);
    if (u === "/api/people") return json({ people: PEOPLE });
    if (u === `/api/rooms/${ROOM}/admins` && method === "GET") return json({ admins, canManage: opts.canManage ?? true });
    const m = new RegExp(`^/api/rooms/${ROOM}/admins/([^/]+)$`).exec(u);
    if (m && method === "PUT") { admins = [...admins, { personId: m[1]!, name: PEOPLE.find((p) => p.id === m[1])!.displayName, creator: false }]; return json(null, 204); }
    if (m && method === "DELETE") { admins = admins.filter((a) => a.personId !== m[1]); return json(null, 204); }
    if (u.startsWith(`/api/rooms/${ROOM}/members`)) return json(null, 204);
    return json({ error: "missing" }, 404);
  }) as unknown as typeof fetch });
  await api.session();
  render(<RoomAdminsPanel api={api} roomId={ROOM} title="Launch" isOwner={opts.isOwner ?? true}
    agents={[{ id: "a1", name: "Scout", status: "idle" }, { id: "a2", name: "Quill", status: "idle" }, { id: "a3", name: "Here", status: "idle" }]} memberIds={["a3"]} />);
  const open = screen.getByTestId("room-admins");
  expect(open).toHaveAttribute("aria-expanded", "false");
  expect(open).toHaveAccessibleName(t("roomAdmins.openFor", { title: "Launch" }));
  fireEvent.click(open);
  const panel = await screen.findByRole("dialog", { name: t("roomAdmins.openFor", { title: "Launch" }) });
  await within(panel).findByTestId("room-admins-list");
  return { panel, calls };
}
const adminNames = (panel: HTMLElement) => within(panel).getAllByTestId("room-admin").map((li) => li.firstElementChild?.textContent);

describe.each(["en", "zh-CN"] as const)("#1659 slice 5: Admins and members (%s)", (locale) => {
  it("lists the admins in a labelled list, the creator with its badge", async () => {
    act(() => setLocale(locale));
    const { panel } = await mount();
    const list = within(panel).getByRole("list", { name: t("roomAdmins.title") });
    expect(adminNames(list)).toEqual(["Zed", "Ann"]);
    const [zed, ann] = within(list).getAllByTestId("room-admin");
    expect(within(zed!).getByTestId("room-admin-creator").textContent?.trim()).toBe(t("roomAdmins.creator"));
    expect(within(ann!).queryByTestId("room-admin-creator")).toBeNull();
    expect(within(ann!).getByRole("button", { name: t("roomAdmins.removeFor", { name: "Ann" }) })).toBeInTheDocument();
  });

  it("makes a member an admin and removes one, saying each in the status line", async () => {
    act(() => setLocale(locale));
    const { panel, calls } = await mount();
    const pick = within(panel).getByLabelText(t("roomAdmins.addLabel"));
    // Only approved members who read the room and aren't admins yet: Bo (Ann is an admin, Cy doesn't read it, Dee is pending,
    // Eve reads it but is a viewer).
    expect(within(pick).getAllByRole("option").map((o) => o.textContent)).toEqual([t("roomAdmins.pick"), "Bo"]);
    const people = within(panel).getByRole("list", { name: t("roomAdmins.people") });
    expect(within(people).getAllByTestId("room-person").map((li) => li.firstElementChild?.textContent)).toContain("Eve");
    fireEvent.change(pick, { target: { value: "bo" } });
    fireEvent.click(within(panel).getByRole("button", { name: t("roomAdmins.add") }));
    await waitFor(() => expect(screen.getByTestId("room-admins-status").textContent).toBe(t("roomAdmins.done.added", { name: "Bo" })));
    expect(calls).toContainEqual({ method: "PUT", url: `/api/rooms/${ROOM}/admins/bo`, body: {} });
    await waitFor(() => expect(adminNames(panel)).toEqual(["Zed", "Ann", "Bo"]));
    fireEvent.click(within(panel).getByRole("button", { name: t("roomAdmins.removeFor", { name: "Ann" }) }));
    await waitFor(() => expect(screen.getByTestId("room-admins-status").textContent).toBe(t("roomAdmins.done.removed", { name: "Ann" })));
    expect(calls).toContainEqual({ method: "DELETE", url: `/api/rooms/${ROOM}/admins/ann` });
    await waitFor(() => expect(adminNames(panel)).toEqual(["Zed", "Bo"]));
  });

  it("says a 409 creator refusal, as the description of the button it came from", async () => {
    act(() => setLocale(locale));
    const { panel } = await mount({ answer: (c) => c.method === "DELETE" ? { status: 409, body: { code: "creator", error: "creator" } } : undefined });
    const remove = within(panel).getByRole("button", { name: t("roomAdmins.removeFor", { name: "Zed" }) });
    fireEvent.click(remove);
    const alert = await within(panel).findByRole("alert");
    expect(alert.textContent).toBe(t("roomAdmins.err.creator"));
    expect(remove).toHaveAccessibleDescription(t("roomAdmins.err.creator"));
  });

  it("says a 400 viewer_cannot_admin", async () => {
    act(() => setLocale(locale));
    const { panel } = await mount({ answer: (c) => c.method === "PUT" ? { status: 400, body: { code: "viewer_cannot_admin", error: "viewer_cannot_admin" } } : undefined });
    fireEvent.change(within(panel).getByLabelText(t("roomAdmins.addLabel")), { target: { value: "bo" } });
    fireEvent.click(within(panel).getByRole("button", { name: t("roomAdmins.add") }));
    expect((await within(panel).findByRole("alert")).textContent).toBe(t("roomAdmins.err.viewer"));
    expect(adminNames(panel)).toEqual(["Zed", "Ann"]);
  });

  it("adds a person, and says which agents a 403 agent_not_shared names", async () => {
    act(() => setLocale(locale));
    let refuse = true;
    const { panel, calls } = await mount({ answer: (c) => c.method === "POST" && refuse ? { status: 403, body: { code: "agent_not_shared", error: "agent_not_shared", agents: ["Scout", "Quill"] } } : undefined });
    const pick = within(panel).getByLabelText(t("roomAdmins.addPersonLabel"));
    expect(within(pick).getAllByRole("option").map((o) => o.textContent)).toEqual([t("roomAdmins.pick"), "Cy"]);
    fireEvent.change(pick, { target: { value: "cy" } });
    fireEvent.click(within(panel).getByRole("button", { name: t("roomAdmins.addPerson") }));
    expect((await within(panel).findByRole("alert")).textContent).toBe(t("roomAdmins.err.personNotShared", { names: "Scout, Quill" }));
    expect(calls).toContainEqual({ method: "POST", url: `/api/rooms/${ROOM}/members`, body: { personId: "cy" } });
    refuse = false;
    fireEvent.click(within(panel).getByRole("button", { name: t("roomAdmins.addPerson") }));
    await waitFor(() => expect(screen.getByTestId("room-admins-status").textContent).toBe(t("roomAdmins.done.personAdded", { name: "Cy" })));
    expect(within(panel).queryByRole("alert")).toBeNull();
  });

  it("removes a person from the room", async () => {
    act(() => setLocale(locale));
    const { panel, calls } = await mount();
    const people = within(panel).getByRole("list", { name: t("roomAdmins.people") });
    fireEvent.click(within(people).getByRole("button", { name: t("roomAdmins.removePersonFor", { name: "Bo" }) }));
    await waitFor(() => expect(screen.getByTestId("room-admins-status").textContent).toBe(t("roomAdmins.done.personRemoved", { name: "Bo" })));
    expect(calls).toContainEqual({ method: "DELETE", url: `/api/rooms/${ROOM}/members/bo` });
  });

  it("greys an agent the server refuses with agent_not_shared, and says why", async () => {
    act(() => setLocale(locale));
    const { panel, calls } = await mount({ answer: (c) => c.method === "POST" && (c.body as { agentId?: string }).agentId === "a1" ? { status: 403, body: { code: "agent_not_shared", error: "agent_not_shared", members: ["Bo"] } } : undefined });
    const agents = within(panel).getByRole("list", { name: t("roomAdmins.agents") });
    // The agent already in the room isn't offered.
    expect(within(agents).getAllByTestId("room-agent-candidate").map((li) => li.firstElementChild?.textContent)).toEqual(["Scout", "Quill"]);
    const scout = within(agents).getByRole("button", { name: t("roomAdmins.addAgentFor", { name: "Scout" }) });
    fireEvent.click(scout);
    await waitFor(() => expect(scout).toHaveAttribute("aria-disabled", "true"));
    expect(scout).toHaveAccessibleDescription(`${t("roomAdmins.agentNotShared")} ${t("roomAdmins.missing", { names: "Bo" })}`);
    expect(within(panel).queryByRole("alert")).toBeNull();
    const posts = () => calls.filter((c) => c.method === "POST").length;
    expect(posts()).toBe(1);
    fireEvent.click(scout);
    expect(posts()).toBe(1);
    // Another agent is still offered.
    const quill = within(agents).getByRole("button", { name: t("roomAdmins.addAgentFor", { name: "Quill" }) });
    expect(quill).not.toHaveAttribute("aria-disabled");
    fireEvent.click(quill);
    await waitFor(() => expect(screen.getByTestId("room-admins-status").textContent).toBe(t("room.done.added", { name: "Quill" })));
    expect(calls).toContainEqual({ method: "POST", url: `/api/rooms/${ROOM}/members`, body: { agentId: "a2" } });
  });

  it("a member who isn't a room admin reads the list only; a non-owner admin can't remove the creator", async () => {
    act(() => setLocale(locale));
    const { panel } = await mount({ isOwner: false, canManage: false });
    expect(within(panel).getByTestId("room-admins-readonly").textContent).toBe(t("roomAdmins.readOnly"));
    expect(within(panel).queryAllByRole("button")).toEqual([]);
    expect(within(panel).queryByRole("combobox")).toBeNull();
  });

  it("a non-owner room admin may remove other admins and add agents, but not the creator, and gets no person pickers", async () => {
    act(() => setLocale(locale));
    const { panel } = await mount({ isOwner: false, canManage: true });
    expect(within(panel).queryByRole("button", { name: t("roomAdmins.removeFor", { name: "Zed" }) })).toBeNull();
    expect(within(panel).getByRole("button", { name: t("roomAdmins.removeFor", { name: "Ann" }) })).toBeInTheDocument();
    expect(within(panel).queryByRole("combobox")).toBeNull();
    expect(within(panel).getByRole("list", { name: t("roomAdmins.agents") })).toBeInTheDocument();
  });

  it("maps a forbidden_perm refusal to words", () => {
    act(() => setLocale(locale));
    expect(roomAdminsErrorText(new ApiError(403, "forbidden_perm"))).toBe(t("roomAdmins.err.forbidden"));
  });
});

// The App wiring (#1659 slice 5): a member's room header carries the panel too, with only the member's managed agents and no
// person pickers; a member DM or a mirror room doesn't.
class FakeES { onmessage = null; onerror = null; onopen = null; constructor(public url: string) {} close() { /* */ } }
function memberApi(room: Record<string, unknown>) {
  return {
    session: vi.fn(async () => ({ personId: "ann", displayName: "Ann", role: "member", status: "approved", canSend: true, secondFactorPassed: true, csrfToken: "t" })),
    conversations: vi.fn(async () => [room]), messages: vi.fn(async () => []), agents: vi.fn(async () => []), people: vi.fn(async () => { throw new ApiError(403, "forbidden"); }),
    authMethods: vi.fn(async () => ({ google: false })), peers: vi.fn(async () => []), providers: vi.fn(async () => []), version: vi.fn(async () => ({ version: "dev" })),
    managedOrg: vi.fn(async () => [{ id: "m1", name: "Mine" }]),
    roomAdmins: vi.fn(async () => ({ admins: [{ personId: "zed", name: "Zed", creator: true }, { personId: "ann", name: "Ann", creator: false }], canManage: true })),
    csrfToken: () => "t",
  } as unknown as Api & { roomAdmins: ReturnType<typeof vi.fn>; people: ReturnType<typeof vi.fn> };
}
const conv = { id: ROOM, title: "Launch", unread: 0, lastSeq: 0, lastMessageAt: null, memberIds: [] as string[], lastPreview: "" };
describe("#1659 slice 5: the panel in a member's room (App)", () => {
  afterEach(() => { window.history.replaceState({}, "", "/"); });
  it("a member's room shows Admins and members, with their managed agents and no person pickers", async () => {
    const a = memberApi({ ...conv, kind: "room" });
    window.history.replaceState({}, "", `/c/${ROOM}`);
    render(<App api={a} EventSourceImpl={FakeES as never} pollMs={0} versionPollMs={0} isOwner={false} canSend />);
    fireEvent.click(await screen.findByTestId("room-admins"));
    const panel = await screen.findByRole("dialog", { name: t("roomAdmins.openFor", { title: "Launch" }) });
    await within(panel).findByTestId("room-admins-list");
    expect(a.roomAdmins).toHaveBeenCalledWith(ROOM);
    expect(within(panel).getAllByTestId("room-agent-candidate").map((li) => li.firstElementChild?.textContent)).toEqual(["Mine"]);
    expect(within(panel).queryByTestId("room-people-list")).toBeNull();
    expect(within(panel).queryByRole("combobox")).toBeNull();
  });
  it.each([
    ["a member DM", { kind: "dm", title: "Ann" }, "composer-input"],
    ["a mirror room", { kind: "room", mirror: { hostOrg: "alpha", state: "active", agents: [], roster: [] } }, "mirror-composer-input"],
  ] as const)("%s has no Admins and members", async (_, over, box) => {
    const a = memberApi({ ...conv, ...over });
    window.history.replaceState({}, "", `/c/${ROOM}`);
    render(<App api={a} EventSourceImpl={FakeES as never} pollMs={0} versionPollMs={0} isOwner={false} canSend />);
    await screen.findByTestId(box);
    expect(screen.queryByTestId("room-admins")).toBeNull();
  });
});

// #1672 [automapal-orcie-fe-2]: an open panel re-reads canManage when policyVersion moves (policy.changed), so a revoked
// room.manage drops the manage controls with no reopen.
describe("#1672: the open panel follows policy.changed", () => {
  it("re-reads canManage when policyVersion moves, and shows the read-only note once it is revoked", async () => {
    let canManage = true;
    let reads = 0;
    const api = new Api({ fetch: (async (url: string | URL | Request) => {
      const u = String(url);
      if (u === "/api/session") return json({ personId: "ann", displayName: "Ann", role: "member", secondFactorPassed: true, csrfToken: "tok" });
      if (u === `/api/rooms/${ROOM}/admins`) { reads++; return json({ admins: [{ personId: "ann", name: "Ann", creator: false }], canManage }); }
      return json({ error: "missing" }, 404);
    }) as unknown as typeof fetch });
    await api.session();
    const el = (policyVersion: number) => <RoomAdminsPanel api={api} roomId={ROOM} title="Launch" isOwner={false}
      agents={[{ id: "a1", name: "Scout", status: "idle" }]} memberIds={[]} policyVersion={policyVersion} />;
    const { rerender } = render(el(0));
    fireEvent.click(screen.getByTestId("room-admins"));
    const panel = await screen.findByTestId("room-admins-panel");
    await within(panel).findByTestId("room-admins-list");
    expect(within(panel).queryByTestId("room-admins-readonly")).toBeNull();
    expect(reads).toBe(1);

    canManage = false;
    rerender(el(1));
    await within(panel).findByTestId("room-admins-readonly");
    expect(reads).toBe(2);
    // The list stays up while it re-reads (no flash back to loading).
    expect(within(panel).getByTestId("room-admins-list")).toBeInTheDocument();
  });

  it("does not read while closed, whatever policyVersion does", async () => {
    let reads = 0;
    const api = new Api({ fetch: (async (url: string | URL | Request) => {
      const u = String(url);
      if (u === "/api/session") return json({ personId: "ann", displayName: "Ann", role: "member", secondFactorPassed: true, csrfToken: "tok" });
      if (u === `/api/rooms/${ROOM}/admins`) { reads++; return json({ admins: [], canManage: true }); }
      return json({ error: "missing" }, 404);
    }) as unknown as typeof fetch });
    await api.session();
    const el = (policyVersion: number) => <RoomAdminsPanel api={api} roomId={ROOM} title="Launch" isOwner={false}
      agents={[]} memberIds={[]} policyVersion={policyVersion} />;
    const { rerender } = render(el(0));
    rerender(el(1)); rerender(el(2));
    await act(async () => { await Promise.resolve(); });
    expect(reads).toBe(0);
  });
});
