// #334 [automapal-orcie-fe-2]: Needs you and People, the same checks as #331. A busy button is aria-disabled (not disabled), so
// it keeps focus, and a second press before the re-render sends nothing; focus stays put after a refusal; Escape closes or
// cancels, and does nothing while a write runs; what a change did is said in a live region that is always there, in English and
// 简体中文.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NeedsPage } from "../../src/NeedsPage";
import { PeoplePage } from "../../src/PeoplePage";
import { setLocale } from "../../src/i18n";
import { ApiError, normalizeRequests, type Api } from "../../src/api";
import type { PersonView, SessionView } from "../../src/contract";

// jsdom lays nothing out; focus moves only go to an element that is shown.
beforeEach(() => { vi.spyOn(Element.prototype, "getClientRects").mockReturnValue([{}] as unknown as DOMRectList); });
afterEach(() => { cleanup(); vi.restoreAllMocks(); act(() => setLocale("en")); });

function hold<T>() {
  let go: (v: T) => void = () => undefined;
  let no: (e: unknown) => void = () => undefined;
  const gate = new Promise<T>((r, j) => { go = r; no = j; });
  return { gate, release: (v: T) => go(v), refuse: (e: unknown) => no(e) };
}
/** Two presses in one tick, before React re-renders the first one's busy state. */
const twice = (el: HTMLElement) => { el.click(); el.click(); };
/** A real click focuses the button first (the page puts focus on its title when it loads). */
const press = (el: HTMLElement) => { el.focus(); fireEvent.click(el); };

const ISO = "2026-12-04T10:00:00Z";
const base = { agentId: "ada", conversationId: "dm-ada", state: "open", urgency: "normal", createdAt: ISO };
const decision = { ...base, id: 12, kind: "decision", title: "Which colour?", options: ["Blue", "Green"] };
const input = { ...base, id: 13, kind: "input", title: "What is the staging URL?" };
const approval = { ...base, id: 11, kind: "approval", title: "Run the deploy", action: "deploy prod", options: ["approve", "deny"], tainted: true };

function needs(over: Partial<Record<"answerRequest" | "snoozeRequest" | "dismissRequest", unknown>>) {
  let open = [approval, decision, input];
  const api = {
    promises: async () => [],
    requests: vi.fn(async ({ state }: { state: string }) => ({ requests: normalizeRequests(state === "open" ? open : []), openCount: open.length })),
    ...over,
  } as unknown as Api;
  render(<NeedsPage api={api} agents={[{ id: "ada", name: "Ada" }]} changes={0} onOpenConversation={() => undefined} onSignedOut={() => undefined} onCount={() => undefined} />);
  return { api, drop: (id: number) => { open = open.filter((q) => q.id !== id); } };
}
const card = (id: number) => document.querySelector<HTMLElement>(`[data-testid="request-card"][data-id="${id}"]`)!;

describe("#334 Needs you", () => {
  for (const zh of [false, true]) it(`a busy snooze keeps focus, sends once, ignores Escape, then says so${zh ? " (zh-CN)" : ""}`, async () => {
    if (zh) act(() => setLocale("zh-CN"));
    const h = hold<unknown>();
    const snoozeRequest = vi.fn(() => h.gate);
    const n = needs({ snoozeRequest });
    await screen.findAllByTestId("request-card");
    const status = screen.getByTestId("needs-status");
    expect(status).toHaveAttribute("role", "status");
    expect(status).toHaveTextContent("");

    // Escape leaves the snooze choices, focus on Snooze.
    const snooze = within(card(12)).getByTestId("request-snooze");
    press(snooze);
    fireEvent.keyDown(within(card(12)).getAllByTestId("request-snooze-for")[0]!, { key: "Escape" });
    expect(within(card(12)).queryAllByTestId("request-snooze-for")).toHaveLength(0);
    await waitFor(() => expect(within(card(12)).getByTestId("request-snooze")).toHaveFocus());

    press(within(card(12)).getByTestId("request-snooze"));
    const hour = within(card(12)).getAllByTestId("request-snooze-for")[0]!;
    hour.focus();
    act(() => twice(hour));
    expect(snoozeRequest).toHaveBeenCalledTimes(1);
    expect(hour).toHaveAttribute("aria-disabled", "true");
    expect(hour).not.toBeDisabled();
    expect(hour).toHaveFocus();
    fireEvent.keyDown(hour, { key: "Escape" });
    expect(hour).toBeInTheDocument();
    n.drop(12);
    await act(async () => { h.release({}); await h.gate; });
    await waitFor(() => expect(status).toHaveTextContent(zh ? "已将请求 #12 稍后提醒。" : "Request #12 snoozed."));
  });

  it("a refused answer keeps focus on Send and is sent once", async () => {
    const h = hold<unknown>();
    const answerRequest = vi.fn(() => h.gate);
    needs({ answerRequest });
    await screen.findAllByTestId("request-card");
    fireEvent.change(within(card(13)).getByTestId("request-text"), { target: { value: "https://staging.example" } });
    const send = within(card(13)).getByTestId("request-send");
    send.focus();
    act(() => twice(send));
    expect(answerRequest).toHaveBeenCalledTimes(1);
    expect(send).toHaveAttribute("aria-disabled", "true");
    expect(within(card(13)).getByTestId("request-text")).toHaveAttribute("readonly");
    expect(send).toHaveFocus();
    await act(async () => { h.refuse(new ApiError(409, "request_not_open")); await h.gate.catch(() => undefined); });
    await within(card(13)).findByTestId("request-error");
    expect(send).toHaveAttribute("aria-disabled", "false");
    expect(document.activeElement).not.toBe(document.body);
    expect(screen.getByTestId("needs-status")).toHaveTextContent("");
  });

  it("Escape takes back an armed tainted Approve, focus stays on it", async () => {
    needs({});
    await screen.findAllByTestId("request-card");
    const approve = within(card(11)).getAllByTestId("request-option")[0]!;
    approve.focus();
    fireEvent.click(approve);
    expect(approve).toHaveTextContent("Approve anyway");
    fireEvent.keyDown(approve, { key: "Escape" });
    expect(approve).not.toHaveTextContent("Approve anyway");
    expect(approve).toHaveFocus();
  });
});

