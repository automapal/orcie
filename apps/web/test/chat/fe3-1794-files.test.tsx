// #1794 slice 5b [automapal-orcie-fe-3] (docs/design/d1794-channel-files.md §4, §6, §7, §10 item 5): a file a chat guest sent shows
// where it came from on the card, for everyone; a held file says it waits for the owner, and the owner can let it in or delete it
// from the line (each asks once); a blocked or failed one says why in words; the agent's file that didn't reach the group says so.
// The marks are words, never colour alone. en + zh-CN.
// Fails on main: the attachment-origin / attachment-let-in / attachment-delete / attachment-held-* testids, the onHeldFile prop,
// heldFiles.ts and the msg.file.held* / file.in.* / file.out.* strings don't exist there.
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MessageItem } from "../../src/MessageItem";
import { setLocale } from "../../src/i18n";
import type { MessageView } from "../../src/contract";
import { fileInReasonText, fileOutReasonText } from "../../src/heldFiles";

const B = "a".repeat(32);
const S = "b".repeat(32);
const F = "f_" + "A".repeat(22);
const file = (over: Record<string, unknown> = {}) => ({
  id: F, url: `/api/files/${F}`, contentType: "application/pdf", name: "price list.pdf", size: 2048,
  origin: { senderRole: "guest", bindingId: B }, tainted: true, ...over,
});
const guestMsg = (att: Record<string, unknown>[], over: Record<string, unknown> = {}): MessageView => ({
  seq: 3, conversationId: "r1", senderId: `guest:${B}:${S}`, senderName: "Wei", senderRole: "guest", viaPlugin: "chat-bridge",
  viaPluginName: "Chat bridge", text: "see file", createdAt: "2026-12-13T10:00:00.000Z", attachments: att, tainted: true,
  channel: { bindingId: B, groupLabel: "G1 sales", entryLabel: "Team chat" }, ...over,
} as unknown as MessageView);
const agentMsg = (att: Record<string, unknown>[]): MessageView => ({
  seq: 4, conversationId: "r1", senderId: "ag_1", senderName: "Helper", senderRole: "agent", text: "here it is",
  createdAt: "2026-12-13T10:01:00.000Z", attachments: att,
} as unknown as MessageView);

afterEach(() => { act(() => setLocale("en")); vi.restoreAllMocks(); });

