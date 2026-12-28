// #1605 (web, agent-skills-mcp.md §10.2 slice 6) [automapal-orcie-frontend]: Needs you shows a connector write-tool approval from
// RequestView.mcp (#1604): server, tool, label and the arguments as sent (cut at 4 KB, said when cut), in the owner's language;
// all of it plain text. A request without the facts, or with bad ones, keeps its own title, body and action.
import { act, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { setLocale } from "../../src/i18n";
import { McpAsk, NeedsPage, type NeedsViewer } from "../../src/NeedsPage";
import { normalizeRequests, requestMcpOf, type Api } from "../../src/api";

afterEach(() => { act(() => setLocale("en")); localStorage.clear(); });

const HASH = "a".repeat(64);
const ARGS = '{"team":"ENG","title":"Fix login"}';
const facts = (over: Record<string, unknown> = {}) => ({ server: "linear", tool: "create_issue", label: "write", args: ARGS, argsHash: HASH, ...over });
const req = (over: Record<string, unknown> = {}) => ({
  id: 12, agentId: "cy", conversationId: "dm-cy", kind: "approval", state: "open", urgency: "normal", title: "server English title", body: "server English body",
  action: `mcp linear.create_issue ${HASH}`, createdAt: "2026-12-28T10:00:00Z", mcp: facts(), ...over,
});
async function mount(r: Record<string, unknown>, viewer?: NeedsViewer) {
  const requests = vi.fn(async () => ({ requests: normalizeRequests([r]), openCount: 1 }));
  render(<NeedsPage api={{ promises: async () => [], requests } as unknown as Api} agents={[{ id: "cy", name: "Cy" }]} changes={0} onOpenConversation={() => undefined} onSignedOut={() => undefined} onCount={() => undefined} {...(viewer ? { viewer } : {})} />);
  await screen.findByTestId("request-card");
}
const named = (id: string) => (id === "p-ann" ? "Ann" : undefined);
const txt = (id: string) => screen.getByTestId(id).textContent;

describe("#1605 Needs you: the MCP approval card", () => {
  it("English: title, server, tool, label, args as sent, the bound action, Approve/Deny", async () => {
    await mount(req());
    expect(txt("request-title")).toBe("Let Cy use create_issue on linear?");
    expect(txt("request-body")).toContain("Approve lets this one call with exactly these arguments through");
    expect(txt("request-mcp-server")).toBe("linear");
    expect(txt("request-mcp-tool")).toBe("create_issue");
    expect(txt("request-mcp-label")).toBe("write");
    expect(txt("request-mcp-args")).toBe(ARGS);
    expect(screen.queryByTestId("request-mcp-truncated")).toBeNull();
    expect(screen.queryByTestId("request-mcp-by")).toBeNull();
    expect(txt("request-action")).toBe(`mcp linear.create_issue ${HASH}`);
    expect(screen.getAllByTestId("request-option")).toHaveLength(2);
  });
  it("cut arguments are said, and who was behind the turn", async () => {
    await mount(req({ tainted: true, mcp: facts({ argsTruncated: true, tainted: true, triggeredBy: ["owner", "p-ann", "p-bo"] }) }), { personName: named });
    expect(txt("request-mcp-truncated")).toBe("Cut at 4 KB; the call is bound to the full arguments.");
    // QA-1 [automapal-orcie-frontend]: people are named, never shown as raw ids; the reader is "you", an unknown id "a person".
    expect(txt("request-mcp-by")).toBe("Asked while handling a message from you, Ann, a person");
    expect(txt("request-mcp-by")).not.toMatch(/p-ann|p-bo|owner/);
    expect(screen.getByTestId("request-tainted")).toBeTruthy();
  });
  it("a manager reading (McpAsk alone; managers' lists hold no approvals): their own id is you, the owner is the owner", () => {
    render(<McpAsk m={requestMcpOf(facts({ triggeredBy: ["p-ann", "owner", "p-zz"] }))!} viewer={{ member: true, meId: "p-ann", personName: named }} />);
    expect(txt("request-mcp-by")).toBe("Asked while handling a message from you, the owner, a person");
  });
  it("Chinese names", async () => {
    act(() => setLocale("zh-CN"));
    await mount(req({ mcp: facts({ triggeredBy: ["owner", "p-ann", "p-bo"] }) }), { personName: named });
    expect(txt("request-mcp-by")).toBe("在处理 你, Ann, 某人 的消息时提出");
  });
  it("Chinese", async () => {
    act(() => setLocale("zh-CN"));
    await mount(req({ mcp: facts({ argsTruncated: true }) }));
    expect(txt("request-title")).toBe("允许 Cy 在 linear 上使用 create_issue 吗？");
    expect(txt("request-mcp-label")).toBe("写入");
    expect(txt("request-mcp-truncated")).toBe("已截断为 4 KB；批准绑定的是完整参数。");
    expect(screen.getByTestId("request-mcp").textContent).toContain("参数");
  });
  it("args, server and tool are plain text; braces are not filled", async () => {
    await mount(req({ mcp: facts({ server: "{tool}", tool: "<img src=x onerror=alert(1)>", args: '{"x":"<b>{agent}</b>"}' }) }));
    for (const id of ["request-mcp", "request-title"]) expect(screen.getByTestId(id).querySelector("img, b")).toBeNull();
    expect(txt("request-title")).toBe("Let Cy use <img src=x onerror=alert(1)> on {tool}?");
    expect(txt("request-mcp-args")).toBe('{"x":"<b>{agent}</b>"}');
  });
  it("over-long args are cut at 4 KB and marked cut", () => {
    const m = requestMcpOf(facts({ args: "x".repeat(5000) }))!;
    expect(m.args).toHaveLength(4096); expect(m.argsTruncated).toBe(true);
  });
  it("falls back to the title, body and action when the facts are missing or invalid, or the request is not an approval", async () => {
    for (const bad of [undefined, null, "x", facts({ server: "" }), facts({ tool: 3 }), facts({ label: "read" }), facts({ args: {} }), facts({ argsHash: undefined })]) {
      expect(requestMcpOf(bad)).toBeUndefined();
      expect(normalizeRequests([req({ mcp: bad })])[0]!.mcp).toBeUndefined();
    }
    expect(normalizeRequests([req({ kind: "decision", options: ["A", "B"] })])[0]!.mcp).toBeUndefined();
    await mount(req({ mcp: facts({ label: "read" }) }));
    expect(txt("request-title")).toBe("server English title");
    expect(screen.queryByTestId("request-mcp")).toBeNull();
  });
});
