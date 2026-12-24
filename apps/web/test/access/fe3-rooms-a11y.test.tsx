// Rooms a11y [automapal-orcie-fe-3]: the room header's member list, in English and Chinese. Its summary is named by the words it
// shows (label-in-name), Escape closes it onto the summary, each Profile button names its member, a working member says so to a
// screen reader, the status dot is never an English-only label, and the profile editor takes focus when it opens.
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { ChatHeader } from "../../src/ChatHeader";
import { EditProfileForm } from "../../src/EditProfileForm";
import { setLocale } from "../../src/i18n";
import type { ConversationView } from "../../src/contract";

const room = { id: "r1", kind: "room", title: "launch", unread: 0, lastSeq: 0, lastMessageAt: null } as ConversationView;
const members = [{ id: "a1", name: "Ada", status: "working" }, { id: "b1", name: "Bo", status: "idle" }] as never;
afterEach(() => { act(() => setLocale("en")); localStorage.clear(); });

describe("room member list", () => {
  for (const [locale, name, profile, working] of [["en", "2 members", "Profile Ada", "Working…"], ["zh-CN", "2 位成员", "资料 Ada", "正在工作…"]] as const) {
    it(`${locale}: the summary is named by its own words, Profile buttons name the member, a busy member says so`, () => {
      act(() => setLocale(locale));
      render(<ChatHeader conversation={room} members={members} working={false} onEditMemberProfile={() => undefined} />);
      const stack = screen.getByTestId("member-stack");
      expect(stack).not.toHaveAttribute("aria-label");
      expect(stack).toHaveAccessibleName(name);
      const buttons = screen.getAllByTestId("member-profile");
      expect(buttons[0]).toHaveAccessibleName(profile);
      expect(buttons[1]).toHaveAccessibleName(profile.replace("Ada", "Bo"));
      const rows = screen.getAllByTestId("member-row");
      expect(within(rows[0]!).getByTestId("member-status")).toHaveTextContent(working);
      expect(within(rows[1]!).queryByTestId("member-status")).toBeNull();
    });
  }

  it("the roster summary reads as its visible words in Chinese", () => {
    act(() => setLocale("zh-CN"));
    render(<ChatHeader conversation={room} working={false} roster={{ people: [{ name: "Lin", you: true }], agents: [{ name: "Ada", answersYou: true }] }} />);
    expect(screen.getByTestId("member-stack")).toHaveAccessibleName("2 位在此房间");
  });

  it("Escape closes the open list and leaves focus on its summary", () => {
    render(<ChatHeader conversation={room} members={members} working={false} onEditMemberProfile={() => undefined} />);
    const menu = screen.getByTestId("member-menu") as HTMLDetailsElement;
    menu.open = true;
    const button = screen.getAllByTestId("member-profile")[0]!;
    button.focus();
    fireEvent.keyDown(button, { key: "Escape" });
    expect(menu.open).toBe(false);
    expect(screen.getByTestId("member-stack")).toHaveFocus();
  });
});

describe("profile editor focus", () => {
  it("opens with focus on its title, and on close gives focus back to the member list", async () => {
    const opener = document.createElement("summary");
    opener.setAttribute("data-testid", "member-stack");
    opener.tabIndex = 0;
    opener.getClientRects = () => [{}] as unknown as DOMRectList;
    const { unmount } = render(<EditProfileForm name="Ada" profile={{ role: "", description: "", instructions: "", skills: "", startingMemory: "" } as never} team="" onSave={async () => undefined} onCancel={() => undefined} />);
    expect(screen.getByRole("heading", { level: 1 })).toHaveFocus();
    document.body.appendChild(opener);
    unmount();
    await act(async () => { await new Promise((r) => setTimeout(r, 5)); });
    expect(opener).toHaveFocus();
    opener.remove();
  });
});
