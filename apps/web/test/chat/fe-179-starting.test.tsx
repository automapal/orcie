// #179 gap 3 (Q191) [automapal-orcie-frontend]: while the install builds its agent images after an update the server sends
// status "starting"; the sidebar row and the chat header say "Starting: building the agent image" (en + zh-CN) instead of
// "Not responding", and it goes when the status is idle again.
// Fails on main: uiStatus maps "starting" to "unhealthy" and neither `header.starting` nor `row-starting` exist there.
import { act, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { ChatHeader } from "../../src/ChatHeader";
import { Sidebar } from "../../src/Sidebar";
import { setLocale } from "../../src/i18n";
import { uiStatus } from "../../src/status";
import type { ConversationView } from "../../src/contract";

afterEach(() => { act(() => setLocale("en")); });

const conv = { id: "d_1", kind: "owner-dm", title: "Ada", unread: 0, lastSeq: 0, lastMessageAt: null, memberIds: [], lastPreview: "" } as unknown as ConversationView;
const agent = (status: string) => ({ id: "a_1", name: "Ada", dmId: "d_1", status, model: "claude-opus-5-5" });
const sidebar = (status: string) => <Sidebar conversations={[conv]} agents={[agent(status)] as never} agentsLoaded selectedId={undefined} onSelect={() => undefined} onSignOut={() => undefined} />;

describe("#179 starting: building the agent image", () => {
  it("is its own status, not unhealthy", () => {
    expect(uiStatus("starting")).toBe("starting");
  });

  it("the header says so with its own dot, and idle once the image is ready", () => {
    const { rerender } = render(<ChatHeader conversation={conv} agent={agent("starting") as never} working={false} />);
    expect(screen.getByTestId("agent-starting")).toHaveTextContent("Starting: building the agent image");
    expect(screen.queryByText("Unavailable")).toBeNull();
    expect(document.querySelector(".chat-header [data-testid='status-dot']")?.getAttribute("data-status")).toBe("starting");
    rerender(<ChatHeader conversation={conv} agent={agent("idle") as never} working={false} />);
    expect(screen.queryByTestId("agent-starting")).toBeNull();
    expect(document.querySelector(".chat-header [data-testid='status-dot']")?.getAttribute("data-status")).toBe("idle");
  });

  it("the sidebar row says so under the name (words a screen reader reads too: the avatar dot is hidden), and not after", () => {
    const { rerender } = render(sidebar("starting"));
    expect(screen.getByTestId("row-starting")).toHaveTextContent("Starting: building the agent image");
    expect(screen.getByTestId("status-dot").getAttribute("data-status")).toBe("starting");
    rerender(sidebar("idle"));
    expect(screen.queryByTestId("row-starting")).toBeNull();
    expect(screen.getByTestId("status-dot").getAttribute("data-status")).toBe("idle");
  });

  it("zh-CN", () => {
    act(() => setLocale("zh-CN"));
    render(<><ChatHeader conversation={conv} agent={agent("starting") as never} working={false} />{sidebar("starting")}</>);
    expect(screen.getByTestId("agent-starting")).toHaveTextContent("正在启动：正在构建智能体镜像");
    expect(screen.getByTestId("row-starting")).toHaveTextContent("正在启动：正在构建智能体镜像");
  });
});
