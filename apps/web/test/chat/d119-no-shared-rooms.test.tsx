// D119: per-agent "Don't add to shared rooms". The menu switch; the confirm listing the shared rooms before the agent leaves
// them; switching off re-adds nothing; the pickers hide such agents with a line saying so; the refusals in words; the API
// sends the closed body and reads the room list from 409 agent_in_shared_rooms (ids checked, the rest dropped).
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { AgentMenu } from "../../src/AgentMenu";
import { MirrorControls } from "../../src/MirrorBar";
import { RoomSharing } from "../../src/RoomSharing";
import { Api, ApiError } from "../../src/api";
import { NO_SHARED_TEXT, notShareableText } from "../../src/NoSharedRooms";

const base = { onRestart: vi.fn(async () => undefined), onLayoff: vi.fn(async () => ({})) };
const inShared = new ApiError(409, "agent_in_shared_rooms", undefined, undefined, [{ id: "r1", title: "Design" }, { id: "m1", title: "From Beta" }]);

describe("D119 agent menu", () => {
  it("switching on with no shared rooms: one call, the line says so, no dialog", async () => {
    const onSharedRooms = vi.fn(async () => undefined);
    render(<AgentMenu agent={{ id: "w1", name: "Writer" }} actions={{ ...base, onSharedRooms }} onLaidOff={() => undefined} />);
    fireEvent.click(screen.getByTestId("agent-menu"));
    const item = screen.getByTestId("menu-no-shared-rooms");
    expect(item).toHaveAttribute("role", "menuitemcheckbox");
    expect(item).toHaveAttribute("aria-checked", "false");
    expect(item).toHaveTextContent(NO_SHARED_TEXT.menu);
    fireEvent.click(item);
    await waitFor(() => expect(screen.getByTestId("agent-menu-note")).toHaveTextContent("Writer won't be added to shared rooms."));
    expect(onSharedRooms).toHaveBeenCalledWith("w1", false, false);
    expect(screen.queryByTestId("shared-leave-dialog")).toBeNull();
  });

  it("in shared rooms: asks first with the list; Cancel changes nothing; confirm leaves them and says how many", async () => {
    const onSharedRooms = vi.fn(async (_id: string, _on: boolean, leave: boolean) => { if (!leave) throw inShared; });
    render(<AgentMenu agent={{ id: "w1", name: "Writer" }} actions={{ ...base, onSharedRooms }} onLaidOff={() => undefined} />);
    fireEvent.click(screen.getByTestId("agent-menu"));
    fireEvent.click(screen.getByTestId("menu-no-shared-rooms"));
    expect(await screen.findByTestId("shared-leave-dialog")).toBeInTheDocument();
    expect(screen.getAllByTestId("shared-leave-room").map((li) => li.textContent)).toEqual(["#Design", "#From Beta"]);
    expect(screen.getByRole("dialog")).toHaveTextContent("Writer is in 2 rooms shared with another Orcie");
    fireEvent.click(screen.getByTestId("shared-leave-cancel"));
    expect(screen.queryByTestId("shared-leave-dialog")).toBeNull();
    expect(onSharedRooms).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByTestId("agent-menu"));
    fireEvent.click(screen.getByTestId("menu-no-shared-rooms"));
    fireEvent.click(await screen.findByTestId("shared-leave-confirm"));
    await waitFor(() => expect(screen.getByTestId("agent-menu-note")).toHaveTextContent("Writer left 2 shared rooms and won't be added to shared rooms."));
    expect(onSharedRooms).toHaveBeenLastCalledWith("w1", false, true);
    expect(screen.queryByTestId("shared-leave-dialog")).toBeNull();
  });

  it("a failed leave stays in the dialog with an error", async () => {
    const onSharedRooms = vi.fn(async (_id: string, _on: boolean, leave: boolean) => { throw leave ? new ApiError(500) : inShared; });
    render(<AgentMenu agent={{ id: "w1", name: "Writer" }} actions={{ ...base, onSharedRooms }} onLaidOff={() => undefined} />);
    fireEvent.click(screen.getByTestId("agent-menu"));
    fireEvent.click(screen.getByTestId("menu-no-shared-rooms"));
    fireEvent.click(await screen.findByTestId("shared-leave-confirm"));
    expect(await screen.findByTestId("shared-leave-error")).toHaveTextContent(NO_SHARED_TEXT.failed);
    expect(screen.getByTestId("shared-leave-dialog")).toBeInTheDocument();
  });

  it("switching off: ticked when on; off re-adds nothing and says so", async () => {
    const onSharedRooms = vi.fn(async () => undefined);
    render(<AgentMenu agent={{ id: "w1", name: "Writer", noSharedRooms: true }} actions={{ ...base, onSharedRooms }} onLaidOff={() => undefined} />);
    fireEvent.click(screen.getByTestId("agent-menu"));
    expect(screen.getByTestId("menu-no-shared-rooms")).toHaveAttribute("aria-checked", "true");
    expect(screen.getByTestId("menu-no-shared-rooms")).toHaveTextContent(`✓ ${NO_SHARED_TEXT.menu}`);
    fireEvent.click(screen.getByTestId("menu-no-shared-rooms"));
    await waitFor(() => expect(screen.getByTestId("agent-menu-note")).toHaveTextContent("Writer can be added to shared rooms again. It wasn't put back in any room."));
    expect(onSharedRooms).toHaveBeenCalledWith("w1", true, false);
  });

  it("without the action (a member, or an older server) there is no switch", () => {
    render(<AgentMenu agent={{ id: "w1", name: "Writer" }} actions={base} onLaidOff={() => undefined} />);
    fireEvent.click(screen.getByTestId("agent-menu"));
    expect(screen.queryByTestId("menu-no-shared-rooms")).toBeNull();
  });
});

