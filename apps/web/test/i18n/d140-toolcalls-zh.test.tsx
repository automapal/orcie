// D140 (#189): the tool calls under an agent's reply in 简体中文. English stays word for word; tool names and summaries are
// never translated. The guard in d140-i18n.test.tsx (CONVERTED) fails on new hard-coded words. Author: automapal-orcie-fe-3.
import { act, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { normalizeActivity } from "../../src/api";
import { ToolCalls } from "../../src/ToolCalls";
import { setLocale } from "../../src/i18n";

afterEach(() => { act(() => setLocale("en")); localStorage.clear(); });
const e = (over: Record<string, unknown> = {}) => ({ id: 1, agentId: "echo", conversationId: "dm-echo", tool: "Bash", summary: "ls", startedAt: "2026-12-04T10:00:00Z", endedAt: "2026-12-04T10:00:02Z", ok: true, replySeq: 3, ...over });
const calls = normalizeActivity([e(), e({ id: 2, tool: "WebSearch", summary: "grinder", ok: false, reason: "refused" })]);

describe("D140 tool calls under a reply in zh-CN", () => {
  it("the count, the failed part and each call's state are in Chinese; tool names stay", () => {
    act(() => setLocale("zh-CN"));
    render(<ToolCalls calls={calls} />);
    expect(screen.getByTestId("tool-calls").querySelector("summary")).toHaveTextContent(/^2 次工具调用 · 1 次失败或已停止 · /);
    const rows = screen.getAllByTestId("tool-call");
    expect(rows[0]).toHaveTextContent("Bash");
    expect(rows[0]).toHaveTextContent("成功 · 2.0 秒");
    expect(rows[1]).toHaveTextContent("被拒绝：这个智能体不允许使用 · 2.0 秒");
  });
  it("English is unchanged, word for word", () => {
    render(<ToolCalls calls={calls.slice(0, 1)} />);
    expect(screen.getByTestId("tool-calls").querySelector("summary")).toHaveTextContent(/^1 tool call · /);
    expect(screen.getByTestId("tool-call")).toHaveTextContent("worked · 2.0 s");
  });
  it("D150: a failed command's exit code and signal are in Chinese too", () => {
    act(() => setLocale("zh-CN"));
    render(<ToolCalls calls={normalizeActivity([e({ ok: false, reason: "error", exitCode: 2 }), e({ id: 2, ok: false, reason: "error", signal: "SIGKILL" })])} />);
    const rows = screen.getAllByTestId("tool-call");
    expect(rows[0]).toHaveTextContent("退出码 2");
    expect(rows[1]).toHaveTextContent("信号 SIGKILL");
  });
});
