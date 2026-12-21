// #474: a new message arriving must not reload provider accounts. The accounts effect in App.tsx keys on which agents have a
// signed-out notice, not on state.messages. [automapal-orcie-fe]
import { render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { App } from "../src/App";
import type { Api } from "../src/api";

class FakeES {
  static last: FakeES;
  onmessage: ((e: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  onopen: (() => void) | null = null;
  constructor(public url: string) { FakeES.last = this; }
  close() { /* */ }
  emit(o: unknown) { this.onmessage?.({ data: JSON.stringify(o) }); }
}
const session = { personId: "owner", displayName: "Owner", role: "owner", secondFactorPassed: true, csrfToken: "t" };
const convs = [{ id: "dm-ada", kind: "owner-dm", title: "ada", unread: 0, lastSeq: 1, lastMessageAt: null }];
const m = (seq: number, text: string, extra = {}) => ({ conversationId: "dm-ada", seq, senderId: "owner", senderName: "Owner", senderRole: "owner", text, createdAt: "2026-12-21T10:00:00Z", attachments: [], lastReplyAt: null, ...extra });
const notice = m(1, "Ada cannot answer: its AI provider account is signed out.", {
  senderId: "system", senderName: "System", senderRole: "system",
  noticeCode: "provider_signed_out", noticeReason: "turn.provider_signed_out", noticeParams: { agent: "Ada", provider: "claude" }, noticeAgentId: "a_ada",
});
const ada = { id: "a_ada", name: "Ada", providerId: "claude", providerAccountId: "work", status: "idle", model: "sonnet" };

describe("#474 accounts reload", () => {
  it("a new message makes no extra providerAccounts call", async () => {
    window.history.pushState({}, "", "/c/dm-ada");
    const providerAccounts = vi.fn(async () => [{ id: "work", providerId: "claude", label: "Work", signedIn: false, kind: "oauth", addedAt: "2026-12-20T00:00:00Z" }]);
    const api = {
      session: vi.fn(async () => session), conversations: vi.fn(async () => convs), messages: vi.fn(async () => [notice]),
      postMessage: vi.fn(), hirePlan: vi.fn(async () => undefined),
      providers: vi.fn(async () => [{ id: "claude", label: "Claude", signedIn: false }]),
      modelsByProvider: vi.fn(async () => []), agents: vi.fn(async () => [ada]), stopAgent: vi.fn(),
      authMethods: vi.fn(async () => ({ google: false })), csrfToken: () => "t",
      version: vi.fn(async () => ({ version: "0.0.53", build: "x" })), providerAccounts,
    } as unknown as Api;
    const before = FakeES.last;
    render(<App api={api} EventSourceImpl={FakeES as never} pollMs={0} />);
    await screen.findByText(/cannot answer/);
    await waitFor(() => expect(providerAccounts).toHaveBeenCalled());
    await waitFor(() => expect(FakeES.last).not.toBe(before));
    const calls = providerAccounts.mock.calls.length;
    FakeES.last.emit({ id: 1, type: "message", message: m(2, "a plain new message", { senderRole: "agent", senderName: "Ada", senderId: "a_ada" }) });
    await screen.findByText("a plain new message");
    await new Promise((r) => setTimeout(r, 50));
    expect(providerAccounts.mock.calls.length).toBe(calls);
  });
});
