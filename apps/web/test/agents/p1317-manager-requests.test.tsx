// #1317 decision 2 [automapal-orcie-fe-3]: a manager (member role) answers, snoozes and dismisses their agents' decision, input and
// fyi requests on Needs you, in en and zh-CN. Approval and password requests are never offered to them (the server lists and counts
// them, and answers 403 owner_only_request if one is tried; that error is said plainly). An answered row says who answered
// (answeredByMember): you, the owner or another manager; for the owner, the manager by name.
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { NeedsPage, answerWords, needsErrorText, type NeedsViewer } from "../../src/NeedsPage";
import { App } from "../../src/App";
import { Api, ApiError, normalizeRequests } from "../../src/api";
import type { ConversationView } from "../../src/contract";
import { setLocale, t } from "../../src/i18n";

class FakeES { onmessage = null; onerror = null; onopen = null; constructor(public url: string) {} close() { /* */ } }
afterEach(() => { act(() => setLocale("en")); localStorage.clear(); window.history.replaceState({}, "", "/"); vi.useRealTimers(); });

const req = (over: Record<string, unknown> = {}) => ({ id: 7, agentId: "ada", conversationId: "dm-ada", kind: "decision", state: "open", urgency: "normal", title: "Which DB?", createdAt: "2026-12-04T10:00:00Z", options: ["Postgres", "SQLite"], ...over });
const member: NeedsViewer = { member: true, meId: "pat" };

/** A fake GET /api/requests that, like the server, lists and counts the manager's approval and password requests too. */
function server(rows: Record<string, unknown>[]) {
  const all: Record<string, unknown>[] = rows.map((r) => req(r));
  const requests = vi.fn(async ({ state }: { state: string }) => {
    const shown = all.filter((r) => state === "history" ? ["answered", "dismissed", "expired"].includes(r.state as string) : r.state === state);
    return { requests: normalizeRequests(shown), openCount: all.filter((r) => r.state === "open").length };
  });
  const answerRequest = vi.fn(async (id: number, answer: object) => { const r = all.find((x) => x.id === id)!; r.state = "answered"; r.answer = answer; r.answeredByMember = "pat"; return undefined; });
  const dismissRequest = vi.fn(async (id: number) => { all.find((x) => x.id === id)!.state = "dismissed"; return undefined; });
  const snoozeRequest = vi.fn(async (id: number) => { const r = all.find((x) => x.id === id)!; r.state = "snoozed"; r.snoozedUntil = "2026-12-30T10:00:00Z"; return undefined; });
  const promises = vi.fn(async () => []);
  return { requests, answerRequest, dismissRequest, snoozeRequest, promises };
}
const MIXED = [{ id: 1, kind: "approval", action: "deploy", options: undefined }, { id: 2, kind: "password", site: "https://example.com", options: undefined }, { id: 3 }, { id: 4, kind: "input", options: undefined }, { id: 5, kind: "fyi", options: undefined }];
const page = (api: object, viewer: NeedsViewer | undefined, onCount = vi.fn(), canOpen?: (id: string) => boolean) =>
  render(<NeedsPage api={api as unknown as Api} agents={[{ id: "ada", name: "Ada" }]} changes={0} onOpenConversation={() => undefined} onSignedOut={() => undefined} onCount={onCount} viewer={viewer && { ...viewer, canOpen }} />);
const cardOf = (id: number) => screen.getAllByTestId("request-card").find((c) => c.dataset.id === String(id))!;

