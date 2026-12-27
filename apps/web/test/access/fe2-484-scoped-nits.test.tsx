// @vitest-environment jsdom
// #484 nits [automapal-orcie-fe-2] (lead on PR 1394): a scoped owner at /tasks or /reminders gets a "full owner's page" card, not
// an empty pane; and a later session that changes the owner's scope is followed both ways.
import { render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { App } from "../../src/App";
import { Api } from "../../src/api";

class FakeES { onmessage = null; onerror = null; onopen = null; constructor(public url: string) { /* */ } close() { /* */ } }
afterEach(() => { vi.unstubAllGlobals(); window.history.pushState({}, "", "/"); });

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const FULL_ONLY = /^\/api\/(people|tasks|reminders|providers|pause|drain|doctor)(\/|$)/;

function server(start: { scoped: boolean }) {
  const st = { ...start };
  const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
    const path = new URL(String(input), "http://localhost").pathname;
    if (path === "/api/session") return json(200, { personId: "p2", displayName: "Sam", role: "owner", secondFactorPassed: true, csrfToken: "t", features: st.scoped ? { requests: true } : { requests: true, drain: true, exports: true }, ...(st.scoped ? { scopedOwner: true } : {}) });
    if (st.scoped && FULL_ONLY.test(path)) return json(403, { error: "full_owner_only" });
    if (path === "/api/agents") return json(200, { agents: [{ id: "w1", name: "Writer", dmId: "dm-w1", status: "idle" }] });
    if (path === "/api/conversations") return json(200, { conversations: [{ id: "dm-w1", kind: "owner-dm", title: "Writer", unread: 0, lastSeq: 0, lastMessageAt: null, memberIds: ["w1"] }] });
    return json(200, Object.fromEntries(["people", "providers", "tasks", "reminders", "requests", "messages", "items"].map((k) => [k, []])));
  });
  return { api: new Api({ fetch: fetchImpl as unknown as typeof fetch }), st, fetchImpl };
}

describe("#484 nits: scoped owner at /tasks and /reminders", () => {
  it.each(["/tasks", "/reminders", "/reminders/w1"])("%s shows the full owner's page card, in en", async (path) => {
    window.history.pushState({}, "", path);
    render(<App api={server({ scoped: true }).api} EventSourceImpl={FakeES as never} pollMs={0} />);
    expect(await screen.findByTestId("full-owner-page-only")).toHaveTextContent("Only a full owner can open this page.");
    expect(screen.getByTestId("full-owner-page-home")).toHaveTextContent("Go to Home");
  });

  it("a full owner at /tasks gets no card", async () => {
    window.history.pushState({}, "", "/tasks");
    const { fetchImpl } = server({ scoped: false });
    render(<App api={new Api({ fetch: fetchImpl as unknown as typeof fetch })} EventSourceImpl={FakeES as never} pollMs={0} />);
    await waitFor(() => expect(fetchImpl.mock.calls.some((c) => String(c[0]).includes("/api/tasks"))).toBe(true));
    expect(screen.queryByTestId("full-owner-page-only")).toBeNull();
  });
});

describe("#484 nits: a later session's scope is followed", () => {
  it("scoped, then full owner: the card goes, People is probed and the full-owner reads run", async () => {
    window.history.pushState({}, "", "/tasks");
    const { api, st, fetchImpl } = server({ scoped: true });
    render(<App api={api} EventSourceImpl={FakeES as never} pollMs={50} />);
    await screen.findByTestId("full-owner-page-only");
    expect(fetchImpl.mock.calls.some((c) => /\/api\/(people|providers)$/.test(String(c[0])))).toBe(false);
    st.scoped = false;
    await waitFor(() => expect(screen.queryByTestId("full-owner-page-only")).toBeNull());
    await waitFor(() => { for (const r of ["/api/people", "/api/providers", "/api/pause", "/api/drain"]) expect(fetchImpl.mock.calls.some((c) => String(c[0]).endsWith(r)), r).toBe(true); });
  });

  it("full owner, then scoped: the card comes", async () => {
    window.history.pushState({}, "", "/tasks");
    const { api, st, fetchImpl } = server({ scoped: false });
    render(<App api={api} EventSourceImpl={FakeES as never} pollMs={50} />);
    await waitFor(() => expect(fetchImpl.mock.calls.some((c) => String(c[0]).includes("/api/tasks"))).toBe(true));
    expect(screen.queryByTestId("full-owner-page-only")).toBeNull();
    st.scoped = true;
    expect(await screen.findByTestId("full-owner-page-only")).toBeInTheDocument();
  });
});
