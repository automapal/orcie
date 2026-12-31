// #1659 slice 5 [automapal-orcie-fe-2] (docs/design/d1659-agent-sharing.md §3, §10, §11): the Sharing panel and the Shared with
// me list, with the routes mocked (the server side is be-4's slice 2).
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, type Api } from "../../src/api";
import type { AgentSharing, ConversationView, SharedWithMe as SharedWithMeBody } from "../../src/contract";
import { setLocale } from "../../src/i18n";
import { agentSharingOf, grantsOf, sharedWithMeOf } from "../../src/sharing";
import { SharingPanel, setCell, updateOf } from "../../src/SharingPanel";
import { SharedWithMe } from "../../src/SharedWithMe";

afterEach(() => { cleanup(); act(() => setLocale("en")); localStorage.clear(); });

const G = (see: boolean, talk: boolean, execute: boolean) => ({ see, talk, execute });
const sharing = (over: Partial<AgentSharing> = {}): AgentSharing => ({ people: [], rooms: [], workspace: null, peers: [], canEdit: true, ...over });
const people = [{ id: "p-ann", name: "Ann" }, { id: "p-bo", name: "Bo" }];
const rooms = [{ id: "r-ops", name: "Ops" }];

function panelApi(first: AgentSharing, opts: { put?: () => Promise<void>; after?: AgentSharing } = {}) {
  const agentSharing = vi.fn<(id: string) => Promise<AgentSharing>>().mockResolvedValueOnce(first).mockResolvedValue(opts.after ?? first);
  const putAgentSharing = vi.fn(opts.put ?? (async () => undefined));
  return { api: { agentSharing, putAgentSharing } as unknown as Api, agentSharing, putAgentSharing };
}
const box = (id: string) => screen.getByTestId(id) as HTMLInputElement;

describe("#1659 slice 5: parsers", () => {
  it("grantsOf makes the cells consistent and refuses non-booleans", () => {
    expect(grantsOf({ see: false, talk: true, execute: true })).toEqual(G(false, false, false));
    expect(grantsOf({ see: true, talk: false, execute: true })).toEqual(G(true, false, false));
    expect(grantsOf({ see: true, talk: "yes", execute: false })).toBeUndefined();
  });
  it("agentSharingOf keeps good rows, drops bad ids and reads a missing canEdit as false", () => {
    const s = agentSharingOf({ people: [{ id: "p-ann", name: " Ann\u0007 ", see: true, talk: true, execute: false }, { id: "bad id", name: "X", see: true, talk: true, execute: false }],
      rooms: "nope", workspace: { see: true, talk: false, execute: false }, peers: [{ peerId: "peer-1", name: "" }] });
    expect(s).toEqual({ people: [{ id: "p-ann", name: "Ann", ...G(true, true, false) }], rooms: [], workspace: G(true, false, false), peers: [{ peerId: "peer-1", name: "peer-1" }], canEdit: false });
  });
  it("sharedWithMeOf keeps rooms only for via room", () => {
    expect(sharedWithMeOf({ agents: [
      { id: "a-1", name: "Ada", role: "Writer", grants: G(true, true, false), via: "person", rooms: ["r-1"] },
      { id: "a-2", name: "Bea", grants: G(true, true, false), via: "room", rooms: ["r-1", "bad id"] },
      { id: "a-3", name: "Cy", grants: G(true, true, false), via: "elsewhere" },
    ] })).toEqual({ agents: [
      { id: "a-1", name: "Ada", role: "Writer", grants: G(true, true, false), via: "person" },
      { id: "a-2", name: "Bea", role: "", grants: G(true, true, false), via: "room", rooms: ["r-1"] },
    ] });
  });
  it("setCell follows §3 and updateOf sends no rows for a scope that is off", () => {
    expect(setCell(G(false, false, false), "execute", true)).toEqual(G(true, true, true));
    expect(setCell(G(true, true, true), "see", false)).toEqual(G(false, false, false));
    expect(setCell(G(true, true, true), "talk", false)).toEqual(G(true, false, false));
    expect(setCell(G(false, false, false), "talk", true)).toEqual(G(true, true, false));   // talk needs see (§3)
    const row = { id: "p-ann", name: "Ann", ...G(true, true, false) };
    expect(updateOf({ peopleOn: false, roomsOn: true, people: [row], rooms: [row], workspace: null }))
      .toEqual({ people: [], rooms: [{ id: "p-ann", ...G(true, true, false) }], workspace: null });
  });
});