describe.each(["en", "zh-CN"] as const)("#1317 a manager on Needs you (%s)", (lang) => {
  const setup = () => act(() => setLocale(lang));

  it("p1317-member-kinds: lists decision, input and fyi only, counts those, and reads no promises; the owner still sees all", async () => {
    setup();
    const api = server(MIXED);
    const onCount = vi.fn();
    const { unmount } = page(api, member, onCount);
    await waitFor(() => expect(screen.getAllByTestId("request-card").map((c) => c.dataset.kind)).toEqual(["decision", "input", "fyi"]));
    expect(screen.queryByTestId("request-approve-warning")).toBeNull();
    expect(screen.queryByTestId("request-add-password")).toBeNull();
    expect(onCount).toHaveBeenLastCalledWith(3);
    expect(api.promises).not.toHaveBeenCalled();
    unmount();
    const owner = vi.fn();
    page(api, undefined, owner);
    await waitFor(() => expect(screen.getAllByTestId("request-card")).toHaveLength(5));
    expect(owner).toHaveBeenLastCalledWith(5);
  });

  it("p1317-member-answer: an option is answered, said in the status line, focus goes to the next card, and History says it was you", async () => {
    setup();
    const api = server(MIXED);
    page(api, member);
    await waitFor(() => expect(screen.getAllByTestId("request-card")).toHaveLength(3));
    const opt = within(cardOf(3)).getAllByTestId("request-option")[0]!;
    opt.focus();
    fireEvent.click(opt);
    await waitFor(() => expect(api.answerRequest).toHaveBeenCalledWith(3, { option: 0 }));
    await waitFor(() => expect(screen.getAllByTestId("request-card")).toHaveLength(2));
    expect(screen.getByTestId("needs-status")).toHaveTextContent(t("needs.done.answered", { id: 3 }));
    await waitFor(() => expect(document.activeElement).toBe(within(cardOf(4)).getByTestId("request-text")));
    fireEvent.click(screen.getAllByTestId("needs-tab").find((b) => b.dataset.tab === "history")!);
    await waitFor(() => expect(cardOf(3)).toBeTruthy());
    expect(within(cardOf(3)).getByTestId("request-answer")).toHaveTextContent(t("needs.answer.choseLabel", { n: 1, label: "Postgres" }));
  });

  it("p1317-member-snooze-dismiss: snooze from the keyboard and dismiss, each said in the status line", async () => {
    setup();
    const api = server([{ id: 3 }, { id: 4, kind: "input", options: undefined }]);
    page(api, member);
    await waitFor(() => expect(screen.getAllByTestId("request-card")).toHaveLength(2));
    const snooze = within(cardOf(3)).getByTestId("request-snooze");
    snooze.focus();
    fireEvent.click(snooze);
    const later = await waitFor(() => { const b = within(cardOf(3)).getAllByTestId("request-snooze-for")[0]!; expect(document.activeElement).toBe(b); return b; });
    fireEvent.click(later);
    await waitFor(() => expect(api.snoozeRequest).toHaveBeenCalledWith(3, 60));
    await waitFor(() => expect(screen.getByTestId("needs-status")).toHaveTextContent(t("needs.done.snoozed", { id: 3 })));
    fireEvent.click(await waitFor(() => within(cardOf(4)).getByTestId("request-dismiss")));
    await waitFor(() => expect(api.dismissRequest).toHaveBeenCalledWith(4));
    await waitFor(() => expect(screen.getByTestId("needs-status")).toHaveTextContent(t("needs.done.dismissed", { id: 4 })));
    expect(await screen.findByTestId("needs-empty")).toBeInTheDocument();
  });

  it("p1317-owner-only-error: a 403 owner_only_request is said plainly, as an alert that describes the card's buttons", async () => {
    setup();
    const api = { ...server([{ id: 3 }]), answerRequest: vi.fn(async () => { throw new ApiError(403, "owner_only_request"); }) };
    page(api, member);
    const opt = (await screen.findAllByTestId("request-option"))[0]!;
    opt.focus();
    fireEvent.click(opt);
    const err = await screen.findByTestId("request-error");
    expect(err).toHaveAttribute("role", "alert");
    expect(err).toHaveTextContent(t("needs.err.ownerOnly"));
    await waitFor(() => expect(document.activeElement).toBe(opt));
    expect(opt.getAttribute("aria-describedby")!.split(" ")).toContain(err.id);
    expect(needsErrorText(new ApiError(403, "owner_only_request"))).toBe(t("needs.err.ownerOnly"));
    expect(needsErrorText(new ApiError(403, "cannot_send"))).not.toBe(t("needs.err.ownerOnly"));
  });

  // #1363 QA-1 [automapal-orcie-fe-3]: a manager the owner made read-only is refused with 403 cannot_send.
  it("p1317-cannot-send: a 403 cannot_send says why, and every action on the page turns aria-disabled", async () => {
    setup();
    const api = { ...server([{ id: 3 }, { id: 4, kind: "input", options: undefined }]), answerRequest: vi.fn(async () => { throw new ApiError(403, "cannot_send"); }) };
    page(api, member);
    expect(screen.queryByTestId("needs-read-only")).toBeNull();
    const opt = (await screen.findAllByTestId("request-option"))[0]!;
    opt.focus();
    fireEvent.click(opt);
    const err = await screen.findByTestId("request-error");
    expect(err).toHaveAttribute("role", "alert");
    expect(err).toHaveTextContent(t("needs.err.readOnly"));
    await waitFor(() => expect(document.activeElement).toBe(opt));
    const note = screen.getByTestId("needs-read-only");
    expect(note).toHaveTextContent(t("needs.readOnly"));
    for (const b of within(screen.getByTestId("needs-panel")).getAllByRole("button")) {
      if (b.dataset.testid === "request-conversation") continue;
      expect(b).toHaveAttribute("aria-disabled", "true");
      expect(b.getAttribute("aria-describedby")!.split(" ")).toContain(note.id);
    }
    fireEvent.click(opt);
    fireEvent.click(within(cardOf(4)).getByTestId("request-dismiss"));
    expect(api.answerRequest).toHaveBeenCalledTimes(1);
    expect(api.dismissRequest).not.toHaveBeenCalled();
    expect(needsErrorText(new ApiError(403, "cannot_send"))).toBe(t("needs.err.readOnly"));
  });

  it("p1317-read-only-viewer: a manager without send rights reads the requests, is offered nothing, and is told why", async () => {
    setup();
    const api = server([{ id: 3 }, { id: 4, kind: "input", options: undefined }, { id: 5, kind: "fyi", options: undefined }]);
    page(api, { ...member, readOnly: true });
    await waitFor(() => expect(screen.getAllByTestId("request-card")).toHaveLength(3));
    expect(screen.getByTestId("needs-read-only")).toHaveTextContent(t("needs.readOnly"));
    expect(screen.getByText(t("needs.lead.member"))).toBeInTheDocument();
    const text = within(cardOf(4)).getByTestId("request-text");
    expect(text).toHaveAttribute("readonly");
    expect(text).toHaveAttribute("aria-disabled", "true");
    fireEvent.click(within(cardOf(3)).getAllByTestId("request-option")[0]!);
    fireEvent.click(within(cardOf(3)).getByTestId("request-snooze"));
    fireEvent.click(within(cardOf(5)).getByTestId("request-dismiss"));
    expect(api.answerRequest).not.toHaveBeenCalled();
    expect(api.dismissRequest).not.toHaveBeenCalled();
    expect(screen.queryAllByTestId("request-snooze-for")).toHaveLength(0);
    for (const b of within(screen.getByTestId("needs-panel")).getAllByRole("button")) if (b.dataset.testid !== "request-conversation") expect(b).toHaveAttribute("aria-disabled", "true");
  });

  it("p1317-owner-lead: the owner keeps the owner's lead and is never read-only, even if passed readOnly", async () => {
    setup();
    page(server([{ id: 3 }]), { readOnly: true });
    await screen.findAllByTestId("request-option");
    expect(screen.getByText(t("needs.lead"))).toBeInTheDocument();
    expect(screen.queryByTestId("needs-read-only")).toBeNull();
    expect(screen.getAllByTestId("request-option")[0]).toHaveAttribute("aria-disabled", "false");
  });

  it("p1317-answered-by: says whose answer it was, to the manager and to the owner", () => {
    setup();
    const row = (by?: string, answer: object = { option: 1 }, kind = "decision") => normalizeRequests([req({ state: "answered", answer, kind, ...(by ? { answeredByMember: by } : {}) })])[0]!;
    const chose = t("needs.answer.n.choseLabel", { n: 2, label: "SQLite" });
    expect(answerWords(row("pat"), member)).toBe(t("needs.answer.choseLabel", { n: 2, label: "SQLite" }));
    expect(answerWords(row(), member)).toBe(t("needs.answer.by", { what: chose, who: t("needs.by.owner") }));
    expect(answerWords(row("sam"), member)).toBe(t("needs.answer.by", { what: chose, who: t("needs.by.otherManager") }));
    expect(answerWords(row("pat", { text: "neither" }), member)).toBe(t("needs.answer.wrote", { text: "neither" }));
    // The owner: their own answer as before; a manager's by name when known, else "a manager".
    expect(answerWords(row())).toBe(t("needs.answer.choseLabel", { n: 2, label: "SQLite" }));
    expect(answerWords(row("sam"), { personName: (id) => (id === "sam" ? "Sam" : undefined) })).toBe(t("needs.answer.by", { what: chose, who: "Sam" }));
    expect(answerWords(row("sam", { option: 0 }, "approval"), {})).toBe(t("needs.answer.by", { what: t("needs.answer.n.approved"), who: t("needs.by.manager") }));
    expect(answerWords(row("sam", { text: "ok" }), {})).toBe(t("needs.answer.by", { what: t("needs.answer.n.wrote", { text: "ok" }), who: t("needs.by.manager") }));
  });

  it("p1317-no-open-conversation: Open conversation is left out for a chat the manager can't open", async () => {
    setup();
    const { unmount } = page(server([{ id: 3 }]), member, vi.fn(), () => false);
    await screen.findByTestId("request-card");
    expect(screen.queryByTestId("request-conversation")).toBeNull();
    unmount();
    page(server([{ id: 3 }]), member, vi.fn(), () => true);
    expect(await screen.findByTestId("request-conversation")).toHaveTextContent(t("needs.openConversation"));
  });
});

