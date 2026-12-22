// @vitest-environment jsdom
// #518: the mirror bar is a compact one-line notice; the add/remove/leave controls open from the room-header menu item
// "Agents in this room…". [automapal-orcie-fe-4]
import { describe, expect, it, vi } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { MirrorBar, MirrorControls, endedLine } from "../src/MirrorBar";
import { ApiError } from "../src/api";
import { catalogs, setLocale } from "../src/i18n";
import { unsentReason } from "../src/MessagePane";

const mine = [{ id: "a1", name: "Scout", status: "idle" }, { id: "a2", name: "Mina", status: "idle" }];

function openControls(mirror: Parameters<typeof MirrorControls>[0]["mirror"], handlers: Partial<Parameters<typeof MirrorControls>[0]> = {}) {
  render(<MirrorControls mirror={mirror} myAgents={mine} onAdd={vi.fn()} onRemove={vi.fn()} onLeave={vi.fn()} {...handlers} />);
  fireEvent.click(screen.getByTestId("mirror-menu"));
  fireEvent.click(screen.getByTestId("mirror-menu-agents"));
}

describe("MirrorBar (compact notice)", () => {
  it("an active mirror shows only the notice and the message box: no standing button row", () => {
    render(<MirrorBar mirror={{ hostOrg: "Acme", hostActivity: [], state: "active", agents: [] }} composer={<textarea aria-label="Message" />} />);
    expect(screen.getByTestId("mirror-line").textContent).toBe("Shared room from Acme. What you post here goes to their room, marked as from your Orcie. Add your agents from ⋯ → Agents in this room…");
    expect(screen.getByRole("textbox")).toBeTruthy();
    for (const id of ["mirror-add", "mirror-leave", "mirror-added", "mirror-remove", "mirror-picker", "mirror-more", "mirror-less", "mirror-menu"]) expect(screen.queryByTestId(id)).toBeNull();
  });
  it("with none of my agents here the notice says how to add (and accept) from the header menu; with agents it names them", () => {
    const { unmount } = render(<MirrorBar mirror={{ hostOrg: "Acme", hostActivity: [], state: "active", agents: [] }} />);
    const empty = screen.getByTestId("mirror-line");
    expect(empty).toHaveTextContent("Add your agents from ⋯ → Agents in this room…");
    expect(empty).not.toHaveTextContent("Your agents here:");
    unmount();
    render(<MirrorBar mirror={{ hostOrg: "Acme", hostActivity: [], state: "active", agents: [{ agentId: "a2", name: "Mina" }, { agentId: "a1", name: "Scout" }] }} />);
    const here = screen.getByTestId("mirror-line");
    expect(here).toHaveTextContent("Your agents here: Mina, Scout");
    expect(here).not.toHaveTextContent("Add your agents from");
  });
  it("without a message box given, shows none", () => {
    render(<MirrorBar mirror={{ hostOrg: "Acme", hostActivity: [], state: "active", agents: [] }} />);
    expect(screen.getByTestId("mirror-line").textContent).toContain("Shared room from Acme");
    expect(screen.queryByRole("textbox")).toBeNull();
  });
  it("an ended room has no controls and no message box", () => {
    const mirror = { hostOrg: "Acme", hostActivity: [], state: "ended" as const, agents: [] };
    const { unmount } = render(<MirrorBar mirror={mirror} composer={<textarea aria-label="Message" />} />);
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(screen.queryByTestId("mirror-add")).toBeNull();
    expect(screen.queryByTestId("mirror-leave")).toBeNull();
    expect(screen.getByTestId("mirror-line").textContent).toContain("ended");
    unmount();
    render(<MirrorControls mirror={mirror} myAgents={mine} onAdd={vi.fn()} onRemove={vi.fn()} onLeave={vi.fn()} />);
    expect(screen.queryByTestId("mirror-menu")).toBeNull();
  });
  it("owner #617: a left room's ⋯ menu offers Archive, then Unarchive, and nothing else [automapal-orcie-lead]", async () => {
    const mirror = { hostOrg: "Acme", hostActivity: [], state: "ended" as const, ended: "left" as const, agents: [] };
    const onArchive = vi.fn().mockResolvedValue(undefined);
    const { unmount } = render(<MirrorControls mirror={mirror} myAgents={mine} onAdd={vi.fn()} onRemove={vi.fn()} onLeave={vi.fn()} onArchive={onArchive} />);
    fireEvent.click(screen.getByTestId("mirror-menu"));
    expect(screen.queryByTestId("mirror-menu-agents")).toBeNull();
    expect(screen.queryByTestId("mirror-leave")).toBeNull();
    const archive = screen.getByTestId("room-archive");
    expect(archive.textContent).toBe(catalogs.en["room.menu.archive"]);
    fireEvent.click(archive);
    await waitFor(() => expect(onArchive).toHaveBeenCalledWith(true));
    unmount();
    render(<MirrorControls mirror={mirror} myAgents={mine} onAdd={vi.fn()} onRemove={vi.fn()} onLeave={vi.fn()} archived onArchive={onArchive} />);
    fireEvent.click(screen.getByTestId("mirror-menu"));
    fireEvent.click(screen.getByTestId("room-archive"));
    expect(screen.getByTestId("room-archive").textContent).toBe(catalogs.en["room.menu.unarchive"]);
    await waitFor(() => expect(onArchive).toHaveBeenCalledWith(false));
  });
  it("says why a post to a shared room wasn't sent (D105 codes)", () => {
    expect(unsentReason("mirror_ended")).toBe("This shared room has ended.");
    expect(unsentReason("room_post_rate")).toBe("Too many messages to this shared room. Wait a minute, then retry.");
    expect(unsentReason("host_unreachable")).toBe("The host's Orcie couldn't be reached. Retry when it's back.");
    expect(unsentReason("peer_unreachable")).toBe("The host's Orcie couldn't be reached. Retry when it's back.");
    expect(unsentReason("mirror_text_only")).toBe("A shared room takes text only.");
    expect(unsentReason("not_shared")).toBe("The host no longer shares this room with your Orcie.");
    expect(unsentReason("mirror_read_only")).toBe("The host's Orcie doesn't take posts from you yet.");
  });
});

