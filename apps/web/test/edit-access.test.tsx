import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { Api } from "../src/api";
import { PeoplePage } from "../src/PeoplePage";
import type { PersonView } from "../src/contract";

const person = (id: string, over: Partial<PersonView> = {}): PersonView => ({ id, displayName: id, email: `${id}@example.com`, state: "approved", role: "member", createdAt: "2026-12-04T10:00:00Z", googleLinked: true, ...over } as PersonView);
const rooms = [{ id: "r1", title: "#General", agentIds: ["a1", "a2"] }, { id: "r2", title: "#Design", agentIds: ["a3"] }, { id: "r3", title: "#Empty", agentIds: [] }];
const agents = [{ id: "a1", name: "Ann" }, { id: "a2", name: "Bob" }, { id: "a3", name: "Cy" }];

function mount(people: PersonView[], setAccess = vi.fn(async () => undefined)) {
  const api = { people: vi.fn(async () => people), sessions: vi.fn(async () => []), invites: vi.fn(async () => []), setAccess } as unknown as Api;
  render(<PeoplePage api={api} onSignedOut={() => undefined} rooms={rooms} agents={agents} />);
  return { api, setAccess };
}

describe("People: scope line and Edit access", () => {
  it("shows each person's scope by names, none for the owner, and no Edit access on the owner or a pending person", async () => {
    mount([person("owner", { role: "owner" }), person("mia", { canSend: true, grants: { rooms: ["r1", "r2"], agents: ["a1", "a3"] } }), person("pen", { state: "pending" })]);
    const rows = await screen.findAllByTestId("person-row");
    expect(within(rows[1]!).getByTestId("person-scope")).toHaveTextContent("#General, #Design · DMs 2 agents · can post");
    expect(rows[0]!.querySelector("[data-testid=person-scope]")).toBeNull();
    expect(rows[0]!.querySelector("[data-testid=person-edit-access]")).toBeNull();
    expect(rows[2]!.querySelector("[data-testid=person-edit-access]")).toBeNull();
    expect(within(rows[1]!).getByTestId("person-edit-access")).toBeInTheDocument();
  });
  it("opens prefilled, and Save sends role, canSend, rooms and agents, then says Saved", async () => {
    const { setAccess } = mount([person("mia", { canSend: false, grants: { rooms: ["r1"], agents: ["a1"] } })]);
    fireEvent.click(await screen.findByTestId("person-edit-access"));
    const boxes = screen.getAllByTestId("access-room") as HTMLInputElement[];
    expect(boxes.map((b) => b.checked)).toEqual([true, false, false]);
    expect(screen.getByTestId("access-role-viewer")).toBeChecked();
    fireEvent.click(screen.getByTestId("access-role-member"));
    fireEvent.click(screen.getAllByTestId("access-room")[1]!);
    fireEvent.click(screen.getByTestId("edit-access-save"));
    await waitFor(() => expect(setAccess).toHaveBeenCalledWith("mia", { role: "member", canSend: true, rooms: ["r1", "r2"], agents: ["a1"] }));
    expect(await screen.findByTestId("person-saved")).toHaveTextContent("Saved");
  });
  it("D88: ticking a room does not tick agents, and no won't-answer line appears; the agents list is for DMs", async () => {
    mount([person("mia", { canSend: true, grants: { rooms: [], agents: [] } })]);
    fireEvent.click(await screen.findByTestId("person-edit-access"));
    expect(screen.getByText("Agents they can DM")).toBeInTheDocument();
    fireEvent.click(screen.getAllByTestId("access-room")[0]!);
    expect((screen.getAllByTestId("access-agent") as HTMLInputElement[]).map((b) => b.checked)).toEqual([false, false, false]);
    expect(screen.queryByTestId("access-silent-room")).toBeNull();
    expect(screen.queryByTestId("person-silent-room")).toBeNull();
  });
  it("a refused save shows an error and keeps the form open", async () => {
    const { ApiError } = await import("../src/api");
    mount([person("mia", { canSend: true, grants: { rooms: [], agents: [] } })], vi.fn(async () => { throw new ApiError(403, "forbidden"); }) as never);
    fireEvent.click(await screen.findByTestId("person-edit-access"));
    fireEvent.click(screen.getByTestId("edit-access-save"));
    expect(await screen.findByTestId("people-error")).toBeInTheDocument();
    expect(screen.getByTestId("edit-access-form")).toBeInTheDocument();
  });
  it("leaving a member who cannot post read only keeps them a member", async () => {
    const { setAccess } = mount([person("mia", { role: "member", canSend: false, grants: { rooms: ["r1"], agents: ["a1"] } })]);
    fireEvent.click(await screen.findByTestId("person-edit-access"));
    fireEvent.click(screen.getByTestId("edit-access-save"));
    await waitFor(() => expect(setAccess).toHaveBeenCalledWith("mia", { role: "member", canSend: false, rooms: ["r1"], agents: ["a1"] }));
  });
  it("while the form is open the row's other buttons are out of the way, and come back after Cancel", async () => {
    mount([person("mia", { canSend: true, grants: { rooms: [], agents: [] } })]);
    fireEvent.click(await screen.findByTestId("person-edit-access"));
    expect(screen.queryByTestId("person-disable")).toBeNull();
    expect(screen.queryByTestId("person-edit-access")).toBeNull();
    fireEvent.click(screen.getByTestId("edit-access-cancel"));
    expect(screen.getByTestId("person-disable")).toBeInTheDocument();
  });
  it("opening the editor clears a Turn off confirmation, so Cancel does not bring it back (QA nit)", async () => {
    mount([person("mia", { canSend: true, grants: { rooms: [], agents: [] } })]);
    fireEvent.click(await screen.findByTestId("person-disable"));
    expect(screen.getByTestId("person-disable-confirm")).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("person-edit-access"));
    fireEvent.click(screen.getByTestId("edit-access-cancel"));
    expect(screen.queryByTestId("person-disable-confirm")).toBeNull();
  });
});
