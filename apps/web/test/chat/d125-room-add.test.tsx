// D125 slice 2 on the page (Author: automapal-frontend-dev): a member who manages agents adds one to a room from the room's
// member list; a refusal says why in words written here, naming who can't message the agent yet (plain text, at most five).
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { Api, ApiError } from "../../src/api";
import { ChatHeader, managerAddErrorText, notInRoom } from "../../src/ChatHeader";
import { managerAddOffered } from "../../src/App";
import { memberFooter } from "../../src/Sidebar";

const room = { id: "r1", kind: "room", title: "design", unread: 0, lastSeq: 1, lastMessageAt: null, memberIds: [], lastPreview: "" } as never;
const roster = { people: [{ name: "Pat", you: true as const }, { name: "Kim" }], agents: [{ name: "Dev", answersYou: true }] };
const draw = (onAdd = vi.fn(async () => undefined), agents = [{ id: "dev", name: "Dev" }, { id: "qa", name: "QA" }]) => {
  render(<ChatHeader conversation={room} working={false} roster={roster} managerAdd={{ agents, onAdd }} />);
  return onAdd;
};

describe("D125: a manager adds an agent to a room", () => {
  it("offers only managed agents not already in the room, and adds one", async () => {
    const onAdd = draw();
    const btns = screen.getAllByTestId("manager-add-agent");
    expect(btns.map((b) => b.getAttribute("data-agent"))).toEqual(["qa"]); // Dev is already here
    expect(btns[0]).toHaveAttribute("aria-label", "Add QA to this room");
    fireEvent.click(btns[0]!);
    await waitFor(() => expect(onAdd).toHaveBeenCalledWith("qa"));
    expect(screen.queryByTestId("manager-add-error")).toBeNull();
  });
  it("shows nothing when every managed agent is already in the room", () => {
    draw(vi.fn(), [{ id: "dev", name: "Dev" }]);
    expect(screen.queryByTestId("manager-add")).toBeNull();
  });
  it("names who can't message the agent yet when the server refuses", async () => {
    draw(vi.fn(async () => { throw new ApiError(403, "room_members_not_granted", undefined, undefined, undefined, { members: ["Kim"] }); }));
    fireEvent.click(screen.getByTestId("manager-add-agent"));
    expect(await screen.findByTestId("manager-add-error")).toHaveTextContent("Kim can't message QA yet, so only the owner can add it here.");
  });
  it("words every refusal here, never the server's text", () => {
    const e = (status: number, code?: string, members?: string[]) => new ApiError(status, code, undefined, undefined, undefined, members ? { members } : undefined);
    expect(managerAddErrorText(e(403, "room_members_not_granted", ["A", "B", "C", "D", "E", "F", "G"]), "QA")).toBe("A, B, C, D, E and 2 more can't message QA yet, so only the owner can add it here.");
    expect(managerAddErrorText(e(403, "room_members_not_granted", []), "QA")).toBe("Someone in this room can't message QA yet, so only the owner can add it here.");
    expect(managerAddErrorText(e(403, "cannot_send"), "QA")).toBe("You can only read this room, so you can't add agents to it.");
    expect(managerAddErrorText(e(409, "archived"), "QA")).toBe("This room is archived.");
    expect(managerAddErrorText(e(409, "room_shared"), "QA")).toBe("This room is shared with another Orcie, so only the owner can add agents to it.");
    expect(managerAddErrorText(e(404), "QA")).toBe("You can't add QA here.");
    expect(managerAddErrorText(new Error("x"), "QA")).toBe("Could not add it. Try again.");
  });
  it("api: reads the members' names from the 403 and the managed list from GET /api/org", async () => {
    const replies = [
      { status: 200, body: { personId: "p_pat", displayName: "Pat", role: "member", secondFactorPassed: true, csrfToken: "tok" } },
      { status: 200, body: { agents: [{ id: "dev", name: "Dev", role: "", team: "", manager: "" }, { id: "../x", name: "bad" }] } },
      { status: 403, body: { error: "some members can't DM it", code: "room_members_not_granted", members: ["Kim", 7, "K".repeat(200)] } },
    ];
    const calls: { url: string; init: RequestInit }[] = [];
    const f = vi.fn(async (u: unknown, init?: RequestInit) => { calls.push({ url: String(u), init: init ?? {} }); const r = replies.shift()!; return new Response(JSON.stringify(r.body), { status: r.status, headers: { "Content-Type": "application/json" } }); });
    const api = new Api({ fetch: f as unknown as typeof fetch });
    await api.session();
    expect(await api.managedAgents()).toEqual([{ id: "dev", name: "Dev" }]);
    const err = await api.managerAddAgent("r1", "qa").catch((x: unknown) => x);
    expect(calls[2]!.url).toBe("/api/rooms/r1/agents");
    expect(JSON.parse(String(calls[2]!.init.body))).toEqual({ agentId: "qa" });
    expect((err as ApiError).code).toBe("room_members_not_granted");
    expect((err as ApiError).extra?.members).toEqual(["Kim", "K".repeat(80)]);
  });
  it("a read-only member gets no Add list; neither does the owner or a member who manages nobody (QA)", () => {
    expect(managerAddOffered(true, ["dev"], true)).toBe(true);
    expect(managerAddOffered(true, ["dev"], undefined)).toBe(true); // not known yet: the server's cannot_send still answers
    expect(managerAddOffered(true, ["dev"], false)).toBe(false);
    expect(managerAddOffered(false, ["dev"], true)).toBe(false);
    expect(managerAddOffered(true, [], true)).toBe(false);
  });
  it("leaves out agents already in the room by id, not by a name another agent might share (QA)", () => {
    const managed = [{ id: "dev", name: "Dev" }, { id: "dev2", name: "Dev" }];
    expect(notInRoom(managed, [{ name: "Dev", id: "dev" }]).map((a) => a.id)).toEqual(["dev2"]);
    expect(notInRoom(managed, [{ name: "Dev" }]).map((a) => a.id)).toEqual([]); // an older server sends no ids: by name
  });
  it("a member's footer counts the agents shared with them, never 'No agents yet' (commander)", () => {
    expect(memberFooter(2, true)).toBe("2 agents shared with you");
    expect(memberFooter(1, true)).toBe("1 agent shared with you");
    expect(memberFooter(0, true)).toBe("No agents shared with you yet");
    expect(memberFooter(2, false)).toBe("Reconnecting…");
  });
});