describe("MirrorControls (room-header menu)", () => {
  it("the room-header menu has 'Agents in this room…', which opens Add my agent and Leave", () => {
    render(<MirrorControls mirror={{ hostOrg: "Acme", hostActivity: [], state: "active", agents: [] }} myAgents={mine} onAdd={vi.fn()} onRemove={vi.fn()} onLeave={vi.fn()} />);
    fireEvent.click(screen.getByTestId("mirror-menu"));
    const item = screen.getByTestId("mirror-menu-agents");
    expect(item).toHaveTextContent("Agents in this room…");
    expect(screen.queryByTestId("mirror-add")).toBeNull();
    fireEvent.click(item);
    expect(screen.getByTestId("mirror-controls")).toBeTruthy();
    expect(screen.getByTestId("mirror-add")).toHaveTextContent("Add my agent");
    expect(screen.getByTestId("mirror-leave")).toHaveTextContent("Leave");
    fireEvent.click(screen.getByTestId("mirror-less"));
    expect(screen.queryByTestId("mirror-menu-panel")).toBeNull();
  });
  it("adds the picked agent of mine and hides ones already added", async () => {
    const onAdd = vi.fn().mockResolvedValue(undefined);
    openControls({ hostOrg: "Acme", hostActivity: [], state: "active", agents: [{ agentId: "a2", name: "Mina" }] }, { onAdd });
    fireEvent.click(screen.getByTestId("mirror-add"));
    expect(screen.queryByLabelText("Mina", { selector: "input" })).toBeNull();
    fireEvent.click(screen.getByLabelText("Scout"));
    await waitFor(() => expect(onAdd).toHaveBeenCalledWith("a1"));
  });
  it("leaves, and shows an error when it fails", async () => {
    const onLeave = vi.fn().mockRejectedValue(new Error("x"));
    openControls({ hostOrg: "Acme", hostActivity: [], state: "active", agents: [] }, { onLeave });
    fireEvent.click(screen.getByTestId("mirror-leave"));
    await waitFor(() => expect(screen.getByTestId("mirror-error")).toBeTruthy());
  });
  it("removes one of my added agents, and keeps the room", async () => {
    const onRemove = vi.fn().mockResolvedValue(undefined); const onLeave = vi.fn();
    openControls({ hostOrg: "Acme", hostActivity: [], state: "active", agents: [{ agentId: "a2", name: "Mina" }] }, { onRemove, onLeave });
    fireEvent.click(screen.getByLabelText("Remove Mina"));
    await waitFor(() => expect(onRemove).toHaveBeenCalledWith("a2"));
    expect(onLeave).not.toHaveBeenCalled();
  });
  it("a host-removed agent that is added again gets the host's line, not a generic one", async () => {
    const onAdd = vi.fn().mockRejectedValue(new ApiError(409, "agent_removed"));
    openControls({ hostOrg: "Acme", hostActivity: [], state: "active", agents: [] }, { onAdd });
    fireEvent.click(screen.getByTestId("mirror-add"));
    fireEvent.click(screen.getByLabelText("Scout"));
    await waitFor(() => expect(screen.getByTestId("mirror-error").textContent).toBe("This agent was removed from this room and can't be added back yet."));
  });
});

