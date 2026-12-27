// [automapal-orcie-fe-3] Lead #375: the message pane and a message, by keyboard and screen reader. A shared-room post's Retry
// and Delete keep focus while they work (aria-disabled) and ignore a second press; what Copy, Retry, Delete and loading older
// history did is said in a status that is always in the page; Retry and Delete are described by why the post wasn't sent;
// Jump to latest names its count in words. en and zh-CN.
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MessagePane } from "../../src/MessagePane";
import type { MessageView } from "../../src/contract";
import type { Pending } from "../../src/outbox";
import { setLocale } from "../../src/i18n";

afterEach(() => { act(() => setLocale("en")); vi.restoreAllMocks(); vi.useRealTimers(); localStorage.clear(); });

const press = (el: HTMLElement) => { act(() => el.focus()); fireEvent.click(el); };
const focused = () => (document.activeElement as HTMLElement | null)?.dataset.testid;
function gate() { let open!: () => void; const p = new Promise<undefined>((r) => { open = () => r(undefined); }); return { p, open }; }

const msg = (seq: number, extra: Partial<MessageView> = {}): MessageView => ({
  conversationId: "r", seq, senderId: "ada", senderName: "Ada", senderRole: "agent", text: `m${seq}`,
  createdAt: new Date(Date.UTC(2026, 11, 3, 10, seq)).toISOString(), attachments: [], ...extra,
} as MessageView);
const failed = msg(3, { senderRole: "owner", senderName: "Me", senderId: "me", delivery: "failed", deliveryFailure: "host_unreachable" } as Partial<MessageView>);
const pend = (state: Pending["state"]): Pending =>
  ({ clientId: "c1", clientMessageId: "m1", conversationId: "r", text: "hi", state, ...(state === "failed" ? { error: "network" } : {}) } as Pending);

const L = {
  en: { retrying: "Sending your post again…", deleting: "Deleting your post…", textCopied: "Text copied", linkCopied: "Link copied",
    copyFailed: "Couldn't copy", loading: "Loading older messages…", olderFailed: "Couldn't load older messages", jump: "Jump to latest 2 new messages" },
  "zh-CN": { retrying: "正在重新发送你的消息…", deleting: "正在删除你的消息…", textCopied: "已复制文字", linkCopied: "已复制链接",
    copyFailed: "无法复制", loading: "正在加载更早的消息…", olderFailed: "无法加载更早的消息", jump: "跳到最新 2 条新消息" },
} as const;

