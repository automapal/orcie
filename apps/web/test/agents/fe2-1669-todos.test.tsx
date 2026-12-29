// #1669 slice 4 [automapal-orcie-fe-2]: personal to-dos (d1669 §2, §7). A to-do an agent hands a room member shows as a card in
// the member's personal queue (Needs you) with room, agent, on behalf of, title, body, action, https links and due date, and
// Done, Rework and Reject with an optional note. The queue's badge counts them. A to-do never grants access, and the card says so.
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { NeedsPage } from "../../src/NeedsPage";
import { App } from "../../src/App";
import { Api, ApiError, normalizeTodos } from "../../src/api";
import { todoDueDay } from "../../src/Todos";
import type { ConversationView } from "../../src/contract";
import { setLocale, t } from "../../src/i18n";

class FakeES { onmessage = null; onerror = null; onopen = null; constructor(public url: string) {} close() { /* */ } }
afterEach(() => { act(() => setLocale("en")); localStorage.clear(); window.history.replaceState({}, "", "/"); vi.useRealTimers(); });

const todo = (over: Record<string, unknown> = {}) => ({
  id: "td_1", state: "open",
  source: { conversationId: "room-ops", roomTitle: "Ops", agentId: "ada", agentName: "Ada", onBehalfOf: { id: "p_ann", name: "Ann" } }, recipientId: "pat",
  title: "Review the MR", body: "The deploy fix is ready.", action: "Review and merge the MR",
  links: [{ label: "MR 12", url: "https://git.example.com/mr/12" }], due: "2026-12-30", createdAt: "2026-12-20T10:00:00Z", ...over,
});

function server(rows: Record<string, unknown>[]) {
  let all = rows.map((r) => todo(r));
  const todos = vi.fn(async () => normalizeTodos({ todos: all.filter((r) => r.state === "open") }));
  const actOnTodo = vi.fn(async (id: string, action: string, _note?: string) => {
    const r = all.find((x) => x.id === id)!;
    r.state = action === "complete" ? "done" : action === "rework" ? "rework" : "rejected";
    all = [...all];
    return normalizeTodos([r])[0]!;
  });
  return { todos, actOnTodo, requests: vi.fn(async () => ({ requests: [], openCount: 0 })), promises: vi.fn(async () => []) };
}
const page = (api: object, onTodosCount = vi.fn(), onOpenConversation = vi.fn(), requests = true) =>
  render(<NeedsPage api={api as unknown as Api} agents={[{ id: "ada", name: "Ada" }]} changes={0} onOpenConversation={onOpenConversation} onSignedOut={() => undefined} onCount={() => undefined}
    onTodosCount={onTodosCount} todosChanges={0} requests={requests} viewer={{ member: true, meId: "pat" }} />);
const cardOf = (id: string) => screen.getAllByTestId("todo-card").find((c) => c.dataset.id === id)!;

