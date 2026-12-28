// #1605 (web, design §10.2 slice 6) [automapal-orcie-fe-4]: an approval for an MCP write tool call shows, in Needs you, the
// server, the tool, its label, who the turn came from, and the arguments as the server sent them (cut at 4 KB there; the
// card shows the start and "Show all"). The request shape is #1604's `RequestView.mcp`, mocked here.
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { setLocale } from "../../src/i18n";
import { NeedsPage, MCP_ARGS_PREVIEW } from "../../src/NeedsPage";
import { REQUEST_MCP_ARGS_MAX, normalizeRequests, requestMcpOf, type Api } from "../../src/api";

const HASH = "a".repeat(64);
const mcp = (over: Record<string, unknown> = {}) => ({ server: "linear", tool: "create_issue", label: "write", args: '{"title":"Fix login"}', argsHash: HASH, ...over });
const req = (over: Record<string, unknown> = {}) => ({ id: 7, agentId: "ada", conversationId: "dm-ada", kind: "approval", state: "open", urgency: "normal", title: "mcp linear.create_issue", action: `mcp linear.create_issue ${HASH}`, createdAt: "2026-12-04T10:00:00Z", mcp: mcp(), ...over });
const page = (rows: Record<string, unknown>[]) => {
  const requests = vi.fn(async () => ({ requests: normalizeRequests(rows), openCount: rows.length }));
  return render(<NeedsPage api={{ promises: async () => [], requests } as unknown as Api} agents={[{ id: "ada", name: "Ada" }]} changes={0} onOpenConversation={() => undefined} onSignedOut={() => undefined} onCount={() => undefined} />);
};
afterEach(() => { act(() => setLocale("en")); });

describe("#1605 Needs you: the MCP approval card", () => {
  it("normalizes mcp: kept on approvals only, bad shapes dropped, args cut at 4 KB, triggeredBy cleaned", () => {
    const [ok] = normalizeRequests([req({ mcp: mcp({ tainted: true, triggeredBy: ["Ann", "Ann", "", 3, "Bo"] }) })]);
    expect(ok!.mcp).toEqual({ server: "linear", tool: "create_issue", label: "write", args: '{"title":"Fix login"}', argsHash: HASH, tainted: true, triggeredBy: ["Ann", "Bo"] });
    expect(normalizeRequests([req({ kind: "decision", options: ["a", "b"] })])[0]!.mcp).toBeUndefined();
    for (const bad of [mcp({ label: "read" }), mcp({ server: "" }), mcp({ args: { title: "x" } }), mcp({ argsHash: "nope" }), mcp({ tool: "t".repeat(201) }), "mcp", [mcp()]]) {
      expect(requestMcpOf(bad)).toBeUndefined();
    }
    const long = requestMcpOf(mcp({ args: "x".repeat(REQUEST_MCP_ARGS_MAX + 10) }))!;
    expect(long.args).toHaveLength(REQUEST_MCP_ARGS_MAX);
    expect(long.argsTruncated).toBe(true);
    expect(requestMcpOf(mcp({ argsTruncated: true }))!.argsTruncated).toBe(true);
    expect(requestMcpOf(mcp({ argsTruncated: "yes", tainted: "yes" }))).toEqual(mcp());
  });

  it("shows the server, tool, label, who and the arguments, as text", async () => {
    page([req({ mcp: mcp({ args: '{"title":"<img src=x onerror=alert(1)>"}', triggeredBy: ["Ann", "Bo"] }) })]);
    const card = await screen.findByTestId("request-card");
    expect(within(card).getByTestId("request-title")).toHaveTextContent("Let Ada use create_issue on linear?");
    expect(card).toHaveTextContent("This is a write tool: it can change things on linear.");
    const facts = within(card).getByTestId("request-mcp");
    expect(within(facts).getByTestId("request-mcp-tool")).toHaveTextContent("linear.create_issue");
    expect(within(facts).getByTestId("request-mcp-label")).toHaveTextContent("Write");
    expect(within(facts).getByTestId("request-mcp-who")).toHaveTextContent("Ann, Bo");
    expect(within(facts).getByTestId("request-mcp-args")).toHaveTextContent('{"title":"<img src=x onerror=alert(1)>"}');
    expect(card.querySelector("img")).toBeNull();
    expect(within(facts).queryByTestId("request-mcp-args-all")).toBeNull();
    expect(within(facts).queryByTestId("request-mcp-truncated")).toBeNull();
    expect(within(card).getAllByTestId("request-option").map((b) => b.textContent)).toEqual(["Approve", "Deny"]);
  });

  it("long arguments show their start and Show all / Show less; cut ones say so", async () => {
    const args = `{"body":"${"é".repeat(REQUEST_MCP_ARGS_MAX)}"}`;
    page([req({ mcp: mcp({ args }) })]);
    const pre = await screen.findByTestId("request-mcp-args");
    const sent = args.slice(0, REQUEST_MCP_ARGS_MAX);
    expect(pre.textContent).toBe(`${Array.from(sent).slice(0, MCP_ARGS_PREVIEW).join("")}…`);
    const all = screen.getByTestId("request-mcp-args-all");
    expect(all).toHaveAttribute("aria-expanded", "false");
    expect(all).toHaveAttribute("aria-controls", pre.id);
    expect(all).toHaveTextContent("Show all");
    fireEvent.click(all);
    expect(pre.textContent).toBe(sent);
    expect(all).toHaveAttribute("aria-expanded", "true");
    expect(all).toHaveTextContent("Show less");
    expect(screen.getByTestId("request-mcp-truncated")).toHaveTextContent("The arguments are longer than 4 KB");
  });

  it("a plain approval has no MCP facts", async () => {
    page([req({ mcp: undefined, title: "deploy", action: "deploy" })]);
    const card = await screen.findByTestId("request-card");
    expect(within(card).queryByTestId("request-mcp")).toBeNull();
    expect(within(card).getByTestId("request-title")).toHaveTextContent("deploy");
  });

  it("zh-CN has the strings", async () => {
    act(() => setLocale("zh-CN"));
    page([req({ mcp: mcp({ args: "x".repeat(MCP_ARGS_PREVIEW + 1), argsTruncated: true, triggeredBy: ["Ann"] }) })]);
    const card = await screen.findByTestId("request-card");
    expect(within(card).getByTestId("request-title")).toHaveTextContent("允许 Ada 在 linear 上使用 create_issue？");
    expect(within(card).getByTestId("request-mcp-label")).toHaveTextContent("写");
    expect(within(card).getByTestId("request-mcp-args-all")).toHaveTextContent("显示全部");
    expect(within(card).getByTestId("request-mcp-truncated")).toHaveTextContent("参数超过 4 KB");
  });
});