describe("#1659 slice 5: Sharing panel", () => {
  it("adds a person at see + talk, saves the whole set in one PUT and reads it back", async () => {
    const after = sharing({ people: [{ id: "p-bo", name: "Bo", ...G(true, true, false) }] });
    const m = panelApi(sharing(), { after });
    render(<SharingPanel api={m.api} agentId="a-1" name="Ada" external={false} people={people} rooms={rooms} />);
    expect(await screen.findByTestId("sharing-only-me")).toBeChecked();
    expect(screen.getByTestId("sharing-save")).toHaveAttribute("aria-disabled", "true");
    fireEvent.click(box("sharing-scope-people"));
    expect(screen.getByTestId("sharing-people-empty")).toBeInTheDocument();
    fireEvent.change(screen.getByTestId("sharing-add-person"), { target: { value: "p-bo" } });
    expect(box("sharing-person-p-bo-see").checked).toBe(true);
    expect(box("sharing-person-p-bo-talk").checked).toBe(true);
    expect(screen.queryByTestId("sharing-person-p-bo-execute")).toBeNull();   // built-in agent: no execute (§13.3)
    expect(screen.getByTestId("sharing-person-p-bo-talk")).toHaveAccessibleName("Bo can talk to it");
    fireEvent.click(screen.getByTestId("sharing-save"));
    await screen.findByTestId("sharing-saved");
    expect(m.putAgentSharing).toHaveBeenCalledWith("a-1", { people: [{ id: "p-bo", ...G(true, true, false) }], rooms: [], workspace: null });
    expect(m.agentSharing).toHaveBeenCalledTimes(2);
  });

  it("execute on an external agent pulls talk and see on, warns, and a 2FA refusal offers setup", async () => {
    const setUp = vi.fn();
    const m = panelApi(sharing({ rooms: [{ id: "r-ops", name: "Ops", ...G(true, false, false) }] }), { put: async () => { throw new ApiError(403, "2fa_setup_required"); } });
    render(<SharingPanel api={m.api} agentId="a-1" name="Ada" external people={people} rooms={rooms} onSetUpTwoFactor={setUp} />);
    fireEvent.click(await screen.findByTestId("sharing-room-r-ops-execute"));
    expect(box("sharing-room-r-ops-talk").checked).toBe(true);
    expect(screen.getByTestId("sharing-room-r-ops-execute-warn")).toHaveTextContent("Ada will run its tools");
    fireEvent.click(box("sharing-room-r-ops-see"));
    expect(box("sharing-room-r-ops-execute").checked).toBe(false);
    fireEvent.click(box("sharing-room-r-ops-execute"));
    fireEvent.click(screen.getByTestId("sharing-save"));
    await screen.findByTestId("sharing-needs2fa");
    fireEvent.click(screen.getByTestId("sharing-setup-2fa"));
    expect(setUp).toHaveBeenCalled();
  });

  it("the execute warning shows only for a newly added execute, not one already saved", async () => {
    const m = panelApi(sharing({ people: [{ id: "p-ann", name: "Ann", ...G(true, true, true) }], rooms: [{ id: "r-ops", name: "Ops", ...G(true, true, false) }] }));
    render(<SharingPanel api={m.api} agentId="a-1" name="Ada" external people={people} rooms={rooms} />);
    expect((await screen.findByTestId("sharing-person-p-ann-execute") as HTMLInputElement).checked).toBe(true);
    expect(screen.queryByTestId("sharing-person-p-ann-execute-warn")).toBeNull();
    fireEvent.click(box("sharing-room-r-ops-execute"));
    expect(screen.getByTestId("sharing-room-r-ops-execute-warn")).toBeInTheDocument();
    expect(screen.queryByTestId("sharing-person-p-ann-execute-warn")).toBeNull();
  });

  it("canEdit false shows everything disabled and no save; peers are read-only talk", async () => {
    const m = panelApi(sharing({ canEdit: false, workspace: G(true, true, false), peers: [{ peerId: "peer-1", name: "Acme" }] }));
    render(<SharingPanel api={m.api} agentId="a-1" name="Ada" external people={people} rooms={rooms} />);
    expect(await screen.findByTestId("sharing-not-sharer")).toBeInTheDocument();
    expect(box("sharing-workspace-see")).toBeDisabled();
    expect(box("sharing-scope-people")).toBeDisabled();
    expect(screen.queryByTestId("sharing-save")).toBeNull();
    expect(box("sharing-peer-peer-1-talk")).toBeChecked();
    expect(box("sharing-peer-peer-1-execute")).not.toBeChecked();
    expect(screen.getByTestId("sharing-peer-no-execute")).toBeInTheDocument();
  });

  it("a server without the route shows nothing; a load failure says so; 401 signs out", async () => {
    const gone = { agentSharing: vi.fn().mockRejectedValue(new ApiError(404, "not_found")) } as unknown as Api;
    const { container } = render(<SharingPanel api={gone} agentId="a-1" name="Ada" external={false} people={people} rooms={rooms} />);
    await waitFor(() => expect(container).toBeEmptyDOMElement());
    cleanup();
    const broken = { agentSharing: vi.fn().mockRejectedValue(new ApiError(500)) } as unknown as Api;
    render(<SharingPanel api={broken} agentId="a-1" name="Ada" external={false} people={people} rooms={rooms} />);
    expect(await screen.findByTestId("sharing-error")).toHaveTextContent("Couldn't load");
    cleanup();
    const out = vi.fn();
    const signed = { agentSharing: vi.fn().mockRejectedValue(new ApiError(401)) } as unknown as Api;
    render(<SharingPanel api={signed} agentId="a-1" name="Ada" external={false} people={people} rooms={rooms} onSignedOut={out} />);
    await waitFor(() => expect(out).toHaveBeenCalled());
  });

  it("speaks zh-CN", async () => {
    act(() => setLocale("zh-CN"));
    const m = panelApi(sharing());
    render(<SharingPanel api={m.api} agentId="a-1" name="Ada" external={false} people={people} rooms={rooms} />);
    expect(await screen.findByTestId("sharing-title")).not.toHaveTextContent("Sharing");
    expect(screen.getByTestId("sharing-save")).not.toHaveTextContent("Save sharing");
  });
});