describe("#1669 the to-do data", () => {
  it("fe2-1669-normalize: keeps https links only (at most 5), drops bad rows, and cuts text to the limits", () => {
    const links = [{ label: "a", url: "http://x.example" }, { label: "b", url: "javascript:alert(1)" }, ...Array.from({ length: 7 }, (_, i) => ({ label: `l${i}`, url: `https://x.example/${i}` }))];
    const out = normalizeTodos([
      todo({ links, title: "x".repeat(300) }),
      todo({ id: "bad id" }), todo({ id: "td_2", state: "weird" }), todo({ id: "td_3", title: "" }), todo({ id: "td_4", source: null }),
      todo({ id: "td_5", createdAt: "yesterday" }), todo({ id: "td_6", tainted: true, due: "soon", onBehalfOf: undefined }),
    ]);
    expect(out.map((x) => x.id)).toEqual(["td_1", "td_6"]);
    expect(out[0]!.links!.map((l) => l.url)).toEqual([0, 1, 2, 3, 4].map((i) => `https://x.example/${i}`));
    expect(out[0]!.title).toHaveLength(120);
    expect(out[1]!.tainted).toBe(true);
    expect(out[1]!.due).toBeUndefined();
    expect(normalizeTodos([todo()])).toHaveLength(1);
    expect(normalizeTodos({ todos: [todo()] })[0]!.recipientId).toBe("pat");
    expect(normalizeTodos("nope")).toEqual([]);
  });

  it("fe2-1669-api: GET /api/todos, POST complete|rework|reject with the trimmed note or {}, and no call for a bad id", async () => {
    const calls: [string, RequestInit | undefined][] = [];
    const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { "content-type": "application/json" } });
    const f = vi.fn(async (u: unknown, i?: RequestInit) => {
      calls.push([String(u), i]);
      if (String(u) === "/api/session") return json({ personId: "pat", role: "member", csrfToken: "t" });
      if (String(u) === "/api/todos") return json({ todos: [todo()] });
      return json({ todo: todo({ state: "done", note: "ok" }) });
    });
    const api = new Api({ fetch: f as unknown as typeof fetch });
    await api.session();
    expect((await api.todos())!.map((x) => x.id)).toEqual(["td_1"]);
    expect((await api.actOnTodo("td_1", "complete", "  ok  ")).state).toBe("done");
    await api.actOnTodo("td_1", "reject", "   ");
    const posts = calls.filter(([, i]) => i?.method === "POST");
    expect(posts.map(([u]) => u)).toEqual(["/api/todos/td_1/complete", "/api/todos/td_1/reject"]);
    expect(JSON.parse(String(posts[0]![1]!.body))).toEqual({ note: "ok" });
    expect(JSON.parse(String(posts[1]![1]!.body))).toEqual({});
    const n = f.mock.calls.length;
    await expect(api.actOnTodo("../x", "complete")).rejects.toThrow();
    await expect(api.actOnTodo("td_1", "approve" as never)).rejects.toThrow();
    expect(f.mock.calls.length).toBe(n);
  });

  it("fe2-1669-api-missing: a server without to-dos (404) gives undefined, not an error", async () => {
    const f = vi.fn(async (u: unknown) => String(u) === "/api/session" ? new Response(JSON.stringify({ csrfToken: "t" }), { status: 200, headers: { "content-type": "application/json" } }) : new Response("{}", { status: 404, headers: { "content-type": "application/json" } }));
    const api = new Api({ fetch: f as unknown as typeof fetch });
    await api.session();
    expect(await api.todos()).toBeUndefined();
  });
});

