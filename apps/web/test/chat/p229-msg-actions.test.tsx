// [automapal-orcie-frontend] #229 sweep follow-up: the trust marks explain themselves in visible text (not only a hover
// tooltip a finger or a keyboard never reaches), and the hover actions on a message are at least 44px targets.
import { fireEvent, render, screen } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { MessagePane } from "../../src/MessagePane";
import { UntrustedReplyMark } from "../../src/ConnectedAgents";
import { setLocale } from "../../src/i18n";
import type { MessageView } from "../../src/contract";

const msg = (seq: number, extra: Partial<MessageView> = {}): MessageView => ({
  conversationId: "r", seq, senderId: "a1", senderName: "Scout", senderRole: "agent",
  text: `text ${seq}`, createdAt: "2026-12-03T10:00:00Z", attachments: [], ...extra,
});
const css = readFileSync(join(__dirname, "../..", "src", "styles.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
/** The declarations of the last rule whose selector list is exactly `selector`. */
const rule = (selector: string) => {
  const found = [...css.matchAll(/([^{}]+)\{([^}]*)\}/g)].filter((m) => m[1].trim().split(/\s*,\s*/).includes(selector));
  return found.map((m) => m[2]).join(";");
};

describe("#229 trust marks explain themselves", () => {
  it("the 'read outside content' mark is a button that shows and hides its explanation", () => {
    render(<MessagePane conversationId="r" messages={[msg(1, { tainted: true })]} isOwner />);
    const mark = screen.getByTestId("post-tainted");
    expect(mark.tagName).toBe("BUTTON");
    expect(mark).toHaveTextContent("read outside content");
    expect(mark).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByTestId("post-tainted-note")).toBeNull();
    fireEvent.click(mark);
    const note = screen.getByTestId("post-tainted-note");
    expect(note).toBeVisible();
    expect(note).toHaveTextContent("Check it before you act on it.");
    expect(mark).toHaveAttribute("aria-expanded", "true");
    expect(mark.getAttribute("aria-controls")).toBe(note.id);
    fireEvent.click(mark);
    expect(screen.queryByTestId("post-tainted-note")).toBeNull();
  });
  it("the 'untrusted reply' mark does the same, and keeps its label", () => {
    render(<UntrustedReplyMark />);
    const mark = screen.getByTestId("connected-untrusted");
    expect(mark.textContent).toBe("untrusted reply");
    fireEvent.click(mark);
    expect(screen.getByTestId("connected-untrusted-note")).toHaveTextContent("This reply comes from an outside service.");
  });
  it("speaks zh-CN", () => {
    setLocale("zh-CN");
    try {
      render(<UntrustedReplyMark />);
      fireEvent.click(screen.getByTestId("connected-untrusted"));
      expect(screen.getByTestId("connected-untrusted-note")).toHaveTextContent("此回复来自外部服务");
    } finally { setLocale("en"); }
  });
  it("the mark gets a 44px tall hit area", () => {
    expect(rule(".post-tainted")).toMatch(/color:\s*var\(--mark-text\)/); // 4.5:1 in both themes (e2e measures it)
    expect(rule(".post-tainted::after")).toMatch(/inset:\s*-14px/); // 11px text, ~16px line, +14px above and below
    expect(rule(".post-tainted")).toMatch(/min-height:\s*0/); // the phone-wide 44px button rule must not stretch the header
  });
});

describe("#229 message actions are 44px targets", () => {
  it("each hover action is at least 44px tall and wide", () => {
    const r = rule(".post-tools button");
    expect(r).toMatch(/min-height:\s*44px/);
    expect(r).toMatch(/min-width:\s*44px/);
  });
  it("the bar sits above its post, not over the post's header", () => {
    expect(rule(".post-tools")).toMatch(/bottom:\s*100%/);
    expect(rule(".post-tools")).not.toMatch(/(^|;)\s*top:/);
  });
  it("the first post's bar opens below it, where the scroller cannot cut it off", () => {
    const r = rule(".pane-items > .post:nth-child(1 of .post) .post-tools");
    expect(r).toMatch(/top:\s*100%/);
    expect(r).toMatch(/bottom:\s*auto/);
  });
});
