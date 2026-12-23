// D140 (#189): external agents (add dialog, token panel, deny list), the shared-room mirror bar and the host agent bar in
// 简体中文. English stays word for word. Agent names, the host's org name, folders, env names and the token are never
// translated. The guard in d140-i18n.test.tsx (CONVERTED) fails on new hard-coded words. Author: automapal-orcie-fe-3.
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../../src/api";
import { AddExternalDialog, DenyDialog, TokenPanel, externalErrorText } from "../../src/ExternalAgent";
import { HostAgentBar, hostRestartErrorText, hostTag } from "../../src/HostAgent";
import { MirrorBar, MirrorControls } from "../../src/MirrorBar";
import { setLocale } from "../../src/i18n";

afterEach(() => { act(() => setLocale("en")); localStorage.clear(); });
const TOKEN = "orx_abcdefghijklmnopqrstuvwxyz012345";
const mine = [{ id: "a1", name: "Scout", status: "idle" }, { id: "a2", name: "Mina", status: "idle" }];

describe("D140 external agents in zh-CN", () => {
  it("the add dialog and a refusal are in Chinese", async () => {
    act(() => setLocale("zh-CN"));
    const onCreate = vi.fn(async () => { throw new ApiError(409, "name_taken"); });
    render(<AddExternalDialog agents={[{ id: "a1", name: "Scout" }]} onCreate={onCreate} onClose={() => undefined} />);
    expect(screen.getByRole("heading", { level: 2 })).toHaveTextContent("添加外部智能体");
    expect(screen.getByTestId("external-dialog")).toHaveTextContent("它绝不能看到的智能体");
    expect(screen.getByTestId("external-submit")).toHaveTextContent("添加并显示令牌");
    fireEvent.change(screen.getByTestId("external-name"), { target: { value: "laptop" } });
    fireEvent.click(screen.getByTestId("external-submit"));
    expect(await screen.findByTestId("external-error")).toHaveTextContent("已有同名的智能体。");
  });

  it("the token panel is in Chinese; the token, address and env names stay as they are", () => {
    act(() => setLocale("zh-CN"));
    const { unmount } = render(<TokenPanel name="laptop" token={TOKEN} endpoint="http://127.0.0.1:7791/x/v1" onClose={() => undefined} />);
    expect(screen.getByRole("heading", { level: 2 })).toHaveTextContent("laptop 的令牌");
    expect(screen.getByTestId("external-token-panel")).toHaveTextContent("现在就复制。它不会再显示。");
    expect(screen.getByTestId("external-token")).toHaveTextContent(TOKEN);
    expect(screen.getByTestId("external-token-copy")).toHaveTextContent("复制");
    expect(screen.getByTestId("external-hint")).toHaveTextContent("Authorization: Bearer $ORCIE_TOKEN");
    expect(screen.getByTestId("external-loopback")).toHaveTextContent("把 ORCIE_EXTERNAL_HOST 设为这台电脑的私有网络地址");
    expect(screen.getByTestId("external-token-done")).toHaveTextContent("我已复制");
    unmount();
    render(<TokenPanel name="laptop" token={TOKEN} endpoint={null} onClose={() => undefined} />);
    expect(screen.getByTestId("external-no-listener")).toHaveTextContent("所以 laptop 暂时无法连接。请检查 ORCIE_EXTERNAL_HOST 和 ORCIE_EXTERNAL_PORT");
  });

  it("the deny list is in Chinese", async () => {
    act(() => setLocale("zh-CN"));
    render(<DenyDialog name="laptop" agents={[{ id: "a1", name: "Scout" }]} load={async () => []} save={async (ids) => ids} onClose={() => undefined} />);
    expect(screen.getByRole("heading", { level: 2 })).toHaveTextContent("laptop 看不到的智能体");
    await waitFor(() => expect(screen.getByTestId("deny-save")).toBeEnabled());
    expect(screen.getByTestId("deny-close")).toHaveTextContent("关闭");
    fireEvent.click(screen.getByTestId("deny-save"));
    expect(await screen.findByTestId("deny-saved")).toHaveTextContent("已保存。");
  });

  it("every refusal has its own Chinese sentence", () => {
    act(() => setLocale("zh-CN"));
    const texts = [new ApiError(409, "name_taken"), new ApiError(400), new ApiError(404), new ApiError(501), new Error("x")].map(externalErrorText);
    expect(new Set(texts).size).toBe(texts.length);
    for (const x of texts) expect(x).toMatch(/[一-鿿]/);
  });
});