describe.each(["en", "zh-CN"] as const)("#1669 To-dos on Needs you (%s)", (lang) => {
  const setup = () => act(() => setLocale(lang));

  it("fe2-1669-card: shows every field, says it grants no access, marks tainted text, and counts the to-dos", async () => {
    setup();
    const api = server([{}, { id: "td_2", tainted: true, due: undefined, source: { conversationId: "room-ops", roomTitle: "Ops", agentId: "ada", agentName: "Ada" } }]);
    const onCount = vi.fn();
    const open = vi.fn();
    page(api, onCount, open);
    await waitFor(() => expect(screen.getAllByTestId("todo-card")).toHaveLength(2));
    expect(screen.getByTestId("todos-section")).toBeInTheDocument();
    expect(screen.getByTestId("todos-count")).toHaveTextContent("2");
    const c = within(cardOf("td_1"));
    expect(c.getByTestId("todo-agent")).toHaveTextContent("Ada");
    expect(c.getByTestId("todo-room")).toHaveTextContent("Ops");
    expect(c.getByTestId("todo-behalf")).toHaveTextContent("Ann");
    expect(c.getByTestId("todo-title")).toHaveTextContent("Review the MR");
    expect(c.getByTestId("todo-body")).toHaveTextContent("The deploy fix is ready.");
    expect(c.getByTestId("todo-action")).toHaveTextContent("Review and merge the MR");
    const link = c.getByTestId("todo-link");
    expect(link).toHaveAttribute("href", "https://git.example.com/mr/12");
    expect(link).toHaveAttribute("target", "_blank");
    expect(link.getAttribute("rel")).toContain("noopener");
    expect(c.getByTestId("todo-due")).toHaveTextContent(todoDueDay("2026-12-30"));
    expect(c.getByTestId("todo-no-access")).toHaveTextContent(t("todos.noAccess"));
    expect(c.queryByTestId("todo-tainted")).toBeNull();
    const d = within(cardOf("td_2"));
    expect(d.getByTestId("todo-tainted")).toHaveTextContent(t("needs.tainted"));
    expect(d.queryByTestId("todo-behalf")).toBeNull();
    expect(d.queryByTestId("todo-due")).toBeNull();
    expect(onCount).toHaveBeenLastCalledWith(2);
    fireEvent.click(c.getByTestId("todo-room"));
    expect(open).toHaveBeenCalledWith("room-ops");
  });

  it.each([["todo-done", "complete", "todos.done.complete"], ["todo-rework", "rework", "todos.done.rework"], ["todo-reject", "reject", "todos.done.reject"]] as const)(
    "fe2-1669-act: %s sends %s with the note, the card leaves, and the status line says so", async (testid, action, key) => {
      setup();
      const api = server([{}, { id: "td_2", title: "Second" }]);
      const onCount = vi.fn();
      page(api, onCount);
      await waitFor(() => expect(screen.getAllByTestId("todo-card")).toHaveLength(2));
      fireEvent.change(within(cardOf("td_1")).getByTestId("todo-note"), { target: { value: "looks fine" } });
      fireEvent.click(within(cardOf("td_1")).getByTestId(testid));
      await waitFor(() => expect(api.actOnTodo).toHaveBeenCalledWith("td_1", action, "looks fine"));
      await waitFor(() => expect(screen.getAllByTestId("todo-card")).toHaveLength(1));
      expect(screen.getByTestId("todos-status")).toHaveTextContent(t(key, { title: "Review the MR" }));
      expect(onCount).toHaveBeenLastCalledWith(1);
    });

  it("fe2-1669-closed: a 409 todo_closed and a 403 recipient_not_eligible are said plainly as alerts", async () => {
    setup();
    const api = { ...server([{}]), actOnTodo: vi.fn(async () => { throw new ApiError(409, "todo_closed"); }) };
    const { unmount } = page(api);
    fireEvent.click(within(await screen.findByTestId("todo-card")).getByTestId("todo-done"));
    const err = await screen.findByTestId("todo-error");
    expect(err).toHaveAttribute("role", "alert");
    expect(err).toHaveTextContent(t("todos.err.closed"));
    unmount();
    const api2 = { ...server([{}]), actOnTodo: vi.fn(async () => { throw new ApiError(403, "recipient_not_eligible"); }) };
    page(api2);
    fireEvent.click(within(await screen.findByTestId("todo-card")).getByTestId("todo-reject"));
    expect(await screen.findByTestId("todo-error")).toHaveTextContent(t("todos.err.noAccess"));
  });

  it("fe2-1669-none: with no to-dos there is no section, and a server without to-dos is not an error", async () => {
    setup();
    const onCount = vi.fn();
    const { unmount } = page(server([]), onCount);
    await waitFor(() => expect(onCount).toHaveBeenCalledWith(0));
    expect(screen.queryByTestId("todos-section")).toBeNull();
    unmount();
    page({ ...server([]), todos: vi.fn(async () => undefined) });
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByTestId("todos-error")).toBeNull();
  });

  it("fe2-1669-todos-only: with requests={false} the page shows only the to-dos and never reads requests", async () => {
    setup();
    const api = server([{}]);
    page(api, vi.fn(), vi.fn(), false);
    await screen.findByTestId("todo-card");
    expect(screen.queryByTestId("needs-tab")).toBeNull();
    expect(api.requests).not.toHaveBeenCalled();
  });
});

const conv = (id: string, kind: string, title: string) => ({ id, kind, title, unread: 0, lastSeq: 0, lastMessageAt: null, memberIds: [] }) as unknown as ConversationView;
function memberApi(rows: Record<string, unknown>[]) {
  return Object.assign({
    session: vi.fn(async () => ({ personId: "pat", displayName: "Pat", role: "member", secondFactorPassed: true, csrfToken: "t", features: { requests: true } })),
    conversations: vi.fn(async () => [conv("room-ops", "room", "Ops")]),
    messages: vi.fn(async () => []), agents: vi.fn(async () => []), people: vi.fn(async () => []),
    managedOrg: vi.fn(async () => []),
    authMethods: vi.fn(async () => ({ google: false })), peers: vi.fn(async () => []), providers: vi.fn(async () => []),
    version: vi.fn(async () => ({ version: "dev" })), csrfToken: () => "t", personId: "pat",
  }, server(rows)) as unknown as Api & ReturnType<typeof server>;
}

describe.each(["en", "zh-CN"] as const)("#1669 the app for a member with to-dos (%s)", (lang) => {
  it("fe2-1669-app-member: a member who manages no agent but has to-dos gets the Needs you row with the count, and /needs shows them", async () => {
    act(() => setLocale(lang));
    window.history.replaceState({}, "", "/needs");
    const api = memberApi([{}, { id: "td_2", title: "Second" }]);
    render(<App api={api} EventSourceImpl={FakeES as never} pollMs={0} versionPollMs={0} isOwner={false} />);
    expect(await screen.findByTestId("todos-section")).toBeInTheDocument();
    expect(screen.queryByTestId("owner-only-page")).toBeNull();
    expect(screen.getByTestId("open-needs")).toBeInTheDocument();
    await waitFor(() => expect(screen.getByTestId("needs-count")).toHaveTextContent("2"));
    expect(screen.getAllByTestId("todo-card")).toHaveLength(2);
    expect(screen.queryByTestId("needs-tab")).toBeNull();
    expect(api.requests).not.toHaveBeenCalled();
  });
});