describe("#1317 the request data", () => {
  it("p1317-normalize-answered-by: keeps a valid answeredByMember and drops a bad one", () => {
    const [a, b, c] = normalizeRequests([req({ id: 1, state: "answered", answer: { option: 0 }, answeredByMember: "sam" }), req({ id: 2, answeredByMember: "../x" }), req({ id: 3, answeredByMember: 7 })]);
    expect(a!.answeredByMember).toBe("sam");
    expect(b!.answeredByMember).toBeUndefined();
    expect(c!.answeredByMember).toBeUndefined();
  });
  it("p1317-person-id: api.personId comes from the session", async () => {
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ personId: "pat", displayName: "Pat", role: "member", secondFactorPassed: true, csrfToken: "t", features: {} }), { status: 200, headers: { "content-type": "application/json" } }));
    const api = new Api({ fetch: fetchImpl as unknown as typeof fetch });
    await api.session();
    expect(api.personId).toBe("pat");
  });
});

const conv = (id: string, kind: string, title: string) => ({ id, kind, title, unread: 0, lastSeq: 0, lastMessageAt: null, memberIds: [] }) as unknown as ConversationView;
function memberApi(managed: readonly object[], rows: Record<string, unknown>[]) {
  const s = server(rows);
  return Object.assign({
    session: vi.fn(async () => ({ personId: "pat", displayName: "Pat", role: "member", secondFactorPassed: true, csrfToken: "t", features: { requests: true } })),
    conversations: vi.fn(async () => [conv("dm-ada-m-0123456789ab", "member-dm", "Ada")]),
    messages: vi.fn(async () => []), agents: vi.fn(async () => []), people: vi.fn(async () => []),
    managedOrg: vi.fn(async () => managed),
    authMethods: vi.fn(async () => ({ google: false })), peers: vi.fn(async () => []), providers: vi.fn(async () => []),
    version: vi.fn(async () => ({ version: "dev" })), csrfToken: () => "t", personId: "pat",
  }, s) as unknown as Api & ReturnType<typeof server>;
}
const ADA = [{ id: "ada", name: "Ada", role: "", team: "", manager: "" }];

