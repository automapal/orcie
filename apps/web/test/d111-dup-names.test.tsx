// D111: two agents named alike in a shared room. The @ list offers both (ours as @name, theirs as @name@<org>), and our own
// agents' posts carry our label in such a room, as remote posts carry theirs. A room with no clash is unchanged.
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { MessageBox } from "../src/MessageBox";
import { MessageItem } from "../src/MessageItem";
import { clashKeys, nameKey, ownOrgOf, remoteMentionable } from "../src/dupNames";
import type { MessageView } from "../src/contract";

const msg = (over: Partial<MessageView>): MessageView => ({ seq: 1, conversationId: "r1", senderId: "hr", senderName: "HR", senderRole: "agent", text: "hello", createdAt: "2026-12-13T10:00:00.000Z", attachments: [], ...over } as MessageView);

describe("D111 helpers", () => {
  it("compares names as the server does", () => {
    expect(nameKey("  Hr  Bot ")).toBe("hr bot");
    expect([...clashKeys(["HR", "Ada"], ["hr", "Bo"])]).toEqual(["hr"]);
    expect(clashKeys(["Ada"], ["Bo"]).size).toBe(0);
  });
  it("another Orcie's agent is @name@<org> only when the name clashes", () => {
    const clash = new Set(["hr"]);
    expect(remoteMentionable("remote:x", "HR", "acme", clash)).toEqual({ id: "remote:x", name: "HR", role: "from acme", insert: "HR@acme" });
    expect(remoteMentionable("remote:y", "Bo", "acme", clash)).toEqual({ id: "remote:y", name: "Bo", role: "from acme" });
  });
  it("our label goes only on our own agents' posts of a clashing name", () => {
    const clash = new Set(["hr"]);
    expect(ownOrgOf(msg({}), "home", clash)).toBe("home");
    expect(ownOrgOf(msg({ senderOrg: "acme" }), "home", clash)).toBeUndefined();
    expect(ownOrgOf(msg({ senderName: "Ada" }), "home", clash)).toBeUndefined();
    expect(ownOrgOf(msg({ senderRole: "owner" as never }), "home", clash)).toBeUndefined();
    expect(ownOrgOf(msg({}), undefined, clash)).toBeUndefined();
  });
});

describe("D111 on the page", () => {
  it("the @ list shows both HRs, and picking theirs inserts @HR@acme", () => {
    const clash = new Set(["hr"]);
    render(<MessageBox onSend={() => undefined} mentionables={[{ id: "hr", name: "HR", role: "People" }, remoteMentionable("remote:hr", "HR", "acme", clash)]} />);
    const box = screen.getByTestId("composer-input") as HTMLTextAreaElement;
    fireEvent.change(box, { target: { value: "@H", selectionStart: 2, selectionEnd: 2 } });
    box.setSelectionRange(2, 2); fireEvent.select(box);
    const options = screen.getAllByTestId("mention-option");
    expect(options.map((o) => o.querySelector(".mention-role")?.textContent)).toEqual(["People", "from acme"]);
    fireEvent.mouseDown(options[1]!); fireEvent.click(options[1]!);
    expect(box.value).toBe("@HR@acme ");
  });
  it("our agent's post shows our label; theirs keeps theirs", () => {
    const { rerender } = render(<MessageItem message={msg({})} showHeader isOwner focused={false} ownOrg="home" />);
    expect(screen.getByTestId("post-own-org")).toHaveTextContent("· home");
    rerender(<MessageItem message={msg({ senderOrg: "acme" })} showHeader isOwner focused={false} ownOrg="home" />);
    expect(screen.getByTestId("post-org")).toHaveTextContent("· acme");
    expect(screen.queryByTestId("post-own-org")).toBeNull();
    rerender(<MessageItem message={msg({})} showHeader isOwner focused={false} />);
    expect(screen.queryByTestId("post-own-org")).toBeNull();
  });
});
