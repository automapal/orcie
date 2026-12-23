// #195 web: link a host agent to an existing tmux session from Hire, unlink it while the session keeps running, and show
// tmux_session_linked / tmux_session_gone / host.link_lost in plain words in English and zh-CN.
// Author: automapal-orcie-fe-4 [automapal-orcie-fe-4].
import { fireEvent, render, screen, waitFor, act } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { HireForm, hostHireErrorText } from "../../src/HireForm";
import { HostAgentBar, hostTag, hostUnlinkErrorText } from "../../src/HostAgent";
import { Api, ApiError, hostOf, type HostTmuxSession } from "../../src/api";
import { setLocale } from "../../src/i18n";

const noop = () => undefined;
afterEach(() => { act(() => setLocale("en")); });

const providers = async () => [
  { id: "claude", name: "Claude", signedIn: true, models: ["claude-opus-5-5", "claude-sonnet-5-5"], defaultModel: "claude-opus-5-5" },
];
const base = { agents: [{ id: "a_bo", name: "Bo" }], takenNames: ["Bo"], loadProviders: providers, onDone: vi.fn(), onSkip: vi.fn(), onCancel: vi.fn() };
const SESSIONS: readonly HostTmuxSession[] = [
  { name: "work", windows: 2, attached: true, folder: "/srv/o/site", command: "claude" },
  { name: "busy", windows: 1, attached: false, folder: "/srv/o/other", command: "claude", linkedTo: "a_bo" },
];

