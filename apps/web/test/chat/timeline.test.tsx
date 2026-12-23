import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { clearDrafts, MessageBox, MESSAGE_LIMIT } from "../../src/MessageBox";
import { MessagePane } from "../../src/MessagePane";
import { buildTimeline, headingFor, RUN_WINDOW_MS } from "../../src/timeline";
import type { MessageView } from "../../src/contract";

const T0 = new Date(2026, 11, 4, 10, 0, 0).getTime();
const post = (seq: number, minutes: number, extra: Partial<MessageView> = {}): MessageView => ({
  conversationId: "c1", seq, senderId: "ada", senderName: "ada", senderRole: "agent",
  text: `m${seq}`, createdAt: new Date(T0 + minutes * 60_000).toISOString(), attachments: [], ...extra,
});
const NOW = new Date(T0 + 60 * 60_000);

describe("runs, day headings and the New line", () => {
  it("joins messages by one author within 5 minutes, and starts a new run on a gap, another author or a notice", () => {
    const e = buildTimeline([post(1, 0), post(2, 4), post(3, 4 + RUN_WINDOW_MS / 60_000 + 1), post(4, 12, { senderId: "bo", senderName: "bo" }),
      post(5, 12, { senderRole: "system", senderId: "system" }), post(6, 13, { senderId: "bo", senderName: "bo" })], undefined, NOW);
    const heads = e.filter((x) => x.kind === "post").map((x) => (x.kind === "post" ? x.showHeader : null));
    expect(heads).toEqual([true, false, true, true, true, true]);
  });
  it("C4: messages from other Orcies share senderId \"remote\", so a different name or org still starts a new run", () => {
    const r = (seq: number, name: string, role: MessageView["senderRole"], org?: string) => post(seq, seq, { senderId: "remote", senderName: name, senderRole: role, ...(org ? { senderOrg: org } : {}) });
    const e = buildTimeline([r(1, "Owner (peer)", "owner"), r(2, "Scout", "agent", "Acme"), r(3, "Scout", "agent", "Acme"), r(4, "Scout", "agent", "Initech")], undefined, NOW);
    expect(e.filter((x) => x.kind === "post").map((x) => (x.kind === "post" ? x.showHeader : null))).toEqual([true, true, false, true]);
  });
  it("puts a heading before each local day: Today, Yesterday, else weekday and date with the year when not this year", () => {
    expect(headingFor(NOW, NOW)).toBe("Today");
    expect(headingFor(new Date(T0 - 24 * 3600_000), NOW)).toBe("Yesterday");
    expect(headingFor(new Date(2025, 0, 2), NOW)).toMatch(/2025/);
    expect(headingFor(new Date(2026, 5, 2), NOW)).not.toMatch(/2026/);
    const e = buildTimeline([post(1, -26 * 60), post(2, 0)], undefined, NOW);
    expect(e.filter((x) => x.kind === "day").map((x) => (x.kind === "day" ? x.label : ""))).toEqual(["Yesterday", "Today"]);
  });
  it("puts New before the first unread message and starts a run there", () => {
    const e = buildTimeline([post(1, 0), post(2, 1), post(3, 2)], 2, NOW);
    expect(e.map((x) => x.kind)).toEqual(["day", "post", "unread", "post", "post"]);
    const second = e[3]!; expect(second.kind === "post" && second.showHeader).toBe(true);
  });
});

/** jsdom has no layout: give the scroller fixed sizes so scrolling can be simulated. */
function sizeScroller(el: HTMLElement, height: () => number) {
  Object.defineProperty(el, "clientHeight", { configurable: true, value: 300 });
  Object.defineProperty(el, "scrollHeight", { configurable: true, get: height });
}

