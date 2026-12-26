// #279 [automapal-orcie-frontend]: an invitee (isOwner=false) sees the org tree of the agents that report to them, read-only,
// in en and zh-CN. GET /api/org is open to members; the chart nests agents by manager, opens the member's DM with an agent,
// offers no Edit, and says so when the member manages nobody. The agent browser: a member gets the browser button and panel for
// their agents (the #1780 contract: exactly GET /api/org's list) whose browser answers, in their DM with it or in a room.
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { App, memberBrowserCandidates, memberOrgAgents } from "../../src/App";
import { Api, ApiError, type ManagedOrgAgent } from "../../src/api";
import type { BrowserView } from "../../src/contract";
import type { ConversationView } from "../../src/contract";
import { OrgChart } from "../../src/OrgChart";
import { setLocale, t } from "../../src/i18n";

class FakeES { onmessage = null; onerror = null; onopen = null; constructor(public url: string) {} close() { /* */ } }
afterEach(() => { act(() => setLocale("en")); localStorage.clear(); window.history.replaceState({}, "", "/"); });

const managed: ManagedOrgAgent[] = [
  { id: "lead", name: "Lead", role: "Team lead", team: "Web", manager: "" },
  { id: "dev", name: "Dev", role: "Frontend", team: "Web", manager: "lead" },
];
const conv = (id: string, kind: string, title: string) => ({ id, kind, title, unread: 0, lastSeq: 0, lastMessageAt: null, memberIds: [] }) as unknown as ConversationView;
const room = conv("room1", "room", "General");
const dmLead = conv("dm-lead-m-0123456789ab", "member-dm", "Lead");
const dmDev = conv("dm-dev-m-0123456789ab", "member-dm", "Dev");

const view = (agentId: string): BrowserView => ({ agentId, running: true, active: false, holder: "agent", since: "2026-12-26T10:00:00.000Z", helpPending: false, session: 1, host: "example.com", title: "Docs" });
function memberApi(org: readonly ManagedOrgAgent[], browser = false) {
  return {
    session: vi.fn(async () => ({ personId: "pat", displayName: "Pat", role: "member", secondFactorPassed: true, csrfToken: "t", features: { browser } })),
    // The lead agent has a browser; dev's is off (409 browser_off), like the server says.
    browserView: vi.fn(async (id: string) => { if (id === "lead") return view(id); throw new ApiError(409, "browser_off"); }),
    browserDownloads: vi.fn(async () => ({ files: [], maxMb: 100 })),
    conversations: vi.fn(async () => [room, dmLead, dmDev]),
    messages: vi.fn(async () => []),
    agents: vi.fn(async () => []),
    people: vi.fn(async () => []),
    managedOrg: vi.fn(async () => org),
    authMethods: vi.fn(async () => ({ google: false })),
    peers: vi.fn(async () => []),
    providers: vi.fn(async () => []),
    version: vi.fn(async () => ({ version: "dev" })),
    csrfToken: () => "t",
  } as unknown as Api;
}

describe("#279 member org data", () => {
  it("reads GET /api/org: keeps role, team and a manager id; drops a bad entry, a self-manager and a bad manager", async () => {
    const body = { agents: [
      { id: "lead", name: "Lead", role: "R".repeat(100), team: "Web", manager: "" },
      { id: "dev", name: "Dev", role: "Frontend", team: 7, manager: "lead" },
      { id: "qa", name: "QA", manager: "qa" },
      { id: "ops", name: "Ops", manager: "../x" },
      { id: "../bad", name: "Bad" },
      { id: "noname" },
    ] };
    const f = vi.fn(async () => new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } }));
    const api = new Api({ fetch: f as unknown as typeof fetch });
    const got = await api.managedOrg();
    expect(String((f.mock.calls[0] as unknown[])[0])).toBe("/api/org");
    expect(got).toEqual([
      { id: "lead", name: "Lead", role: "R".repeat(80), team: "Web", manager: "" },
      { id: "dev", name: "Dev", role: "Frontend", team: "", manager: "lead" },
      { id: "qa", name: "QA", role: "", team: "", manager: "" },
      { id: "ops", name: "Ops", role: "", team: "", manager: "" },
    ]);
  });

  it("links each agent to the member's DM with it, and to nothing when there is none", () => {
    const got = memberOrgAgents([...managed, { id: "qa", name: "QA", role: "", team: "", manager: "lead" }], [room, dmLead, dmDev]);
    expect(got.map((a) => [a.id, a.dmId, a.org?.manager])).toEqual([["lead", dmLead.id, ""], ["dev", dmDev.id, "lead"], ["qa", "", "lead"]]);
    // A DM id is matched exactly: agent "a" is not the agent of agent "a-m"'s DM.
    const a = [{ id: "a", name: "A", role: "", team: "", manager: "" }];
    expect(memberOrgAgents(a, [conv("dm-a-m-m-0123456789ab", "member-dm", "A-M")])[0]!.dmId).toBe("");
  });

  it("offers a browser for the member's agent of this DM, or their agents in this room, and no one else's", () => {
    expect(memberBrowserCandidates(managed, dmDev)).toEqual([{ id: "dev", name: "Dev" }]);
    expect(memberBrowserCandidates(managed, { ...room, memberIds: ["dev", "other"] } as never)).toEqual([{ id: "dev", name: "Dev" }]);
    expect(memberBrowserCandidates(managed, { ...room, agents: [{ id: "lead" }, { id: "other" }] } as never)).toEqual([{ id: "lead", name: "Lead" }]);
    expect(memberBrowserCandidates(managed, conv("dm-other-m-0123456789ab", "member-dm", "Other"))).toEqual([]);
    expect(memberBrowserCandidates(managed, undefined)).toEqual([]);
  });
});