describe.each(["en", "zh-CN"] as const)("#1317 the app for a manager (%s)", (lang) => {
  it("p1317-app-member-needs: a manager gets the Needs you row and page at /needs, their kinds only, and no owner-only page", async () => {
    act(() => setLocale(lang));
    window.history.replaceState({}, "", "/needs");
    const api = memberApi(ADA, MIXED);
    render(<App api={api} EventSourceImpl={FakeES as never} pollMs={0} versionPollMs={0} isOwner={false} />);
    expect(await screen.findByTestId("needs-page")).toBeInTheDocument();
    expect(screen.queryByTestId("owner-only-page")).toBeNull();
    expect(screen.getByTestId("open-needs")).toBeInTheDocument();
    await waitFor(() => expect(screen.getAllByTestId("request-card").map((c) => c.dataset.kind)).toEqual(["decision", "input", "fyi"]));
    // The owner's chat with the agent isn't the manager's to open.
    expect(screen.queryByTestId("request-conversation")).toBeNull();
  });

  it("p1317-app-member-poll: the bell is read at load and again each minute, since members get no request events", async () => {
    act(() => setLocale(lang));
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const api = memberApi(ADA, [{ id: 3 }]);
    render(<App api={api} EventSourceImpl={FakeES as never} pollMs={0} versionPollMs={0} isOwner={false} />);
    await screen.findByTestId("open-needs");
    await waitFor(() => expect(api.requests).toHaveBeenCalledWith({ state: "open" }));
    const n = api.requests.mock.calls.length;
    await act(async () => { vi.advanceTimersByTime(61_000); });
    await waitFor(() => expect(api.requests.mock.calls.length).toBeGreaterThan(n));
  });

  it("p1317-app-read-only: a manager whose session says canSend false gets the page read-only", async () => {
    act(() => setLocale(lang));
    window.history.replaceState({}, "", "/needs");
    render(<App api={memberApi(ADA, MIXED)} EventSourceImpl={FakeES as never} pollMs={0} versionPollMs={0} isOwner={false} canSend={false} />);
    expect(await screen.findByTestId("needs-read-only")).toHaveTextContent(t("needs.readOnly"));
    await waitFor(() => expect(screen.getAllByTestId("request-card")).toHaveLength(3));
    for (const b of screen.getAllByTestId("request-option")) expect(b).toHaveAttribute("aria-disabled", "true");
  });

  it("p1317-app-no-managed: a member who manages no agent gets no Needs you row, reads no requests, and /needs is the owner's page", async () => {
    act(() => setLocale(lang));
    window.history.replaceState({}, "", "/needs");
    const api = memberApi([], MIXED);
    render(<App api={api} EventSourceImpl={FakeES as never} pollMs={0} versionPollMs={0} isOwner={false} />);
    expect(await screen.findByTestId("owner-only-page")).toBeInTheDocument();
    expect(screen.queryByTestId("open-needs")).toBeNull();
    expect(screen.queryByTestId("needs-page")).toBeNull();
    expect(api.requests).not.toHaveBeenCalled();
  });
});
