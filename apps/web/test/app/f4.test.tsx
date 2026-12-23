import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { ActivityRow } from "../../src/ActivityRow";
import { Api } from "../../src/api";
import { ChatHeader } from "../../src/ChatHeader";
import { applyEvent, initialState } from "../../src/stream-state";
import { openStream } from "../../src/stream-client";
import type { ConversationView, StreamEvent } from "../../src/contract";

const item = (id: number, n: string, tool = "web_search", summary = "best grinder"): StreamEvent =>
  ({ id, type: "activity", conversationId: "r", agentId: "ada", item: { id: n, tool, summary, startedAt: "2026-12-04T10:00:00Z" } }) as StreamEvent;
const update = (id: number, n: string, ok = true): StreamEvent =>
  ({ id, type: "activity", conversationId: "r", agentId: "ada", update: { id: n, ok, endedAt: "2026-12-04T10:00:05Z" } }) as StreamEvent;

describe("activity in the stream state", () => {
  it("collects calls per conversation and agent, and marks them done", () => {
    let s = applyEvent(initialState(), item(1, "c1"));
    s = applyEvent(s, item(2, "c2", "read_room", "room1"));
    s = applyEvent(s, update(3, "c1"));
    const calls = s.activity["r"]!["ada"]!;
    expect(calls.map((c) => [c.tool, c.done])).toEqual([["web_search", true], ["read_room", false]]);
  });
  it("clears an agent's calls when its turn ends (typing off) or its message lands", () => {
    let s = applyEvent(initialState(), item(1, "c1"));
    s = applyEvent(s, { id: 2, type: "typing", conversationId: "r", agentId: "ada", on: false });
    expect(s.activity["r"]?.["ada"] ?? []).toEqual([]);
    s = applyEvent(s, item(3, "c2"));
    s = applyEvent(s, { id: 4, type: "message", message: { conversationId: "r", seq: 1, senderId: "ada", senderName: "ada", senderRole: "agent", text: "x", createdAt: "2026-12-04T10:01:00Z", attachments: [] } } as StreamEvent);
    expect(s.activity["r"]?.["ada"] ?? []).toEqual([]);
  });
  it("keeps every call of a turn, with no cap at 50", () => {
    let s = initialState();
    for (let i = 1; i <= 120; i++) s = applyEvent(s, item(i, `c${i}`));
    expect(s.activity["r"]!["ada"]!).toHaveLength(120);
    expect(s.activity["r"]!["ada"]![0]!.id).toBe("c1");
  });
  it("drops all live state when told to (after a reconnect)", async () => {
    const { clearLive } = await import("../../src/stream-state");
    let s = applyEvent(initialState(), item(1, "c1"));
    s = applyEvent(s, { id: 2, type: "typing", conversationId: "r", agentId: "ada", on: true });
    s = clearLive(s);
    expect(s.activity).toEqual({});
    expect(s.typing).toEqual({});
  });
});

describe("stream client", () => {
  it("passes activity events on", () => {
    class ES { static last: ES; onmessage: ((e: { data: string }) => void) | null = null; onerror = null; onopen = null; constructor(public url: string) { ES.last = this; } close() { /* */ } }
    const onEvent = vi.fn();
    openStream({ EventSourceImpl: ES as never, onEvent });
    ES.last.onmessage?.({ data: JSON.stringify({ id: 1, type: "activity", conversationId: "r", agentId: "ada", item: { id: "c", tool: "t", summary: "s", startedAt: "x" } }) });
    expect(onEvent).toHaveBeenCalled();
  });
});

describe("ActivityRow", () => {
  it("shows the running call with its tool and summary, and a count", () => {
    render(<ActivityRow working={[{ agentId: "ada", name: "ada", calls: [
      { id: "c1", tool: "read_room", summary: "general", startedAt: "", done: true, ok: true },
      { id: "c2", tool: "web_search", summary: "best grinder", startedAt: "", done: false },
    ] }]} />);
    const row = screen.getByTestId("activity-row");
    expect(row).toHaveTextContent("ada");
    expect(row).toHaveTextContent("Web search");
    expect(row).toHaveTextContent("best grinder");
    expect(row).toHaveTextContent("2 tool calls");
  });
  it("says Thinking when no call is running", () => {
    render(<ActivityRow working={[{ agentId: "ada", name: "ada", calls: [] }]} />);
    expect(screen.getByTestId("activity-row")).toHaveTextContent("is thinking");
  });
  it("renders summaries as plain text", () => {
    render(<ActivityRow working={[{ agentId: "ada", name: "ada", calls: [{ id: "c", tool: "t", summary: "<img src=x onerror=alert(1)>", startedAt: "", done: false }] }]} />);
    expect(screen.getByTestId("activity-row").querySelector("img")).toBeNull();
  });
  it("lists every call when expanded", () => {
    render(<ActivityRow working={[{ agentId: "ada", name: "ada", calls: [
      { id: "c1", tool: "a", summary: "one", startedAt: "", done: true, ok: true },
      { id: "c2", tool: "b", summary: "two", startedAt: "", done: true, ok: false },
    ] }]} />);
    expect(screen.getAllByTestId("activity-call")).toHaveLength(2);
  });
  it("renders nothing when no one is working", () => {
    render(<ActivityRow working={[]} />);
    expect(screen.queryByTestId("activity-row")).toBeNull();
  });
});

describe("Stop", () => {
  const conv = (kind: ConversationView["kind"]): ConversationView => ({ id: "c", kind, title: "t", unread: 0, lastSeq: 0, lastMessageAt: null, memberIds: [], lastPreview: "" } as ConversationView);
  it("shows Stop only while working, and calls onStop", () => {
    const onStop = vi.fn();
    const { rerender } = render(<ChatHeader conversation={conv("owner-dm")} agent={{ name: "ada", status: "working", model: "m" }} working={false} onStop={onStop} />);
    expect(screen.queryByTestId("stop")).toBeNull();
    rerender(<ChatHeader conversation={conv("owner-dm")} agent={{ name: "ada", status: "working", model: "m" }} working onStop={onStop} />);
    fireEvent.click(screen.getByTestId("stop"));
    expect(onStop).toHaveBeenCalled();
  });
  it("posts to the stop route with the csrf token", async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const f = (async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return new Response(JSON.stringify(url === "/api/session" ? { csrfToken: "t", personId: "o", displayName: "O", role: "owner", secondFactorPassed: true } : { stopped: true }), { status: 200 });
    }) as unknown as typeof fetch;
    const api = new Api({ fetch: f });
    await api.session();
    await api.stopAgent("ada");
    expect(calls[1]!.url).toBe("/api/agents/ada/stop");
    expect(calls[1]!.init.method).toBe("POST");
    expect((calls[1]!.init.headers as Record<string, string>)["X-CSRF-Token"]).toBe("t");
    await expect(api.stopAgent("../x")).rejects.toThrow();
  });
});

describe("room header member stack", () => {
  it("shows member avatars with status dots and the count", () => {
    render(<ChatHeader conversation={{ id: "r", kind: "room", title: "design", unread: 0, lastSeq: 0, lastMessageAt: null } as ConversationView}
      working={false} members={[{ name: "ada", status: "idle" }, { name: "bo", status: "working" }]} />);
    expect(screen.getByTestId("member-stack")).toHaveTextContent("2");
    expect(screen.getByTestId("member-stack").querySelectorAll("[data-testid=status-dot]")).toHaveLength(2);
  });
});

describe("waitFor import kept", () => { it("noop", async () => { await waitFor(() => expect(1).toBe(1)); }); });
