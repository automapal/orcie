import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { MessageBox as Composer } from "../../src/MessageBox";
import { insertMention, matchMentionables, mentionQuery } from "../../src/mentions";

describe("mention helpers", () => {
  it("finds an @word ending at the caret", () => {
    expect(mentionQuery("hi @ad", 6)).toEqual({ start: 3, query: "ad" });
    expect(mentionQuery("@", 1)).toEqual({ start: 0, query: "" });
    expect(mentionQuery("mail me@ad", 10)).toBeUndefined(); // not after whitespace
    expect(mentionQuery("hi @ad there", 12)).toBeUndefined(); // caret past a space
    expect(mentionQuery("hi @ad", 3)).toBeUndefined();
  });
  it("matches names by prefix, case-insensitively, then by contains", () => {
    const people = [{ id: "1", name: "ada" }, { id: "2", name: "Bo" }, { id: "3", name: "Mada" }];
    expect(matchMentionables(people, "AD").map((p) => p.name)).toEqual(["ada", "Mada"]);
    expect(matchMentionables(people, "").map((p) => p.name)).toEqual(["ada", "Bo", "Mada"]);
  });
  it("inserts the name as plain text and puts the caret after it", () => {
    expect(insertMention("hi @ad", { start: 3, query: "ad" }, "ada")).toEqual({ text: "hi @ada ", caret: 8 });
    expect(insertMention("@b and more", { start: 0, query: "b" }, "Bo")).toEqual({ text: "@Bo  and more", caret: 4 });
  });
});

describe("Composer mentions", () => {
  const people = [{ id: "ada", name: "ada" }, { id: "bo", name: "bo" }];
  function type(el: HTMLTextAreaElement, value: string) {
    fireEvent.change(el, { target: { value, selectionStart: value.length, selectionEnd: value.length } });
    el.setSelectionRange(value.length, value.length);
    fireEvent.select(el);
  }
  it("opens a list on @ and inserts the chosen name with Enter, without sending", () => {
    const onSend = vi.fn();
    render(<Composer onSend={onSend} mentionables={people} />);
    const box = screen.getByTestId("composer-input") as HTMLTextAreaElement;
    expect(box).not.toHaveAttribute("aria-expanded"); // axe aria-allowed-attr: not allowed on a textarea
    expect(box).not.toHaveAttribute("aria-controls");
    type(box, "hey @b");
    expect(screen.getByTestId("mention-list")).toBeInTheDocument();
    expect(box).not.toHaveAttribute("aria-expanded");
    expect(box).toHaveAttribute("aria-controls", screen.getByTestId("mention-list").id);
    expect(screen.getAllByTestId("mention-option").map((o) => o.querySelector(".mention-name")?.textContent)).toEqual(["bo"]);
    fireEvent.keyDown(box, { key: "Enter" });
    expect(onSend).not.toHaveBeenCalled();
    expect(box.value).toBe("hey @bo ");
    expect(screen.queryByTestId("mention-list")).toBeNull();
    expect(box).not.toHaveAttribute("aria-controls");
  });
  it("moves through the list with the arrow keys", () => {
    render(<Composer onSend={() => undefined} mentionables={people} />);
    const box = screen.getByTestId("composer-input") as HTMLTextAreaElement;
    type(box, "@");
    fireEvent.keyDown(box, { key: "ArrowDown" });
    expect(screen.getAllByTestId("mention-option")[1]).toHaveAttribute("aria-selected", "true");
    fireEvent.keyDown(box, { key: "Tab" });
    expect(box.value).toBe("@bo ");
  });
  it("closes with Escape and then Enter sends", () => {
    const onSend = vi.fn();
    render(<Composer onSend={onSend} mentionables={people} />);
    const box = screen.getByTestId("composer-input") as HTMLTextAreaElement;
    type(box, "@a");
    fireEvent.keyDown(box, { key: "Escape" });
    expect(screen.queryByTestId("mention-list")).toBeNull();
    fireEvent.keyDown(box, { key: "Enter" });
    expect(onSend).toHaveBeenCalledWith("@a");
  });
  it("inserts on click", () => {
    render(<Composer onSend={() => undefined} mentionables={people} />);
    const box = screen.getByTestId("composer-input") as HTMLTextAreaElement;
    type(box, "@");
    fireEvent.mouseDown(screen.getAllByTestId("mention-option")[0]!);
    expect(box.value).toBe("@ada ");
  });
  it("shows nothing when no one matches, or when there is no one to mention", () => {
    const { unmount } = render(<Composer onSend={() => undefined} mentionables={people} />);
    type(screen.getByTestId("composer-input") as HTMLTextAreaElement, "@zz");
    expect(screen.queryByTestId("mention-list")).toBeNull();
    unmount();
    render(<Composer onSend={() => undefined} />);
    type(screen.getByTestId("composer-input") as HTMLTextAreaElement, "@");
    expect(screen.queryByTestId("mention-list")).toBeNull();
  });
  it("renders names as plain text", () => {
    render(<Composer onSend={() => undefined} mentionables={[{ id: "x", name: "<b>x</b>" }]} />);
    type(screen.getByTestId("composer-input") as HTMLTextAreaElement, "@");
    expect(screen.getByTestId("mention-list").querySelector("b")).toBeNull();
  });
});
