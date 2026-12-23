// C3 (D82) web slice 2: what a peer shared with us, my DM with one of its agents (refetched on `remotedm.updated`, never
// polled), and "From other orgs" on my agent's profile, against a mocked API. Author: automapal-orcie-fe-2.
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Api } from "../../src/api";
import { PairingSection } from "../../src/Pairing";
import { PeerAgentsPanel, PeerConversations, RemoteDmView } from "../../src/RemoteAgents";
import { applyEvent, initialState, remoteDmKey } from "../../src/stream-state";
import { openStream } from "../../src/stream-client";
import type { PeerView, StreamEvent } from "../../src/contract";
import { setLocale } from "../../src/i18n";

afterEach(() => { cleanup(); vi.useRealTimers(); act(() => setLocale("en")); localStorage.clear(); });

const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { "Content-Type": "application/json" } });
const DM1 = "11111111-1111-4111-8111-111111111111", DM2 = "22222222-2222-4222-8222-222222222222";
const AT = "2026-12-18T10:00:00.000Z";
const REX = { ref: "r_AbC123", name: "Rex", role: "Researcher" };
const peer = (o: Partial<PeerView> = {}): PeerView => ({
  id: "peer_1", instanceId: "0".repeat(32), name: "Studio Mac", fingerprint: "a1b2 c3d4 e5f6 0718 293a 4b5c", state: "active", confirmedByMe: true,
  confirmedByPeer: true, connected: true, via: "direct", address: "100.64.0.7:7792", createdAt: "2026-12-04T10:00:00Z", ...o,
});

async function apiWith(handler: (url: string, init?: RequestInit) => Response | Promise<Response>) {
  const calls: [string, string, unknown][] = [];
  const f = vi.fn(async (u: RequestInfo | URL, i?: RequestInit) => {
    const url = String(u);
    calls.push([i?.method ?? "GET", url, i?.body ? JSON.parse(String(i.body)) : undefined]);
    return url === "/api/session" ? json({ csrfToken: "t", features: { sharedAgents: true } }) : handler(url, i);
  });
  const api = new Api({ fetch: f as unknown as typeof fetch });
  await api.session();
  return { api, calls, gets: (path: string) => calls.filter(([m, u]) => m === "GET" && u === path).length };
}

describe("remotedm.updated on the stream", () => {
  it("bumps a counter for that peer and ref only; malformed ids change nothing", () => {
    const ev = (id: number, o: Record<string, unknown>) => ({ id, type: "remotedm.updated", peerId: "peer_1", ref: REX.ref, dmId: DM1, ...o }) as StreamEvent;
    let s = applyEvent(initialState(), ev(1, {}));
    s = applyEvent(s, ev(2, {}));
    s = applyEvent(s, ev(3, { ref: "other_ref" }));
    expect(s.remoteDms).toEqual({ [remoteDmKey("peer_1", REX.ref)]: 2, [remoteDmKey("peer_1", "other_ref")]: 1 });
    const bad = applyEvent(s, ev(4, { ref: "../x" }));
    expect(bad.remoteDms).toEqual(s.remoteDms);
    expect(bad.lastEventId).toBe(4);
  });
  it("the stream client passes it through (mutation: leave it out of the known types)", () => {
    const got: StreamEvent[] = [];
    let es: { onmessage: ((e: { data: string }) => void) | null } | undefined;
    class FakeES { onmessage: ((e: { data: string }) => void) | null = null; onerror = null; constructor() { es = this; } close() { /* */ } }
    openStream({ EventSourceImpl: FakeES as never, onEvent: (e) => got.push(e) });
    es!.onmessage!({ data: JSON.stringify({ id: 1, type: "remotedm.updated", peerId: "peer_1", ref: REX.ref, dmId: DM1 }) });
    expect(got.map((e) => e.type)).toEqual(["remotedm.updated"]);
  });
});

