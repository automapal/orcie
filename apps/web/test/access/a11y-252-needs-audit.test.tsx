// #252 [automapal-orcie-frontend]: Needs you and the Audit log by screen reader, in English and 简体中文. A refused answer on a
// card describes the button focus went back to (and the snooze Cancel says which card it is in); the Audit list is busy while it
// loads, a failed Load older describes that button, and each row's room link is described by what happened. Also the 1217 nit:
// a reload clears a refused reminder cancel, so a later load error doesn't describe that row's Cancel….
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError, normalizeReminders, normalizeRequests, type Api } from "../../src/api";
import { AuditPage } from "../../src/AuditPage";
import type { AuditEntry } from "../../src/contract";
import { NeedsPage } from "../../src/NeedsPage";
import { RemindersPage } from "../../src/RemindersPage";
import { setLocale, t } from "../../src/i18n";

beforeEach(() => { vi.spyOn(Element.prototype, "getClientRects").mockReturnValue([{}] as unknown as DOMRectList); });
afterEach(() => { cleanup(); vi.restoreAllMocks(); act(() => setLocale("en")); });

const noop = () => undefined;
const press = (el: HTMLElement) => { act(() => el.focus()); fireEvent.click(el); };
const ISO = "2026-12-04T10:00:00Z";
const base = { agentId: "ada", conversationId: "dm-ada", state: "open", urgency: "normal", createdAt: ISO };
const card = (id: number) => document.querySelector<HTMLElement>(`[data-testid="request-card"][data-id="${id}"]`)!;
const entry = (id: number, over: Partial<AuditEntry> = {}): AuditEntry => ({ id, at: ISO, kind: "room.updated", detail: "", ...over });

describe.each(["en", "zh-CN"] as const)("#252 Needs you, Audit and Reminders (%s)", (locale) => {
  const go = () => act(() => setLocale(locale));

  it("a refused dismiss describes the button focus is back on; snooze Cancel says which card", async () => {
    go();
    const list = [{ ...base, id: 12, kind: "decision", title: "Which colour?", options: ["Blue", "Green"] }, { ...base, id: 13, kind: "input", title: "What is the staging URL?" }];
    const api = {
      promises: async () => [],
      requests: vi.fn(async ({ state }: { state: string }) => ({ requests: normalizeRequests(state === "open" ? list : []), openCount: list.length })),
      dismissRequest: vi.fn(async () => { throw new ApiError(500, "no"); }),
    } as unknown as Api;
    render(<NeedsPage api={api} agents={[{ id: "ada", name: "Ada" }]} changes={0} onOpenConversation={noop} onSignedOut={noop} onCount={noop} />);
    await screen.findAllByTestId("request-card");
    const dismiss = within(card(12)).getByTestId("request-dismiss");
    const before = dismiss.getAttribute("aria-describedby");
    press(dismiss);
    const err = await within(card(12)).findByTestId("request-error");
    const again = within(card(12)).getByTestId("request-dismiss");
    await waitFor(() => expect(again).toHaveFocus());
    expect(again.getAttribute("aria-describedby")).toBe(`${before} ${err.id}`);
    expect(again).toHaveAccessibleDescription(expect.stringContaining(err.textContent!));
    expect(again).toHaveAccessibleDescription(expect.stringContaining("Which colour?"));
    // The other card has no refusal, so its buttons don't mention one.
    expect(within(card(13)).getByTestId("request-dismiss")).not.toHaveAccessibleDescription(expect.stringContaining(err.textContent!));

    press(within(card(13)).getByTestId("request-snooze"));
    const cancel = await within(card(13)).findByTestId("request-snooze-cancel");
    expect(cancel).toHaveAccessibleDescription(expect.stringContaining("What is the staging URL?"));
  });

  it("the Audit list is busy while it loads; a failed Load older describes it; a room link is described by its row", async () => {
    go();
    let release: (v: AuditEntry[]) => void = () => undefined;
    let call = 0;
    const audit = vi.fn(() => {
      call += 1;
      if (call === 1) return new Promise<AuditEntry[]>((r) => { release = r; });
      return Promise.reject(new Error("down"));
    });
    render(<AuditPage api={{ audit } as unknown as Api} onSignedOut={noop} onOpenConversation={noop}
      agentName={() => undefined} conversationTitle={(id) => (id === "room-1" ? "Team" : undefined)} />);
    const panel = screen.getByTestId("audit-panel");
    expect(panel).toHaveAttribute("aria-busy", "true");
    await act(async () => { release(Array.from({ length: 100 }, (_, i) => entry(200 - i, i < 2 ? { conversationId: "room-1", kind: i === 0 ? "room.updated" : "room.created" } : {}))); });
    expect(panel).not.toHaveAttribute("aria-busy");

    const links = screen.getAllByTestId("audit-conversation");
    expect(links).toHaveLength(2);
    links.forEach((l, i) => {
      expect(l).toHaveAccessibleName("Team");
      const kind = screen.getAllByTestId("audit-row")[i]!.querySelector("b")!.textContent!;
      expect(l).toHaveAccessibleDescription(kind);
    });

    const more = screen.getByTestId("audit-more");
    expect(more).not.toHaveAttribute("aria-describedby");
    press(more);
    await waitFor(() => expect(screen.getByTestId("audit-error")).toHaveTextContent(t("audit.loadError")));
    expect(screen.getByTestId("audit-more")).toHaveAccessibleDescription(t("audit.loadError"));
  });

  it("a reload clears a refused reminder cancel, so a later load error doesn't describe that row's Cancel…", async () => {
    go();
    let fail = false;
    const api = {
      reminders: vi.fn(async () => { if (fail) throw new Error("down"); return normalizeReminders([{ id: "r1", agentId: "echo", note: "note r1", dueAt: "2026-12-30T12:00:00Z", createdAt: ISO, state: "pending" }]); }),
      promises: vi.fn(async () => []),
      cancelReminder: vi.fn(async () => { throw new ApiError(404, "gone"); }),
    };
    render(<RemindersPage api={api as unknown as Api} agents={[{ id: "echo", name: "Echo" }]} onPickAgent={noop} onSignedOut={noop} />);
    press(await screen.findByTestId("reminder-cancel"));
    press(await screen.findByTestId("reminder-cancel-confirm"));
    await waitFor(() => expect(screen.getByTestId("reminder-cancel")).toHaveAccessibleDescription(`note r1 ${t("reminders.err.gone")}`));
    // A reload (here: Show finished) that fails keeps the old rows on screen with a load error; Cancel… no longer mentions it.
    fail = true;
    fireEvent.click(screen.getByTestId("plans-all"));
    await waitFor(() => expect(screen.getByTestId("plans-error")).toHaveTextContent(t("reminders.err.load")));
    expect(screen.getByTestId("reminder-cancel")).toHaveAccessibleDescription("note r1");
  });
});
