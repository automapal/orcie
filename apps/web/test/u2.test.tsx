import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { Api, ApiError } from "../src/api";
import { CreateRoomForm } from "../src/CreateRoomForm";
import { RoomControls } from "../src/RoomControls";
import type { AgentView } from "../src/contract";

const agent = (id: string): AgentView => ({ id, name: id, kind: "container", role: "worker", providerId: "fake", model: "m", status: "idle", dmId: `dm-${id}` } as unknown as AgentView);
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { "Content-Type": "application/json" } });

describe("create a room", () => {
  it("adds none by default, sends the ticked agents, and offers no reply mode (spec 01.4: rooms are parallel)", async () => {
    const onCreate = vi.fn(async () => undefined);
    render(<CreateRoomForm agents={[agent("ada"), agent("bo")]} onCreate={onCreate} onCancel={() => undefined} />);
    expect(screen.queryByTestId("room-reply-mode")).toBeNull();
    fireEvent.change(screen.getByTestId("room-title"), { target: { value: "design" } });
    fireEvent.click(screen.getByTestId("room-create"));
    await waitFor(() => expect(onCreate).toHaveBeenLastCalledWith({ title: "design", agentIds: [] }));
    fireEvent.click(screen.getByLabelText("bo"));
    fireEvent.click(screen.getByTestId("room-create"));
    await waitFor(() => expect(onCreate).toHaveBeenLastCalledWith({ title: "design", agentIds: ["bo"] }));
  });
});

describe("room controls", () => {
  const base = { title: "design", agents: [{ id: "ada", name: "ada", status: "idle" }, { id: "bo", name: "bo", status: "working" }] };
  it("Agents (N) ticks add and unticks remove, at once", async () => {
    const onAdd = vi.fn(async () => undefined); const onRemove = vi.fn(async () => undefined);
    render(<RoomControls {...base} memberIds={["ada"]} onAdd={onAdd} onRemove={onRemove} onUpdate={vi.fn()} />);
    expect(screen.getByTestId("room-agents")).toHaveTextContent("Agents (1)");
    fireEvent.click(screen.getByTestId("room-agents"));
    fireEvent.click(screen.getByLabelText("bo"));
    await waitFor(() => expect(onAdd).toHaveBeenCalledWith("bo"));
    fireEvent.click(screen.getByLabelText("ada"));
    await waitFor(() => expect(onRemove).toHaveBeenCalledWith("ada"));
  });
  it("says so in its own words when the server can't do it yet", async () => {
    render(<RoomControls {...base} memberIds={["ada"]} onAdd={vi.fn()} onRemove={vi.fn(async () => { throw new ApiError(501); })} onUpdate={vi.fn()} />);
    fireEvent.click(screen.getByTestId("room-agents"));
    fireEvent.click(screen.getByLabelText("ada"));
    expect(await screen.findByTestId("room-controls-error")).toHaveTextContent("can't do that yet");
  });
  it("renames and archives from the room menu, with no reply-mode choice in a parallel room", async () => {
    const onUpdate = vi.fn(async () => undefined);
    render(<RoomControls {...base} memberIds={[]} replyMode="parallel" onAdd={vi.fn()} onRemove={vi.fn()} onUpdate={onUpdate} />);
    expect(screen.queryByTestId("reply-seg-sequential")).toBeNull();
    fireEvent.click(screen.getByTestId("room-menu"));
    expect(screen.queryByTestId("reply-sequential")).toBeNull();
    fireEvent.change(screen.getByTestId("room-rename"), { target: { value: "  design-2 " } });
    fireEvent.submit(screen.getByTestId("room-rename").closest("form")!);
    await waitFor(() => expect(onUpdate).toHaveBeenCalledWith({ title: "design-2" }));
    fireEvent.click(screen.getByTestId("room-archive"));
    await waitFor(() => expect(onUpdate).toHaveBeenCalledWith({ archived: true }));
  });
});

describe("a room that is already sequential", () => {
  it("still shows the choice, so the owner can move it back to parallel", async () => {
    const onUpdate = vi.fn(async () => undefined);
    render(<RoomControls title="design" agents={[]} memberIds={[]} replyMode="sequential" onAdd={vi.fn()} onRemove={vi.fn()} onUpdate={onUpdate} />);
    fireEvent.click(screen.getByTestId("reply-seg-parallel"));
    await waitFor(() => expect(onUpdate).toHaveBeenCalledWith({ replyMode: "parallel" }));
  });
});

