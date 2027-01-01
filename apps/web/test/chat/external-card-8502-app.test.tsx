// #1631 gap 6 (#8502) [automapal-orcie-fe-3]: App decides an off card has lapsed only from an agent list read after the off.
// A pause reaches GET /api/agents later than the typing off, so a list read before it is stale: the card must not drop on it.
import { act, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { App } from "../../src/App";
import type { Api } from "../../src/api";

let es: FakeES | undefined;
class FakeES {
  onmessage: ((e: { data: string }) => void) | null = null; onerror: (() => void) | null = null; onopen: (() => void) | null = null;
  constructor(public url: string) { es = this; }
  close() { /* */ }
}
const session = { personId: "owner", displayName: "Owner", role: "owner", secondFactorPassed: true, csrfToken: "t" };
const convs = [{ id: "dm-echo", kind: "owner-dm", title: "echo", unread: 0, lastSeq: 0, lastMessageAt: null }];
const agent = (paused: boolean) => ({ id: "a1", name: "Far", kind: "external", status: "idle", paused, lastSeenAt: new Date().toISOString() });
const api = (agents: () => unknown[]) => ({
  session: vi.fn(async () => session), conversations: vi.fn(async () => convs), messages: vi.fn(async () => []),
  providers: vi.fn(async () => []), modelsByProvider: vi.fn(async () => []), agents: vi.fn(async () => agents()),
  pauseState: vi.fn(async () => ({ paused: false })),
  authMethods: vi.fn(async () => ({ google: false })), csrfToken: () => "t", version: vi.fn(async () => ({ version: "0.0.53", build: "x" })),
} as unknown as Api);
let id = 0;
const send = (ev: Record<string, unknown>) => act(() => { es!.onmessage?.({ data: JSON.stringify({ id: ++id, ...ev }) }); });
const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 20)); });
const typing = (on: boolean) => send({ type: "typing", conversationId: "dm-echo", agentId: "a1", on, ...(on ? { claimId: "c".repeat(32), claimAt: new Date().toISOString() } : {}) });

describe("App: an off card and a stale agent list (#8502)", () => {
  it("the agent is paused, the off comes first: the card shows blocked once the agents are read again", async () => {
    let paused = false;
    const a = api(() => [agent(paused)]);
    window.history.pushState({}, "", "/c/dm-echo");
    render(<App api={a} EventSourceImpl={FakeES as never} pollMs={0} />);
    expect(await screen.findByTestId("conversation-list")).toBeInTheDocument();
    await flush();
    typing(true);
    expect(await screen.findByTestId("room-external-card")).toBeInTheDocument();
    const reads = (a.agents as ReturnType<typeof vi.fn>).mock.calls.length;
    paused = true; // the server paused the agent; the app's list still says it is not
    typing(false);
    await flush();
    expect((a.agents as ReturnType<typeof vi.fn>).mock.calls.length).toBeGreaterThan(reads);
    const card = await screen.findByTestId("room-external-card");
    expect(card.dataset.state).toBe("blocked");
    expect(within(card).getByTestId("room-external-card-blocked")).toBeInTheDocument();
  });
  it("not blocked by the fresh list: the card lapses", async () => {
    const a = api(() => [agent(false)]);
    window.history.pushState({}, "", "/c/dm-echo");
    render(<App api={a} EventSourceImpl={FakeES as never} pollMs={0} />);
    expect(await screen.findByTestId("conversation-list")).toBeInTheDocument();
    await flush();
    typing(true);
    expect(await screen.findByTestId("room-external-card")).toBeInTheDocument();
    typing(false);
    await flush();
    expect(screen.queryByTestId("room-external-card")).toBeNull();
  });
});
