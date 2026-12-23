// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { MessageItem } from "../../src/MessageItem";
import { noticeAction } from "../../src/noticeActions";
import type { MessageView } from "../../src/contract";

const notice = (noticeCode: string, extra: Record<string, unknown> = {}) => ({ conversationId: "c1", seq: 3, senderId: "system", senderName: "System", senderRole: "system",
  text: "Bella could not answer: the reason.", createdAt: "2026-12-13T10:00:00Z", attachments: [], noticeCode, ...extra }) as unknown as MessageView;
const names = (id: string) => (id === "a_bella" ? "Bella" : undefined);

describe("failed-turn notices: the owner's one action (item 3b, item 4)", () => {
  it.each([
    ["provider_signed_out", {}, "settings", "Sign in again in Settings"],
    ["agent-container-down", { noticeAgentId: "a_bella" }, "restart", "Restart Bella"],
    ["budget-stop", { noticeAgentId: "a_bella" }, "dm", "Open Bella's limits (in its DM menu)"],
    ["guest-tools-refused", { noticeAgentId: "a_bella" }, "dm", "Open DM with Bella"],
  ])("%s offers %s", (code, extra, kind, label) => {
    const on = vi.fn();
    render(<MessageItem message={notice(code, extra)} showHeader isOwner focused={false} onNoticeAction={on} agentName={names} />);
    const b = screen.getByTestId("notice-action");
    expect(b.textContent).toBe(label); expect(b.getAttribute("data-kind")).toBe(kind);
    expect(screen.getByText("Bella could not answer: the reason.")).toBeTruthy();
    fireEvent.click(b);
    expect(on).toHaveBeenCalledWith(kind === "settings" ? { kind } : { kind, agentId: "a_bella" });
  });
  it.each([["provider-limit"], ["agent-failed"], ["agent-unavailable"]])("%s has no action", (code) => {
    render(<MessageItem message={notice(code, { noticeAgentId: "a_bella" })} showHeader isOwner focused={false} onNoticeAction={vi.fn()} agentName={names} />);
    expect(screen.queryByTestId("notice-action")).toBeNull();
  });
  it("a member never gets an action, and an agent action needs a valid agent id", () => {
    expect(noticeAction({ noticeCode: "provider_signed_out" }, false)).toBeUndefined();
    expect(noticeAction({ noticeCode: "agent-container-down" }, true)).toBeUndefined();
    expect(noticeAction({ noticeCode: "guest-tools-refused", noticeAgentId: "../x" }, true)).toBeUndefined();
    render(<MessageItem message={notice("agent-container-down", { noticeAgentId: "a_bella" })} showHeader isOwner={false} focused={false} onNoticeAction={vi.fn()} agentName={names} />);
    expect(screen.queryByTestId("notice-action")).toBeNull();
  });
});

describe("in the app (QA on d984a3b7)", () => {
  it("Open DM for an agent that isn't here says so instead of doing nothing", async () => {
    const { App } = await import("../../src/App");
    class FakeES { onmessage = null; onerror = null; onopen = null; constructor(public url: string) { /* */ } close() { /* */ } }
    const api = {
      session: vi.fn(async () => ({ personId: "owner", displayName: "Owner", role: "owner", secondFactorPassed: true, csrfToken: "t" })),
      conversations: vi.fn(async () => [{ id: "room-1", kind: "room", title: "r", unread: 0, lastSeq: 3, lastMessageAt: null }]),
      messages: vi.fn(async () => [notice("guest-tools-refused", { noticeAgentId: "a_gone" })]),
      agents: vi.fn(async () => []), people: vi.fn(async () => []), pauseState: vi.fn(async () => ({ paused: false })),
      providers: vi.fn(async () => []), authMethods: vi.fn(async () => ({ google: false })), csrfToken: () => "t", version: vi.fn(async () => undefined),
      roomMembers: vi.fn(async () => ({ agents: [], people: [] })), markRead: vi.fn(async () => undefined),
    } as never;
    window.history.pushState({}, "", "/c/room-1");
    render(<App api={api} EventSourceImpl={FakeES as never} pollMs={0} />);
    fireEvent.click(await screen.findByTestId("notice-action", {}, { timeout: 15_000 }));
    expect((await screen.findByTestId("flash")).textContent).toContain("That agent isn't on this Orcie any more.");
  });
});