const person = (id: string, over: Partial<PersonView> = {}): PersonView => ({ id, displayName: id, email: `${id}@example.com`, state: "approved", role: "member", createdAt: ISO, googleLinked: true, ...over } as PersonView);
const session = (id: string, personId: string, over: Partial<SessionView> = {}): SessionView => ({ id, personId, createdAt: ISO, lastUsedAt: ISO, current: false, secondFactorPassed: true, ...over } as SessionView);

describe("#334 People", () => {
  for (const zh of [false, true]) it(`a busy Turn off keeps the strip and focus, sends once, ignores Escape and Cancel, then says so${zh ? " (zh-CN)" : ""}`, async () => {
    if (zh) act(() => setLocale("zh-CN"));
    let annState: PersonView["state"] = "approved";
    const h = hold<PersonView>();
    const setPersonState = vi.fn(() => h.gate);
    const api = {
      people: vi.fn(async () => [person("owner", { role: "owner", email: "" }), person("ann", { displayName: "Ann Lee", state: annState })]),
      sessions: vi.fn(async () => [session("s1", "owner", { current: true })]),
      setPersonState,
    } as unknown as Api;
    render(<PeoplePage api={api} onSignedOut={() => undefined} />);
    const row = () => screen.getAllByTestId("person-row").find((r) => r.textContent?.includes("Ann Lee"))!;
    await waitFor(() => expect(within(row()).getByTestId("person-disable")).toBeInTheDocument());
    const status = screen.getByTestId("people-status");
    expect(status).toHaveAttribute("role", "status");
    expect(status).toHaveTextContent("");

    // Escape on the strip cancels, focus back on Turn off.
    press(within(row()).getByTestId("person-disable"));
    await waitFor(() => expect(within(row()).getByTestId("person-disable-cancel")).toHaveFocus());
    fireEvent.keyDown(within(row()).getByTestId("person-disable-cancel"), { key: "Escape" });
    expect(within(row()).queryByTestId("person-disable-confirm")).toBeNull();
    await waitFor(() => expect(within(row()).getByTestId("person-disable")).toHaveFocus());

    press(within(row()).getByTestId("person-disable"));
    const confirm = within(row()).getByTestId("person-disable-confirm");
    confirm.focus();
    act(() => twice(confirm));
    expect(setPersonState).toHaveBeenCalledTimes(1);
    expect(confirm).toHaveAttribute("aria-disabled", "true");
    const cancel = within(row()).getByTestId("person-disable-cancel");
    expect(cancel).toHaveAttribute("aria-disabled", "true");
    fireEvent.keyDown(confirm, { key: "Escape" });
    fireEvent.click(cancel);
    expect(confirm).toBeInTheDocument();
    expect(confirm).toHaveFocus();
    annState = "disabled";
    await act(async () => { h.release(person("ann", { state: "disabled" })); await h.gate; });
    await waitFor(() => expect(status).toHaveTextContent(zh ? "已停用 Ann Lee。" : "Ann Lee is turned off."));
    await waitFor(() => expect(within(row()).getByTestId("person-approve")).toHaveFocus());
  });

  it("a refused End sign-in puts focus back on End sign-in and says nothing in the status", async () => {
    const h = hold<undefined>();
    const revokeSession = vi.fn(() => h.gate);
    const api = {
      people: vi.fn(async () => [person("owner", { role: "owner", email: "" }), person("ann", { displayName: "Ann Lee" })]),
      sessions: vi.fn(async () => [session("s1", "owner", { current: true }), session("s2", "ann")]),
      revokeSession,
    } as unknown as Api;
    render(<PeoplePage api={api} onSignedOut={() => undefined} />);
    const sess = () => screen.getAllByTestId("session-row").find((r) => r.textContent?.includes("Ann Lee"))!;
    await waitFor(() => expect(within(sess()).getByTestId("session-revoke")).toBeInTheDocument());
    press(within(sess()).getByTestId("session-revoke"));
    const end = within(sess()).getByTestId("session-revoke-confirm");
    end.focus();
    act(() => twice(end));
    expect(revokeSession).toHaveBeenCalledTimes(1);
    expect(end).toHaveAttribute("aria-disabled", "true");
    expect(end).toHaveFocus();
    await act(async () => { h.refuse(new ApiError(403, "forbidden")); await h.gate.catch(() => undefined); });
    await screen.findByTestId("people-error");
    await waitFor(() => expect(within(sess()).getByTestId("session-revoke")).toHaveFocus());
    expect(screen.getByTestId("people-status")).toHaveTextContent("");
  });
});
