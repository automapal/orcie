// Board #232 [automapal-orcie-fe-4]: file attachments in chat by keyboard and screen reader. Removing a chip, filling the
// message (Attach disables itself) and sending by the Send button must not drop focus to the page; an upload's result is
// said in a status region; an inline image is one link, not two. packages/e2e/tests/files-a11y.spec.ts walks the same in a
// real browser, with axe, at 390 and 1280 px, in en and zh-CN.
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../../src/api";
import { setLocale } from "../../src/i18n";
import { MessageBox, clearDrafts } from "../../src/MessageBox";
import { MessagePane } from "../../src/MessagePane";
import { FILE_LIMITS, type MessageView, type UploadedFile } from "../../src/contract";

afterEach(() => { cleanup(); act(() => setLocale("en")); });
const stored = (name: string): UploadedFile => ({ id: `f_${name.replace(/\W/g, "")}0000000000000000`.slice(0, 24), conversationId: "c1", url: "/api/files/f_x", contentType: "text/plain", name, size: 3 } as UploadedFile);
const files = (...names: string[]) => names.map((n) => new File(["abc"], n));
async function pick(list: File[]): Promise<void> {
  await act(async () => { fireEvent.change(screen.getByTestId("composer-file"), { target: { files: list } }); });
}
const removes = () => screen.getAllByTestId("file-chip-remove");

describe("message box files: focus and announcements", () => {
  it("removing a chip focuses the next chip's Remove, else the one before, else the text box", async () => {
    clearDrafts();
    render(<MessageBox onSend={() => undefined} onUpload={async (f: File) => stored(f.name)} />);
    await pick(files("a.txt", "b.txt", "c.txt"));
    await waitFor(() => expect(screen.getAllByTestId("file-chip").every((c) => c.dataset.state === "done")).toBe(true));
    removes()[1]!.focus(); fireEvent.click(removes()[1]!);
    await waitFor(() => expect(removes()).toHaveLength(2));
    expect(removes()[1]).toHaveFocus();
    expect(removes()[1]).toHaveAccessibleName("Remove c.txt");
    fireEvent.click(removes()[1]!);
    await waitFor(() => expect(removes()).toHaveLength(1));
    expect(removes()[0]).toHaveFocus();
    fireEvent.click(removes()[0]!);
    await waitFor(() => expect(screen.queryByTestId("file-chip")).toBeNull());
    expect(screen.getByTestId("composer-input")).toHaveFocus();
  });
  it("filling the message from Attach moves focus to the text box, since Attach turns itself off", async () => {
    clearDrafts();
    render(<MessageBox onSend={() => undefined} onUpload={async (f: File) => stored(f.name)} />);
    screen.getByTestId("composer-attach").focus();
    await pick(files(...Array.from({ length: FILE_LIMITS.attachmentsPerMessage }, (_, i) => `f${i}.txt`)));
    await waitFor(() => expect(screen.getByTestId("composer-attach")).toBeDisabled());
    expect(screen.getByTestId("composer-input")).toHaveFocus();
  });
  it("sending by the Send button puts focus back in the text box", async () => {
    clearDrafts();
    const onSend = vi.fn();
    render(<MessageBox onSend={onSend} onUpload={async (f: File) => stored(f.name)} />);
    await pick(files("notes.txt"));
    await waitFor(() => expect(screen.getByTestId("file-chip")).toHaveAttribute("data-state", "done"));
    const send = screen.getByTestId("composer-send");
    send.focus(); fireEvent.click(send);
    expect(onSend).toHaveBeenCalled();
    expect(screen.getByTestId("composer-input")).toHaveFocus();
  });
  it("says each upload's result in a polite status, in en and zh-CN, and labels the chip list", async () => {
    clearDrafts();
    let fail = false;
    render(<MessageBox onSend={() => undefined} onUpload={async (f: File) => { if (fail) throw new ApiError(507, "disk_quota"); return stored(f.name); }} />);
    const status = screen.getByTestId("composer-file-status");
    expect(status).toHaveAttribute("role", "status");
    await pick(files("a.txt"));
    await waitFor(() => expect(status).toHaveTextContent("a.txt attached"));
    expect(screen.getByRole("list", { name: "Files to send" })).toBeInTheDocument();
    fail = true;
    act(() => setLocale("zh-CN"));
    await pick(files("b.txt"));
    await waitFor(() => expect(status.textContent).toMatch(/^未能附加 b\.txt：/));
    expect(screen.getByRole("list", { name: "待发送的文件" })).toBeInTheDocument();
  });
});

describe("attachments in a message", () => {
  it("an inline image is reached once, by its caption; the picture link is out of the tab order", () => {
    const m = { conversationId: "c1", seq: 1, senderId: "o", senderName: "O", senderRole: "owner", text: "", createdAt: "2026-12-04T10:00:00Z",
      attachments: [{ id: "f_2", url: "/api/files/f_bbcdefghijklmnopqrstuv", contentType: "image/png", name: "shot.png", size: 10 }] } as unknown as MessageView;
    render(<MessagePane conversationId="c1" messages={[m]} isOwner />);
    const links = screen.getAllByRole("link");
    expect(links).toHaveLength(1);
    expect(links[0]).toHaveAccessibleName("shot.png");
    const picture = screen.getByTestId("attachment-image");
    expect(picture).toHaveAttribute("tabindex", "-1");
    expect(picture).toHaveAttribute("href", links[0]!.getAttribute("href"));
  });
});

describe("the message list", () => {
  it("keeps every child a listitem: a day or New divider has its separator role on its span", () => {
    const m = { conversationId: "c1", seq: 1, senderId: "o", senderName: "O", senderRole: "owner", text: "hi", createdAt: "2026-12-04T10:00:00Z", attachments: [] } as unknown as MessageView;
    render(<MessagePane conversationId="c1" messages={[m]} isOwner newFromSeq={1} />);
    const list = screen.getByTestId("message-list").querySelector("ol.pane-items")!;
    expect(list.children.length).toBeGreaterThanOrEqual(3);
    for (const li of Array.from(list.children)) { expect(li.tagName).toBe("LI"); expect(li).not.toHaveAttribute("role"); }
    expect(screen.getAllByRole("separator").length).toBe(2);
    expect(screen.getByTestId("new-divider").querySelector('[role="separator"]')).toHaveAccessibleName();
  });
});
