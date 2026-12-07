import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { ChatHeader } from "../src/ChatHeader";

const base = { id: "r1", kind: "room", title: "General", memberIds: ["a1", "a2"] };
const members = [{ id: "a1", name: "Ann", status: "idle" }, { id: "a2", name: "Bob", status: "idle" }];
const ownerHeader = (over: Record<string, unknown> = {}) => render(
  <ChatHeader conversation={base as never} members={members} working={false} isOwner agentModes={{ a1: "answers", a2: "listens" }} onSetMode={async () => undefined} {...over} />);

describe("D88: the owner's per-room agent mode", () => {
  it("shows each agent's mode and a switch, and 'listens only' for a listener", () => {
    ownerHeader();
    const toggles = screen.getAllByTestId("agent-mode-toggle");
    expect(toggles.map((t) => t.textContent)).toEqual(["Listen only", "Let it answer"]);
    expect(screen.getAllByTestId("agent-mode")).toHaveLength(1);
    expect(screen.getByTestId("agent-mode")).toHaveTextContent("Listens only: reads this room, replies only when you @mention it");
  });
  it("tapping the switch asks for the other mode for that agent", async () => {
    const onSetMode = vi.fn(async () => undefined);
    ownerHeader({ onSetMode });
    fireEvent.click(screen.getAllByTestId("agent-mode-toggle")[0]!);
    await waitFor(() => expect(onSetMode).toHaveBeenCalledWith("a1", "listens"));
    fireEvent.click(screen.getAllByTestId("agent-mode-toggle")[1]!);
    await waitFor(() => expect(onSetMode).toHaveBeenCalledWith("a2", "answers"));
  });
  it("a refused change says so", async () => {
    ownerHeader({ onSetMode: async () => { throw new Error("no"); } });
    fireEvent.click(screen.getAllByTestId("agent-mode-toggle")[0]!);
    expect(await screen.findByTestId("agent-mode-error")).toBeInTheDocument();
  });
  it("a member (no switch given) never sees the switch", () => {
    render(<ChatHeader conversation={base as never} members={[]} working={false} roster={{ people: [{ name: "Mia", you: true }], agents: [{ name: "Ann", mode: "answers" }, { name: "Bob", mode: "listens" }] }} />);
    expect(screen.queryByTestId("agent-mode-toggle")).toBeNull();
    expect(screen.getByTestId("roster")).toHaveTextContent("Listens only: replies only to the owner's @mention");
    expect(document.body.textContent).not.toContain("when you @mention it");
  });
  it("the roster shows 'listens only' to everyone and says who answers", () => {
    render(<ChatHeader conversation={base as never} members={[]} working={false} roster={{ people: [{ name: "Mia", you: true }], agents: [{ name: "Ann", mode: "answers" }, { name: "Bob", mode: "listens" }] }} />);
    expect(screen.getByText("Ann answers you")).toBeInTheDocument();
    const rows = screen.getAllByTestId("roster-agent");
    expect(rows[1]).toHaveAttribute("data-mode", "listens");
    expect(rows[1]).toHaveTextContent("Listens only: replies only to the owner's @mention");
    expect(document.body.textContent).not.toMatch(/doesn't answer|elsewhere/);
  });
  it("an agent with no mode counts as answering (an older server)", () => {
    render(<ChatHeader conversation={base as never} members={[]} working={false} roster={{ people: [{ name: "Mia", you: true }], agents: [{ name: "Ann" }] }} />);
    expect(screen.getByText("Ann answers you")).toBeInTheDocument();
  });
});
