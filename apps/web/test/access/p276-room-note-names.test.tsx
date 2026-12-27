// #276 [automapal-orcie-fe-3]: a11y pass on the room note. The room menu had two buttons both named "Save" (purpose and
// note), and a note problem or a finished save was only shown, never heard. Each Save/Clear now says what it saves (the
// visible word starts its name), and a polite status says the problem as it appears and that the note was saved or cleared.
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { setLocale } from "../../src/i18n";
import { RoomControls } from "../../src/RoomControls";

afterEach(() => { cleanup(); act(() => setLocale("en")); });
const base = { title: "design", memberIds: [] as string[], agents: [], onAdd: vi.fn(), onRemove: vi.fn() };
const openMenu = () => fireEvent.click(screen.getByTestId("room-menu"));

describe("#276 room menu Save and Clear names", () => {
  it.each([
    ["en", "Save purpose", "Clear purpose", "Save note", "Clear note", "Save", "Clear"],
    ["zh-CN", "保存用途", "清除用途", "保存备注", "清除备注", "保存", "清除"],
  ] as const)("in %s every button in the menu has its own name, starting with the word shown", (locale, savePurpose, clearPurpose, saveNote, clearNote, save, clear) => {
    act(() => setLocale(locale));
    render(<RoomControls {...base} purpose="Launch" note="Reply briefly." onUpdate={vi.fn()} />);
    openMenu();
    const p = screen.getByTestId("room-purpose-save"), n = screen.getByTestId("room-note-save");
    expect(p).toHaveAccessibleName(savePurpose);
    expect(n).toHaveAccessibleName(saveNote);
    expect(p).toHaveTextContent(save);
    expect(savePurpose.startsWith(save) && saveNote.startsWith(save)).toBe(true);
    fireEvent.change(screen.getByTestId("room-purpose"), { target: { value: " " } });
    fireEvent.change(screen.getByTestId("room-note"), { target: { value: " " } });
    expect(p).toHaveAccessibleName(clearPurpose);
    expect(n).toHaveAccessibleName(clearNote);
    expect(n).toHaveTextContent(clear);
    const names = [...screen.getByTestId("room-menu-panel").querySelectorAll("button")].map((b) => b.getAttribute("aria-label") ?? b.textContent);
    expect(new Set(names).size).toBe(names.length);
  });
});

describe("#276 room note status", () => {
  it("says a problem as it appears, not the running count", () => {
    render(<RoomControls {...base} onUpdate={vi.fn()} />);
    openMenu();
    const status = screen.getByTestId("room-note-status");
    expect(status).toHaveAttribute("role", "status");
    expect(status).toHaveTextContent("");
    fireEvent.change(screen.getByTestId("room-note"), { target: { value: "Reply briefly." } });
    expect(status).toHaveTextContent("");
    fireEvent.change(screen.getByTestId("room-note"), { target: { value: "a\tb" } });
    expect(status).toHaveTextContent("Use plain text and line breaks, without tabs or hidden marks.");
    fireEvent.change(screen.getByTestId("room-note"), { target: { value: "ab" } });
    expect(status).toHaveTextContent("");
  });

  it.each([["en", "Note saved.", "Note cleared."], ["zh-CN", "备注已保存。", "备注已清除。"]] as const)("in %s says the note was saved, then cleared, and goes quiet on the next edit", async (locale, saved, cleared) => {
    act(() => setLocale(locale));
    const onUpdate = vi.fn(async () => undefined);
    const { rerender } = render(<RoomControls {...base} onUpdate={onUpdate} />);
    openMenu();
    const box = screen.getByTestId("room-note"), status = screen.getByTestId("room-note-status");
    fireEvent.change(box, { target: { value: "Reply briefly." } });
    fireEvent.click(screen.getByTestId("room-note-save"));
    await waitFor(() => expect(status).toHaveTextContent(saved));
    rerender(<RoomControls {...base} note="Reply briefly." onUpdate={onUpdate} />);
    expect(status).toHaveTextContent(saved);
    fireEvent.change(box, { target: { value: "" } });
    expect(status).toHaveTextContent("");
    fireEvent.click(screen.getByTestId("room-note-save"));
    await waitFor(() => expect(status).toHaveTextContent(cleared));
  });

  it("a refused save says nothing in the status; the alert carries it", async () => {
    render(<RoomControls {...base} onUpdate={vi.fn(async () => { throw new Error("boom"); })} />);
    openMenu();
    fireEvent.change(screen.getByTestId("room-note"), { target: { value: "Reply briefly." } });
    fireEvent.click(screen.getByTestId("room-note-save"));
    expect(await screen.findByTestId("room-controls-error")).toBeInTheDocument();
    expect(screen.getByTestId("room-note-status")).toHaveTextContent("");
  });
});