describe("MessagePane scrolling", () => {
  it("follows new messages at the end; when scrolled up it stays put and offers Jump to latest with a count", () => {
    let n = 30;
    const msgs = (k: number) => Array.from({ length: k }, (_, i) => post(i + 1, i));
    const { rerender } = render(<MessagePane conversationId="c1" messages={msgs(n)} isOwner />);
    const sc = screen.getByTestId("message-list");
    sizeScroller(sc, () => n * 50);
    rerender(<MessagePane conversationId="c1" messages={msgs(++n)} isOwner />);
    expect(sc.scrollTop).toBe(n * 50);
    sc.scrollTop = 200; fireEvent.scroll(sc);
    rerender(<MessagePane conversationId="c1" messages={msgs(n + 2)} isOwner />);
    n += 2;
    expect(sc.scrollTop).toBe(200);
    expect(screen.getByTestId("jump-latest")).toHaveTextContent("2");
    fireEvent.click(screen.getByTestId("jump-latest"));
    expect(sc.scrollTop).toBe(n * 50);
    expect(screen.queryByTestId("jump-latest")).toBeNull();
  });
  it("asks for older history at the top and keeps the view where it was", async () => {
    let n = 20; let first = 21;
    const msgs = () => Array.from({ length: n }, (_, i) => post(first + i, i));
    const onLoadOlder = vi.fn(async () => 10);
    const { rerender } = render(<MessagePane conversationId="c1" messages={msgs()} isOwner onLoadOlder={onLoadOlder} />);
    const sc = screen.getByTestId("message-list");
    sizeScroller(sc, () => n * 50);
    sc.scrollTop = 10; fireEvent.scroll(sc);
    await waitFor(() => expect(onLoadOlder).toHaveBeenCalledTimes(1));
    n = 30; first = 11;
    rerender(<MessagePane conversationId="c1" messages={msgs()} isOwner onLoadOlder={onLoadOlder} />);
    expect(sc.scrollTop).toBe(10 + 10 * 50);
  });
  it("shows a failed send in place with Retry and Delete", () => {
    const onRetry = vi.fn(); const onDiscard = vi.fn();
    render(<MessagePane conversationId="c1" messages={[]} isOwner onRetry={onRetry} onDiscard={onDiscard}
      pending={[{ clientId: "l1", clientMessageId: "x", conversationId: "c1", text: "hi", state: "failed" }]} />);
    expect(screen.getByTestId("pending-message")).toHaveTextContent("Not sent");
    fireEvent.click(screen.getByTestId("pending-retry"));
    fireEvent.click(screen.getByTestId("pending-delete"));
    expect(onRetry).toHaveBeenCalledWith("l1");
    expect(onDiscard).toHaveBeenCalledWith("l1");
  });
  it("is a log (not live: #463's reply announcer speaks new replies), and a follow-on message shows its time without a header", () => {
    render(<MessagePane conversationId="c1" messages={[post(1, 0), post(2, 1)]} isOwner />);
    const sc = screen.getByTestId("message-list");
    expect(sc).toHaveAttribute("role", "log");
    expect(sc).toHaveAttribute("aria-live", "off");
    expect(screen.getByTestId("reply-announcer")).toHaveAttribute("aria-live", "polite");
    const [a, b] = screen.getAllByTestId("message");
    expect(a!.querySelector(".post-author")).not.toBeNull();
    expect(b!.querySelector(".post-author")).toBeNull();
    expect(b!.querySelector(".post-hover-time")!.textContent).not.toBe("");
  });
  it("copies the text and the message's link", async () => {
    const writeText = vi.fn(async () => undefined);
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    render(<MessagePane conversationId="c1" messages={[post(7, 0, { text: "copy me" })]} isOwner onOpenThread={() => undefined} />);
    await act(async () => { fireEvent.click(screen.getByTestId("copy-text")); });
    await act(async () => { fireEvent.click(screen.getByTestId("copy-link")); });
    expect(writeText).toHaveBeenNthCalledWith(1, "copy me");
    expect(writeText).toHaveBeenNthCalledWith(2, `${window.location.origin}/c/c1/m/7`);
    expect(screen.getByTestId("open-thread")).toHaveTextContent("Reply in thread");
  });
  it("a long-press opens a message's actions; a scroll or a touch elsewhere closes them", () => {
    vi.useFakeTimers();
    try {
      render(<MessagePane conversationId="c1" messages={[post(1, 0), post(2, 1)]} isOwner />);
      const [a, b] = screen.getAllByTestId("message");
      fireEvent.touchStart(a!); fireEvent.touchEnd(a!);
      act(() => { vi.advanceTimersByTime(2000); });
      expect(a).not.toHaveClass("post-actions-open"); // a plain tap opens nothing
      fireEvent.touchStart(a!); act(() => { vi.advanceTimersByTime(2000); }); fireEvent.touchEnd(a!);
      expect(a).toHaveClass("post-actions-open");
      fireEvent.scroll(screen.getByTestId("message-list"));
      expect(a).not.toHaveClass("post-actions-open");
      fireEvent.touchStart(a!); act(() => { vi.advanceTimersByTime(2000); }); fireEvent.touchEnd(a!);
      expect(a).toHaveClass("post-actions-open");
      fireEvent.touchStart(a!.querySelector(".post-tools")!); // touching its own actions keeps them open
      expect(a).toHaveClass("post-actions-open");
      fireEvent.touchStart(b!);
      expect(a).not.toHaveClass("post-actions-open");
    } finally { vi.useRealTimers(); }
  });
});

