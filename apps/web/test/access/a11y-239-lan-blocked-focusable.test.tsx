// #239 [automapal-orcie-fe]: on the home network, Sign in to link and Allow agent to read are blocked. They used to be
// natively disabled, so keyboard and screen-reader users could not reach them and never heard why. Now they stay focusable
// (aria-disabled), are described by the LanPowerNote, and a click or a keyboard press while blocked does nothing.
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { setLocale } from "../../src/i18n";
import { LAN_REFUSAL_TEXT, onLanListener } from "../../src/notEncrypted";
import { SecurityNotices } from "../../src/SecurityNotices";
import { CloudSection } from "../../src/CloudSection";
import type { NoticeView } from "../../src/notices-d94";

afterEach(() => { act(() => setLocale("en")); localStorage.clear(); });
const dl: NoticeView = { id: 20, action: "browser_download", device: "", createdAt: "2026-12-08T10:00:00.000Z", download: { agentId: "ada", file: "report.pdf" } };

function pressEverything(b: HTMLElement) {
  b.focus();
  fireEvent.keyDown(b, { key: "Enter" }); fireEvent.keyUp(b, { key: "Enter" });
  fireEvent.keyDown(b, { key: " " }); fireEvent.keyUp(b, { key: " " });
  fireEvent.click(b);
}

describe.each(["en", "zh-CN"] as const)("#239 blocked on the home network, still reachable (%s)", (lang) => {
  it("Sign in to link: focusable, aria-disabled, described by the note, and a press does nothing", async () => {
    act(() => setLocale(lang));
    const a = { cloudStatus: vi.fn(async () => ({ offered: true, registered: false, signInReady: false })), cloudRegister: vi.fn(async () => "https://example.test/approve"), cloudClaimName: vi.fn() };
    render(<CloudSection api={a as never} onSignedOut={() => undefined} pollMs={0} lan={onLanListener("lan")} />);
    const link = await screen.findByTestId("cloud-connect");
    expect(link).toBeEnabled();
    expect(link).toHaveAttribute("aria-disabled", "true");
    link.focus();
    expect(link).toHaveFocus();
    expect(link).toHaveAccessibleDescription(expect.stringContaining(LAN_REFUSAL_TEXT.lan_owner_power));
    pressEverything(link);
    await act(async () => undefined);
    expect(a.cloudRegister).not.toHaveBeenCalled();
    expect(screen.queryByTestId("cloud-error")).toBeNull();
  });

  it("Allow agent to read: focusable, aria-disabled, described by the note, and a press does nothing", async () => {
    act(() => setLocale(lang));
    const api = {
      notices: vi.fn(async () => [dl]), dismissNotice: vi.fn(async () => undefined), sessions: vi.fn(async () => []),
      revokeSession: vi.fn(async () => undefined), browserClearDownloads: vi.fn(async () => undefined),
    };
    render(<SecurityNotices api={api as never} changes={0} rooms={[]} agents={[{ id: "ada", name: "Ada" }]} lan onCount={() => undefined} onOpenConversation={() => undefined} onSignedOut={() => undefined} />);
    const allow = await screen.findByTestId("notice-allow");
    expect(allow).toBeEnabled();
    expect(allow).toHaveAttribute("aria-disabled", "true");
    allow.focus();
    expect(allow).toHaveFocus();
    expect(allow).toHaveAccessibleDescription(expect.stringContaining(LAN_REFUSAL_TEXT.lan_owner_power));
    pressEverything(allow);
    await act(async () => undefined);
    expect(api.browserClearDownloads).not.toHaveBeenCalled();
    expect(api.dismissNotice).not.toHaveBeenCalled();
  });
});
