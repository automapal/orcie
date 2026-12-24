// #194 [automapal-orcie-frontend]: Home's empty sidebar. A search that finds nothing is said in a polite status (not only shown
// under each heading), in the chosen language; a member with no agent chats gets no empty "Agent chats" heading; the owner's
// empty sections still say what goes there.
import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { setLocale } from "../../src/i18n";
import { Sidebar } from "../../src/Sidebar";

type Props = Parameters<typeof Sidebar>[0];
const room = { id: "room-1", kind: "room", title: "Design", unread: 0, lastSeq: 0, lastMessageAt: null };
const mount = (extra: Partial<Props> = {}) =>
  render(<Sidebar {...({ conversations: [room], selectedId: undefined, onSelect: () => undefined, ...extra } as unknown as Props)} />);

afterEach(() => { setLocale("en"); });

describe("sidebar search status (#194)", () => {
  it("is empty until a search finds nothing, then says so; a match clears it", () => {
    mount();
    const status = screen.getByTestId("sidebar-search-status");
    expect(status).toHaveAttribute("role", "status");
    expect(status).toBeEmptyDOMElement();
    const search = screen.getByTestId("sidebar-search");
    fireEvent.change(search, { target: { value: "zzz" } });
    expect(status).toHaveTextContent("No matches");
    fireEvent.change(search, { target: { value: "des" } });
    expect(status).toBeEmptyDOMElement();
    fireEvent.change(search, { target: { value: "" } });
    expect(status).toBeEmptyDOMElement();
  });

  it("speaks zh-CN", () => {
    setLocale("zh-CN");
    mount();
    fireEvent.change(screen.getByTestId("sidebar-search"), { target: { value: "zzz" } });
    expect(screen.getByTestId("sidebar-search-status").textContent).not.toBe("");
    expect(screen.getByTestId("sidebar-search-status")).not.toHaveTextContent("No matches");
  });
});

describe("empty sections (#194)", () => {
  it("a member with no agent chats has no empty Agent chats section; the owner's says what goes there", () => {
    const { unmount } = mount({ memberView: true, conversations: [] } as Partial<Props>);
    expect(screen.queryByTestId("section-agent-chats")).toBeNull();
    expect(screen.getByTestId("section-rooms-empty")).toHaveTextContent("No rooms shared with you.");
    unmount();
    mount({ conversations: [] } as Partial<Props>);
    expect(screen.getByTestId("section-agent-chats-empty")).toHaveTextContent("When agents message each other");
  });
});
