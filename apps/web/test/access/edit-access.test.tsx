import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { Api } from "../../src/api";
import { PeoplePage } from "../../src/PeoplePage";
import type { PersonView } from "../../src/contract";

const person = (id: string, over: Partial<PersonView> = {}): PersonView => ({ id, displayName: id, email: `${id}@example.com`, state: "approved", role: "member", createdAt: "2026-12-04T10:00:00Z", googleLinked: true, ...over } as PersonView);
const rooms = [{ id: "r1", title: "#General" }, { id: "r2", title: "#Design" }, { id: "r3", title: "#Empty" }];

function mount(people: PersonView[], setAccess = vi.fn(async () => undefined)) {
  const api = { people: vi.fn(async () => people), sessions: vi.fn(async () => []), invites: vi.fn(async () => []), setAccess } as unknown as Api;
  render(<PeoplePage api={api} onSignedOut={() => undefined} rooms={rooms} />);
  return { api, setAccess };
}

describe("People: scope line and Edit access", () => {
  it("shows each person's scope by names, none for the owner, and no Edit access on the owner or a pending person", async () => {
    mount([person("owner", { role: "owner" }), person("mia", { canSend: true, grants: { rooms: ["r1", "r2"], agents: ["a1", "a3"] } }), person("pen", { state: "pending" })]);
    const rows = await screen.findAllByTestId("person-row");
    expect(within(rows[1]!).getByTestId("person-scope")).toHaveTextContent("#General, #Design · can post");
    expect(rows[0]!.querySelector("[data-testid=person-scope]")).toBeNull();
    expect(rows[0]!.querySelector("[data-testid=person-edit-access]")).toBeNull();
    expect(rows[2]!.querySelector("[data-testid=person-edit-access]")).toBeNull();
    expect(within(rows[1]!).getByTestId("person-edit-access")).toBeInTheDocument();
  });
  it("opens prefilled, and Save sends role, canSend and rooms (no agents), then says Saved", async () => {
    const { setAccess } = mount([person("mia", { canSend: false, grants: { rooms: ["r1"], agents: ["a1"] } })]);
    fireEvent.click(await screen.findByTestId("person-edit-access"));
    const boxes = screen.getAllByTestId("access-room") as HTMLInputElement[];
    expect(boxes.map((b) => b.checked)).toEqual([true, false, false]);
    expect(screen.getByTestId("access-role-viewer")).toBeChecked();
    fireEvent.click(screen.getByTestId("access-role-member"));
    fireEvent.click(screen.getAllByTestId("access-room")[1]!);
    fireEvent.click(screen.getByTestId("edit-access-save"));
    await waitFor(() => expect(setAccess).toHaveBeenCalledWith("mia", { role: "member", canSend: true, rooms: ["r1", "r2"] }));
    expect(await screen.findByTestId("person-saved")).toHaveTextContent("Saved");
  });
  it("D88: there is no agent list in the picker, and no agent count in the scope line", async () => {
    mount([person("mia", { canSend: true, grants: { rooms: ["r1"], agents: ["a1"] } })]);
    expect(await screen.findByTestId("person-scope")).not.toHaveTextContent(/agent/i);
    fireEvent.click(screen.getByTestId("person-edit-access"));
    expect(screen.queryAllByTestId("access-agent")).toHaveLength(0);
    expect(screen.queryByText(/Agents they can/)).toBeNull();
  });
  it("a refused save shows an error and keeps the form open", async () => {
    const { ApiError } = await import("../../src/api");
    mount([person("mia", { canSend: true, grants: { rooms: [], agents: [] } })], vi.fn(async () => { throw new ApiError(403, "forbidden"); }) as never);
    fireEvent.click(await screen.findByTestId("person-edit-access"));
    fireEvent.click(screen.getByTestId("edit-access-save"));
    expect(await screen.findByTestId("people-error")).toBeInTheDocument();
    expect(screen.getByTestId("edit-access-form")).toBeInTheDocument();
  });
  it("a room with no agents gets no won't-answer line, and neither a row note", async () => {
    mount([person("mia", { canSend: true, grants: { rooms: ["r3"], agents: [] } })]);
    fireEvent.click(await screen.findByTestId("person-edit-access"));
    expect(screen.queryByTestId("person-silent-room")).toBeNull();
    expect(screen.queryByTestId("access-silent-room"), "already ticked").toBeNull();
    fireEvent.click(screen.getAllByTestId("access-room")[2]!);
    expect(screen.queryByTestId("access-silent-room")).toBeNull();
    fireEvent.click(screen.getAllByTestId("access-room")[2]!);
    expect(screen.queryByTestId("access-silent-room")).toBeNull();
  });
  it("leaving a member who cannot post read only keeps them a member", async () => {
    const { setAccess } = mount([person("mia", { role: "member", canSend: false, grants: { rooms: ["r1"], agents: ["a1"] } })]);
    fireEvent.click(await screen.findByTestId("person-edit-access"));
    fireEvent.click(screen.getByTestId("edit-access-save"));
    await waitFor(() => expect(setAccess).toHaveBeenCalledWith("mia", { role: "member", canSend: false, rooms: ["r1"] }));
  });
  it("while the form is open the row's other buttons are out of the way, and come back after Cancel", async () => {
    mount([person("mia", { canSend: true, grants: { rooms: [], agents: [] } })]);
    fireEvent.click(await screen.findByTestId("person-edit-access"));
    expect(screen.queryByTestId("person-disable")).toBeNull();
    expect(screen.queryByTestId("person-edit-access")).toBeNull();
    fireEvent.click(screen.getByTestId("edit-access-cancel"));
    expect(screen.getByTestId("person-disable")).toBeInTheDocument();
  });
});