describe("D119 pickers and refusals", () => {
  const mirror = { hostOrg: "Beta", hostActivity: [], state: "active" as const, agents: [] };
  const open = () => { fireEvent.click(screen.getByTestId("mirror-menu")); fireEvent.click(screen.getByTestId("mirror-menu-agents")); };
  it("the mirror picker lists only the agents it may take, with a line for the hidden ones; a refusal names the agent", async () => {
    const onAdd = vi.fn(async () => { throw new ApiError(409, "agent_not_shareable"); });
    render(<MirrorControls mirror={mirror} myAgents={[{ id: "a1", name: "Ada", status: "idle" }]} hiddenNote={NO_SHARED_TEXT.pickerHidden(1)}
      onAdd={onAdd} onRemove={vi.fn()} onLeave={vi.fn()} />);
    open();
    fireEvent.click(screen.getByTestId("mirror-add"));
    expect(screen.getByTestId("mirror-picker-hidden")).toHaveTextContent(`1 agent is set to "Don't add to shared rooms" and not listed.`);
    fireEvent.click(screen.getByLabelText(/Ada/));
    expect(await screen.findByTestId("mirror-error")).toHaveTextContent(`Ada is set to "Don't add to shared rooms". Switch that off in its menu first.`);
  });
  it("every agent hidden: no 'all your agents are already here'", () => {
    render(<MirrorControls mirror={mirror} myAgents={[]} hiddenNote={NO_SHARED_TEXT.pickerHidden(2)} onAdd={vi.fn()} onRemove={vi.fn()} onLeave={vi.fn()} />);
    open();
    fireEvent.click(screen.getByTestId("mirror-add"));
    expect(screen.queryByText("All your agents are already here.")).toBeNull();
    expect(screen.getByTestId("mirror-picker-hidden")).toHaveTextContent("2 agents are set to");
  });
  it("sharing a room with such an agent in it: the refusal names it and what to do", async () => {
    render(<RoomSharing sharedWith={[]} remoteMembers={[]} notShareable="Ada" loadPaired={async () => [{ id: "p1", name: "Beta", connected: true }]}
      onShare={async () => { throw new ApiError(409, "agent_not_shareable"); }} onUnshare={vi.fn()} onRemoveAgent={vi.fn()} />);
    fireEvent.click(screen.getByTestId("room-share"));
    fireEvent.click(await screen.findByTestId("share-with"));
    expect(await screen.findByTestId("room-share-error")).toHaveTextContent(`Ada is in this room and set to "Don't add to shared rooms". Take it out of the room, or switch that off in its menu, first.`);
  });
  it("other refusals are not this one", () => {
    expect(notShareableText(new ApiError(409, "limit"))).toBeUndefined();
    expect(notShareableText(new Error("x"))).toBeUndefined();
    expect(notShareableText(new ApiError(409, "agent_not_shareable"))).toContain("An agent in this room");
  });
});

describe("D119 api", () => {
  function fake(responses: Array<{ status?: number; body?: unknown }>) {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    const f = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(url), init: init ?? {} });
      const r = responses.shift()!;
      return new Response(JSON.stringify(r.body), { status: r.status ?? 200, headers: { "Content-Type": "application/json" } });
    });
    return { f: f as unknown as typeof fetch, calls };
  }
  const session = { personId: "owner", displayName: "Owner", role: "owner", secondFactorPassed: true, csrfToken: "tok_1" };
  it("sends the closed body; reads sharedRooms false; reads the rooms of agent_in_shared_rooms, dropping bad ones", async () => {
    const { f, calls } = fake([{ body: session },
      { status: 409, body: { error: "x", code: "agent_in_shared_rooms", rooms: [{ id: "r1", title: "Design" }, { id: "../x", title: "bad" }, { id: "r2" }] } },
      { body: { id: "w1", name: "Writer", sharedRooms: false } }, { body: { id: "w1", name: "Writer", sharedRooms: "no" } }]);
    const api = new Api({ fetch: f });
    await api.session();
    const e = await api.setAgentSharedRooms("w1", false).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(ApiError);
    expect((e as ApiError).code).toBe("agent_in_shared_rooms");
    expect((e as ApiError).rooms).toEqual([{ id: "r1", title: "Design" }]);
    expect(JSON.parse(String(calls[1]!.init.body))).toEqual({ sharedRooms: false });
    expect((await api.setAgentSharedRooms("w1", false, true)).sharedRooms).toBe(false);
    expect(JSON.parse(String(calls[2]!.init.body))).toEqual({ sharedRooms: false, confirmLeave: true });
    expect(calls[2]!.init.method).toBe("PATCH");
    expect((await api.setAgentSharedRooms("w1", true)).sharedRooms).toBeUndefined();
    await expect(api.setAgentSharedRooms("w1", true, true)).rejects.toThrow();
  });
});
