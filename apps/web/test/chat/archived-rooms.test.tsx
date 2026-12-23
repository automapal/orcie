// Owner: "when a room is archived, it should not be visible." The sidebar lists only live rooms; the owner gets one folded
// "Archived (N)" link under Rooms that opens them; a member gets no such link. Author: automapal-frontend-dev.
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Sidebar } from "../../src/Sidebar";
import { isArchivedRoom, unarchived } from "../../src/archived";
import { setLocale } from "../../src/i18n";

afterEach(() => { act(() => setLocale("en")); localStorage.clear(); });
const room = (id: string, title: string, archived?: boolean) => ({ id, kind: "room", title, unread: 0, lastSeq: 0, lastMessageAt: null, memberIds: [], lastPreview: "", ...(archived === undefined ? {} : { archived }) }) as never;
const rooms = [room("r_live", "General"), room("r_old", "Old project", true), room("r_old2", "Q3 launch", true), room("r_f", "Not archived", false)];
const base = { selectedId: undefined as string | undefined, onSelect: () => undefined, onSignOut: () => undefined, conversations: rooms, agents: [] as never, agentsLoaded: true };

describe("archived rooms", () => {
  it("the helper: only a room with archived true", () => {
    expect(isArchivedRoom(rooms[1]!)).toBe(true);
    expect(isArchivedRoom(rooms[3]!)).toBe(false);
    expect(isArchivedRoom({ kind: "owner-dm", archived: true } as never)).toBe(false);
    expect(unarchived(rooms).map((c) => (c as { id: string }).id)).toEqual(["r_live", "r_f"]);
  });
  it("the owner's Rooms list leaves them out, with one folded Archived (N) link that opens them", () => {
    const onSelect = vi.fn();
    render(<Sidebar {...base} onSelect={onSelect} />);
    const sec = screen.getByTestId("section-rooms");
    expect(sec).toHaveTextContent("General");
    expect(sec).toHaveTextContent("Not archived");
    expect(screen.queryByTestId("archived-list")).toBeNull();
    expect(within(sec).queryByText("Old project")).toBeNull();
    const toggle = screen.getByTestId("archived-toggle");
    expect(toggle).toHaveTextContent("Archived (2)");
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(toggle);
    const list = screen.getByTestId("archived-list");
    expect(list).toHaveTextContent("Old project");
    fireEvent.click(within(list).getByText("Q3 launch"));
    expect(onSelect).toHaveBeenCalledWith(expect.objectContaining({ id: "r_old2" }));
  });
  it("opens by itself while an archived room is the one open; reads in Chinese", () => {
    act(() => setLocale("zh-CN"));
    render(<Sidebar {...base} selectedId="r_old" />);
    expect(screen.getByTestId("archived-toggle")).toHaveTextContent("已归档（2）");
    expect(screen.getByTestId("archived-list")).toHaveTextContent("Old project");
  });
  it("a member gets no archived link, and none when nothing is archived", () => {
    const { unmount } = render(<Sidebar {...base} memberView />);
    expect(screen.queryByTestId("archived-rooms")).toBeNull();
    expect(screen.queryByText("Old project")).toBeNull();
    unmount();
    render(<Sidebar {...base} conversations={[rooms[0]!]} />);
    expect(screen.queryByTestId("archived-rooms")).toBeNull();
  });
});