describe("zh-CN", () => {
  it("the notice, menu item and controls speak Chinese; English stays word for word", () => {
    setLocale("zh-CN");
    try {
      const mirror = { hostOrg: "Acme", hostActivity: [], state: "active" as const, agents: [{ agentId: "a1", name: "Scout" }] };
      const { unmount } = render(<MirrorBar mirror={{ ...mirror, agents: [] }} />);
      expect(screen.getByTestId("mirror-line")).toHaveTextContent("来自 Acme 的共享房间。");
      expect(screen.getByTestId("mirror-line")).toHaveTextContent("从 ⋯ →“这个房间中的智能体…”添加你的智能体。");
      unmount();
      const second = render(<MirrorBar mirror={mirror} />);
      expect(second.getByTestId("mirror-line")).toHaveTextContent("你在这里的智能体：Scout");
      second.unmount();
      render(<MirrorControls mirror={mirror} myAgents={mine} onAdd={vi.fn()} onRemove={vi.fn()} onLeave={vi.fn()} />);
      fireEvent.click(screen.getByTestId("mirror-menu"));
      const item = screen.getByTestId("mirror-menu-agents");
      expect(item).toHaveTextContent("这个房间中的智能体…");
      fireEvent.click(item);
      expect(screen.getByTestId("mirror-add")).toHaveTextContent("添加我的智能体");
      expect(screen.getByTestId("mirror-leave")).toHaveTextContent("离开");
      expect(screen.getAllByTestId("mirror-remove")[0]).toHaveAttribute("aria-label", "移除 Scout");
    } finally { setLocale("en"); }
  });
  it("a failed leave says so in Chinese", async () => {
    setLocale("zh-CN");
    try {
      const onLeave = vi.fn(async () => { throw new Error("x"); });
      openControls({ hostOrg: "Acme", hostActivity: [], state: "active", agents: [] }, { onLeave });
      fireEvent.click(screen.getByTestId("mirror-leave"));
      expect(await screen.findByTestId("mirror-error")).toHaveTextContent("无法离开。请再试一次。");
    } finally { setLocale("en"); }
  });
  it("no zh-CN catalog value has a space after a full-width stop", () => {
    const bad = Object.entries(catalogs["zh-CN"] as Record<string, string>).filter(([, v]) => typeof v === "string" && /[。！？] /.test(v));
    expect(bad).toEqual([]);
  });
  it.each(["left", "removed", "room_ended", "pairing_cut"] as const)("the %s banner has no space after '。' in zh-CN", (ended) => {
    setLocale("zh-CN");
    try {
      render(<MirrorBar mirror={{ hostOrg: "Acme", hostActivity: [], state: "ended", ended, agents: [] }} />);
      const text = screen.getByTestId("mirror-line").textContent ?? "";
      expect(text).toContain("。你可以阅读");
      expect(text).not.toMatch(/[。！？] /);
    } finally { setLocale("en"); }
  });
  it("endedLine keeps the space in English", () => { expect(endedLine("Left.", "Rest.")).toBe("Left. Rest."); });
});
