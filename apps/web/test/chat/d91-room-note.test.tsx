// [automapal-orcie-fe-4] D91 point 4: the owner edits a room's note in the room settings (PATCH /api/rooms/:id {note}).
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { Api } from "../../src/api";
import type { ConversationView } from "../../src/contract";
import { setLocale } from "../../src/i18n";
import { RoomControls } from "../../src/RoomControls";
import { cleanNote, noteLength, noteProblem, roomNote, ROOM_NOTE_MAX } from "../../src/roomNote";

const base = { title: "design", memberIds: [] as string[], agents: [], onAdd: vi.fn(), onRemove: vi.fn() };
const room = (over: object = {}) => ({ id: "room1", kind: "room", title: "design", unread: 0, lastMessageAt: null, memberIds: [], lastPreview: "", ...over } as unknown as ConversationView);
const openMenu = () => fireEvent.click(screen.getByTestId("room-menu"));
const PLAIN = "Use plain text and line breaks, without tabs or hidden marks.";

describe("D91 room note", () => {
  it("up to 2000 characters of plain text; line breaks are kept, other control characters are refused", () => {
    expect(ROOM_NOTE_MAX).toBe(2000);
    expect(noteProblem("2026-12-23 Only answer when named.\n2026-12-23 Reply in Chinese.")).toBeUndefined();
    expect(cleanNote("  a\r\nb\rc  \n")).toBe("a\nb\nc");
    expect(cleanNote("one  \n  two  \n")).toBe("one\n  two"); // as the server stores it: each line's trailing spaces go
    expect(noteProblem(" " + "x".repeat(2000) + "\n")).toBeUndefined();
    expect(noteProblem("x".repeat(2001))).toBe("Up to 2000 characters.");
    expect(noteProblem("\u{1F600}".repeat(2000))).toBeUndefined(); // code points, not UTF-16 units
    expect(noteLength("\u{1F600}".repeat(3))).toBe(3);
    for (const bad of ["a\tb", "a\u0000b", "a\u000bb", "a\u007fb", "a\u2028b", "a\u2029b", "a\u202eb", "a\u2066b", "a\u200fb"]) expect(noteProblem(bad)).toBe(PLAIN);
    expect(roomNote(room({ note: "  one\ntwo  " }))).toBe("one\ntwo");
    for (const n of [undefined, "", "  \n ", 7, "a\tb", "x".repeat(2001)]) expect(roomNote(room({ note: n }))).toBeUndefined();
  });

  it("the room menu saves it cleaned, refuses a bad one, and clears it", async () => {
    const onUpdate = vi.fn(async () => undefined);
    const { rerender } = render(<RoomControls {...base} onUpdate={onUpdate} />);
    openMenu();
    const box = screen.getByTestId("room-note") as HTMLTextAreaElement;
    expect(box.tagName).toBe("TEXTAREA");
    expect(box).toHaveAccessibleName("Note");
    // The hint's id is per instance now (useId); the box still points at it.
    expect(document.getElementById(box.getAttribute("aria-describedby") ?? "")).toBe(screen.getByTestId("room-note-hint"));
    const save = screen.getByTestId("room-note-save");
    expect(save).toBeDisabled();
    fireEvent.change(box, { target: { value: "x".repeat(2001) } });
    expect(save).toBeDisabled();
    expect(box).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByTestId("room-note-hint")).toHaveTextContent("Up to 2000 characters.");
    fireEvent.change(box, { target: { value: "a\tb" } });
    expect(save).toBeDisabled();
    expect(screen.getByTestId("room-note-hint")).toHaveTextContent(PLAIN);
    fireEvent.change(box, { target: { value: "  Only answer when named.\r\nReply briefly.  " } });
    expect(save).toBeEnabled();
    expect(screen.getByTestId("room-note-hint")).toHaveTextContent("38/2000");
    fireEvent.click(save);
    await waitFor(() => expect(onUpdate).toHaveBeenCalledWith({ note: "Only answer when named.\nReply briefly." }));
    expect(onUpdate).toHaveBeenCalledTimes(1);
    rerender(<RoomControls {...base} note={"Only answer when named.\nReply briefly."} onUpdate={onUpdate} />);
    expect(box.value).toBe("Only answer when named.\nReply briefly.");
    expect(save).toBeDisabled();
    fireEvent.change(box, { target: { value: "   " } });
    expect(save).toHaveTextContent("Clear");
    fireEvent.click(save);
    await waitFor(() => expect(onUpdate).toHaveBeenLastCalledWith({ note: "" }));
  });

  it("a note an agent added shows in the box when the room view changes", () => {
    const { rerender } = render(<RoomControls {...base} note="Reply briefly." onUpdate={vi.fn()} />);
    openMenu();
    rerender(<RoomControls {...base} note={"Reply briefly.\n2026-12-23 Ask Ann before booking."} onUpdate={vi.fn()} />);
    expect((screen.getByTestId("room-note") as HTMLTextAreaElement).value).toBe("Reply briefly.\n2026-12-23 Ask Ann before booking.");
  });

  it("a refused save shows the error and keeps the text", async () => {
    const onUpdate = vi.fn(async () => { throw new Error("boom"); });
    render(<RoomControls {...base} onUpdate={onUpdate} />);
    openMenu();
    const box = screen.getByTestId("room-note") as HTMLTextAreaElement;
    fireEvent.change(box, { target: { value: "Reply briefly." } });
    fireEvent.click(screen.getByTestId("room-note-save"));
    expect(await screen.findByTestId("room-controls-error")).toBeInTheDocument();
    expect(box.value).toBe("Reply briefly.");
  });

  it("after a save or a refusal, focus goes back to the note box, not the page", async () => {
    let fail = false;
    const onUpdate = vi.fn(async () => { if (fail) throw new Error("boom"); });
    const { rerender } = render(<RoomControls {...base} onUpdate={onUpdate} />);
    openMenu();
    const box = screen.getByTestId("room-note") as HTMLTextAreaElement;
    for (const [i, text] of ["Reply briefly.", "Reply in Chinese."].entries()) {
      fail = i === 1;
      fireEvent.change(box, { target: { value: text } });
      const save = screen.getByTestId("room-note-save");
      save.focus();
      fireEvent.click(save);
      (document.activeElement as HTMLElement).blur(); // Chrome blurs the Save button when it disables itself
      if (fail) await screen.findByTestId("room-controls-error");
      else { await waitFor(() => expect(onUpdate).toHaveBeenCalledTimes(1)); rerender(<RoomControls {...base} note={text} onUpdate={onUpdate} />); }
      await waitFor(() => expect(document.activeElement).toBe(box));
    }
  });

  it("an archived room shows no note box", () => {
    render(<RoomControls {...base} archived note="Reply briefly." onUpdate={vi.fn()} />);
    openMenu();
    expect(screen.queryByTestId("room-note")).toBeNull();
  });

  it("zh-CN labels and hint", () => {
    setLocale("zh-CN");
    try {
      render(<RoomControls {...base} onUpdate={vi.fn()} />);
      openMenu();
      expect(screen.getByTestId("room-note")).toHaveAccessibleName("备注");
      expect(screen.getByTestId("room-note-hint")).toHaveTextContent("0/2000");
      fireEvent.change(screen.getByTestId("room-note"), { target: { value: "a\u202eb" } });
      expect(screen.getByTestId("room-note-hint")).toHaveTextContent("请使用纯文本和换行，不要包含制表符或隐藏符号。");
    } finally { setLocale("en"); }
  });

  it("the PATCH body carries only the cleaned note, and a bad one is never sent", async () => {
    const api = new Api();
    const f = vi.spyOn(api as unknown as { call: (...a: unknown[]) => Promise<unknown> }, "call").mockResolvedValue(room({ note: "a\nb" }));
    expect(roomNote(await api.updateRoom("room1", { note: " a\r\nb " }))).toBe("a\nb");
    expect(f).toHaveBeenCalledWith("PATCH", "/api/rooms/room1", { note: "a\nb" });
    await api.updateRoom("room1", { note: "" });
    expect(f).toHaveBeenLastCalledWith("PATCH", "/api/rooms/room1", { note: "" });
    await expect(api.updateRoom("room1", { note: "a\tb" })).rejects.toThrow("invalid room note");
    await expect(api.updateRoom("room1", { note: "x".repeat(2001) })).rejects.toThrow("invalid room note");
    expect(f).toHaveBeenCalledTimes(2);
  });
});
