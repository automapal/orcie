// #178 (owner): the Claude card says how to get Claude Code first, on any computer, with a Copy button on each command.
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Api } from "../../src/api";
import { setLocale } from "../../src/i18n";
import { CLAUDE_INSTALL_COMMAND, CLAUDE_SERVER_COMMAND, CLAUDE_TOKEN_COMMAND, ClaudeTokenSignIn } from "../../src/Providers";

afterEach(() => { act(() => setLocale("en")); vi.restoreAllMocks(); });
const card = () => render(<ClaudeTokenSignIn api={{} as Api} onSignedIn={() => undefined} onSignedOut={() => undefined} startOpen />);

describe("Claude card: install Claude Code first (#178)", () => {
  it("step 1 installs Claude Code on any computer, step 2 runs setup-token; each command copies exactly", async () => {
    const write = vi.fn(async () => undefined);
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: write } });
    card();
    expect(screen.getByTestId("claude-step-install")).toHaveTextContent("No Claude Code yet? Install it on any computer, for example your laptop (it needs Node.js 18 or later)");
    expect(screen.getByTestId("claude-install-cmd")).toHaveTextContent("npm install -g @anthropic-ai/claude-code");
    expect(screen.getByTestId("claude-setup-token-cmd")).toHaveTextContent("claude setup-token");
    fireEvent.click(screen.getByTestId("claude-install-copy"));
    await waitFor(() => expect(write).toHaveBeenCalledWith(CLAUDE_INSTALL_COMMAND));
    expect(await screen.findByRole("button", { name: "Copied" })).toBeInTheDocument();
    expect(screen.getByTestId("claude-install-copied")).toHaveTextContent("Copied"); // #218: also said in a live status [automapal-orcie-fe]
    fireEvent.click(screen.getByTestId("claude-setup-token-copy"));
    await waitFor(() => expect(write).toHaveBeenLastCalledWith(CLAUDE_TOKEN_COMMAND));
  });

  it("#213: leads with the server command, before the npm steps, and it copies exactly", async () => {
    const write = vi.fn(async () => undefined);
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: write } });
    card();
    const server = screen.getByTestId("claude-step-server");
    expect(server).toHaveTextContent(/^On the server, run sudo orcie provider signin claude.*\. Nothing to install: it uses the Claude tool in Orcie's agent image\.$/);
    expect(screen.getByTestId("claude-server-cmd")).toHaveTextContent(CLAUDE_SERVER_COMMAND);
    expect(server.compareDocumentPosition(screen.getByTestId("claude-step-install")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByTestId("claude-step-elsewhere")).toHaveTextContent("Or sign in from any other computer:");
    fireEvent.click(screen.getByTestId("claude-server-copy"));
    await waitFor(() => expect(write).toHaveBeenCalledWith(CLAUDE_SERVER_COMMAND));
    act(() => setLocale("zh-CN"));
    expect(screen.getByTestId("claude-step-server")).toHaveTextContent(/^在服务器上运行 sudo orcie provider signin claude.*。无需安装：它使用 Orcie 智能体镜像里的 Claude 工具。$/);
    expect(screen.getByTestId("claude-step-elsewhere")).toHaveTextContent("或者在任意其他电脑上登录");
  });

  it("in zh-CN, with the commands untranslated", () => {
    act(() => setLocale("zh-CN"));
    card();
    expect(screen.getByTestId("claude-step-install")).toHaveTextContent("还没有 Claude Code？在任意一台电脑上安装");
    expect(screen.getByTestId("claude-step-install")).toHaveTextContent("npm install -g @anthropic-ai/claude-code");
    expect(screen.getByTestId("claude-step-token")).toHaveTextContent("在那台电脑上运行 claude setup-token");
    expect(screen.getByTestId("claude-install-copy")).toHaveTextContent("复制");
  });
});