describe("what the peer shared with us", () => {
  it("flag off: no Their agents button and no C3 route; flag on: only an active pairing has it", async () => {
    const h = (u: string) => (u === "/api/peers" ? json({ peers: [peer(), peer({ id: "peer_2", state: "pending_confirm", confirmedByMe: false })], codes: [] }) : json({}, 404));
    const off = await apiWith(h);
    const { unmount } = render(<PairingSection api={off.api} onSignedOut={vi.fn()} pollMs={0} />);
    await screen.findAllByTestId("pair-row");
    expect(screen.queryByTestId("pair-row-theirs")).toBeNull();
    expect(off.calls.filter(([, u]) => /\/agents/.test(u))).toEqual([]);
    unmount();
    const on = await apiWith(h);
    render(<PairingSection api={on.api} onSignedOut={vi.fn()} pollMs={0} sharedAgents />);
    await screen.findAllByTestId("pair-row");
    expect(screen.getAllByTestId("pair-row-theirs")).toHaveLength(1);
  });
  it("lists the peer's agents with only their name and role, says when the list is stale, and opens a DM", async () => {
    const { api } = await apiWith((u) => {
      if (u === "/api/peers/peer_1/agents") return json({ agents: [{ ...REX, agentId: "secret", model: "m" }, { ref: "../bad", name: "x", role: "" }], stale: true });
      if (u === `/api/peers/peer_1/agents/${REX.ref}/messages`) return json({ messages: [] });
      return json({}, 404);
    });
    render(<PeerAgentsPanel api={api} peer={{ id: "peer_1", name: "Studio Mac" }} onClose={vi.fn()} onSignedOut={vi.fn()} />);
    const rows = await screen.findAllByTestId("peer-agent");
    expect(rows.map((r) => r.getAttribute("data-ref"))).toEqual([REX.ref]);
    expect(rows[0]).toHaveTextContent("Rex · Researcher");
    expect(screen.getByTestId("peer-agents-stale")).toHaveTextContent("Studio Mac isn't connected, so this list may be out of date.");
    expect(await api.peerAgents("peer_1")).toEqual({ agents: [REX], stale: true });
    fireEvent.click(screen.getByTestId("peer-agent-message"));
    expect(await screen.findByTestId("remote-dm-empty")).toHaveTextContent("No messages with Rex yet.");
  });
});

describe("the remote DM view", () => {
  const thread = (msgs: unknown[]) => (u: string, i?: RequestInit) => {
    if (u === `/api/peers/peer_1/agents/${REX.ref}/messages` && i?.method === "POST") return json({ dmId: DM2 }, 202);
    if (u === `/api/peers/peer_1/agents/${REX.ref}/messages`) return json({ messages: msgs });
    return json({}, 404);
  };
  const MSGS = [
    { dmId: DM1, from: "me", text: "Hi\nthere", at: AT, state: "answered" },
    { dmId: DM1, from: "agent", text: "Hello \u202eback", at: AT, state: "answered" },
    { dmId: DM2, from: "me", text: "Again", at: AT, state: "refused", reason: "unavailable" },
  ];
  it("api.remoteDm keeps tainted:true on an agent reply only (C3 §13 test 11)", async () => {
    const d = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;
    const at = "2026-12-04T10:00:00Z";
    const { api } = await apiWith(() => json({ messages: [
      { dmId: d(1), from: "me", text: "hi", at, state: "answered", tainted: true },
      { dmId: d(1), from: "agent", text: "yo", at, state: "answered", tainted: true },
      { dmId: d(2), from: "agent", text: "odd", at, state: "answered", tainted: "yes" },
    ] }));
    const { messages } = await api.remoteDm("peer_1", REX.ref);
    expect(messages.map((m) => [m.from, m.tainted])).toEqual([["me", undefined], ["agent", true], ["agent", undefined]]);
  });
  it("shows the thread (line breaks kept, direction controls dropped) and each refusal's reason in our words", async () => {
    const { api } = await apiWith(thread(MSGS));
    render(<RemoteDmView api={api} peerId="peer_1" agent={REX} onClose={vi.fn()} onSignedOut={vi.fn()} />);
    const msgs = await screen.findAllByTestId("remote-dm-msg");
    expect(msgs.map((m) => m.getAttribute("data-from"))).toEqual(["me", "agent", "me"]);
    expect(msgs[0]!.querySelector(".remote-dm-text")!.textContent).toBe("Hi\nthere");
    expect(msgs[1]!.querySelector(".remote-dm-text")!.textContent).toBe("Hello back");
    expect(screen.getByTestId("remote-dm-refused")).toHaveTextContent("This agent is unavailable right now.");
  });
  it("Send posts {text}, then refetches; an event bump refetches; nothing is polled (mutations: refetch on a timer, or ignore the counter)", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { api, calls, gets } = await apiWith(thread([{ dmId: DM2, from: "me", text: "Q", at: AT, state: "sent" }]));
    const path = `/api/peers/peer_1/agents/${REX.ref}/messages`;
    const close = vi.fn(), out = vi.fn();
    const { rerender } = render(<RemoteDmView api={api} peerId="peer_1" agent={REX} changes={0} onClose={close} onSignedOut={out} />);
    expect(await screen.findByTestId("remote-dm-waiting")).toHaveTextContent("Sent. Waiting for an answer.");
    expect(gets(path)).toBe(1);
    fireEvent.change(screen.getByTestId("remote-dm-text"), { target: { value: "What's new?" } });
    fireEvent.click(screen.getByTestId("remote-dm-send"));
    await waitFor(() => expect(gets(path)).toBe(2));
    expect(calls.find(([m]) => m === "POST")).toEqual(["POST", path, { text: "What's new?" }]);
    await act(async () => { await vi.advanceTimersByTimeAsync(120_000); });
    expect(gets(path)).toBe(2);
    rerender(<RemoteDmView api={api} peerId="peer_1" agent={REX} changes={0} onClose={vi.fn()} onSignedOut={vi.fn()} />); // new callbacks too
    await act(async () => { await vi.advanceTimersByTimeAsync(50); });
    expect(gets(path)).toBe(2); // a rerender alone doesn't refetch
    rerender(<RemoteDmView api={api} peerId="peer_1" agent={REX} changes={1} onClose={close} onSignedOut={out} />);
    await waitFor(() => expect(gets(path)).toBe(3));
  });
  it.each([
    [409, "peer_offline", "The other Orcie isn't connected right now. Try again later."],
    [409, "peer_not_active", "This pairing isn't active, so nothing can be shared with it."],
    [429, "rate_limited", "Too many messages at once. Wait a minute, then try again."],
    [413, "too_big", "That message is too long."],
  ])("a %i %s refusal says so in our words", async (status, code, words) => {
    const { api } = await apiWith((u, i) => (i?.method === "POST" ? json({ error: "server words", code }, status) : json({ messages: [] })));
    render(<RemoteDmView api={api} peerId="peer_1" agent={REX} onClose={vi.fn()} onSignedOut={vi.fn()} />);
    fireEvent.change(await screen.findByTestId("remote-dm-text"), { target: { value: "hi" } });
    fireEvent.click(screen.getByTestId("remote-dm-send"));
    const e = await screen.findByTestId("remote-dm-error");
    expect(e).toHaveTextContent(words);
    expect(e).not.toHaveTextContent("server words");
  });
  it("a thread that couldn't be loaded shows the error only, never 'No messages yet' (found in the browser check)", async () => {
    const { api } = await apiWith(() => json({ error: "not_found", code: "not_found" }, 404));
    render(<RemoteDmView api={api} peerId="peer_1" agent={REX} onClose={vi.fn()} onSignedOut={vi.fn()} />);
    expect(await screen.findByTestId("remote-dm-error")).toHaveTextContent("That agent or pairing is gone.");
    expect(screen.queryByTestId("remote-dm-empty")).toBeNull();
  });
  it("text over 8 KiB of UTF-8 can't be sent", async () => {
    const { api, calls } = await apiWith(thread([]));
    render(<RemoteDmView api={api} peerId="peer_1" agent={REX} onClose={vi.fn()} onSignedOut={vi.fn()} />);
    fireEvent.change(await screen.findByTestId("remote-dm-text"), { target: { value: "界".repeat(2731) } }); // 8193 bytes
    expect(screen.getByTestId("remote-dm-too-big")).toBeInTheDocument();
    expect((screen.getByTestId("remote-dm-send") as HTMLButtonElement).disabled).toBe(true);
    await expect(api.sendRemoteDm("peer_1", REX.ref, "界".repeat(2731))).rejects.toThrow();
    expect(calls.some(([m]) => m === "POST")).toBe(false);
  });
  it("zh-CN: the view and a refusal are in Chinese", async () => {
    act(() => setLocale("zh-CN"));
    const { api } = await apiWith(thread([{ dmId: DM2, from: "me", text: "Q", at: AT, state: "refused", reason: "not_shared" }]));
    render(<RemoteDmView api={api} peerId="peer_1" agent={REX} onClose={vi.fn()} onSignedOut={vi.fn()} />);
    expect(await screen.findByTestId("remote-dm-refused")).toHaveTextContent("这个智能体已不再与你共享。");
    expect(screen.getByTestId("remote-dm")).toHaveTextContent("与 Rex 的消息");
  });
});

