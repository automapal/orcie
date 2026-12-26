// Rooms list + Create room a11y [automapal-orcie-fe-3], in English and Chinese. The name field is described by the hint and
// an error and is invalid while too long; a failed Create puts focus on the name field (#276) and a cancelled consent back on Create; Cancel puts focus
// back on what opened the form; an unread row says "unread" to a screen reader, not a bare number.
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { CreateRoomForm } from "../../src/CreateRoomForm";
import { Sidebar } from "../../src/Sidebar";
import { setLocale } from "../../src/i18n";
import { ROOM_TITLE_MAX, type AgentView, type ConversationView } from "../../src/contract";

afterEach(() => { act(() => setLocale("en")); localStorage.clear(); document.body.innerHTML = ""; });
const describedBy = (el: HTMLElement) => (el.getAttribute("aria-describedby") ?? "").split(" ").filter(Boolean).map((id) => document.getElementById(id)?.textContent);

describe("Create room", () => {
  for (const locale of ["en", "zh-CN"] as const) {
    it(`${locale}: the name field is described by the hint, invalid only while too long, and by the error after a failure`, async () => {
      act(() => setLocale(locale));
      render(<CreateRoomForm agents={[]} onCreate={() => Promise.reject(new Error("boom"))} onCancel={() => undefined} />);
      const name = screen.getByTestId("room-title");
      expect(describedBy(name)).toEqual([screen.getByTestId("room-create-why").textContent]);
      expect(name).not.toHaveAttribute("aria-invalid");
      fireEvent.change(name, { target: { value: "x".repeat(ROOM_TITLE_MAX + 1) } });
      expect(name).toHaveAttribute("aria-invalid", "true");
      expect(describedBy(name)).toEqual([screen.getByTestId("room-create-why").textContent]);
      fireEvent.change(name, { target: { value: "launch" } });
      expect(name).not.toHaveAttribute("aria-invalid");
      expect(name).not.toHaveAttribute("aria-describedby");
      const create = screen.getByTestId("room-create");
      create.focus();
      fireEvent.click(create);
      const error = await screen.findByTestId("form-error");
      expect(error.textContent).not.toBe("");
      expect(describedBy(name)).toEqual([error.textContent]);
      // #276 [automapal-orcie-frontend]: focus goes to the name field, now invalid and described by the error (it was Create).
      await waitFor(() => expect(name).toHaveFocus());
    });
  }

  it("Cancel puts focus back on the control that opened the form", async () => {
    const opener = document.createElement("button");
    opener.textContent = "+";
    opener.getClientRects = () => [{}] as unknown as DOMRectList; // jsdom lays nothing out; canFocus wants it shown
    document.body.append(opener);
    opener.focus();
    function Host() { const [open, setOpen] = useState(true); return open ? <CreateRoomForm agents={[]} onCreate={() => Promise.resolve()} onCancel={() => setOpen(false)} /> : null; }
    render(<Host />);
    expect(screen.getByTestId("room-title")).toHaveFocus();
    fireEvent.click(screen.getByTestId("form-cancel"));
    expect(screen.queryByTestId("room-title")).toBeNull();
    await waitFor(() => expect(opener).toHaveFocus());
  });

  it("cancelling the consent for a connected agent puts focus back on Create", async () => {
    const agents = [{ id: "a1", name: "Ada", status: "idle", kind: "external", connector: { service: "Slack", status: "connected" } }] as unknown as AgentView[];
    render(<CreateRoomForm agents={agents} onCreate={() => Promise.resolve()} onCancel={() => undefined} />);
    fireEvent.change(screen.getByTestId("room-title"), { target: { value: "launch" } });
    fireEvent.click(screen.getByTestId("room-pick-agent"));
    fireEvent.click(screen.getByTestId("room-create"));
    expect(screen.getByTestId("connector-consent")).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("connector-consent-no"));
    expect(screen.queryByTestId("connector-consent")).toBeNull();
    await waitFor(() => expect(screen.getByTestId("room-create")).toHaveFocus());
  });
});

describe("Rooms list", () => {
  for (const [locale, said] of [["en", "launch, 3 unread"], ["zh-CN", "launch，3 条未读"]] as const) {
    it(`${locale}: an unread row's count is said with its word, and the visible badge is hidden from screen readers`, () => {
      act(() => setLocale(locale));
      const room = { id: "r1", kind: "room", title: "launch", unread: 3, lastSeq: 3, lastMessageAt: null } as ConversationView;
      const props = { conversations: [room], selectedId: undefined, onSelect: () => undefined, onSignOut: () => undefined } as unknown as Parameters<typeof Sidebar>[0];
      render(<Sidebar {...props} />);
      const row = screen.getAllByTestId("conversation-item").find((r) => r.dataset.id === "r1")!;
      expect(row.querySelector(".badge")).toHaveAttribute("aria-hidden", "true");
      expect(row.querySelector(".badge")).toHaveTextContent("3");
      expect(row).toHaveAccessibleName(said);
    });
  }
});
