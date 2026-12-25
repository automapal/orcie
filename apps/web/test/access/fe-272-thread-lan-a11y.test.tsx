// #272 [automapal-orcie-frontend]: the reply thread panel and Settings → Home network for a screen-reader and keyboard user,
// in en and zh-CN. Names on every control, focus on open and after send, Escape (not during a pinyin composition), the
// loading status, and errors announced and described.
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ThreadPanel } from "../../src/ThreadPanel";
import { LanSection, LAN_TEXT } from "../../src/LanSection";
import { setLocale, t } from "../../src/i18n";
import { ApiError, type Api, type LanStatus } from "../../src/api";
import type { MessageView } from "../../src/contract";

afterEach(() => act(() => setLocale("en")));
const msg = (seq: number, extra: Partial<MessageView> = {}): MessageView => ({
  conversationId: "r", seq, senderId: "p1", senderName: "Ann", senderRole: "member",
  text: `text ${seq}`, createdAt: "2026-12-03T10:00:00Z", attachments: [], lastReplyAt: null, ...extra,
});
const described = (el: HTMLElement) => (el.getAttribute("aria-describedby") ?? "").split(" ").filter(Boolean)
  .map((id) => document.getElementById(id)?.textContent ?? "").join(" ");
const lanOn = (extra: Partial<LanStatus> = {}): LanStatus => ({ on: true, port: 8443, addresses: ["192.168.1.5"], names: [], skipped: [], dropped: 0, ...extra } as LanStatus);

describe.each(["en", "zh-CN"] as const)("#272 thread panel (%s)", (lang) => {
  const setup = () => act(() => setLocale(lang));

  it("every control is named, the parent and the replies list are named, and focus starts on the heading", () => {
    setup();
    render(<ThreadPanel parent={msg(1)} replies={[msg(2, { parentSeq: 1 } as Partial<MessageView>)]} isOwner onReply={() => undefined} onClose={() => undefined} />);
    const panel = screen.getByRole("complementary", { name: t("thread.label") });
    expect(screen.getByRole("heading", { level: 2, name: t("thread.heading") })).toHaveFocus();
    const close = within(panel).getByRole("button", { name: t("thread.closeLabel") });
    expect(t("thread.closeLabel")).toContain(close.textContent); // the visible word is in the name (WCAG 2.5.3)
    expect(within(panel).getByRole("group", { name: t("thread.parent", { name: "Ann" }) })).toHaveTextContent("text 1");
    expect(within(panel).getByRole("list", { name: t("thread.replies") })).toHaveTextContent("text 2");
    for (const b of within(panel).getAllByRole("button")) expect(b).not.toHaveAccessibleName("");
    expect(within(panel).getByRole("textbox")).not.toHaveAccessibleName("");
  });

  it("while the replies load a status says so, and it goes once they are in", () => {
    setup();
    const props = { parent: msg(1), replies: [], isOwner: true, onReply: () => undefined, onClose: () => undefined };
    const { rerender } = render(<ThreadPanel {...props} loaded={false} />);
    const st = screen.getByTestId("thread-loading");
    expect(st).toHaveAttribute("role", "status");
    expect(st).toHaveTextContent(t("common.loading"));
    rerender(<ThreadPanel {...props} loaded />);
    expect(screen.queryByTestId("thread-loading")).toBeNull();
  });

  it("a failed refresh is an alert and describes the heading focus lands on", () => {
    setup();
    render(<ThreadPanel parent={msg(1)} replies={[]} isOwner error="x" onReply={() => undefined} onClose={() => undefined} />);
    expect(screen.getByRole("alert")).toHaveTextContent(t("thread.error"));
    const h = screen.getByTestId("thread-heading");
    expect(h).toHaveFocus();
    expect(described(h)).toBe(t("thread.error"));
    expect(screen.queryByTestId("thread-loading")).toBeNull();
  });

  it("Escape closes the thread, but not while a pinyin composition is open", () => {
    setup();
    const onClose = vi.fn();
    render(<ThreadPanel parent={msg(1)} replies={[]} isOwner onReply={() => undefined} onClose={onClose} />);
    const box = screen.getByTestId("thread-composer-input");
    fireEvent.keyDown(box, { key: "Escape", isComposing: true });
    fireEvent.keyDown(box, { key: "Escape", keyCode: 229 });
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.keyDown(box, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("after Send, focus is back in the thread's own box, not the room's", () => {
    setup();
    const onReply = vi.fn();
    render(<ThreadPanel parent={msg(1)} replies={[]} isOwner onReply={onReply} onClose={() => undefined} />);
    const box = screen.getByTestId("thread-composer-input");
    fireEvent.change(box, { target: { value: "hi" } });
    const send = screen.getByRole("button", { name: t("composer.send") });
    act(() => send.focus());
    fireEvent.click(send);
    expect(onReply).toHaveBeenCalledWith("hi");
    expect(box).toHaveFocus();
  });
});

describe.each(["en", "zh-CN"] as const)("#272 Settings → Home network (%s)", (lang) => {
  const setup = () => act(() => setLocale(lang));
  const mount = (lan: Api["lan"]) => render(<LanSection api={{ lan, doctor: vi.fn(async () => []) } as unknown as Api} onSignedOut={() => undefined} />);

  it("the section is named by its heading and says it is loading", async () => {
    setup();
    let done: (l: LanStatus) => void = () => undefined;
    mount(vi.fn(() => new Promise<LanStatus>((r) => { done = r; })));
    expect(screen.getByRole("region", { name: LAN_TEXT.heading })).toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent(t("common.loading"));
    await act(async () => { done(lanOn()); });
    expect(screen.queryByTestId("lan-loading")).toBeNull();
    expect(screen.getByRole("list", { name: LAN_TEXT.on(8443) })).toHaveTextContent("192.168.1.5");
  });

  it("a failed read is an alert and describes the section", async () => {
    setup();
    mount(vi.fn(async () => { throw new ApiError(500, "boom"); }));
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(LAN_TEXT.failed);
    expect(described(screen.getByTestId("lan-section"))).toBe(LAN_TEXT.failed);
  });

  it("the turn-off command is code marked English, and the line reads word for word as before", async () => {
    setup();
    mount(vi.fn(async () => lanOn()));
    const how = await screen.findByTestId("lan-how");
    expect(how.textContent).toBe(LAN_TEXT.how);
    const codes = [...how.querySelectorAll("code")];
    expect(codes.map((c) => c.textContent)).toEqual(["orcie lan off", "sudo orcie lan off"]);
    for (const c of codes) expect(c).toHaveAttribute("lang", "en");
  });

  it("the same with the HTTPS link shown", async () => {
    setup();
    mount(vi.fn(async () => lanOn({ httpsLink: "https://orcie.local:8443" } as Partial<LanStatus>)));
    await waitFor(() => expect(screen.getByTestId("lan-how").textContent).toBe(LAN_TEXT.howHttps));
    expect(screen.getByTestId("lan-how").querySelectorAll('code[lang="en"]')).toHaveLength(2);
  });
});
