import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { ApiError } from "../../src/api";
import { CreateRoomForm } from "../../src/CreateRoomForm";
import type { AgentView } from "../../src/contract";

const agent = (id: string, name: string): AgentView => ({ id, name, kind: "container", providerId: "fake", model: "m", status: "idle", workingIn: [], role: "worker", resources: { cpus: 1, memoryMb: 2048 }, dmId: `dm-${id}`, profile: { role: "", description: "", instructions: "" }, web: true, browser: false, org: { team: "", manager: "", responsibilities: "" } });

describe("CreateRoomForm", () => {
  const agents = [agent("a1", "Ann"), agent("b1", "Bob")];
  it("submits the title and the chosen agents", async () => {
    const onCreate = vi.fn(async () => undefined);
    render(<CreateRoomForm agents={agents} onCreate={onCreate} onCancel={() => undefined} />);
    fireEvent.change(screen.getByTestId("room-title"), { target: { value: "Team" } });
    fireEvent.click(screen.getByLabelText("Ann"));
    fireEvent.click(screen.getByTestId("room-create"));
    await waitFor(() => expect(onCreate).toHaveBeenCalledWith({ title: "Team", agentIds: ["a1"] }));
  });
  it("allows a room with no agents", async () => {
    const onCreate = vi.fn(async () => undefined);
    render(<CreateRoomForm agents={agents} onCreate={onCreate} onCancel={() => undefined} />);
    fireEvent.change(screen.getByTestId("room-title"), { target: { value: "Empty" } });
    fireEvent.click(screen.getByTestId("room-create"));
    await waitFor(() => expect(onCreate).toHaveBeenCalledWith({ title: "Empty", agentIds: [] }));
  });
  it("blocks an empty title and one over 60 characters", () => {
    render(<CreateRoomForm agents={agents} onCreate={async () => undefined} onCancel={() => undefined} />);
    expect(screen.getByTestId("room-create")).toBeDisabled();
    fireEvent.change(screen.getByTestId("room-title"), { target: { value: "x".repeat(61) } });
    expect(screen.getByTestId("room-create")).toBeDisabled();
  });
  it("renders agent names as plain text", () => {
    render(<CreateRoomForm agents={[agent("a1", "<b>x</b>")]} onCreate={async () => undefined} onCancel={() => undefined} />);
    expect(document.querySelector("form b")).toBeNull();
  });
  it("shows its own text when an agent was not found", async () => {
    const onCreate = vi.fn(async () => { throw new ApiError(404); });
    render(<CreateRoomForm agents={agents} onCreate={onCreate} onCancel={() => undefined} />);
    fireEvent.change(screen.getByTestId("room-title"), { target: { value: "Team" } });
    fireEvent.click(screen.getByTestId("room-create"));
    expect(await screen.findByTestId("form-error")).toHaveTextContent(/agent/i);
  });
});

// #463: the form opens only when the owner asks for it, so focus starts in the room's name.
describe("CreateRoomForm focus", () => {
  it("puts focus in the name field when it opens", () => {
    render(<CreateRoomForm agents={[agent("a1", "Ann")]} onCreate={async () => undefined} onCancel={() => undefined} />);
    expect(document.activeElement).toBe(screen.getByTestId("room-title"));
  });
});