describe("#195 host tmux link: API and views", () => {
  it("reads GET /api/host/tmux-sessions, posts {name, session, model?} to /api/host/links, and unlinks with {}", async () => {
    const calls: { method: string; url: string; body: unknown }[] = [];
    const f = (async (url: string, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      calls.push({ method, url, body: init?.body ? JSON.parse(String(init.body)) : undefined });
      const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
      if (url === "/api/session") return json({ personId: "owner", displayName: "Owner", role: "owner", firstOwner: true, secondFactorPassed: true, csrfToken: "tok_1" });
      if (url === "/api/host/tmux-sessions") return json({ sessions: [...SESSIONS, { bad: true }] });
      if (url === "/api/host/links") {
        const body = JSON.parse(String(init?.body)) as { name: string; session: string; model?: string };
        if (body.session === "busy") return json({ error: "already linked", code: "tmux_session_linked" }, 409);
        return json({ id: "a_mac", name: body.name, dmId: "dm-mac", model: body.model ?? "sonnet", profile: {}, org: {},
          host: { folder: "/srv/o/site", state: "running", tmuxSession: body.session, noHook: true } }, 201);
      }
      if (url === "/api/agents/a_mac/host-unlink") return json({ unlinked: true, session: "work" });
      return json({}, 404);
    }) as unknown as typeof fetch;
    const api = new Api({ fetch: f });
    await api.session();
    const list = await api.hostTmuxSessions();
    expect(list).toEqual(SESSIONS);
    const a = await api.linkHostAgent({ name: " Mac ", session: "work", model: "claude-sonnet-5-5" });
    expect(calls.filter((c) => c.url === "/api/host/links").at(-1)!.body).toEqual({ name: "Mac", session: "work", model: "claude-sonnet-5-5" });
    expect(a.host).toEqual({ folder: "/srv/o/site", state: "running", tmuxSession: "work", noHook: true });
    await expect(api.linkHostAgent({ name: "Mac", session: "busy" })).rejects.toMatchObject({ status: 409, code: "tmux_session_linked" });
    await api.unlinkHostAgent("a_mac");
    expect(calls.at(-1)).toEqual({ method: "POST", url: "/api/agents/a_mac/host-unlink", body: {} });
    await expect(api.linkHostAgent({ name: "Mac", session: "" })).rejects.toThrow();
  });

  it("hostOf keeps tmuxSession, noHook and attention", () => {
    expect(hostOf({ folder: "/a", state: "running", tmuxSession: "work", noHook: true, attention: "not_claude" }))
      .toEqual({ folder: "/a", state: "running", tmuxSession: "work", noHook: true, attention: "not_claude" });
    expect(hostOf({ folder: "/a", state: "stopped", tmuxSession: "work", noHook: true, off: true }))
      .toEqual({ folder: "/a", state: "stopped", tmuxSession: "work", noHook: true, off: true });
    expect(hostOf({ folder: "/a", state: "running" })).toEqual({ folder: "/a", state: "running" });
  });

  it("linked agent bar: session, noHook, Unlink, and a plain unlink refusal", async () => {
    const onUnlink = vi.fn(async () => undefined);
    const { rerender } = render(<HostAgentBar host={{ folder: "/srv/o/site", state: "running", tmuxSession: "work", noHook: true }} onUnlink={onUnlink} onSignedOut={noop} />);
    expect(screen.getByTestId("host-agent-session")).toHaveTextContent('Linked to tmux session "work"');
    expect(screen.getByTestId("host-agent-nohook")).toHaveTextContent("approval checks");
    const b = screen.getByTestId("host-agent-unlink");
    expect(b).toHaveTextContent("Unlink");
    expect(b).toHaveAttribute("title", "The tmux session keeps running.");
    fireEvent.click(b);
    await waitFor(() => expect(onUnlink).toHaveBeenCalledTimes(1));

    const fail = vi.fn(async () => { throw new ApiError(409, "not_linked"); });
    rerender(<HostAgentBar host={{ folder: "/srv/o/site", state: "running", tmuxSession: "work", noHook: true }} onUnlink={fail} onSignedOut={noop} />);
    fireEvent.click(screen.getByTestId("host-agent-unlink"));
    expect(await screen.findByTestId("host-agent-error")).toHaveTextContent("isn't linked to a tmux session anymore");
    expect(hostUnlinkErrorText(new ApiError(409, "not_linked"))).toBe("That agent isn't linked to a tmux session anymore.");
    act(() => setLocale("zh-CN"));
    expect(hostUnlinkErrorText(new ApiError(409, "not_linked"))).toContain("已不再关联");
  });

  it("shows one plain attention line for not_claude and folder_shared, in en and zh-CN", () => {
    const baseHost = { folder: "/srv/o/site", state: "running" as const, tmuxSession: "work", noHook: true as const };
    const { rerender } = render(<HostAgentBar host={{ ...baseHost, attention: "not_claude" }} onUnlink={vi.fn(async () => undefined)} onSignedOut={noop} />);
    expect(screen.getByTestId("host-agent-not-claude")).toHaveTextContent("Its tmux session is not running Claude Code.");
    expect(screen.queryByTestId("host-agent-folder-shared")).toBeNull();
    rerender(<HostAgentBar host={{ ...baseHost, attention: "folder_shared" }} onUnlink={vi.fn(async () => undefined)} onSignedOut={noop} />);
    expect(screen.getByTestId("host-agent-folder-shared")).toHaveTextContent("Another tmux session runs Claude Code in the same folder");
    expect(screen.queryByTestId("host-agent-not-claude")).toBeNull();
    act(() => setLocale("zh-CN"));
    rerender(<HostAgentBar host={{ ...baseHost, attention: "not_claude" }} onUnlink={vi.fn(async () => undefined)} onSignedOut={noop} />);
    expect(screen.getByTestId("host-agent-not-claude")).toHaveTextContent("它的 tmux 会话没有运行 Claude Code。");
    rerender(<HostAgentBar host={{ ...baseHost, attention: "folder_shared" }} onUnlink={vi.fn(async () => undefined)} onSignedOut={noop} />);
    expect(screen.getByTestId("host-agent-folder-shared")).toHaveTextContent("另一个 tmux 会话在同一文件夹中运行 Claude Code");
  });

  it("link lost: a stopped linked session reads as stopped with warning, in en and zh-CN", () => {
    const host = { folder: "/srv/o/site", state: "stopped" as const, tmuxSession: "work", noHook: true as const };
    expect(hostTag(host)).toEqual({ text: "Mac · stopped", title: "Runs on this Mac, as you, in /srv/o/site.", warn: true });
    const { rerender } = render(<HostAgentBar host={host} onUnlink={vi.fn(async () => undefined)} onSignedOut={noop} />);
    expect(screen.getByTestId("host-agent-gone")).toHaveTextContent("Its tmux session has ended, and Orcie won't start it again");
    expect(screen.queryByTestId("host-agent-restart")).toBeNull();
    expect(screen.getByTestId("host-agent-unlink")).toBeInTheDocument();
    act(() => setLocale("zh-CN"));
    rerender(<HostAgentBar host={host} onUnlink={vi.fn(async () => undefined)} onSignedOut={noop} />);
    expect(screen.getByTestId("host-agent-gone")).toHaveTextContent("它的 tmux 会话已结束");
    expect(screen.getByTestId("host-agent-session")).toHaveTextContent("已关联 tmux 会话“work”");
    expect(screen.getByTestId("host-agent-unlink")).toHaveTextContent("取消关联");
  });

  it("plain sentences for tmux_session_linked and tmux_session_gone in en and zh-CN", () => {
    const linked = hostHireErrorText(new ApiError(409, "tmux_session_linked"));
    const gone = hostHireErrorText(new ApiError(409, "tmux_session_gone"));
    expect(linked).toContain("already linked to another agent");
    expect(gone).toContain("no longer running on this Mac");
    expect(linked).not.toBe(gone);
    act(() => setLocale("zh-CN"));
    expect(hostHireErrorText(new ApiError(409, "tmux_session_linked"))).toContain("已关联到另一个智能体");
    expect(hostHireErrorText(new ApiError(409, "tmux_session_gone"))).toContain("已不在这台 Mac 上运行");
  });
});

