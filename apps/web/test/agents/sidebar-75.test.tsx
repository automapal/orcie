// Commander's #75 findings in the sidebar: the phone's "Get started" row, and no "HR" tag beside an agent already named HR.
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { Sidebar } from "../../src/Sidebar";

const hrDm = { id: "dm_hr", kind: "owner-dm", title: "HR", unread: 0, lastSeq: 0, lastMessageAt: null, memberIds: ["a_hr"], lastPreview: "" } as never;
const base = { selectedId: undefined, onSelect: () => undefined, onSignOut: () => undefined, conversations: [hrDm], hrDmId: "dm_hr",
  agents: [{ id: "a_hr", name: "HR", dmId: "dm_hr", status: "idle" }] as never, agentsLoaded: true };

describe("sidebar, #75 findings", () => {
  it("shows Get started with its count until every step is done, and opens the checklist", () => {
    const onOpen = vi.fn();
    const { rerender } = render(<Sidebar {...base} getStarted={{ done: 1, total: 4, onOpen }} />);
    const row = screen.getByTestId("gs-phone");
    expect(row).toHaveTextContent("Get started (1/4)");
    expect(row.closest("li")).toHaveClass("phone-only");
    fireEvent.click(row);
    expect(onOpen).toHaveBeenCalled();
    rerender(<Sidebar {...base} getStarted={{ done: 4, total: 4, onOpen }} />);
    expect(screen.queryByTestId("gs-phone")).toBeNull();
  });
  it("doesn't put an HR tag beside an agent named HR", () => {
    render(<Sidebar {...base} />);
    expect(screen.getByTestId("conversation-item").querySelector(".tag")).toBeNull();
  });
});