describe("#1659 slice 5: Shared with me", () => {
  const conv = (id: string, kind: ConversationView["kind"], memberIds: string[], title = id): ConversationView =>
    ({ id, kind, title, unread: 0, lastSeq: 0, lastMessageAt: null, memberIds, lastPreview: "" });
  const body: SharedWithMeBody = { agents: [
    { id: "a-1", name: "Ada", role: "Writer", grants: G(true, true, false), via: "person" },
    { id: "a-2", name: "Bea", role: "", grants: G(true, true, false), via: "workspace" },
    { id: "a-3", name: "Cy", role: "", grants: G(true, true, false), via: "room", rooms: ["r-ops", "r-hidden"] },
  ] };
  const convs = [conv("dm-1", "member-dm", ["a-1"]), conv("r-ops", "room", ["a-3"], "Ops")];

  it("lists the agents, offers Message only with an existing DM and sends room-only agents to their rooms", async () => {
    const onSelect = vi.fn();
    render(<SharedWithMe api={{ sharedWithMe: vi.fn().mockResolvedValue(body) } as unknown as Api} conversations={convs} onSelect={onSelect} />);
    const rows = await screen.findAllByTestId("shared-agent");
    expect(rows.map((r) => r.getAttribute("data-id"))).toEqual(["a-1", "a-2", "a-3"]);
    const dms = screen.getAllByTestId("shared-dm");
    expect(dms).toHaveLength(1);
    expect(dms[0]).toHaveAccessibleName("Message Ada");
    fireEvent.click(dms[0]!);
    expect(onSelect).toHaveBeenCalledWith(convs[0]);
    expect(screen.getByTestId("shared-rooms-only")).toHaveTextContent("Cy is shared with some rooms only");
    const roomButtons = screen.getAllByTestId("shared-room");
    // #624 [automapal-orcie-fe-3]: the button shows an aria-hidden "#", so its name is the title alone.
    expect(roomButtons.map((b) => b.textContent)).toEqual(["#Ops"]);
    expect(roomButtons[0]).toHaveAccessibleName("Ops");
    fireEvent.click(screen.getByTestId("toggle-section-shared"));
    expect(screen.queryByTestId("shared-agent")).toBeNull();
  });

  it("shows nothing when the server has no route or the list is empty", async () => {
    const miss = vi.fn().mockRejectedValue(new ApiError(404));
    const { container } = render(<SharedWithMe api={{ sharedWithMe: miss } as unknown as Api} conversations={convs} onSelect={() => undefined} />);
    await waitFor(() => expect(miss).toHaveBeenCalled());
    expect(container).toBeEmptyDOMElement();
    cleanup();
    const empty = vi.fn().mockResolvedValue({ agents: [] });
    const r = render(<SharedWithMe api={{ sharedWithMe: empty } as unknown as Api} conversations={convs} onSelect={() => undefined} />);
    await waitFor(() => expect(empty).toHaveBeenCalled());
    expect(r.container).toBeEmptyDOMElement();
  });

  it("speaks zh-CN", async () => {
    act(() => setLocale("zh-CN"));
    render(<SharedWithMe api={{ sharedWithMe: vi.fn().mockResolvedValue(body) } as unknown as Api} conversations={convs} onSelect={() => undefined} />);
    expect(await screen.findByTestId("toggle-section-shared")).toHaveTextContent("共享给我的");
  });
});
