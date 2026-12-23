import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { Api, ApiError } from "../../src/api";
import { ChatHeader } from "../../src/ChatHeader";
import type { ConversationView } from "../../src/contract";
import { RoomControls, TRUST_TEXT } from "../../src/RoomControls";

const base = { title: "design", memberIds: [] as string[], agents: [], onAdd: vi.fn(), onRemove: vi.fn(), onUpdate: vi.fn() };
const room = (over: Partial<ConversationView> = {}) => ({ id: "room1", kind: "room", title: "design", unread: 0, lastMessageAt: null, memberIds: [], lastPreview: "", ...over } as unknown as ConversationView);
const openMenu = () => fireEvent.click(screen.getByTestId("room-menu"));

describe("D93 Trust: the room menu", () => {
  it("asks before turning trust on, and says what it does", async () => {
    const onTrust = vi.fn(async () => undefined);
    render(<RoomControls {...base} onTrust={onTrust} />);
    openMenu();
    fireEvent.click(screen.getByTestId("room-trust"));
    expect(onTrust).not.toHaveBeenCalled();
    expect(screen.getByTestId("room-trust-ask")).toHaveTextContent(TRUST_TEXT.ask);
    fireEvent.click(screen.getByTestId("room-trust-confirm"));
    await waitFor(() => expect(onTrust).toHaveBeenCalledWith(true));
  });
  it("Cancel leaves it untrusted", () => {
    const onTrust = vi.fn(async () => undefined);
    render(<RoomControls {...base} onTrust={onTrust} />);
    openMenu();
    fireEvent.click(screen.getByTestId("room-trust"));
    fireEvent.click(screen.getByTestId("room-trust-cancel"));
    expect(onTrust).not.toHaveBeenCalled();
    expect(screen.getByTestId("room-trust")).toBeInTheDocument();
  });
  it("a trusted room offers Stop trusting at once (narrowing needs no question)", async () => {
    const onTrust = vi.fn(async () => undefined);
    render(<RoomControls {...base} trusted onTrust={onTrust} />);
    openMenu();
    expect(screen.queryByTestId("room-trust")).toBeNull();
    fireEvent.click(screen.getByTestId("room-untrust"));
    await waitFor(() => expect(onTrust).toHaveBeenCalledWith(false));
  });
  it("a refusal shows the room's error line", async () => {
    render(<RoomControls {...base} onTrust={vi.fn(async () => { throw new ApiError(404); })} />);
    openMenu();
    fireEvent.click(screen.getByTestId("room-trust"));
    fireEvent.click(screen.getByTestId("room-trust-confirm"));
    expect(await screen.findByTestId("room-controls-error")).toHaveTextContent("no longer exists");
  });
  it("no Trust control without the owner's handler, or in an archived room", () => {
    const { unmount } = render(<RoomControls {...base} />);
    openMenu();
    expect(screen.queryByTestId("room-trust")).toBeNull();
    unmount();
    render(<RoomControls {...base} archived onTrust={vi.fn()} />);
    openMenu();
    expect(screen.queryByTestId("room-trust")).toBeNull();
  });
});

describe("D93 Trust: the line under the room title", () => {
  it("shows the approved line to the owner of a trusted room only", () => {
    const { rerender } = render(<ChatHeader conversation={room({ trusted: true } as never)} working={false} isOwner />);
    expect(screen.getByTestId("room-trusted")).toHaveTextContent("Trusted by you: people's messages here won't limit your agents elsewhere.");
    rerender(<ChatHeader conversation={room({ trusted: true } as never)} working={false} />);
    expect(screen.queryByTestId("room-trusted")).toBeNull();
    rerender(<ChatHeader conversation={room()} working={false} isOwner />);
    expect(screen.queryByTestId("room-trusted")).toBeNull();
  });
});

describe("D93 Trust: api", () => {
  it("PUT turns it on, DELETE off, and only a literal true counts as trusted", async () => {
    const calls: string[] = [];
    let answer: unknown = { trusted: true };
    const f = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      calls.push(`${init?.method ?? "GET"} ${String(url)} ${init?.body ?? ""}`);
      if (String(url) === "/api/session") return new Response(JSON.stringify({ personId: "o", displayName: "O", role: "owner", status: "approved", csrfToken: "t" }), { status: 200 });
      return new Response(JSON.stringify(answer), { status: 200, headers: { "Content-Type": "application/json" } });
    });
    const api = new Api({ fetch: f as unknown as typeof fetch });
    await api.session();
    expect(await api.setRoomTrust("room1", true)).toBe(true);
    answer = { trusted: "yes" };
    expect(await api.setRoomTrust("room1", false)).toBe(false);
    expect(calls).toContain("PUT /api/rooms/room1/trust {}");
    expect(calls).toContain("DELETE /api/rooms/room1/trust {}");
    await act(async () => { await expect(api.setRoomTrust("../x", true)).rejects.toThrow(); });
  });
});
