// #197 (D106) acceptance audit, web: the room menu purpose box. One test per acceptance criterion;
// a met criterion is a plain `it`, a gap would be `it.fails` with its reason. Test only.
// Lives in test/chat because test-groups.test.ts forbids loose files at the test root.
// Author: [automapal-orcie-fe]
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Api } from "../../src/api";
import type { ConversationView } from "../../src/contract";
import { setLocale } from "../../src/i18n";
import { RoomControls } from "../../src/RoomControls";
import { ROOM_PURPOSE_MAX } from "../../src/roomPurpose";

afterEach(() => { act(() => setLocale("en")); });

const room = (over: object = {}) => ({ id: "room1", kind: "room", title: "design", unread: 0, lastMessageAt: null, memberIds: [], lastPreview: "", ...over } as unknown as ConversationView);

/** RoomControls wired the way App.tsx wires it: onUpdate -> api.updateRoom(id, change), with the HTTP call spied. */
function setup(purpose?: string) {
  const api = new Api();
  const call = vi.spyOn(api as unknown as { call: (...a: unknown[]) => Promise<unknown> }, "call").mockResolvedValue(room());
  const onUpdate = vi.fn(async (c: { purpose?: string }) => { await api.updateRoom("room1", c); });
  render(<RoomControls title="design" memberIds={[]} agents={[]} onAdd={vi.fn()} onRemove={vi.fn()} purpose={purpose} onUpdate={onUpdate} />);
  fireEvent.click(screen.getByTestId("room-menu"));
  return { call, box: screen.getByTestId("room-purpose") as HTMLInputElement, save: screen.getByTestId("room-purpose-save") };
}

describe("#197 acceptance audit (web, D106): room menu purpose box", () => {
  it("criterion 1: the purpose box saves through PATCH /api/rooms/:id {purpose}, trimmed", async () => {
    const { call, box, save } = setup();
    expect(save).toBeDisabled(); // nothing changed yet
    fireEvent.change(box, { target: { value: "  Plan the spring launch  " } });
    fireEvent.click(save);
    await waitFor(() => expect(call).toHaveBeenCalledWith("PATCH", "/api/rooms/room1", { purpose: "Plan the spring launch" }));
    expect(call).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(screen.getByTestId("room-controls-status")).toHaveTextContent("Purpose saved."));
  });

  it("criterion 2: emptying the box clears the purpose with PATCH {purpose: \"\"}", async () => {
    const { call, box, save } = setup("Launch");
    expect(box.value).toBe("Launch");
    fireEvent.change(box, { target: { value: "   " } });
    expect(save).toBeEnabled();
    expect(save).toHaveTextContent("Clear");
    expect(save).toHaveAccessibleName("Clear purpose");
    fireEvent.click(save);
    await waitFor(() => expect(call).toHaveBeenCalledWith("PATCH", "/api/rooms/room1", { purpose: "" }));
    await waitFor(() => expect(screen.getByTestId("room-controls-status")).toHaveTextContent("Purpose cleared."));
  });

  it("criterion 3: the length limit (200 characters) is shown, enforced and never sent past", async () => {
    expect(ROOM_PURPOSE_MAX).toBe(200);
    const { call, box, save } = setup();
    fireEvent.change(box, { target: { value: "x".repeat(201) } });
    expect(save).toBeDisabled();
    expect(box).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByTestId("room-purpose-hint")).toHaveTextContent("Up to 200 characters.");
    fireEvent.submit(box.form!); // Enter in the box must not send it either
    expect(call).not.toHaveBeenCalled();
    fireEvent.change(box, { target: { value: "\u{1F600}".repeat(200) } }); // 200 code points count as 200
    expect(screen.getByTestId("room-purpose-hint")).toHaveTextContent("200/200");
    expect(box).not.toHaveAttribute("aria-invalid");
    fireEvent.click(save);
    await waitFor(() => expect(call).toHaveBeenCalledWith("PATCH", "/api/rooms/room1", { purpose: "\u{1F600}".repeat(200) }));
  });

  it("criterion 4: the box, hint, errors and done messages read in English and in 简体中文", async () => {
    const en = setup("Launch");
    expect(screen.getByLabelText("Purpose")).toBe(en.box);
    expect(en.box).toHaveAttribute("placeholder", "e.g. Plan the spring launch");
    expect(screen.getByTestId("room-purpose-hint")).toHaveTextContent("One line under the room name. The agents here see it too. 6/200");
    fireEvent.change(en.box, { target: { value: "a\tb" } });
    expect(screen.getByTestId("room-purpose-hint")).toHaveTextContent("Use one line of plain text, without tabs or hidden marks.");
    cleanup();

    act(() => setLocale("zh-CN"));
    const zh = setup("Launch");
    expect(screen.getByLabelText("用途")).toBe(zh.box);
    expect(zh.box).toHaveAttribute("placeholder", "例如：筹划春季发布");
    expect(screen.getByTestId("room-purpose-hint")).toHaveTextContent("显示在房间名称下方的一行文字，这里的智能体也能看到。6/200");
    fireEvent.change(zh.box, { target: { value: "a\tb" } });
    expect(screen.getByTestId("room-purpose-hint")).toHaveTextContent("请使用一行纯文本，不要包含制表符或隐藏符号。");
    fireEvent.change(zh.box, { target: { value: "x".repeat(201) } });
    expect(screen.getByTestId("room-purpose-hint")).toHaveTextContent("最多 200 个字符。");
    fireEvent.change(zh.box, { target: { value: "筹划发布" } });
    expect(zh.save).toHaveTextContent("保存");
    expect(zh.save).toHaveAccessibleName("保存用途");
    fireEvent.click(zh.save);
    await waitFor(() => expect(screen.getByTestId("room-controls-status")).toHaveTextContent("用途已保存。"));
    fireEvent.change(zh.box, { target: { value: "" } });
    expect(zh.save).toHaveTextContent("清除");
    expect(zh.save).toHaveAccessibleName("清除用途");
    fireEvent.click(zh.save);
    await waitFor(() => expect(screen.getByTestId("room-controls-status")).toHaveTextContent("用途已清除。"));
  });
});
