// #1601 slice 4 (plugin-agent-ports.md §3.3) [automapal-orcie-fe-2]: a plugin's own post reads "name (plugin)" with the plugin
// tag, the name plain text and cut to 40 characters; a linked member's post through a plugin reads "name via plugin". Neither
// looks like a person, an agent or the owner.
import { act, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { MessageItem, pluginName } from "../../src/MessageItem";
import { buildTimeline } from "../../src/timeline";
import { setLocale } from "../../src/i18n";
import type { MessageView } from "../../src/contract";

const msg = (over: Partial<MessageView>): MessageView => ({
  seq: 1, conversationId: "r1", senderId: "plugin:chat-bridge:ab12cd", senderName: "Chat bridge", senderRole: "member",
  viaPlugin: "chat-bridge", text: "hello", createdAt: "2026-12-13T10:00:00.000Z", attachments: [], tainted: true, ...over,
} as MessageView);
const linked = (over: Partial<MessageView> = {}) => msg({ senderId: "p-ada", senderName: "Ada", viaPluginName: "Chat bridge", ...over });

afterEach(() => { act(() => setLocale("en")); });

describe("#1601 a plugin's own post", () => {
  it("shows the name with the plugin tag, not the Contributor badge or a person's avatar", () => {
    render(<MessageItem message={msg({})} showHeader isOwner focused={false} />);
    expect(screen.getByTestId("post-plugin")).toHaveTextContent("plugin");
    expect(document.querySelector(".post-author")).toHaveTextContent("Chat bridge");
    expect(document.querySelector(".post-author")?.className).not.toMatch(/name-hue/);
    expect(screen.queryByTestId("post-role")).toBeNull();
    expect(screen.queryByTestId("avatar")).toBeNull();
    expect(screen.getByTestId("avatar-plugin")).toBeInTheDocument();
    expect(screen.queryByTestId("post-via")).toBeNull();
  });
  it("is said as 'name (plugin)' to a screen reader", () => {
    render(<MessageItem message={msg({})} showHeader={false} isOwner focused={false} />);
    expect(screen.getByTestId("post-who")).toHaveTextContent(/^Message from Chat bridge \(plugin\) at /);
  });
  it("cuts the name to 40 characters and keeps markup as plain text", () => {
    const long = "<b>Bridge</b>" + "x".repeat(60);
    render(<MessageItem message={msg({ senderName: long })} showHeader isOwner focused={false} />);
    const author = document.querySelector(".post-author")!;
    expect(Array.from(author.textContent ?? "")).toHaveLength(40);
    expect(author.textContent?.startsWith("<b>Bridge</b>")).toBe(true);
    expect(author.querySelector("b")).toBeNull();
    expect(pluginName("短".repeat(45))).toBe("短".repeat(39) + "…");
    expect(pluginName("Chat bridge")).toBe("Chat bridge");
  });
  it("speaks Chinese", () => {
    act(() => setLocale("zh-CN"));
    render(<MessageItem message={msg({})} showHeader={false} isOwner focused={false} />);
    expect(screen.getByTestId("post-who")).toHaveTextContent(/^Chat bridge（插件）于 /);
  });
});

describe("#1601 a linked member's post through a plugin", () => {
  it("shows their name with 'via <plugin>'", () => {
    render(<MessageItem message={linked()} showHeader isOwner focused={false} />);
    expect(document.querySelector(".post-author")).toHaveTextContent("Ada");
    expect(screen.getByTestId("post-via")).toHaveTextContent("via Chat bridge");
    expect(screen.queryByTestId("post-plugin")).toBeNull();
    expect(screen.getByTestId("post-role")).toHaveTextContent("Contributor");
  });
  it("falls back to the plugin id and cuts a long name", () => {
    const { rerender } = render(<MessageItem message={linked({ viaPluginName: undefined })} showHeader isOwner focused={false} />);
    expect(screen.getByTestId("post-via")).toHaveTextContent("via chat-bridge");
    rerender(<MessageItem message={linked({ viaPluginName: "y".repeat(50) })} showHeader isOwner focused={false} />);
    expect(screen.getByTestId("post-via")).toHaveTextContent(`via ${"y".repeat(39)}…`);
  });
  it("says 'via' to a screen reader, in both languages", () => {
    const { unmount } = render(<MessageItem message={linked()} showHeader={false} isOwner focused={false} />);
    expect(screen.getByTestId("post-who")).toHaveTextContent(/^Message from Ada via Chat bridge at /);
    unmount();
    act(() => setLocale("zh-CN"));
    render(<MessageItem message={linked()} showHeader isOwner focused={false} />);
    expect(screen.getByTestId("post-via")).toHaveTextContent("经由 Chat bridge");
  });
  it("a plain post shows neither mark", () => {
    render(<MessageItem message={linked({ viaPlugin: undefined, viaPluginName: undefined })} showHeader isOwner focused={false} />);
    expect(screen.queryByTestId("post-via")).toBeNull();
    expect(screen.queryByTestId("post-plugin")).toBeNull();
  });
  it("starts a new run after the member's own post, so the mark is never hidden", () => {
    const own = linked({ seq: 1, viaPlugin: undefined, viaPluginName: undefined });
    const via = linked({ seq: 2, createdAt: "2026-12-13T10:01:00.000Z" });
    const posts = buildTimeline([own, via], undefined, new Date("2026-12-13T12:00:00.000Z")).filter((e) => e.kind === "post");
    expect(posts.map((e) => (e as { showHeader: boolean }).showHeader)).toEqual([true, true]);
  });
});
