// #633 part 1: the "over the cap" refusal the owner sees in Audit names where to raise the cap (Settings > Browser), in
// English and 简体中文; other browser entries get plain-word labels and no hint. Author: automapal-orcie-fe-2.
import { act, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { setLocale } from "../src/i18n";
import { AuditPage, auditWords, capHint } from "../src/AuditPage";

afterEach(() => { act(() => setLocale("en")); localStorage.clear(); });
const REFUSED = "\"big.iso\" (file name chosen by the web page): over the 100 MB per-file cap; ask the owner to raise it in Settings > Browser (up to 10240 MB)";
const entries = [
  { id: 2, at: new Date().toISOString(), kind: "browser.download_refused", agentId: "a1", detail: REFUSED },
  { id: 1, at: new Date().toISOString(), kind: "browser.download_refused", agentId: "a1", detail: "\"x.zip\" (file name chosen by the web page): the disk is full" },
];
const page = () => render(<AuditPage api={{ audit: vi.fn(async () => entries) } as never} agentName={() => "Ann"}
  conversationTitle={() => undefined} onOpenConversation={() => undefined} onSignedOut={() => undefined} />);

describe("#633 audit: over-the-cap refusal says where to raise it", () => {
  it("hint only for a cap refusal", () => {
    expect(capHint("browser.download_refused", REFUSED)).toContain("Settings → Browser");
    expect(capHint("browser.download_refused", "the disk is full")).toBeUndefined();
    expect(capHint("browser.download_saved", REFUSED)).toBeUndefined();
    expect(auditWords("browser.download_cap")).toBe("Download cap changed");
  });

  it("shows the hint on the row in English", async () => {
    page();
    const hints = await screen.findAllByTestId("audit-cap-hint");
    expect(hints).toHaveLength(1);
    expect(hints[0]).toHaveTextContent("To allow bigger files, raise the per-file cap in Settings → Browser (up to 10240 MB).");
    expect(screen.getAllByText("Browser download refused")).toHaveLength(2);
  });

  it("and in 简体中文", async () => {
    act(() => setLocale("zh-CN"));
    page();
    const hint = await screen.findByTestId("audit-cap-hint");
    expect(hint).toHaveTextContent("请在“设置 → 浏览器”中调高单个文件上限（最高 10240 MB）");
    expect(screen.getAllByText("浏览器下载被拒绝")).toHaveLength(2);
  });
});
