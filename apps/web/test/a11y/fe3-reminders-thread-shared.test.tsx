// [automapal-orcie-fe-3] Lead #333: the a11y pass on Reminders, the thread panel and the shared-rooms confirm, in English and
// Chinese. A: each reminder's buttons say which reminder they act on. B: a cancel is said in a status line. C: a new agent reply
// in an open thread is announced (the main pane's announcer never covered replies); the replies there when it opens are not.
// D: the shared-rooms confirm is described by its body. E: pressing Confirm keeps focus on it while busy and after a failure.
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { normalizeReminders, type Api } from "../../src/api";
import { RemindersPage } from "../../src/RemindersPage";
import { ThreadPanel } from "../../src/ThreadPanel";
import { LeaveSharedDialog } from "../../src/NoSharedRooms";
import { setLocale } from "../../src/i18n";
import type { MessageView } from "../../src/contract";

afterEach(() => act(() => setLocale("en")));
const LANGS = [
  { lang: "en", cancelled: "Reminder cancelled: note r2", said: "Rena: reply 3", failed: /./ },
  { lang: "zh-CN", cancelled: "已取消提醒：note r2", said: "Rena：reply 3", failed: /./ },
] as const;

const rem = (id: string) => normalizeReminders([{ id, agentId: "echo", note: `note ${id}`, dueAt: "2026-12-30T12:00:00Z", createdAt: "2026-12-24T10:00:00Z", state: "pending" }])[0]!;
function reminders() {
  let list = [rem("r1"), rem("r2")];
  const api = { reminders: vi.fn(async () => list), promises: vi.fn(async () => []), cancelReminder: vi.fn(async (id: string) => { list = list.filter((r) => r.id !== id); }) };
  render(<RemindersPage api={api as unknown as Api} agents={[{ id: "echo", name: "Echo" }]} onPickAgent={() => undefined} onSignedOut={() => undefined} />);
}
const row = (i: number) => screen.getAllByTestId("reminder-row")[i]!;
function press(i: number, testid: string) { const b = within(row(i)).getByTestId(testid); b.focus(); fireEvent.click(b); }

const msg = (seq: number, extra: Partial<MessageView> = {}): MessageView => ({
  conversationId: "r", seq, senderId: "a1", senderName: "Rena", senderRole: "agent",
  text: `reply ${seq}`, createdAt: "2026-12-03T10:00:00Z", attachments: [], lastReplyAt: null, parentSeq: 1, ...extra,
});
const parent = msg(1, { senderRole: "member", senderName: "Ann", text: "parent", parentSeq: undefined });
const panel = (replies: MessageView[], loaded?: boolean) =>
  <ThreadPanel parent={parent} replies={replies} isOwner loaded={loaded} onReply={() => undefined} onClose={() => undefined} />;

for (const L of LANGS) describe(`a11y pass in ${L.lang} (lead #333)`, () => {
  it("A: each reminder's buttons are described by its note", async () => {
    act(() => setLocale(L.lang));
    reminders();
    await waitFor(() => expect(screen.getAllByTestId("reminder-row")).toHaveLength(2));
    expect(within(row(1)).getByTestId("reminder-cancel")).toHaveAccessibleDescription("note r2");
    press(1, "reminder-cancel");
    expect(within(row(1)).getByTestId("reminder-cancel-confirm")).toHaveAccessibleDescription("note r2");
    expect(within(row(1)).getByTestId("reminder-cancel-keep")).toHaveAccessibleDescription("note r2");
  });

  it("B: a cancelled reminder is said in the status line", async () => {
    act(() => setLocale(L.lang));
    reminders();
    await waitFor(() => expect(screen.getAllByTestId("reminder-row")).toHaveLength(2));
    const status = screen.getByTestId("reminders-status");
    expect(status).toHaveAttribute("role", "status");
    expect(status).toHaveTextContent("");
    press(1, "reminder-cancel");
    await act(async () => { press(1, "reminder-cancel-confirm"); });
    await waitFor(() => expect(screen.getAllByTestId("reminder-row")).toHaveLength(1));
    expect(screen.getByTestId("reminders-status")).toHaveTextContent(L.cancelled);
  });

  it("C: a new agent reply in the open thread is announced; the ones there at open are not", () => {
    act(() => setLocale(L.lang));
    const { rerender } = render(panel([msg(2)]));
    const ann = screen.getByTestId("thread-announcer");
    expect(ann).toHaveAttribute("aria-live", "polite");
    expect(ann).toHaveTextContent("");
    rerender(panel([msg(2), msg(3)]));
    expect(screen.getByTestId("thread-announcer")).toHaveTextContent(L.said);
    rerender(panel([msg(2), msg(3), msg(4, { senderRole: "owner", senderName: "Me", text: "mine" })]));
    expect(screen.getByTestId("thread-announcer")).not.toHaveTextContent("mine");
  });

  it("C: replies that arrive before the thread has loaded become the baseline, not news", () => {
    act(() => setLocale(L.lang));
    const { rerender } = render(panel([], false));
    rerender(panel([msg(2), msg(3)], false));
    rerender(panel([msg(2), msg(3)], true));
    expect(screen.getByTestId("thread-announcer")).toHaveTextContent("");
    rerender(panel([msg(2), msg(3), msg(5, { text: "reply 5" })], true));
    expect(screen.getByTestId("thread-announcer")).toHaveTextContent("reply 5");
    expect(screen.getByTestId("thread-announcer")).not.toHaveTextContent("reply 3");
  });

  it("D: the shared-rooms confirm is described by its body", () => {
    act(() => setLocale(L.lang));
    render(<LeaveSharedDialog name="Ada" rooms={[{ id: "r1", title: "launch" }, { id: "r2", title: "ops" }]} onConfirm={async () => undefined} onClose={() => undefined} />);
    const dlg = screen.getByRole("dialog");
    expect(dlg.getAttribute("aria-describedby")).toBeTruthy();
    expect(dlg).toHaveAccessibleDescription(document.getElementById(dlg.getAttribute("aria-describedby")!)!.textContent!);
    expect(dlg).toHaveAccessibleDescription(/Ada/);
  });

  it("E: Confirm keeps focus while busy and after a failure, and is aria-disabled, not disabled", async () => {
    act(() => setLocale(L.lang));
    let fail: (e: Error) => void = () => undefined;
    const onConfirm = vi.fn(() => new Promise<void>((_, rej) => { fail = rej; }));
    const onClose = vi.fn();
    render(<LeaveSharedDialog name="Ada" rooms={[{ id: "r1", title: "launch" }]} onConfirm={onConfirm} onClose={onClose} />);
    const ok = screen.getByTestId("shared-leave-confirm");
    ok.focus();
    await act(async () => { fireEvent.click(ok); });
    expect(ok).toHaveAttribute("aria-disabled", "true");
    expect(ok).not.toBeDisabled();
    expect(ok).toHaveFocus();
    fireEvent.click(ok);
    fireEvent.click(screen.getByTestId("shared-leave-cancel"));
    expect(onConfirm).toHaveBeenCalledTimes(1);
    expect(onClose).not.toHaveBeenCalled();
    await act(async () => { fail(new Error("x")); });
    expect(screen.getByTestId("shared-leave-error")).toHaveTextContent(L.failed);
    expect(ok).toHaveFocus();
    expect(ok).toHaveAttribute("aria-disabled", "false");
  });
});
