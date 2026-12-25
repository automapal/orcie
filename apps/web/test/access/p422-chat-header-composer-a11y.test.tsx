// #422 a11y pass [automapal-orcie-fe-4]: ChatHeader and MessageBox, the gaps left by chat-header-a11y, mentions and
// files-a11y. The mention arrows move the active descendant (aria-selected alone says nothing); the characters-left count is
// said in words at 499, 100, 50, 10, 0 and over, not on every key, with the bare number hidden; the header's status line is
// said when it changes in the same chat and not when another chat opens; a refused Add is described by its refusal. In en and zh-CN.
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { ChatHeader } from "../../src/ChatHeader";
import type { ConversationView } from "../../src/contract";
import { setLocale, t } from "../../src/i18n";
import { MESSAGE_LIMIT, MessageBox } from "../../src/MessageBox";

afterEach(() => { act(() => setLocale("en")); localStorage.clear(); });

const dm = { id: "c1", kind: "owner-dm", title: "Ada", unread: 0, lastSeq: 0, lastMessageAt: null } as ConversationView;
const dm2 = { id: "c2", kind: "owner-dm", title: "Bo", unread: 0, lastSeq: 0, lastMessageAt: null } as ConversationView;
const room = { id: "r1", kind: "room", title: "launch", unread: 0, lastSeq: 0, lastMessageAt: null } as ConversationView;

function type(el: HTMLTextAreaElement, value: string) {
  fireEvent.change(el, { target: { value, selectionStart: value.length, selectionEnd: value.length } });
  el.setSelectionRange(value.length, value.length);
  fireEvent.select(el);
}

describe.each(["en", "zh-CN"] as const)("chat header and composer a11y (%s)", (locale) => {
  it("the arrows in the mention list move the active descendant to the picked option", () => {
    act(() => setLocale(locale));
    render(<MessageBox onSend={() => undefined} mentionables={[{ id: "ada", name: "ada" }, { id: "abe", name: "abe" }]} />);
    const box = screen.getByTestId("composer-input") as HTMLTextAreaElement;
    expect(box).not.toHaveAttribute("aria-activedescendant");
    type(box, "@a");
    const picked = () => document.getElementById(box.getAttribute("aria-activedescendant") ?? "");
    expect(picked()).toHaveAttribute("aria-selected", "true");
    expect(picked()).toBe(screen.getAllByTestId("mention-option")[0]);
    fireEvent.keyDown(box, { key: "ArrowDown" });
    expect(picked()).toBe(screen.getAllByTestId("mention-option")[1]);
    expect(picked()).toHaveAttribute("aria-selected", "true");
    fireEvent.keyDown(box, { key: "Escape" });
    expect(box).not.toHaveAttribute("aria-activedescendant");
  });

  it("the characters left are said in words at marks, not on every key; the bare number is hidden", () => {
    act(() => setLocale(locale));
    render(<MessageBox onSend={() => undefined} />);
    const box = screen.getByTestId("composer-input") as HTMLTextAreaElement;
    const said = screen.getByTestId("composer-left-status");
    expect(said).toHaveAttribute("role", "status");
    expect(said).toHaveTextContent("");
    type(box, "x".repeat(MESSAGE_LIMIT - 499));
    expect(screen.getByTestId("composer-left")).toHaveAttribute("aria-hidden", "true");
    expect(screen.getByTestId("composer-left")).not.toHaveAttribute("aria-live");
    expect(said).toHaveTextContent(t("composer.left", { count: 499 }));
    type(box, "x".repeat(MESSAGE_LIMIT - 300)); // between marks: nothing new is said
    expect(said).toHaveTextContent(t("composer.left", { count: 499 }));
    type(box, "x".repeat(MESSAGE_LIMIT - 10));
    expect(said).toHaveTextContent(t("composer.left", { count: 10 }));
    type(box, "x".repeat(MESSAGE_LIMIT + 3));
    expect(said).toHaveTextContent(t("composer.over", { count: 3 }));
    type(box, "");
    expect(said).toHaveTextContent("");
  });

  it("the status line is said when it changes in this chat, and not when another chat opens", () => {
    act(() => setLocale(locale));
    const { rerender } = render(<ChatHeader conversation={dm} agent={{ name: "Ada", status: "idle", model: "sonnet" }} working={false} />);
    const said = screen.getByTestId("conversation-status-live");
    expect(said).toHaveAttribute("role", "status");
    expect(said).toHaveTextContent("");
    rerender(<ChatHeader conversation={dm} agent={{ name: "Ada", status: "working", model: "sonnet" }} working />);
    expect(said).toHaveTextContent(t("header.statusSaid", { name: "Ada", line: t("header.working") }));
    rerender(<ChatHeader conversation={dm} agent={{ name: "Ada", status: "idle", model: "sonnet" }} working={false} />);
    expect(said).toHaveTextContent(t("header.statusSaid", { name: "Ada", line: t("header.idle") }));
    rerender(<ChatHeader conversation={dm2} agent={{ name: "Bo", status: "stopped", model: "sonnet" }} working={false} />);
    expect(screen.getByTestId("conversation-status-live")).toHaveTextContent("");
  });

  it("a refused Add is described by its refusal", async () => {
    act(() => setLocale(locale));
    render(<ChatHeader conversation={room} working={false} roster={{ people: [{ name: "Pat", you: true }], agents: [] }}
      managerAdd={{ agents: [{ id: "qa", name: "QA" }, { id: "ops", name: "Ops" }], onAdd: async () => { throw new Error("no"); } }} />);
    const [qa, ops] = screen.getAllByTestId("manager-add-agent");
    expect(qa).not.toHaveAttribute("aria-describedby");
    qa!.focus(); fireEvent.click(qa!);
    const error = await screen.findByTestId("manager-add-error");
    expect(error.id).not.toBe("");
    expect(qa).toHaveAttribute("aria-describedby", error.id);
    expect(ops).not.toHaveAttribute("aria-describedby");
  });
});
