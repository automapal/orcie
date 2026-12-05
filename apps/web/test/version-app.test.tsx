import { render, screen, waitFor, fireEvent } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { App } from "../src/App";

// This page "was built" from commit 1111111…; the server below runs 2222222…, as after an update.
vi.mock("../src/version", async (orig) => ({ ...(await orig<typeof import("../src/version")>()), WEB_COMMIT: "1111111aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" }));
import { ApiError, SignedOutError, type Api } from "../src/api";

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
const convs = [
  { id: "dm-echo", kind: "owner-dm", title: "echo", unread: 0, lastSeq: 1, lastMessageAt: null },
  { id: "room1", kind: "room", title: "Team", unread: 0, lastSeq: 0, lastMessageAt: null },
];
const m = (seq: number, text: string, extra = {}) => ({ conversationId: "dm-echo", seq, senderId: "owner", senderName: "Owner", senderRole: "owner", text, createdAt: "2026-12-03T10:00:00Z", attachments: [], lastReplyAt: null, ...extra });

function fakeApi(over: Partial<Record<keyof Api, unknown>> = {}) {
  return {
    session: vi.fn(async () => session),
    conversations: vi.fn(async () => convs),
    messages: vi.fn(async () => [m(1, "hello there")]),
    postMessage: vi.fn(async () => ({ message: m(2, "x") })),
    providers: vi.fn(async () => [{ id: "fake", label: "Echo", signedIn: true }]),
    modelsByProvider: vi.fn(async () => [{ id: "claude", name: "Claude", signedIn: true, models: ["sonnet", "opus", "haiku"], defaultModel: "sonnet" }]),
    agents: vi.fn(async () => []),
    stopAgent: vi.fn(async () => undefined),
    authMethods: vi.fn(async () => ({ google: false })),
    updateAgent: vi.fn(async () => { throw new Error("not stubbed"); }),
    csrfToken: () => "t",
    ...over,
  } as unknown as Api;
}

describe("App after an update", () => {
  it("says the page is older than the server, with Reload; and shows which Orcie runs in the footer", async () => {
    const api = fakeApi({ status: vi.fn(async () => ({ version: "0.0.53", build: "0.0.53+2222222bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb" })) });
    render(<App api={api} EventSourceImpl={FakeES as never} pollMs={0} />);
    expect(await screen.findByTestId("update-available")).toHaveTextContent("Orcie was updated to 0.0.53");
    expect(screen.getByTestId("update-reload")).toHaveTextContent("Reload");
    expect(screen.getByTestId("version-line")).toHaveTextContent("Orcie 0.0.53 (2222222) · Update ready: reload");
  });
  it("a member never asks for the version", async () => {
    const status = vi.fn(async () => ({ version: "0.0.53", build: "dev" }));
    render(<App api={fakeApi({ status })} EventSourceImpl={FakeES as never} pollMs={0} isOwner={false} />);
    await screen.findByText("echo");
    expect(status).not.toHaveBeenCalled();
    expect(screen.queryByTestId("version-line")).toBeNull();
  });
  it("says nothing when the page and the server are the same build", async () => {
    const api = fakeApi({ status: vi.fn(async () => ({ version: "0.0.52", build: "0.0.52+1111111aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" })) });
    render(<App api={api} EventSourceImpl={FakeES as never} pollMs={0} />);
    expect(await screen.findByTestId("version-line")).toHaveTextContent("Orcie 0.0.52 (1111111)");
    expect(screen.getByTestId("version-line")).not.toHaveTextContent("Update ready");
    expect(screen.queryByTestId("update-available")).toBeNull();
  });
});