describe("From other orgs on my agent's profile", () => {
  it("lists its peer conversations newest first and opens one; none says so", async () => {
    const list = [
      { conversationId: "conv_old", peerId: "peer_1", peerName: "Studio Mac", lastAt: "2026-12-17T10:00:00.000Z" },
      { conversationId: "conv_new", peerId: "peer_2", peerName: "Acme", lastAt: "2026-12-18T10:00:00.000Z" },
      { conversationId: "../x", peerId: "peer_2", peerName: "bad", lastAt: AT },
    ];
    const { api } = await apiWith((u) => (u === "/api/agents/agent_ada/peer-conversations" ? json({ conversations: list }) : json({ conversations: [] })));
    const onOpen = vi.fn();
    const { unmount } = render(<PeerConversations api={api} agentId="agent_ada" name="Ada" onOpen={onOpen} />);
    const items = await screen.findAllByTestId("peer-conversation");
    expect(screen.getByText("From other orgs")).toBeInTheDocument();
    expect(items.map((i) => i.textContent)).toEqual(["Acme", "Studio Mac"]);
    fireEvent.click(items[0]!);
    expect(onOpen).toHaveBeenCalledWith("conv_new");
    unmount();
    render(<PeerConversations api={api} agentId="agent_ben" name="Ben" />);
    expect(await screen.findByTestId("peer-conversations-none")).toHaveTextContent("No one from a paired Orcie has messaged Ben yet.");
  });
});
