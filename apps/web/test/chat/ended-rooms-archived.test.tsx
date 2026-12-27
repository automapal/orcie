// #1537 [automapal-orcie-fe-2]: owner: a room that has ended (a shared room whose mirror ended) goes under "Archived (N)",
// not with the live rooms. A search still finds it, and its unread doesn't add to the live total.
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { Sidebar } from "../../src/Sidebar";
import { inArchivedList, isEndedRoom, unarchived } from "../../src/archived";
import { setLocale } from "../../src/i18n";

afterEach(() => { act(() => setLocale("en")); localStorage.clear(); });
const room = (id: string, title: string, extra: Record<string, unknown> = {}) =>
  ({ id, kind: "room", title, unread: 0, lastSeq: 0, lastMessageAt: null, memberIds: [], lastPreview: "", ...extra }) as never;
const mirror = (state: "active" | "ended") => ({ hostOrg: "Acme", state, agents: [], ...(state === "ended" ? { ended: "room_ended" } : {}) });
const rooms = [
  room("r_live", "General", { unread: 2 }),
  room("r_mirror", "Shared live", { mirror: mirror("active") }),
  room("r_ended", "User feedback", { mirror: mirror("ended"), unread: 5 }),
  room("r_arch", "Old project", { archived: true }),
];
const base = { selectedId: undefined as string | undefined, onSelect: () => undefined, onSignOut: () => undefined, conversations: rooms, agents: [] as never, agentsLoaded: true };

describe("ended rooms are archived", () => {
  it("the helpers: an ended mirror goes in the Archived list, an active one doesn't; the switcher still finds it", () => {
    expect(isEndedRoom(rooms[2]!)).toBe(true);
    expect(isEndedRoom(rooms[1]!)).toBe(false);
    expect(isEndedRoom(rooms[0]!)).toBe(false);
    expect(rooms.filter(inArchivedList).map((c) => (c as { id: string }).id)).toEqual(["r_ended", "r_arch"]);
    expect(unarchived(rooms).map((c) => (c as { id: string }).id)).toEqual(["r_live", "r_mirror", "r_ended"]);
  });
  it("the owner's sidebar lists it under Archived (N), not with the live rooms, and its unread isn't in the total", () => {
    render(<Sidebar {...base} />);
    const sec = screen.getByTestId("section-rooms");
    expect(sec).toHaveTextContent("General");
    expect(sec).toHaveTextContent("Shared live");
    expect(within(sec).queryByText("User feedback")).toBeNull();
    const toggle = screen.getByTestId("archived-toggle");
    expect(toggle).toHaveTextContent("Archived (2)");
    fireEvent.click(toggle);
    expect(screen.getByTestId("archived-list")).toHaveTextContent("User feedback");
    expect(screen.getByTestId("unread-total")).toHaveTextContent("2");
  });
  it("a search finds it in the Archived list, which opens by itself", () => {
    render(<Sidebar {...base} />);
    expect(screen.queryByTestId("archived-list")).toBeNull();
    fireEvent.change(screen.getByTestId("sidebar-search"), { target: { value: "feedback" } });
    expect(screen.getByTestId("archived-list")).toHaveTextContent("User feedback");
    expect(screen.getByTestId("archived-toggle")).toHaveTextContent("Archived (1)");
    expect(screen.getByTestId("sidebar-search-status")).toHaveTextContent("");
  });
});