describe("MessageBox", () => {
  afterEach(() => { clearDrafts(); delete (window as { matchMedia?: unknown }).matchMedia; });
  it("keeps a draft per conversation while the page is open", () => {
    const { rerender } = render(<MessageBox onSend={() => undefined} draftKey="a" />);
    fireEvent.change(screen.getByTestId("composer-input"), { target: { value: "for a" } });
    rerender(<MessageBox onSend={() => undefined} draftKey="b" />);
    expect((screen.getByTestId("composer-input") as HTMLTextAreaElement).value).toBe("");
    rerender(<MessageBox onSend={() => undefined} draftKey="a" />);
    expect((screen.getByTestId("composer-input") as HTMLTextAreaElement).value).toBe("for a");
  });
  it("on a phone, Enter adds a line and only the button sends", () => {
    Object.defineProperty(window, "matchMedia", { configurable: true, writable: true, value: (q: string) => ({ matches: q.includes("coarse"), media: q }) });
    const onSend = vi.fn();
    render(<MessageBox onSend={onSend} />);
    const box = screen.getByTestId("composer-input");
    fireEvent.change(box, { target: { value: "hi" } });
    fireEvent.keyDown(box, { key: "Enter" });
    expect(onSend).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId("composer-send"));
    expect(onSend).toHaveBeenCalledWith("hi");
  });
  it("shows how much is left near the limit", () => {
    render(<MessageBox onSend={() => undefined} />);
    fireEvent.change(screen.getByTestId("composer-input"), { target: { value: "x".repeat(MESSAGE_LIMIT - 10) } });
    expect(screen.getByTestId("composer-left")).toHaveTextContent("10");
  });
});

describe("MessageBox tools (U5)", () => {
  afterEach(() => { clearDrafts(); });
  it("Bold and Code wrap the selection, or leave an empty pair at the caret", () => {
    render(<MessageBox onSend={() => undefined} />);
    const box = screen.getByTestId("composer-input") as HTMLTextAreaElement;
    fireEvent.change(box, { target: { value: "make this bold" } });
    box.setSelectionRange(5, 9);
    fireEvent.click(screen.getByTestId("composer-bold"));
    expect(box.value).toBe("make **this** bold");
    box.setSelectionRange(box.value.length, box.value.length);
    fireEvent.click(screen.getByTestId("composer-code"));
    expect(box.value).toBe("make **this** bold``");
  });
  it("@ types a mention marker and opens the member list; it only shows when there are members", () => {
    const { rerender } = render(<MessageBox onSend={() => undefined} />);
    expect(screen.queryByTestId("composer-at")).toBeNull();
    rerender(<MessageBox onSend={() => undefined} mentionables={[{ id: "ada", name: "ada" }]} />);
    const box = screen.getByTestId("composer-input") as HTMLTextAreaElement;
    fireEvent.change(box, { target: { value: "hi" } });
    box.setSelectionRange(2, 2);
    fireEvent.click(screen.getByTestId("composer-at"));
    expect(box.value).toBe("hi @");
    expect(screen.getAllByTestId("mention-option").map((o) => o.querySelector(".mention-name")?.textContent)).toEqual(["ada"]);
  });
  it("the send button is an icon with a label, and the hint names Shift+Enter", () => {
    render(<MessageBox onSend={() => undefined} />);
    expect(screen.getByTestId("composer-send")).toHaveAttribute("aria-label", "Send");
    expect(document.querySelector(".mbox-hint")).toHaveTextContent("Shift+Enter for a new line");
  });
});
