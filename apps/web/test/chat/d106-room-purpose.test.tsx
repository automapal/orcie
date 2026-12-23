// D106 purpose line: the owner sets a room's purpose in its settings; it shows as one line under the room name.
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { Api } from "../../src/api";
import { ChatHeader } from "../../src/ChatHeader";
import type { ConversationView } from "../../src/contract";
import { RoomControls } from "../../src/RoomControls";
import { purposeProblem, roomPurpose } from "../../src/roomPurpose";

const base = { title: "design", memberIds: [] as string[], agents: [], onAdd: vi.fn(), onRemove: vi.fn() };
const room = (over: object = {}) => ({ id: "room1", kind: "room", title: "design", unread: 0, lastMessageAt: null, memberIds: [], lastPreview: "", ...over } as unknown as ConversationView);
const openMenu = () => fireEvent.click(screen.getByTestId("room-menu"));

describe("D106 room purpose", () => {
  it("one line of up to 200 characters; tabs, newlines and other control characters are refused", () => {
    expect(purposeProblem("Plan the spring launch")).toBeUndefined();
    expect(purposeProblem("  " + "x".repeat(200) + "  ")).toBeUndefined();
    expect(purposeProblem("x".repeat(201))).toBe("Up to 200 characters.");
    for (const bad of ["a\nb", "a\tb", "a\rb", "a\u0000b", "a\u2028b", "a\u202eb", "a\u2066b", "a\u200fb"]) expect(purposeProblem(bad)).toBe("Use one line of plain text, without tabs or hidden marks.");
    expect(purposeProblem("\u{1F600}".repeat(200))).toBeUndefined(); // 200 code points, 400 UTF-16 units
    expect(purposeProblem("\u{1F600}".repeat(201))).toBe("Up to 200 characters.");
    expect(roomPurpose(room({ purpose: "  Launch  " }))).toBe("Launch");
    for (const p of [undefined, "", "   ", 7, "a\nb", "x".repeat(201)]) expect(roomPurpose(room({ purpose: p }))).toBeUndefined();
  });

  it("the header shows it as plain text under the name; a room without one shows nothing", () => {
    const { rerender } = render(<ChatHeader conversation={room({ purpose: "Ship <b>it</b> **now**" })} working={false} isOwner />);
    const line = screen.getByTestId("room-purpose-line");
    expect(line.textContent).toBe("Ship <b>it</b> **now**");
    expect(line.querySelector("b, strong")).toBeNull();
    expect(line).toHaveAttribute("title", "Ship <b>it</b> **now**");
    expect(line).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(line);
    expect(line).toHaveAttribute("aria-expanded", "true");
    expect(line).toHaveClass("open");
    rerender(<ChatHeader conversation={room()} working={false} isOwner />);
    expect(screen.queryByTestId("room-purpose-line")).toBeNull();
  });

  it("the room menu saves it trimmed, refuses a second line, and clears it", async () => {
    const onUpdate = vi.fn(async () => undefined);
    const { rerender } = render(<RoomControls {...base} onUpdate={onUpdate} />);
    openMenu();
    const box = screen.getByTestId("room-purpose") as HTMLInputElement;
    const save = screen.getByTestId("room-purpose-save");
    expect(save).toBeDisabled();
    fireEvent.change(box, { target: { value: "x".repeat(201) } });
    expect(save).toBeDisabled();
    expect(screen.getByTestId("room-purpose-hint")).toHaveTextContent("Up to 200 characters.");
    fireEvent.change(box, { target: { value: "  Plan the launch  " } });
    expect(screen.getByTestId("room-purpose-hint")).toHaveTextContent("15/200");
    fireEvent.click(save);
    await waitFor(() => expect(onUpdate).toHaveBeenCalledWith({ purpose: "Plan the launch" }));
    rerender(<RoomControls {...base} purpose="Plan the launch" onUpdate={onUpdate} />);
    expect(save).toBeDisabled();
    fireEvent.change(box, { target: { value: "" } });
    expect(save).toHaveTextContent("Clear");
    fireEvent.click(save);
    await waitFor(() => expect(onUpdate).toHaveBeenLastCalledWith({ purpose: "" }));
  });

  it("an archived room shows no purpose box", () => {
    render(<RoomControls {...base} archived onUpdate={vi.fn()} />);
    openMenu();
    expect(screen.queryByTestId("room-purpose")).toBeNull();
  });

  it("the PATCH body carries only the trimmed purpose, and a bad one is never sent", async () => {
    const api = new Api();
    const f = vi.spyOn(api as unknown as { call: (...a: unknown[]) => Promise<unknown> }, "call").mockResolvedValue(room({ purpose: "Launch" }));
    expect(roomPurpose(await api.updateRoom("room1", { purpose: "  Launch " }))).toBe("Launch");
    expect(f).toHaveBeenCalledWith("PATCH", "/api/rooms/room1", { purpose: "Launch" });
    await expect(api.updateRoom("room1", { purpose: "a\nb" })).rejects.toThrow("invalid room purpose");
    expect(f).toHaveBeenCalledTimes(1);
  });
});