describe("D140 mirror bar and host agent in zh-CN", () => {
  it("an active mirror: the line, the buttons and the host's org name as sent", () => {
    act(() => setLocale("zh-CN"));
    const { unmount } = render(<MirrorBar mirror={{ hostOrg: "Acme", hostActivity: [], state: "active", agents: [] }} />);
    expect(screen.getByTestId("mirror-line")).toHaveTextContent("来自 Acme 的共享房间。");
    expect(screen.getByTestId("mirror-line")).toHaveTextContent("来自 Acme 的共享房间。你在这里发布的内容会发到他们的房间，并标明来自你的 Orcie。从 ⋯ →“这个房间中的智能体…”添加你的智能体。");
    unmount();
    render(<MirrorControls mirror={{ hostOrg: "Acme", hostActivity: [], state: "active", agents: [] }} myAgents={mine} onAdd={vi.fn()} onRemove={vi.fn()} onLeave={vi.fn()} />);
    fireEvent.click(screen.getByTestId("mirror-menu"));
    expect(screen.getByTestId("mirror-menu-agents")).toHaveTextContent("这个房间中的智能体…");
    fireEvent.click(screen.getByTestId("mirror-menu-agents"));
    expect(screen.getByTestId("mirror-add")).toHaveTextContent("添加我的智能体");
    expect(screen.getByTestId("mirror-leave")).toHaveTextContent("离开");
  });

  it("the controls list our agents in Chinese; an ended mirror says why; a failed leave says so", async () => {
    act(() => setLocale("zh-CN"));
    const { unmount } = render(<MirrorControls mirror={{ hostOrg: "Acme", hostActivity: [], state: "active", agents: [{ agentId: "a1", name: "Scout" }, { agentId: "a2", name: "Mina" }] }} myAgents={mine}
      onAdd={vi.fn()} onRemove={vi.fn()} onLeave={vi.fn(async () => { throw new Error("x"); })} />);
    expect(screen.getByTestId("mirror-menu")).toHaveAttribute("aria-label", "共享房间控制");
    fireEvent.click(screen.getByTestId("mirror-menu"));
    fireEvent.click(screen.getByTestId("mirror-menu-agents"));
    expect(screen.getAllByTestId("mirror-remove")[0]).toHaveAttribute("aria-label", "移除 Scout");
    fireEvent.click(screen.getByTestId("mirror-leave"));
    expect(await screen.findByTestId("mirror-error")).toHaveTextContent("无法离开。请再试一次。");
    unmount();
    render(<MirrorBar mirror={{ hostOrg: "Acme", hostActivity: [], state: "ended", ended: "pairing_cut", agents: [] }} />);
    expect(screen.getByTestId("mirror-line")).toHaveTextContent("与主办方的配对已断开。你可以阅读之前的内容；不会再有新消息。（房间来自 Acme。）");
  });

  it("the host agent bar and tag are in Chinese; Mac and the folder stay as they are", () => {
    act(() => setLocale("zh-CN"));
    render(<HostAgentBar host={{ folder: "/srv/site", state: "crashed" }} onRestart={async () => undefined} onSignedOut={() => undefined} />);
    expect(screen.getByTestId("host-agent-folder")).toHaveTextContent("以你的身份在这台 Mac 上运行，位于 /srv/site。");
    expect(screen.getByTestId("host-agent-crashed")).toHaveTextContent("它的会话停止了两次");
    expect(screen.getByTestId("host-agent-restart")).toHaveTextContent("重启");
    expect(hostTag({ folder: "/srv/a", state: "crashed", off: true }).text).toBe("Mac · 已关闭");
    expect(hostTag({ folder: "/srv/a", state: "crashed" })).toMatchObject({ text: "Mac · 已停止", warn: true });
    expect(hostRestartErrorText(new ApiError(409, "host_agents_off"))).toContain("设置 → 安全");
  });

  it("English is unchanged, word for word", () => {
    render(<MirrorBar mirror={{ hostOrg: "Acme", hostActivity: [], state: "ended", ended: "left", agents: [] }} />);
    expect(screen.getByTestId("mirror-line").textContent).toBe("You left this shared room. You can read what was said; nothing more arrives. (Room from Acme.)");
    render(<TokenPanel name="laptop" token={TOKEN} endpoint={null} onClose={() => undefined} />);
    expect(screen.getByTestId("external-no-listener").textContent).toBe("The external listener isn't running, so laptop can't connect yet. Check ORCIE_EXTERNAL_HOST and ORCIE_EXTERNAL_PORT, then restart Orcie.");
    expect(screen.getByTestId("external-token-panel")).toHaveTextContent("Copy it now. It won't be shown again. Anyone with it can act as laptop in its rooms. If it leaks, issue a new one from Manage.");
    expect(externalErrorText(new Error("x"))).toBe("Something went wrong. Try again.");
    expect(hostTag({ folder: "/srv/a", state: "running" })).toEqual({ text: "Mac", title: "Runs on this Mac, as you, in /srv/a.", warn: false });
    expect(hostRestartErrorText(new Error("x"))).toBe("Could not restart. Try again.");
  });
});