describe.each(["en", "zh-CN"] as const)("#279 member org chart (%s)", (lang) => {
  it("is read-only, nests by manager and says it lists the agents that report to you", () => {
    act(() => setLocale(lang));
    const onOpen = vi.fn();
    render(<OrgChart agents={memberOrgAgents(managed, [room, dmLead, dmDev])} onOpen={onOpen} member />);
    expect(screen.getByTestId("org-sub").textContent).toBe(t("org.memberLead"));
    expect(screen.queryByTestId("org-edit")).toBeNull();
    const nodes = screen.getAllByTestId("org-node");
    expect(nodes.map((n) => n.dataset.id)).toEqual(["lead", "dev"]);
    fireEvent.click(nodes[1]!);
    expect(onOpen).toHaveBeenCalledWith(dmDev.id);
  });

  it("says the member manages nobody yet when the list is empty", () => {
    act(() => setLocale(lang));
    render(<OrgChart agents={[]} onOpen={() => undefined} member />);
    expect(screen.getByTestId("org-sub").textContent).toBe(t("org.memberNone"));
  });

  it("the app gives a member the org row and the chart at /org, not the owner-only page", async () => {
    act(() => setLocale(lang));
    window.history.replaceState({}, "", "/org");
    const api = memberApi(managed);
    render(<App api={api} EventSourceImpl={FakeES as never} pollMs={0} versionPollMs={0} isOwner={false} />);
    const chart = await screen.findByTestId("org-chart");
    expect(screen.queryByTestId("owner-only-page")).toBeNull();
    await waitFor(() => expect(within(chart).getAllByTestId("org-node").map((n) => n.dataset.id)).toEqual(["lead", "dev"]));
    expect(within(chart).getByTestId("org-sub").textContent).toBe(t("org.memberLead"));
    expect(within(chart).queryByTestId("org-edit")).toBeNull();
    expect(screen.getByTestId("open-org")).toBeTruthy();
    fireEvent.click(within(chart).getAllByTestId("org-node")[0]!);
    await waitFor(() => expect(window.location.pathname).toBe(`/c/${dmLead.id}`));
  });

  it("in the member's DM with an agent whose browser is on, the browser button opens its panel", async () => {
    act(() => setLocale(lang));
    window.history.replaceState({}, "", `/c/${dmLead.id}`);
    const api = memberApi(managed, true);
    render(<App api={api} EventSourceImpl={FakeES as never} pollMs={0} versionPollMs={0} isOwner={false} />);
    const open = await screen.findByTestId("browser-open");
    expect(open.dataset.id).toBe("lead");
    expect(open).toHaveAccessibleName(t("app.browser.open", { name: "Lead" }));
    fireEvent.click(open);
    const panel = await screen.findByTestId("browser-panel");
    expect(panel).toHaveAccessibleName(t("browser.label", { name: "Lead" }));
    expect(api.browserView).toHaveBeenCalledWith("lead");
  });

  it("no browser button where the agent's browser is off, or when the server serves no browser", async () => {
    act(() => setLocale(lang));
    window.history.replaceState({}, "", `/c/${dmDev.id}`);
    const api = memberApi(managed, true);
    const { unmount } = render(<App api={api} EventSourceImpl={FakeES as never} pollMs={0} versionPollMs={0} isOwner={false} />);
    await waitFor(() => expect(api.browserView).toHaveBeenCalledWith("dev"));
    expect(screen.queryByTestId("browser-open")).toBeNull();
    unmount();
    window.history.replaceState({}, "", `/c/${dmLead.id}`);
    const off = memberApi(managed, false);
    render(<App api={off} EventSourceImpl={FakeES as never} pollMs={0} versionPollMs={0} isOwner={false} />);
    await screen.findByTestId("member-dm-note");
    expect(off.browserView).not.toHaveBeenCalled();
    expect(screen.queryByTestId("browser-open")).toBeNull();
  });
  it("a card for an agent with no chat for the member says so and opens nothing", () => {
    act(() => setLocale(lang));
    const onOpen = vi.fn();
    const qa = { id: "qa", name: "QA", role: "", team: "", manager: "lead" };
    render(<OrgChart agents={memberOrgAgents([...managed, qa], [room, dmLead, dmDev])} onOpen={onOpen} member />);
    const card = screen.getAllByTestId("org-node").find((n) => n.dataset.id === "qa")!;
    expect(card.getAttribute("aria-disabled")).toBe("true");
    expect(card).toHaveAccessibleDescription(t("org.noDm", { name: "QA" }));
    fireEvent.click(card);
    expect(onOpen).not.toHaveBeenCalled();
    const lead = screen.getAllByTestId("org-node").find((n) => n.dataset.id === "lead")!;
    expect(lead.getAttribute("aria-disabled")).toBeNull();
  });

  it("asks a missed browser again when the member comes back to the conversation", async () => {
    act(() => setLocale(lang));
    window.history.replaceState({}, "", `/c/${dmDev.id}`);
    const api = memberApi(managed, true);
    const bv = api.browserView as unknown as ReturnType<typeof vi.fn>;
    render(<App api={api} EventSourceImpl={FakeES as never} pollMs={0} versionPollMs={0} isOwner={false} />);
    await waitFor(() => expect(bv).toHaveBeenCalledWith("dev"));
    expect(screen.queryByTestId("browser-open")).toBeNull();
    // Dev's browser comes on later (or the member is granted it): leaving and coming back finds it.
    bv.mockImplementation(async (id: string) => view(id));
    const item = (id: string) => screen.getAllByTestId("conversation-item").find((n) => n.dataset.id === id)!;
    fireEvent.click(item(dmLead.id));
    await waitFor(() => expect(window.location.pathname).toBe(`/c/${dmLead.id}`));
    fireEvent.click(item(dmDev.id));
    const open = await screen.findByTestId("browser-open");
    expect(open.dataset.id).toBe("dev");
  });
  it("a member's browser panel has no downloads cap (the owner's setting); a member who may post can take control", async () => {
    act(() => setLocale(lang));
    window.history.replaceState({}, "", `/c/${dmLead.id}`);
    const api = memberApi(managed, true);
    render(<App api={api} EventSourceImpl={FakeES as never} pollMs={0} versionPollMs={0} isOwner={false} canSend />);
    fireEvent.click(await screen.findByTestId("browser-open"));
    const panel = await screen.findByTestId("browser-panel");
    fireEvent.click(within(panel).getByTestId("browser-expand"));
    await within(panel).findByTestId("downloads");
    expect(within(panel).queryByTestId("downloads-cap")).toBeNull();
    expect(within(panel).getByTestId("browser-take")).toBeTruthy();
    expect(within(panel).queryByTestId("browser-watch-only")).toBeNull();
  });

  it("a member who may not post (PR 1328: 403 cannot_send) only watches, even while the owner holds control", async () => {
    act(() => setLocale(lang));
    window.history.replaceState({}, "", `/c/${dmLead.id}`);
    const api = memberApi(managed, true);
    (api.browserView as unknown as ReturnType<typeof vi.fn>).mockImplementation(async (id: string) => ({ ...view(id), holder: "owner" }));
    render(<App api={api} EventSourceImpl={FakeES as never} pollMs={0} versionPollMs={0} isOwner={false} canSend={false} />);
    fireEvent.click(await screen.findByTestId("browser-open"));
    const panel = await screen.findByTestId("browser-panel");
    expect((await within(panel).findByTestId("browser-watch-only")).textContent).toBe(t("browser.watchOnly", { name: "Lead" }));
    for (const id of ["browser-take", "browser-restart-ask", "browser-type", "browser-release", "browser-head-restart"]) expect(within(panel).queryByTestId(id)).toBeNull();
  });
});