// #1669 re-land [automapal-orcie-fe-2]: #1691 opened the to-do routes to a scoped owner (D153), so a scoped owner reads their to-dos:
// the bell counts them and Needs you shows them, where it used to say the page is a full owner's.
function scopedOwnerApi(rows: Record<string, unknown>[]) {
  const api = memberApi(rows);
  return Object.assign(api, {
    session: vi.fn(async () => ({ personId: "sam", displayName: "Sam", role: "owner", scopedOwner: true, secondFactorPassed: true, csrfToken: "t", features: { requests: true } })),
    people: vi.fn(async () => { throw new ApiError(403, "full_owner_only"); }),
    scopedOwner: true, personId: "sam",
  });
}

describe.each(["en", "zh-CN"] as const)("#1669 the app for a scoped owner with to-dos (%s)", (lang) => {
  it("fe2-1669-app-scoped-owner: a scoped owner reads their to-dos: the bell counts them and /needs shows them", async () => {
    act(() => setLocale(lang));
    window.history.replaceState({}, "", "/needs");
    const api = scopedOwnerApi([{}, { id: "td_2", title: "Second" }]);
    render(<App api={api} EventSourceImpl={FakeES as never} pollMs={0} versionPollMs={0} isOwner />);
    await waitFor(() => expect(api.todos).toHaveBeenCalled());
    expect(await screen.findByTestId("todos-section")).toBeInTheDocument();
    expect(screen.queryByTestId("needs-full-owner-only")).toBeNull();
    expect(screen.getByTestId("open-needs")).toBeInTheDocument();
    await waitFor(() => expect(screen.getByTestId("needs-count")).toHaveTextContent("2"));
    expect(screen.getAllByTestId("todo-card")).toHaveLength(2);
    expect(screen.queryByTestId("needs-tab")).toBeNull();
    expect(api.people).not.toHaveBeenCalled();
  });
});

// #535 [automapal-orcie-fe-2]: the to-dos-only Needs you is for a scoped owner (D153). A full owner whose GET /api/people
// fails (a 500 or a network error) is not known to be scoped, so they must not get the to-dos-only page.
function fullOwnerPeopleFailsApi(rows: Record<string, unknown>[], fail: () => Error) {
  const api = memberApi(rows);
  return Object.assign(api, {
    session: vi.fn(async () => ({ personId: "ann", displayName: "Ann", role: "owner", secondFactorPassed: true, csrfToken: "t", features: { requests: true } })),
    people: vi.fn(async () => { throw fail(); }),
    personId: "ann",
  });
}

describe.each(["en", "zh-CN"] as const)("#1669 the app for a full owner whose People read fails (%s)", (lang) => {
  it.each([
    ["500", () => new ApiError(500, "internal")],
    ["network error", () => new TypeError("Failed to fetch")],
  ] as const)("fe2-1669-app-full-owner-people-%s: a full owner with to-dos keeps the full Needs you, not the to-dos-only one", async (_name, fail) => {
    act(() => setLocale(lang));
    window.history.replaceState({}, "", "/needs");
    const api = fullOwnerPeopleFailsApi([{}, { id: "td_2", title: "Second" }], fail);
    render(<App api={api} EventSourceImpl={FakeES as never} pollMs={0} versionPollMs={0} isOwner />);
    await waitFor(() => expect(api.people).toHaveBeenCalled());
    await waitFor(() => expect(api.todos).toHaveBeenCalled());
    await act(async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); });
    // They keep the full owner's Needs you (with its tabs), not a second to-dos-only page, and the sidebar row stays
    // gated on the People read, as it was before the to-dos.
    await waitFor(() => expect(screen.getAllByTestId("needs-tab").length).toBeGreaterThan(0));
    expect(screen.getAllByTestId("todos-section")).toHaveLength(1);
    expect(screen.queryByTestId("needs-full-owner-only")).toBeNull();
    expect(screen.queryByTestId("open-needs")).toBeNull();
  });
});
