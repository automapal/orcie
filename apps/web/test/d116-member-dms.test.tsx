// D116 on the page: the owner lets a member DM chosen agents (People, invites, links), with the owner's warning line;
// a member's DMs show under Agents for them and under "Member chats" for the owners.
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { Invites } from "../src/Invites";
import { PeoplePage } from "../src/PeoplePage";
import { Sidebar } from "../src/Sidebar";
import type { Api } from "../src/api";
import type { ConversationView, PersonView } from "../src/contract";

const when = (ms: number) => new Date(Date.now() + ms).toISOString();
const agents = [{ id: "a1", name: "Alvin" }, { id: "a2", name: "Bea" }];

describe("D116: granting agents", () => {
  it("an invite can let them DM Alvin; the warning line shows once an agent is ticked", async () => {
    const createInvite = vi.fn(async () => ({ id: "dd44dd44dd44dd44", email: "a@x.test", status: "open", createdAt: when(0), expiresAt: when(86_400_000) }));
    render(<Invites api={{ invites: vi.fn(async () => []), createInvite, firstOwner: true } as unknown as Api} rooms={[]} onSignedOut={() => undefined} agents={agents} />);
    fireEvent.click(await screen.findByTestId("invite-new"));
    expect(screen.queryByTestId("access-agent-note")).toBeNull();
    fireEvent.click(screen.getAllByTestId("access-agent")[0]!);
    expect(screen.getByTestId("access-agent-note")).toHaveTextContent("people you let DM it can ask about them");
    expect(screen.queryByTestId("access-nothing")).toBeNull();
    fireEvent.change(screen.getByTestId("invite-email"), { target: { value: "a@x.test" } });
    fireEvent.click(screen.getByTestId("invite-create"));
    await waitFor(() => expect(createInvite).toHaveBeenCalledWith({ email: "a@x.test", role: "member", canSend: true, rooms: [], agents: ["a1"] }));
  });
  it("Edit access starts from the member's agents and sends the new list", async () => {
    const setAccess = vi.fn(async () => undefined);
    const p = { id: "m1", displayName: "Ann", email: "ann@x.test", state: "approved", role: "member", canSend: true, createdAt: when(0), googleLinked: true, grants: { rooms: [], agents: ["a2"] } } as unknown as PersonView;
    render(<PeoplePage api={{ people: vi.fn(async () => [p]), sessions: vi.fn(async () => []), invites: vi.fn(async () => []), setAccess } as unknown as Api} onSignedOut={() => undefined} rooms={[]} agents={agents} />);
    fireEvent.click(await screen.findByTestId("person-edit-access"));
    const form = screen.getByTestId("edit-access-form");
    const boxes = within(form).getAllByTestId("access-agent") as HTMLInputElement[];
    expect(boxes.map((b) => b.checked)).toEqual([false, true]);
    fireEvent.click(boxes[0]!);
    fireEvent.click(within(form).getByTestId("edit-access-save"));
    await waitFor(() => expect(setAccess).toHaveBeenCalledWith("m1", { role: "member", canSend: true, rooms: [], agents: ["a2", "a1"] }));
  });
});

describe("D116: member DMs in the sidebar", () => {
  const conv = (id: string, kind: string, title: string, extra: Record<string, unknown> = {}) => ({ id, kind, title, unread: 0, ...extra }) as unknown as ConversationView;
  it("a member sees their DMs under Agents", () => {
    render(<Sidebar conversations={[conv("r1", "room", "Team"), conv("dm-a1-m-x", "member-dm", "Alvin")]} selectedId={undefined} onSelect={() => undefined} memberView />);
    expect(within(screen.getByTestId("section-member-direct")).getByText("Alvin")).toBeInTheDocument();
  });
  it("the owners see them under Member chats, named by member when the server sends it", () => {
    render(<Sidebar conversations={[conv("dm-a1-m-x", "member-dm", "Alvin", { member: { name: "Ann" } })]} selectedId={undefined} onSelect={() => undefined} />);
    const sec = screen.getByTestId("section-member-chats");
    expect(within(sec).getByText("Alvin")).toBeInTheDocument();
    expect(within(sec).getByTestId("member-dm-tag")).toHaveTextContent("Ann");
  });
  it("no member DMs: no section", () => {
    render(<Sidebar conversations={[conv("r1", "room", "Team")]} selectedId={undefined} onSelect={() => undefined} />);
    expect(screen.queryByTestId("section-member-chats")).toBeNull();
  });
});
