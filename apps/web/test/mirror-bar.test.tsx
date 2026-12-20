// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { MirrorBar, endedLine } from "../src/MirrorBar";
import { ApiError } from "../src/api";
import { catalogs, setLocale } from "../src/i18n";
import { unsentReason } from "../src/MessagePane";

const mine = [{ id: "a1", name: "Scout", status: "idle" }, { id: "a2", name: "Mina", status: "idle" }];

describe("MirrorBar", () => {
  it("an active mirror shows Add my agent, Leave and the message box it is given (D105)", () => {
    render(<MirrorBar mirror={{ hostOrg: "Acme", hostActivity: [], state: "active", agents: [] }} myAgents={mine} onAdd={vi.fn()} onRemove={vi.fn()} onLeave={vi.fn()} composer={<textarea aria-label="Message" />} />);
    expect(screen.getByTestId("mirror-line").textContent).toBe("Shared room from Acme. What you post here goes to their room, marked as from your Orcie.");
    expect(screen.getByTestId("mirror-add")).toBeTruthy();
    expect(screen.getByTestId("mirror-leave")).toBeTruthy();
    expect(screen.getByRole("textbox")).toBeTruthy();
  });
  it("without a message box given, shows none", () => {
    render(<MirrorBar mirror={{ hostOrg: "Acme", hostActivity: [], state: "active", agents: [] }} myAgents={mine} onAdd={vi.fn()} onRemove={vi.fn()} onLeave={vi.fn()} />);
    expect(screen.getByTestId("mirror-add")).toBeTruthy();
    expect(screen.getByTestId("mirror-leave")).toBeTruthy();
    expect(screen.queryByRole("textbox")).toBeNull();
  });
  it("adds the picked agent of mine and hides ones already added", async () => {
    const onAdd = vi.fn().mockResolvedValue(undefined);
    render(<MirrorBar mirror={{ hostOrg: "Acme", hostActivity: [], state: "active", agents: [{ agentId: "a2", name: "Mina" }] }} myAgents={mine} onAdd={onAdd} onRemove={vi.fn()} onLeave={vi.fn()} />);
    fireEvent.click(screen.getByTestId("mirror-more"));
    fireEvent.click(screen.getByTestId("mirror-add"));
    expect(screen.queryByLabelText("Mina", { selector: "input" })).toBeNull();
    fireEvent.click(screen.getByLabelText("Scout"));
    await waitFor(() => expect(onAdd).toHaveBeenCalledWith("a1"));
  });
  it("leaves, and shows an error when it fails", async () => {
    const onLeave = vi.fn().mockRejectedValue(new Error("x"));
    render(<MirrorBar mirror={{ hostOrg: "Acme", hostActivity: [], state: "active", agents: [] }} myAgents={mine} onAdd={vi.fn()} onRemove={vi.fn()} onLeave={onLeave} />);
    fireEvent.click(screen.getByTestId("mirror-leave"));
    await waitFor(() => expect(screen.getByTestId("mirror-error")).toBeTruthy());
  });
  it("an ended room has no controls and no message box", () => {
    render(<MirrorBar mirror={{ hostOrg: "Acme", hostActivity: [], state: "ended", agents: [] }} myAgents={mine} onAdd={vi.fn()} onRemove={vi.fn()} onLeave={vi.fn()} composer={<textarea aria-label="Message" />} />);
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(screen.queryByTestId("mirror-add")).toBeNull();
    expect(screen.queryByTestId("mirror-leave")).toBeNull();
    expect(screen.getByTestId("mirror-line").textContent).toContain("ended");
  });
  it("removes one of my added agents, and keeps the room", async () => {
    const onRemove = vi.fn().mockResolvedValue(undefined); const onLeave = vi.fn();
    render(<MirrorBar mirror={{ hostOrg: "Acme", hostActivity: [], state: "active", agents: [{ agentId: "a2", name: "Mina" }] }} myAgents={mine} onAdd={vi.fn()} onRemove={onRemove} onLeave={onLeave} />);
    fireEvent.click(screen.getByTestId("mirror-more"));
    fireEvent.click(screen.getByLabelText("Remove Mina"));
    await waitFor(() => expect(onRemove).toHaveBeenCalledWith("a2"));
    expect(onLeave).not.toHaveBeenCalled();
  });
  it("a host-removed agent that is added again gets the host's line, not a generic one", async () => {
    const onAdd = vi.fn().mockRejectedValue(new ApiError(409, "agent_removed"));
    render(<MirrorBar mirror={{ hostOrg: "Acme", hostActivity: [], state: "active", agents: [] }} myAgents={mine} onAdd={onAdd} onRemove={vi.fn()} onLeave={vi.fn()} />);
    fireEvent.click(screen.getByTestId("mirror-add"));
    fireEvent.click(screen.getByLabelText("Scout"));
    await waitFor(() => expect(screen.getByTestId("mirror-error").textContent).toBe("This agent was removed from this room and can't be added back yet."));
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
  it("with an agent of mine here, folds to one line with ⋯ (the box stays); ⋯ opens the controls and Done folds them again", () => {
    render(<MirrorBar mirror={{ hostOrg: "Acme", hostActivity: [], state: "active", agents: [{ agentId: "a2", name: "Mina" }, { agentId: "a1", name: "Scout" }] }} myAgents={mine} onAdd={vi.fn()} onRemove={vi.fn()} onLeave={vi.fn()} composer={<textarea aria-label="Message" />} />);
    expect(screen.getByTestId("mirror-line").textContent).toBe("Your agents here: Mina, Scout");
    for (const id of ["mirror-add", "mirror-leave", "mirror-remove", "mirror-added"]) expect(screen.queryByTestId(id)).toBeNull();
    expect(screen.getByRole("textbox")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Shared room controls" }));
    expect(screen.getAllByTestId("mirror-remove")).toHaveLength(2);
    expect(screen.getByTestId("mirror-leave")).toBeTruthy();
    fireEvent.click(screen.getByTestId("mirror-less"));
    expect(screen.getByTestId("mirror-more")).toBeTruthy();
    expect(screen.queryByTestId("mirror-leave")).toBeNull();
  });
  it("with no agent of mine yet, shows the full bar and no ⋯", () => {
    render(<MirrorBar mirror={{ hostOrg: "Acme", hostActivity: [], state: "active", agents: [] }} myAgents={mine} onAdd={vi.fn()} onRemove={vi.fn()} onLeave={vi.fn()} />);
    expect(screen.queryByTestId("mirror-more")).toBeNull();
    expect(screen.queryByTestId("mirror-less")).toBeNull();
    expect(screen.getByTestId("mirror-add")).toBeTruthy();
  });
});

describe("zh-CN ended banners", () => {
  it("no zh-CN catalog value has a space after a full-width stop", () => {
    const bad = Object.entries(catalogs["zh-CN"] as Record<string, string>).filter(([, v]) => typeof v === "string" && /[。！？] /.test(v));
    expect(bad).toEqual([]);
  });
  it.each(["left", "removed", "room_ended", "pairing_cut"] as const)("the %s banner has no space after '。' in zh-CN", (ended) => {
    setLocale("zh-CN");
    try {
      render(<MirrorBar mirror={{ hostOrg: "Acme", hostActivity: [], state: "ended", ended, agents: [] }} myAgents={[]} onAdd={vi.fn()} onRemove={vi.fn()} onLeave={vi.fn()} />);
      const text = screen.getByTestId("mirror-line").textContent ?? "";
      expect(text).toContain("。你可以阅读");
      expect(text).not.toMatch(/[。！？] /);
    } finally { setLocale("en"); }
  });
  it("endedLine keeps the space in English", () => { expect(endedLine("Left.", "Rest.")).toBe("Left. Rest."); });
});
