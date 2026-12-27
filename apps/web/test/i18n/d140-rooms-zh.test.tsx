// #189 D140: the room menus (settings, Add agents, Share) and Create a room in 简体中文; English unchanged.
// The d140-i18n guard covers RoomControls, CreateRoomForm and RoomSharing (CONVERTED), so hard-coded English fails it.
// Author: automapal-orcie-fe-2.
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../../src/api";
import { CreateRoomForm } from "../../src/CreateRoomForm";
import { setLocale } from "../../src/i18n";
import { CONVERTED } from "../../src/i18n/converted";
import { roomErrorText, RoomControls, TRUST_TEXT } from "../../src/RoomControls";
import { purposeProblem } from "../../src/roomPurpose";
import { RoomSharing } from "../../src/RoomSharing";

afterEach(() => { act(() => setLocale("en")); });
const base = { title: "design", memberIds: [] as string[], agents: [], onAdd: vi.fn(), onRemove: vi.fn(), onUpdate: vi.fn(async () => undefined) };

describe("#189 room menus in zh-CN", () => {
  it("the three components are on the hard-coded-words guard", () => {
    expect(CONVERTED["src/RoomControls.tsx"]).toContain("RoomControls");
    expect(CONVERTED["src/CreateRoomForm.tsx"]).toContain("CreateRoomForm");
    expect(CONVERTED["src/RoomSharing.tsx"]).toContain("RoomSharing");
  });

  it("room settings: English unchanged, then Chinese", () => {
    const { unmount } = render(<RoomControls {...base} purpose="Launch" onTrust={vi.fn(async () => undefined)} />);
    fireEvent.click(screen.getByTestId("room-menu"));
    expect(screen.getByTestId("room-menu-panel")).toHaveAccessibleName("Room settings for design") // #448 [automapal-orcie-fe-4]: the name says which room;
    expect(screen.getByTestId("room-purpose-hint")).toHaveTextContent("One line under the room name. The agents here see it too. 6/200");
    expect(screen.getByTestId("room-archive")).toHaveTextContent("Archive this room");
    expect(screen.getByTestId("room-trust")).toHaveTextContent("Trust this room");
    unmount();
    act(() => setLocale("zh-CN"));
    render(<RoomControls {...base} purpose="Launch" onTrust={vi.fn(async () => undefined)} />);
    fireEvent.click(screen.getByTestId("room-menu"));
    expect(screen.getByTestId("room-menu-panel")).toHaveAccessibleName("design 的房间设置");
    expect(screen.getByTestId("room-purpose-hint")).toHaveTextContent("显示在房间名称下方的一行文字，这里的智能体也能看到。6/200");
    expect(screen.getByTestId("room-purpose-save")).toHaveTextContent("保存");
    expect(screen.getByTestId("room-archive")).toHaveTextContent("归档这个房间");
    expect(screen.getByTestId("room-trust")).toHaveTextContent("信任这个房间");
    fireEvent.change(screen.getByTestId("room-purpose"), { target: { value: "x".repeat(201) } });
    expect(screen.getByTestId("room-purpose-hint")).toHaveTextContent("最多 200 个字符。");
    fireEvent.click(screen.getByTestId("room-agents"));
    expect(screen.getByTestId("room-agents-menu")).toHaveTextContent("还没有智能体。");
    expect(TRUST_TEXT.line).toBe("已由你信任：这里其他人的消息不会限制你的智能体在别处的操作。");
    expect(roomErrorText(new ApiError(404, "gone"))).toBe("那个智能体或房间已不存在。");
    expect(purposeProblem("a\nb")).toBe("请使用一行纯文本，不要包含制表符或隐藏符号。");
  });

  it("Create a room in Chinese, with the example name filled in", () => {
    act(() => setLocale("zh-CN"));
    render(<CreateRoomForm agents={[]} onCreate={vi.fn(async () => undefined)} onCancel={vi.fn()} />);
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("创建房间");
    expect(screen.getByText(/例如 @writer）则只问那个智能体/)).toBeInTheDocument();
    expect(screen.getByTestId("room-create")).toHaveTextContent("创建房间");
    expect(screen.getByTestId("room-create-why")).toHaveTextContent("给房间起个名字才能创建。");
    expect(screen.getByTestId("form-cancel")).toHaveTextContent("取消");
  });

  it("Share in Chinese, with the Orcie's name as text", async () => {
    act(() => setLocale("zh-CN"));
    render(<RoomSharing loadPaired={async () => [{ id: "p2", name: "<b>Acme</b>", connected: false }]} sharedWith={[{ peerId: "p1", org: "Beta" }]} remoteMembers={[]}
      onShare={vi.fn()} onUnshare={vi.fn()} onRemoveAgent={vi.fn()} />);
    fireEvent.click(screen.getByTestId("room-share"));
    expect(screen.getByTestId("room-share")).toHaveAccessibleName("共享，已与 1 个共享");
    expect(screen.getByTestId("share-org")).toHaveTextContent("已与 Beta 共享");
    expect(screen.getByTestId("share-no-agents")).toHaveTextContent("还没有来自 Beta 的智能体，由它的所有者添加。");
    expect(await screen.findByTestId("share-with")).toHaveTextContent("与 <b>Acme</b> 共享（目前离线）");
    expect(document.querySelector("[data-testid=share-with] b b")).toBeNull();
  });
});
