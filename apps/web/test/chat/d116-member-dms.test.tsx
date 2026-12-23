// D116 on the page: the owner lets a member DM chosen agents (People, invites, links), with the owner's warning line;
// a member's DMs show under Agents for them and under "Member chats" for the owners.
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { Invites } from "../../src/Invites";
import { PeoplePage } from "../../src/PeoplePage";
import { Sidebar } from "../../src/Sidebar";
import type { Api } from "../../src/api";
import type { ConversationView, PersonView } from "../../src/contract";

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
    fireEvent.click(screen.getAllByTestId("access-agent")[1]!);
    expect(screen.getByTestId("access-agent-note")).toHaveTextContent("These agents know your chats with them");
    fireEvent.click(screen.getAllByTestId("access-agent")[1]!);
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

describe("D116: the daily cap on Edit access", () => {
  const member = (extra: Record<string, unknown> = {}) => ({ id: "m1", displayName: "Ann", email: "ann@x.test", state: "approved", role: "member", canSend: true, createdAt: when(0), googleLinked: true, grants: { rooms: [], agents: ["a2"] }, ...extra }) as unknown as PersonView;
  const open = async (p: PersonView, setDmCap = vi.fn(async (_id: string, n: number | null) => n ?? 50)) => {
    const setAccess = vi.fn(async () => undefined);
    render(<PeoplePage api={{ people: vi.fn(async () => [p]), sessions: vi.fn(async () => []), invites: vi.fn(async () => []), setAccess, setDmCap } as unknown as Api} onSignedOut={() => undefined} rooms={[]} agents={agents} />);
    fireEvent.click(await screen.findByTestId("person-edit-access"));
    return { form: screen.getByTestId("edit-access-form"), setAccess, setDmCap };
  };
  it("shows only with an agent ticked; empty means the default and sends nothing", async () => {
    const { form, setAccess, setDmCap } = await open(member());
    const cap = within(form).getByTestId("edit-access-dm-cap") as HTMLInputElement;
    expect(cap.value).toBe("");
    expect(cap.placeholder).toBe("50");
    fireEvent.click(within(form).getByTestId("edit-access-save"));
    await waitFor(() => expect(setAccess).toHaveBeenCalled());
    expect(setDmCap).not.toHaveBeenCalled();
    fireEvent.click(await screen.findByTestId("person-edit-access"));
    fireEvent.click(within(screen.getByTestId("edit-access-form")).getAllByTestId("access-agent")[1]!);
    expect(screen.queryByTestId("edit-access-dm-cap")).toBeNull();
  });
  it("a bad number blocks Save; a good one is sent after the access", async () => {
    const { form, setAccess, setDmCap } = await open(member());
    const cap = within(form).getByTestId("edit-access-dm-cap");
    fireEvent.change(cap, { target: { value: "0" } });
    expect(within(form).getByTestId("edit-access-dm-cap-note")).toHaveTextContent("whole number from 1 to 1000");
    expect(within(form).getByTestId("edit-access-save")).toBeDisabled();
    fireEvent.change(cap, { target: { value: "20" } });
    fireEvent.click(within(form).getByTestId("edit-access-save"));
    await waitFor(() => expect(setDmCap).toHaveBeenCalledWith("m1", 20));
    expect(setAccess.mock.invocationCallOrder[0]!).toBeLessThan(setDmCap.mock.invocationCallOrder[0]!);
  });
  it("starts from the row's cap when the server sends one; clearing it goes back to the default", async () => {
    const { form, setDmCap } = await open(member({ dmCap: 12 }));
    const cap = within(form).getByTestId("edit-access-dm-cap") as HTMLInputElement;
    expect(cap.value).toBe("12");
    fireEvent.change(cap, { target: { value: "" } });
    fireEvent.click(within(form).getByTestId("edit-access-save"));
    await waitFor(() => expect(setDmCap).toHaveBeenCalledWith("m1", null));
  });
});

describe("D116: member DMs in the sidebar", () => {
  const conv = (id: string, kind: string, title: string, extra: Record<string, unknown> = {}) => ({ id, kind, title, unread: 0, ...extra }) as unknown as ConversationView;
  it("a member sees their DMs under Agents", () => {
    render(<Sidebar conversations={[conv("r1", "room", "Team"), conv("dm-a1-m-x", "member-dm", "Alvin")]} selectedId={undefined} onSelect={() => undefined} memberView />);
    expect(within(screen.getByTestId("section-member-direct")).getByText("Alvin")).toBeInTheDocument();
    // One "Agents" heading: the owner's (always empty for a member) goes once they have DMs of their own.
    expect(screen.queryByTestId("section-direct")).toBeNull();
  });
  it("a member with no DMs still sees the empty Agents line", () => {
    render(<Sidebar conversations={[conv("r1", "room", "Team")]} selectedId={undefined} onSelect={() => undefined} memberView />);
    expect(screen.getByTestId("section-direct")).toHaveTextContent("No agents shared with you yet.");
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

describe("D116: which agents a member may be let DM", () => {
  it("leaves out HR and host agents", async () => {
    const { grantableAgents } = await import("../../src/GrantsPicker");
    expect(grantableAgents([
      { id: "hr", name: "HR", role: "hr", providerId: "claude" },
      { id: "a1", name: "Alvin", role: "worker", providerId: "claude" },
      { id: "h1", name: "Site", role: "worker", providerId: "host", host: { folder: "/srv/a", state: "running" } },
      { id: "h2", name: "Odd", providerId: "claude", host: { folder: "/srv/b", state: "stopped" } },
    ])).toEqual([{ id: "a1", name: "Alvin" }]);
  });
});

describe("D116: the member's line names one owner or several", () => {
  it("owners once there are two or more", async () => {
    const { memberDmOwnersLine } = await import("../../src/Sidebar");
    expect(memberDmOwnersLine(undefined)).toBe("The owner of this Orcie can read this chat.");
    expect(memberDmOwnersLine(1)).toBe("The owner of this Orcie can read this chat.");
    expect(memberDmOwnersLine(2)).toBe("The owners of this Orcie can read this chat.");
    expect(memberDmOwnersLine("2")).toBe("The owner of this Orcie can read this chat.");
    expect(memberDmOwnersLine(undefined, true)).toBe("The owners of this Orcie can read this chat.");
    expect(memberDmOwnersLine(undefined, "true")).toBe("The owner of this Orcie can read this chat.");
  });
});