describe("#1794 a guest's file on a message", () => {
  it("a ready guest file links to the file and says it came from a chat guest, with a note that opens", () => {
    render(<MessageItem message={guestMsg([file({ state: "ready" })])} showHeader isOwner={false} focused={false} />);
    const li = screen.getByTestId("attachment");
    expect(li).toHaveAttribute("data-state", "ready");
    expect(li.querySelector("a.file-card")).toHaveAttribute("href", `/api/files/${F}`);
    const mark = screen.getByTestId("attachment-origin");
    expect(mark).toHaveTextContent("from a chat guest");
    // The mark is a button beside the link, never inside it.
    expect(mark.closest("a")).toBeNull();
    fireEvent.click(mark);
    expect(screen.getByTestId("attachment-origin-note")).toHaveTextContent(/A person in a connected chat group sent this file/);
    expect(mark).toHaveAttribute("aria-expanded", "true");
  });
  it("a tainted file with no origin says it is untrusted", () => {
    render(<MessageItem message={agentMsg([file({ origin: undefined, state: "ready" })])} showHeader isOwner focused={false} />);
    expect(screen.getByTestId("attachment-origin")).toHaveTextContent("untrusted file");
  });
  it("an owner's own file has no origin mark", () => {
    render(<MessageItem message={agentMsg([file({ origin: undefined, tainted: undefined, state: "ready" })])} showHeader isOwner focused={false} />);
    expect(screen.queryByTestId("attachment-origin")).toBeNull();
  });
  it("scanning says it is being checked, with no link", () => {
    render(<MessageItem message={guestMsg([file({ state: "scanning" })])} showHeader isOwner focused={false} />);
    expect(screen.getByTestId("attachment-state")).toHaveTextContent("2 KB · Checking…");
    expect(screen.getByTestId("attachment").querySelector("a")).toBeNull();
  });
  it("blocked and failed files say why in words; an unknown code still says something", () => {
    const { unmount } = render(<MessageItem message={guestMsg([
      file({ state: "blocked", code: "bad_type" }), file({ id: undefined, state: "failed", code: "fetch_failed" }),
      file({ id: undefined, state: "blocked", code: "deleted" }), file({ id: undefined, state: "blocked", code: "zzz" }),
    ])} showHeader isOwner focused={false} />);
    const states = screen.getAllByTestId("attachment-state").map((s) => s.textContent);
    expect(states).toEqual([
      "2 KB · Not let in: this kind of file isn't allowed",
      "2 KB · Couldn't get this file: couldn't get it from the group",
      "2 KB · Not let in: the owner deleted it",
      "2 KB · Not let in: refused",
    ]);
    expect(screen.getAllByTestId("attachment").map((l) => l.getAttribute("data-state"))).toEqual(["blocked", "failed", "blocked", "blocked"]);
    unmount();
    act(() => setLocale("zh-CN"));
    render(<MessageItem message={guestMsg([file({ state: "blocked", code: "quota" })])} showHeader isOwner focused={false} />);
    expect(screen.getByTestId("attachment-state")).toHaveTextContent("未放行：该群今天的文件额度已用完");
    expect(screen.getByTestId("attachment-origin")).toHaveTextContent("来自聊天访客");
  });
  it("every inbound and outbound code has words in both languages", () => {
    const IN = ["files_off", "quota", "too_large", "size_mismatch", "bad_type", "busy", "fetch_failed", "stalled", "expired", "revoked", "scan_infected", "deleted"];
    const OUT = ["files_off", "not_bound_room", "not_ready", "too_large", "bad_type", "holds_secret", "limited", "revoked"];
    for (const locale of ["en", "zh-CN"] as const) {
      act(() => setLocale(locale));
      const inTexts = IN.map(fileInReasonText);
      const outTexts = OUT.map(fileOutReasonText);
      for (const x of [...inTexts, ...outTexts]) expect(x).not.toMatch(/^file\.|^\s*$/);
      expect(new Set(inTexts).size).toBe(IN.length);
      expect(fileInReasonText("nope")).toBe(locale === "en" ? "refused" : "已拒绝");
      expect(fileOutReasonText("error E42")).toBe(locale === "en" ? "couldn't send" : "发送失败");
    }
  });
});