for (const loc of ["en", "zh-CN"] as const) describe(`Lead #375: message pane (${loc})`, () => {
  it("fe3-mp-retry-busy: Retry keeps focus while it works (aria-disabled), ignores a second press, and a status says so", async () => {
    act(() => setLocale(loc));
    const wait = gate();
    const retry = vi.fn(async () => { await wait.p; });
    render(<MessagePane conversationId="r" messages={[msg(1), failed]} isOwner onDeliveryRetry={retry} onDeliveryDelete={vi.fn(async () => undefined)} />);
    const status = screen.getByTestId("delivery-status");
    expect(status).toHaveAttribute("role", "status");
    expect(status).toHaveTextContent("");
    const b = screen.getByTestId("delivery-retry");
    press(b);
    expect(b).toHaveAttribute("aria-disabled", "true");
    expect(b).not.toBeDisabled();
    expect(focused()).toBe("delivery-retry");
    expect(screen.getByTestId("delivery-delete")).toHaveAttribute("aria-disabled", "true");
    expect(status).toHaveTextContent(L[loc].retrying);
    fireEvent.click(b);
    fireEvent.click(screen.getByTestId("delivery-delete"));
    expect(retry).toHaveBeenCalledTimes(1);
    await act(async () => { wait.open(); await wait.p; });
    await waitFor(() => expect(b).toHaveAttribute("aria-disabled", "false"));
    expect(status).toHaveTextContent("");
  });

  it("fe3-mp-delete-busy: Delete asks once; while it works a second press neither asks again nor deletes again", async () => {
    act(() => setLocale(loc));
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    const wait = gate();
    const del = vi.fn(async () => { await wait.p; });
    render(<MessagePane conversationId="r" messages={[msg(1), failed]} isOwner onDeliveryRetry={vi.fn(async () => undefined)} onDeliveryDelete={del} />);
    const b = screen.getByTestId("delivery-delete");
    press(b);
    expect(b).toHaveAttribute("aria-disabled", "true");
    expect(focused()).toBe("delivery-delete");
    expect(screen.getByTestId("delivery-status")).toHaveTextContent(L[loc].deleting);
    fireEvent.click(b);
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(del).toHaveBeenCalledTimes(1);
    await act(async () => { wait.open(); await wait.p; });
  });

  it("fe3-mp-reason-describes: Retry and Delete are described by why the post wasn't sent, shared room and pending alike", () => {
    act(() => setLocale(loc));
    const { unmount } = render(<MessagePane conversationId="r" messages={[msg(1), failed]} isOwner onDeliveryRetry={vi.fn(async () => undefined)} onDeliveryDelete={vi.fn(async () => undefined)} />);
    const why = screen.getByTestId("delivery-reason").textContent!;
    expect(screen.getByTestId("delivery-retry")).toHaveAccessibleDescription(why);
    expect(screen.getByTestId("delivery-delete")).toHaveAccessibleDescription(why);
    unmount();
    render(<MessagePane conversationId="r" messages={[msg(1)]} isOwner pending={[pend("failed")]} onRetry={vi.fn()} onDiscard={vi.fn()} />);
    const pwhy = screen.getByTestId("pending-reason").textContent!;
    expect(screen.getByTestId("pending-retry")).toHaveAccessibleDescription(pwhy);
    expect(screen.getByTestId("pending-delete")).toHaveAccessibleDescription(pwhy);
  });

  it("fe3-mp-sending-status: a post being sent says so in a status", () => {
    act(() => setLocale(loc));
    render(<MessagePane conversationId="r" messages={[msg(1)]} isOwner pending={[pend("sending")]} />);
    expect(screen.getByTestId("pending-sending")).toHaveAttribute("role", "status");
  });

  it("fe3-mp-copy-status: Copy text and Copy link say what they copied, and a failure says it couldn't", async () => {
    act(() => setLocale(loc));
    const writeText = vi.fn(async () => undefined);
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    render(<MessagePane conversationId="r" messages={[msg(1)]} isOwner />);
    const status = screen.getByTestId("copy-status");
    expect(status).toHaveAttribute("role", "status");
    expect(status).toHaveTextContent("");
    await act(async () => { press(screen.getByTestId("copy-text")); });
    expect(status).toHaveTextContent(L[loc].textCopied);
    await act(async () => { press(screen.getByTestId("copy-link")); });
    expect(status).toHaveTextContent(L[loc].linkCopied);
    writeText.mockRejectedValueOnce(new Error("no"));
    const exec = vi.fn(() => false);
    Object.defineProperty(document, "execCommand", { configurable: true, value: exec });
    await act(async () => { press(screen.getByTestId("copy-text")); });
    expect(status).toHaveTextContent(L[loc].copyFailed);
    expect(focused()).toBe("copy-text");
  });

  it("fe3-mp-older-status: loading older history is said in a status, and so is a failure to", async () => {
    act(() => setLocale(loc));
    const msgs = Array.from({ length: 20 }, (_, i) => msg(i + 1));
    const wait = gate();
    const onLoadOlder = vi.fn(async () => { await wait.p; throw new Error("offline"); });
    render(<MessagePane conversationId="r" messages={msgs} isOwner onLoadOlder={onLoadOlder} />);
    const status = screen.getByTestId("older-status");
    expect(status).toHaveAttribute("role", "status");
    expect(status).toHaveTextContent("");
    const sc = screen.getByTestId("message-list");
    Object.defineProperty(sc, "clientHeight", { configurable: true, value: 300 });
    Object.defineProperty(sc, "scrollHeight", { configurable: true, value: 1000 });
    sc.scrollTop = 0; fireEvent.scroll(sc);
    await waitFor(() => expect(onLoadOlder).toHaveBeenCalledTimes(1));
    expect(status).toHaveTextContent(L[loc].loading);
    await act(async () => { wait.open(); await wait.p; });
    await waitFor(() => expect(status).toHaveTextContent(L[loc].olderFailed));
  });

  it("fe3-mp-jump-name: Jump to latest names its count in words and is not itself a live region", () => {
    act(() => setLocale(loc));
    let n = 10;
    const msgs = (k: number) => Array.from({ length: k }, (_, i) => msg(i + 1));
    const { rerender } = render(<MessagePane conversationId="r" messages={msgs(n)} isOwner />);
    const sc = screen.getByTestId("message-list");
    Object.defineProperty(sc, "clientHeight", { configurable: true, value: 300 });
    Object.defineProperty(sc, "scrollHeight", { configurable: true, get: () => n * 50 });
    rerender(<MessagePane conversationId="r" messages={msgs(++n)} isOwner />);
    sc.scrollTop = 100; fireEvent.scroll(sc);
    n += 2;
    rerender(<MessagePane conversationId="r" messages={msgs(n)} isOwner />);
    const jump = screen.getByTestId("jump-latest");
    expect(jump).toHaveAccessibleName(L[loc].jump);
    expect(jump).not.toHaveAttribute("aria-live");
  });
});