describe("room api", () => {
  it("removes a member with DELETE and patches only the fields given, checking ids first", async () => {
    const calls: [string, RequestInit | undefined][] = [];
    const f = vi.fn(async (u: RequestInfo | URL, i?: RequestInit) => { calls.push([String(u), i]); return String(u) === "/api/session" ? json({ csrfToken: "t" }) : String(u).includes("/members/") ? new Response(null, { status: 204 }) : json({ id: "r1", kind: "room", title: "x", unread: 0, lastSeq: 0 }); });
    const api = new Api({ fetch: f as unknown as typeof fetch });
    await api.session();
    await api.removeRoomMember("r1", "ada");
    expect(calls.at(-1)![0]).toBe("/api/rooms/r1/members/ada");
    expect(calls.at(-1)![1]!.method).toBe("DELETE");
    await api.updateRoom("r1", { archived: true });
    expect(JSON.parse(String(calls.at(-1)![1]!.body))).toEqual({ archived: true });
    await expect(api.removeRoomMember("r1", "../x")).rejects.toThrow();
    await expect(api.updateRoom("r1", {})).rejects.toThrow();
    await api.createRoom({ title: "x", agentIds: [] });
    expect(JSON.parse(String(calls.at(-1)![1]!.body))).toEqual({ title: "x", agentIds: [] });
  });
});

describe("agent checklists (U2 follow-up)", () => {
  const many = Array.from({ length: 12 }, (_, i) => ({ id: `a${i}`, name: `agent${i}`, status: "idle", role: i === 7 ? "Critic" : "" }));
  it("lists room members first, shows roles, and filters by name or role once the list is long", () => {
    render(<RoomControls title="r" memberIds={["a9"]} agents={many} onAdd={vi.fn()} onRemove={vi.fn()} onUpdate={vi.fn()} />);
    fireEvent.click(screen.getByTestId("room-agents"));
    const rows = screen.getAllByTestId("room-agent-toggle");
    expect(rows[0]).toHaveAttribute("aria-label", "agent9");
    expect(screen.getByText("Critic")).toBeInTheDocument();
    fireEvent.change(screen.getByTestId("room-agents-filter"), { target: { value: "crit" } });
    expect(screen.getAllByTestId("room-agent-toggle").map((r) => r.getAttribute("aria-label"))).toEqual(["agent7"]);
  });
  it("shows no filter box for a short list", () => {
    render(<RoomControls title="r" memberIds={[]} agents={many.slice(0, 3)} onAdd={vi.fn()} onRemove={vi.fn()} onUpdate={vi.fn()} />);
    fireEvent.click(screen.getByTestId("room-agents"));
    expect(screen.queryByTestId("room-agents-filter")).toBeNull();
  });
});

describe("phone footer More menu", () => {
  it("lists the tools moved out of the row as named 44 px items, and each runs its action", async () => {
    const { Sidebar } = await import("../src/Sidebar");
    const onOpenReminders = vi.fn(); const onOpenAudit = vi.fn(); const onSignOut = vi.fn(); const onSetUpTwoFactor = vi.fn();
    render(<Sidebar conversations={[]} selectedId={undefined} onSelect={() => undefined} onOpenReminders={onOpenReminders} onOpenAudit={onOpenAudit} onSignOut={onSignOut} onSetUpTwoFactor={onSetUpTwoFactor} />);
    expect(screen.queryByTestId("tools-more-menu")).toBeNull();
    fireEvent.click(screen.getByTestId("tools-more"));
    expect(screen.getByTestId("tools-more-menu")).toHaveTextContent("Reminders and promises");
    fireEvent.click(screen.getByTestId("more-audit"));
    expect(onOpenAudit).toHaveBeenCalled();
    expect(screen.queryByTestId("tools-more-menu")).toBeNull();
    fireEvent.click(screen.getByTestId("tools-more"));
    fireEvent.click(screen.getByTestId("more-theme"));
    expect(screen.getAllByTestId("more-theme-option").length).toBeGreaterThan(1);
    fireEvent.click(screen.getByTestId("more-sign-out"));
    expect(onSignOut).toHaveBeenCalled();
    const more = screen.getByTestId("tools-more");
    expect(more).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(more);
    expect(more).toHaveAttribute("aria-expanded", "true");
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByTestId("tools-more-menu")).toBeNull();
    expect(document.activeElement).toBe(more);
  });
});
