// Commander's find on #115: a laid-off agent's DM (history kept, spec 02.4) still showed under Agents like a live agent. Once
// the agent list has loaded, a DM with no agent behind it goes to "Former agents", collapsed until opened.
import { fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { Sidebar } from "../../src/Sidebar";

const dm = (id: string, title: string) => ({ id, kind: "owner-dm", title, unread: 0, lastSeq: 1, lastMessageAt: null }) as never;
const list = [dm("dm-ada", "Ada"), dm("dm-old", "Oldie"), dm("dm-gone", "Gone")];
const agents = [{ id: "a1", name: "Ada", status: "idle", dmId: "dm-ada" }] as never;

afterEach(() => localStorage.clear());

describe("former agents", () => {
  it("lists only live agents under Agents, and the laid-off ones under a collapsed Former agents", () => {
    render(<Sidebar conversations={list} selectedId={undefined} onSelect={() => undefined} agents={agents} agentsLoaded />);
    expect(within(screen.getByTestId("section-direct")).getAllByTestId("conversation-item").map((e) => e.querySelector(".title")?.textContent)).toEqual(["Ada"]);
    const former = screen.getByTestId("section-former");
    expect(within(former).queryAllByTestId("conversation-item")).toHaveLength(0);
    fireEvent.click(screen.getByTestId("toggle-section-former"));
    expect(within(former).getAllByTestId("conversation-item").map((e) => e.querySelector(".title")?.textContent)).toEqual(["Oldie", "Gone"]);
    expect(screen.getByTestId("sidebar-footer")).toHaveTextContent("1 agent");
  });
  it("moves nothing before the agent list has loaded, and shows no Former section when there are none", () => {
    const { unmount } = render(<Sidebar conversations={list} selectedId={undefined} onSelect={() => undefined} agents={[] as never} />);
    expect(within(screen.getByTestId("section-direct")).getAllByTestId("conversation-item")).toHaveLength(3);
    expect(screen.queryByTestId("section-former")).toBeNull();
    unmount();
    render(<Sidebar conversations={[list[0]!]} selectedId={undefined} onSelect={() => undefined} agents={agents} agentsLoaded />);
    expect(screen.queryByTestId("section-former")).toBeNull();
  });
});

describe("former agents with unread messages", () => {
  it("start open, so every unread badge is on screen", () => {
    const withUnread = [dm("dm-ada", "Ada"), { ...(dm("dm-old", "Oldie") as object), unread: 2 } as never];
    render(<Sidebar conversations={withUnread} selectedId={undefined} onSelect={() => undefined} agents={agents} agentsLoaded />);
    expect(within(screen.getByTestId("section-former")).getAllByTestId("conversation-item")).toHaveLength(1);
  });
});