describe("#1794 a held file", () => {
  it("tells everyone it waits for the owner; a member gets no actions", () => {
    render(<MessageItem message={guestMsg([file({ state: "held" })])} showHeader isOwner={false} focused={false} onHeldFile={vi.fn()} />);
    expect(screen.getByTestId("attachment-state")).toHaveTextContent("2 KB · Waiting for the owner");
    expect(screen.getByTestId("attachment").querySelector("a")).toBeNull();
    expect(screen.queryByTestId("attachment-let-in")).toBeNull();
    expect(screen.queryByTestId("attachment-delete")).toBeNull();
  });
  it("the owner lets it in after one confirm, and the button stays focused and busy until it answers", async () => {
    let done!: () => void;
    const onHeldFile = vi.fn(() => new Promise<void>((r) => { done = r; }));
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    render(<MessageItem message={guestMsg([file({ state: "held" })])} showHeader isOwner focused={false} onHeldFile={onHeldFile} />);
    const letIn = screen.getByTestId("attachment-let-in");
    expect(letIn).toHaveTextContent("Let in");
    expect(letIn).toHaveAccessibleDescription(/price list\.pdf/);
    letIn.focus();
    fireEvent.click(letIn);
    expect(confirm).toHaveBeenCalledWith(expect.stringContaining("price list.pdf"));
    expect(onHeldFile).toHaveBeenCalledWith(B, F, "let_in");
    expect(letIn).toHaveAttribute("aria-disabled", "true");
    expect(document.activeElement).toBe(letIn);
    fireEvent.click(letIn);
    expect(onHeldFile).toHaveBeenCalledTimes(1);
    await act(async () => { done(); });
    await waitFor(() => expect(screen.getByTestId("attachment-held-status")).toHaveTextContent("Let in: price list.pdf"));
  });
  it("Cancel on the confirm does nothing", () => {
    const onHeldFile = vi.fn(async () => {});
    vi.spyOn(window, "confirm").mockReturnValue(false);
    render(<MessageItem message={guestMsg([file({ state: "held" })])} showHeader isOwner focused={false} onHeldFile={onHeldFile} />);
    fireEvent.click(screen.getByTestId("attachment-delete"));
    expect(onHeldFile).not.toHaveBeenCalled();
  });
  it("a failed delete says so in an alert and keeps both buttons", async () => {
    const onHeldFile = vi.fn(async () => { throw new Error("boom"); });
    vi.spyOn(window, "confirm").mockReturnValue(true);
    render(<MessageItem message={guestMsg([file({ state: "held" })])} showHeader isOwner focused={false} onHeldFile={onHeldFile} />);
    fireEvent.click(screen.getByTestId("attachment-delete"));
    expect(onHeldFile).toHaveBeenCalledWith(B, F, "delete");
    const err = await screen.findByTestId("attachment-held-error");
    expect(err).toHaveAttribute("role", "alert");
    expect(err).not.toBeEmptyDOMElement();
    expect(screen.getByTestId("attachment-let-in")).not.toHaveAttribute("aria-disabled", "true");
  });
  it("needs the file id and a binding; takes the binding from the line when the file has none", () => {
    const onHeldFile = vi.fn(async () => {});
    vi.spyOn(window, "confirm").mockReturnValue(true);
    const { unmount } = render(<MessageItem message={guestMsg([file({ state: "held", id: undefined })])} showHeader isOwner focused={false} onHeldFile={onHeldFile} />);
    expect(screen.queryByTestId("attachment-let-in")).toBeNull();
    unmount();
    render(<MessageItem message={guestMsg([file({ state: "held", origin: undefined })])} showHeader isOwner focused={false} onHeldFile={onHeldFile} />);
    fireEvent.click(screen.getByTestId("attachment-let-in"));
    expect(onHeldFile).toHaveBeenCalledWith(B, F, "let_in");
  });
  it("in zh-CN", () => {
    act(() => setLocale("zh-CN"));
    render(<MessageItem message={guestMsg([file({ state: "held" })])} showHeader isOwner focused={false} onHeldFile={vi.fn()} />);
    expect(screen.getByTestId("attachment-state")).toHaveTextContent("等待所有者处理");
    expect(screen.getByTestId("attachment-let-in")).toHaveTextContent("放行");
    expect(screen.getByTestId("attachment-delete")).toHaveTextContent("删除");
  });
});

describe("#1794 the agent's file that didn't reach the group", () => {
  it("still links here and says where it wasn't sent and why", () => {
    render(<MessageItem message={agentMsg([{ id: F, url: `/api/files/${F}`, contentType: "image/png", name: "chart.png", size: 10,
      state: "ready", notSent: { bindingId: B, code: "too_large", groupLabel: "G1 sales" } }])} showHeader isOwner focused={false} />);
    expect(screen.getByTestId("attachment-not-sent")).toHaveTextContent("Not sent to G1 sales: too large");
  });
  it("cuts a long group name, has a no-group form, and words in zh-CN", () => {
    const { unmount } = render(<MessageItem message={agentMsg([{ url: "/api/files/x", contentType: "text/plain", name: "a.txt", size: 1,
      notSent: { bindingId: B, code: "holds_secret", groupLabel: "G".repeat(60) } }])} showHeader isOwner focused={false} />);
    expect(screen.getByTestId("attachment-not-sent")).toHaveTextContent(`Not sent to ${"G".repeat(39)}…: it holds a secret`);
    unmount();
    act(() => setLocale("zh-CN"));
    render(<MessageItem message={agentMsg([{ url: "/api/files/x", contentType: "text/plain", name: "a.txt", size: 1,
      notSent: { bindingId: B, code: "limited" } }])} showHeader isOwner focused={false} />);
    expect(screen.getByTestId("attachment-not-sent")).toHaveTextContent("未发送到群：已达到回复上限");
  });
});
