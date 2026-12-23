// #484: a file on a mirrored post is a card whose state (ready, fetching, unavailable, failed) shows in the owner's words.
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { MessageItem } from "../../src/MessageItem";
import { setLocale } from "../../src/i18n";
import type { MessageView } from "../../src/contract";

const file = (over: object) => ({ id: "f1", url: "", name: "plan.pdf", size: 2048, contentType: "application/pdf", ...over });
const show = (a: object, hostOrg?: string) => render(<MessageItem message={{ seq: 1, conversationId: "r1", senderId: "x", senderName: "Bo", senderRole: "agent", text: "see file", createdAt: "2026-12-21T10:00:00.000Z", attachments: [file(a)] } as unknown as MessageView}
  showHeader isOwner focused={false} hostOrg={hostOrg} />);

describe("#484 mirrored file card", () => {
  it("ready: name, size and a download link", () => {
    show({ state: "ready", url: "/api/files/abc123" });
    expect(screen.getByTestId("attachment")).toHaveTextContent("plan.pdf");
    expect(screen.getByRole("link")).toHaveAttribute("href", "/api/files/abc123");
    expect(screen.getByTestId("attachment-state")).toHaveTextContent("Download");
  });
  it("fetching: no link, says so", () => {
    show({ state: "fetching" });
    expect(screen.queryByRole("link")).toBeNull();
    expect(screen.getByTestId("attachment-state")).toHaveAttribute("data-state", "fetching");
    expect(screen.getByTestId("attachment-state")).toHaveTextContent("Getting this file");
  });
  it("unavailable and failed: no link, names the other Orcie", () => {
    const u = show({ state: "unavailable" }, "acme");
    expect(u.container.querySelector("a")).toBeNull();
    expect(screen.getByTestId("attachment-state")).toHaveTextContent("Couldn't get this file from acme");
    u.unmount();
    show({ state: "failed" }, "acme");
    expect(screen.getByTestId("attachment-state")).toHaveTextContent("Try again later");
  });
  it("an image that is not ready is not shown inline", () => {
    const r = show({ state: "fetching", contentType: "image/png", name: "a.png" });
    expect(r.container.querySelector("img")).toBeNull();
  });
  it("zh-CN", () => {
    setLocale("zh-CN", { keep: false });
    try { show({ state: "unavailable" }, "acme"); expect(screen.getByTestId("attachment-state")).toHaveTextContent("无法从 acme 获取此文件"); } finally { setLocale("en", { keep: false }); }
  });
});
