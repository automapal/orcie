// #189 (D140): the quick switcher and the new-device notices in 简体中文, with the English unchanged. Both components are
// on the CONVERTED guard (d140-i18n), so a word going back to hard-coded English fails there. [automapal-orcie-fe-4]
import { act, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { QuickSwitcher, type SwitchItem } from "../src/QuickSwitcher";
import { SecurityNotices } from "../src/SecurityNotices";
import { unusualDeviceText } from "../src/account";
import { setLocale } from "../src/i18n";
import type { Api } from "../src/api";

afterEach(() => act(() => setLocale("en")));

const items: SwitchItem[] = [
  { key: "r1", kind: "room", label: "Ops", run: () => undefined },
  { key: "a1", kind: "agent", label: "Ada", run: () => undefined },
  { key: "m1", kind: "message", label: "Bo", sub: "Ops", snippet: "hello", marks: [[0, 5]], run: () => undefined },
];
const noticesApi = () => ({
  notices: vi.fn(async () => [{ id: "n1", code: "access.unusual_device", action: "room_granted", room: "Ops", person: "Ada", device: "Chrome on Android", deviceId: "s2", roomId: "r1", createdAt: new Date().toISOString() }]),
  sessions: vi.fn(async () => [{ id: "s1", current: true }]), dismissNotice: vi.fn(), revokeSession: vi.fn(),
}) as unknown as Pick<Api, "notices" | "dismissNotice" | "sessions" | "revokeSession">;
const renderNotices = () => render(<SecurityNotices api={noticesApi()} changes={0} rooms={[{ id: "r1" }]} onCount={() => undefined} onOpenConversation={() => undefined} onSignedOut={() => undefined} />);

describe("#189 QuickSwitcher", () => {
  it("English: unchanged", () => {
    render(<QuickSwitcher items={items} onClose={() => undefined} />);
    expect(screen.getByRole("dialog")).toHaveAttribute("aria-label", "Jump to");
    expect(screen.getByTestId("quick-switch-input")).toHaveAttribute("placeholder", "Jump to a room, agent, person or page");
    expect(screen.getAllByTestId("quick-switch-option").map((o) => o.querySelector(".qs-kind")!.textContent)).toEqual(["Room", "Agent", "Message"]);
    expect(screen.getByTestId("quick-switch-where")).toHaveTextContent("in Ops");
    const help = screen.getByText((_, el) => el?.className === "qs-help");
    expect(help).toHaveTextContent("↑↓ to move · Enter to open · Esc to close");
    expect(help.querySelectorAll("kbd")).toHaveLength(4);
  });
  it("zh-CN: kinds, placeholder, help and the empty line", () => {
    act(() => setLocale("zh-CN"));
    const { unmount } = render(<QuickSwitcher items={items} onClose={() => undefined} />);
    expect(screen.getByRole("dialog")).toHaveAttribute("aria-label", "跳转到");
    expect(screen.getByTestId("quick-switch-input")).toHaveAttribute("placeholder", "跳转到房间、智能体、成员或页面");
    expect(screen.getAllByTestId("quick-switch-option").map((o) => o.querySelector(".qs-kind")!.textContent)).toEqual(["房间", "智能体", "消息"]);
    expect(screen.getByTestId("quick-switch-where")).toHaveTextContent("在 Ops");
    const help = screen.getByText((_, el) => el?.className === "qs-help");
    expect(help).toHaveTextContent("↑↓ 移动 · Enter 打开 · Esc 关闭");
    expect(help.querySelectorAll("kbd")).toHaveLength(4);
    unmount();
    render(<QuickSwitcher items={[]} onClose={() => undefined} />);
    expect(screen.getByText("没有与“”匹配的结果。")).toBeInTheDocument();
  });
});

describe("#189 SecurityNotices", () => {
  it("English: unchanged", async () => {
    renderNotices();
    expect(await screen.findByTestId("notice-text")).toHaveTextContent("Access to Ops was given to Ada from a new device (Chrome on Android).");
    expect(screen.getByRole("heading", { level: 2 })).toHaveTextContent("New devices");
    expect(await screen.findByTestId("notice-sign-out")).toHaveTextContent("Sign out that device");
    expect(screen.getByTestId("notice-room")).toHaveTextContent("Open room");
    expect(screen.getByTestId("notice-dismiss")).toHaveTextContent("Dismiss");
  });
  it("zh-CN: heading, buttons and the notice sentence", async () => {
    act(() => setLocale("zh-CN"));
    renderNotices();
    expect(await screen.findByTestId("notice-text")).toHaveTextContent("有人从一台新设备（Chrome on Android）把 Ops 的访问权限给了 Ada。");
    expect(screen.getByRole("heading", { level: 2 })).toHaveTextContent("新设备");
    expect(await screen.findByTestId("notice-sign-out")).toHaveTextContent("让那台设备退出登录");
    expect(screen.getByTestId("notice-room")).toHaveTextContent("打开房间");
    expect(screen.getByTestId("notice-dismiss")).toHaveTextContent("忽略");
  });
  it("zh-CN: every action has its own sentence, and a missing room or person still falls back", () => {
    act(() => setLocale("zh-CN"));
    const d = "Safari";
    expect(unusualDeviceText({ action: "vault_used", device: d })).toBe("有人从一台新设备（Safari）打开了密码库。");
    expect(unusualDeviceText({ action: "name_claimed", name: "ann", device: d })).toBe("有人从一台新设备（Safari）认领了名称 ann。");
    expect(unusualDeviceText({ action: "room_granted", room: "Ops", device: d })).toBe("有人从一台新设备（Safari）做了敏感操作。");
    expect(unusualDeviceText({ action: "nope", device: "" })).toBe("有人从一台新设备（未知设备）做了敏感操作。");
  });
  it("a room name with a {slot} in it stays as typed", () => {
    expect(unusualDeviceText({ action: "room_shared", room: "{device} x", device: "Safari" })).toBe("{device} x was made shareable from a new device (Safari).");
  });
});
