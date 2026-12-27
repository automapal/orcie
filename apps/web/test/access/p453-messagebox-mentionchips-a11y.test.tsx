// #453 [automapal-orcie-fe-4]: MessageBox and MentionChips by screen reader and Chinese keyboard, the gaps left by p422,
// files-a11y, mentions and modelselect-mentions-a11y. Typing "@" says how many members match and how to pick one, or that no
// one does; "请@" and the full-width "＠" open the list, as a sent "请@Ada" is a chip, and the pick goes in with a plain "@";
// the text box is described by how to send (not on a phone) and is invalid when over the limit; a failed file's Remove is
// described by why; the files-left-out status is always in the page. In en and zh-CN. Each of these fails on main.
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../../src/api";
import type { UploadedFile } from "../../src/contract";
import { setLocale, t } from "../../src/i18n";
import { clearDrafts, MESSAGE_LIMIT, MessageBox } from "../../src/MessageBox";

afterEach(() => { act(() => setLocale("en")); clearDrafts(); vi.restoreAllMocks(); });

const people = [{ id: "ada", name: "Ada" }, { id: "abe", name: "Abe" }, { id: "bo", name: "Bo" }];
function type(el: HTMLTextAreaElement, value: string) {
  fireEvent.change(el, { target: { value, selectionStart: value.length, selectionEnd: value.length } });
  el.setSelectionRange(value.length, value.length);
  fireEvent.select(el);
}
const stored = (name: string) => ({ id: `f-${name}`, name, size: 1, contentType: "text/plain", url: `/api/files/f-${name}` }) as unknown as UploadedFile;

describe.each(["en", "zh-CN"] as const)("message box a11y (%s)", (locale) => {
  it("typing @ says how many members match and how to pick, or that no one does; closing says nothing", () => {
    act(() => setLocale(locale));
    render(<MessageBox onSend={() => undefined} mentionables={people} />);
    const box = screen.getByTestId("composer-input") as HTMLTextAreaElement;
    const said = screen.getByTestId("composer-mention-status");
    expect(said).toHaveAttribute("role", "status");
    expect(said).toHaveTextContent(/^$/);
    type(box, "@a");
    expect(said).toHaveTextContent(t("composer.matches", { count: 2 }));
    type(box, "@zz");
    expect(screen.queryByTestId("mention-list")).toBeNull();
    expect(said).toHaveTextContent(t("composer.noMatch"));
    type(box, "@b");
    fireEvent.keyDown(box, { key: "Escape" });
    expect(said).toHaveTextContent(/^$/);
  });

  it("\"请@\" and the full-width \"＠\" open the list, and the pick goes in with a plain @; an address doesn't", () => {
    act(() => setLocale(locale));
    const onSend = vi.fn();
    render(<MessageBox onSend={onSend} mentionables={people} />);
    const box = screen.getByTestId("composer-input") as HTMLTextAreaElement;
    type(box, "请@");
    expect(screen.getAllByTestId("mention-option")).toHaveLength(3);
    type(box, "请＠Ad");
    expect(screen.getAllByTestId("mention-option")).toHaveLength(1);
    fireEvent.keyDown(box, { key: "Enter" });
    expect(box.value).toBe("请@Ada ");
    expect(onSend).not.toHaveBeenCalled();
    type(box, "me@a");
    expect(screen.queryByTestId("mention-list")).toBeNull();
  });

  it("the text box is described by how to send on a desktop, not on a phone, and is invalid when over the limit", () => {
    act(() => setLocale(locale));
    const { unmount } = render(<MessageBox onSend={() => undefined} />);
    const box = screen.getByTestId("composer-input") as HTMLTextAreaElement;
    expect(box).toHaveAccessibleDescription(t("composer.keys"));
    expect(box).not.toHaveAttribute("aria-invalid");
    type(box, "x".repeat(MESSAGE_LIMIT + 3));
    expect(box).toHaveAttribute("aria-invalid", "true");
    type(box, "x");
    expect(box).not.toHaveAttribute("aria-invalid");
    unmount();
    vi.spyOn(window, "matchMedia").mockReturnValue({ matches: true } as MediaQueryList);
    render(<MessageBox onSend={() => undefined} />);
    expect(screen.getByTestId("composer-input")).not.toHaveAttribute("aria-describedby");
  });

  it("a failed file's Remove is described by why it failed; a stored one's isn't", async () => {
    act(() => setLocale(locale));
    const onUpload = vi.fn(async (f: File) => { if (f.name === "bad.txt") throw new ApiError(507, "disk_quota"); return stored(f.name); });
    render(<MessageBox onSend={() => undefined} onUpload={onUpload} />);
    await act(async () => { fireEvent.change(screen.getByTestId("composer-file"), { target: { files: [new File(["x"], "ok.txt"), new File(["x"], "bad.txt")] } }); });
    const [ok, bad] = screen.getAllByTestId("file-chip-remove");
    expect(bad).toHaveAccessibleDescription(t("upload.full"));
    expect(ok).not.toHaveAttribute("aria-describedby");
  });

  it("the files-left-out status is in the page before any file, so its words are said when they come", async () => {
    act(() => setLocale(locale));
    render(<MessageBox onSend={() => undefined} onUpload={vi.fn(async (f: File) => stored(f.name))} />);
    const said = screen.getByTestId("composer-left-out-status");
    expect(said).toHaveAttribute("role", "status");
    expect(said).toHaveTextContent(/^$/);
    const many = Array.from({ length: 12 }, (_, i) => new File(["x"], `f${i}.txt`));
    await act(async () => { fireEvent.change(screen.getByTestId("composer-file"), { target: { files: many } }); });
    expect(said).toHaveTextContent(t("composer.leftOut", { count: 2, max: 10 }));
    expect(screen.getByTestId("composer-left-out")).toHaveAttribute("aria-hidden", "true");
  });
});