describe("#195 host tmux link in Hire", () => {
  it("Link an existing tmux session lists sessions, lets a linked one be disabled, and calls onLinkHost", async () => {
    const onHireHost = vi.fn(async () => undefined);
    const onLinkHost = vi.fn(async () => undefined);
    const loadTmuxSessions = vi.fn(async () => SESSIONS);
    render(<HireForm {...base} side onHireHost={onHireHost} onLinkHost={onLinkHost} loadTmuxSessions={loadTmuxSessions} />);
    await screen.findByTestId("hire-provider");
    expect(screen.getByTestId("hire-where-link")).toHaveTextContent("Link an existing tmux session");
    fireEvent.click(screen.getByTestId("hire-where-link").querySelector("input")!);
    await waitFor(() => expect(loadTmuxSessions).toHaveBeenCalledTimes(1));
    const select = await screen.findByTestId("hire-host-session") as HTMLSelectElement;
    await waitFor(() => expect(select.value).toBe("work"));
    expect(screen.queryByTestId("hire-host-folder")).toBeNull();
    expect(screen.queryByTestId("hire-account")).toBeNull();
    expect(screen.getByTestId("hire-host-warn")).toHaveTextContent("never starts, restarts or stops that session");
    expect(screen.getByRole("option", { name: /busy/ })).toBeDisabled();
    fireEvent.change(screen.getByTestId("hire-name"), { target: { value: "Mac" } });
    expect(screen.getByTestId("hire-submit")).not.toBeDisabled();
    expect(screen.getByTestId("hire-submit")).toHaveTextContent("Link it to this session");
    fireEvent.change(screen.getByTestId("hire-host-model"), { target: { value: "claude-sonnet-5-5" } });
    fireEvent.click(screen.getByTestId("hire-submit"));
    await waitFor(() => expect(onLinkHost).toHaveBeenCalledWith({ name: "Mac", session: "work", model: "claude-sonnet-5-5",
      role: "", skills: "", startingMemory: "", team: "", managerName: "", purpose: "" }));
    expect(onHireHost).not.toHaveBeenCalled();
  });

  it("shows tmux_session_linked in plain words, and refreshes the list", async () => {
    const onLinkHost = vi.fn(async () => { throw new ApiError(409, "tmux_session_linked"); });
    const loadTmuxSessions = vi.fn(async () => SESSIONS);
    render(<HireForm {...base} side onHireHost={vi.fn(async () => undefined)} onLinkHost={onLinkHost} loadTmuxSessions={loadTmuxSessions} />);
    await screen.findByTestId("hire-provider");
    fireEvent.click(screen.getByTestId("hire-where-link").querySelector("input")!);
    await screen.findByTestId("hire-host-session");
    fireEvent.change(screen.getByTestId("hire-name"), { target: { value: "Mac" } });
    fireEvent.click(screen.getByTestId("hire-submit"));
    expect(await screen.findByTestId("hire-host-error")).toHaveTextContent("already linked to another agent");
    await waitFor(() => expect(loadTmuxSessions).toHaveBeenCalledTimes(2));
  });

  it("shows tmux_session_gone in zh-CN", async () => {
    act(() => setLocale("zh-CN"));
    const onLinkHost = vi.fn(async () => { throw new ApiError(409, "tmux_session_gone"); });
    render(<HireForm {...base} side onHireHost={vi.fn(async () => undefined)} onLinkHost={onLinkHost} loadTmuxSessions={async () => SESSIONS} />);
    await screen.findByTestId("hire-provider");
    fireEvent.click(screen.getByTestId("hire-where-link").querySelector("input")!);
    await screen.findByTestId("hire-host-session");
    fireEvent.change(screen.getByTestId("hire-name"), { target: { value: "Mac" } });
    fireEvent.click(screen.getByTestId("hire-submit"));
    expect(await screen.findByTestId("hire-host-error")).toHaveTextContent("已不在这台 Mac 上运行");
    expect(screen.getByTestId("hire-host-warn")).toHaveTextContent("不经过 HR");
  });

  it("says when there are no sessions", async () => {
    render(<HireForm {...base} side onHireHost={vi.fn(async () => undefined)} onLinkHost={vi.fn(async () => undefined)} loadTmuxSessions={async () => []} />);
    await screen.findByTestId("hire-provider");
    fireEvent.click(screen.getByTestId("hire-where-link").querySelector("input")!);
    expect(await screen.findByTestId("hire-host-sessions-empty")).toHaveTextContent("No tmux session is running on this Mac");
    fireEvent.change(screen.getByTestId("hire-name"), { target: { value: "Mac" } });
    expect(screen.getByTestId("hire-submit")).toBeDisabled();
    expect(screen.getByTestId("hire-why")).toHaveTextContent("pick a tmux session");
  });

  it("says when the list can't be read and retries", async () => {
    const load = vi.fn().mockRejectedValueOnce(new ApiError(409, "host_agents_off")).mockImplementation(async () => SESSIONS);
    render(<HireForm {...base} side onHireHost={vi.fn(async () => undefined)} onLinkHost={vi.fn(async () => undefined)} loadTmuxSessions={load} />);
    await screen.findByTestId("hire-provider");
    fireEvent.click(screen.getByTestId("hire-where-link").querySelector("input")!);
    expect(await screen.findByTestId("hire-host-sessions-error")).toHaveTextContent("Host agents are off");
    fireEvent.click(screen.getByTestId("hire-host-sessions-retry"));
    expect(await screen.findByTestId("hire-host-session")).toBeInTheDocument();
  });
});
