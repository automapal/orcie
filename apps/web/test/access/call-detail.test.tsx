import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { CallDetail, DetailLoader, prettyInput } from "../../src/CallDetail";
import { ToolCalls } from "../../src/ToolCalls";
import { ActivityRow } from "../../src/ActivityRow";
import { Api, ApiError, normalizeActivity, normalizeActivityDetail, plainText, type ActivityDetail } from "../../src/api";
import { initialState, applyEvent } from "../../src/stream-state";
import type { ActivityEntry } from "../../src/contract";

const detail = (over: Partial<ActivityDetail> = {}): ActivityDetail => ({
  input: '{"query":"grinder"}', inputBytes: 19, inputTruncated: false,
  output: "one\ntwo", outputBytes: 7, outputTruncated: false, withheld: false, ...over,
});
function withLoader(ui: React.ReactElement, load: (id: number | string) => Promise<ActivityDetail | undefined>) {
  return render(<DetailLoader.Provider value={load}>{ui}</DetailLoader.Provider>);
}

describe("CallDetail (D77)", () => {
  it("fetches only when opened, shows the tool, input and output as plain text, and the not-checked label", async () => {
    const load = vi.fn(async () => detail({ output: "<img src=x onerror=alert(1)>\nline" }));
    withLoader(<CallDetail id={7} tool="web_search" hasDetail tainted={false} />, load);
    expect(load).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId("call-detail-toggle"));
    // D150: a JSON object input is shown indented (dsh's formatToolBody), as plain text.
    expect((await screen.findByTestId("call-input")).querySelector("pre")!.textContent).toBe('{\n  "query": "grinder"\n}');
    expect(load).toHaveBeenCalledWith(7);
    const out = screen.getByTestId("call-output");
    expect(out).toHaveTextContent("<img src=x onerror=alert(1)>");
    expect(out.querySelector("img")).toBeNull();
    expect(screen.getByTestId("call-detail")).toHaveTextContent("web_search");
    expect(screen.getByTestId("call-detail-trust")).toHaveTextContent("Orcie hasn't checked it");
    fireEvent.click(screen.getByTestId("call-detail-toggle"));
    fireEvent.click(screen.getByTestId("call-detail-toggle"));
    expect(load).toHaveBeenCalledTimes(1);
  });
  it("a tainted call carries the untrusted web content mark", async () => {
    withLoader(<CallDetail id={7} tool="WebFetch" hasDetail tainted />, async () => detail());
    fireEvent.click(screen.getByTestId("call-detail-toggle"));
    expect(await screen.findByTestId("call-detail-trust")).toHaveTextContent("From untrusted web content");
  });
  it("long output folds after 10 lines and input after 6, with Show all", async () => {
    const lines = (n: number) => Array.from({ length: n }, (_, i) => `l${i + 1}`).join("\n");
    withLoader(<CallDetail id={7} tool="t" hasDetail tainted={false} />, async () => detail({ input: lines(8), output: lines(25) }));
    fireEvent.click(screen.getByTestId("call-detail-toggle"));
    const out = await screen.findByTestId("call-output");
    expect(out.querySelector("pre")!.textContent!.split("\n")).toHaveLength(10);
    expect(screen.getByTestId("call-input").querySelector("pre")!.textContent!.split("\n")).toHaveLength(6);
    fireEvent.click(screen.getByTestId("call-output-more"));
    expect(out.querySelector("pre")!.textContent!.split("\n")).toHaveLength(25);
  });
  it("says when text was cut, when only a size is known, and when vault output was withheld", async () => {
    withLoader(<CallDetail id={7} tool="t" hasDetail tainted={false} />, async () => detail({ input: null, inputBytes: 40, output: "x", outputBytes: 50_000, outputTruncated: true }));
    fireEvent.click(screen.getByTestId("call-detail-toggle"));
    expect(await screen.findByTestId("call-output-cut")).toHaveTextContent("Cut at 16 KB; the full output was 49 KB.");
    expect(screen.getByTestId("call-input")).toHaveTextContent("(40 bytes, not shown)");
  });
  it("vault output reads as withheld", async () => {
    withLoader(<CallDetail id={7} tool="vault_get" hasDetail tainted={false} />, async () => detail({ output: "[withheld: vault output is never stored]", outputBytes: 30, withheld: true }));
    fireEvent.click(screen.getByTestId("call-detail-toggle"));
    expect(await screen.findByTestId("call-output")).toHaveTextContent("Withheld: vault output is never kept (30 bytes).");
  });
  it("copy puts the full text on the clipboard", async () => {
    const writeText = vi.fn(async () => undefined);
    Object.assign(navigator, { clipboard: { writeText } });
    withLoader(<CallDetail id={7} tool="t" hasDetail tainted={false} />, async () => detail());
    fireEvent.click(screen.getByTestId("call-detail-toggle"));
    fireEvent.click(await screen.findByTestId("call-output-copy"));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith("one\ntwo"));
    expect(screen.getByTestId("call-output-copy")).toHaveTextContent("Copied");
  });
  it("nothing kept (404) and a failed load each say so; a failed load can be retried", async () => {
    const load = vi.fn<(id: number | string) => Promise<ActivityDetail | undefined>>().mockRejectedValueOnce(new Error("x")).mockResolvedValueOnce(undefined);
    withLoader(<CallDetail id="call-1" tool="t" hasDetail tainted={false} />, load);
    fireEvent.click(screen.getByTestId("call-detail-toggle"));
    fireEvent.click(await screen.findByText("Try again"));
    expect(await screen.findByTestId("call-detail-none")).toBeInTheDocument();
  });
  it("no button without hasDetail, or without a loader (a member's page)", () => {
    withLoader(<CallDetail id={7} tool="t" hasDetail={false} tainted={false} />, async () => detail());
    expect(screen.queryByTestId("call-detail-toggle")).toBeNull();
    render(<CallDetail id={7} tool="t" hasDetail tainted={false} />);
    expect(screen.queryByTestId("call-detail-toggle")).toBeNull();
  });
  it("shows under a reply's tool calls and under finished live calls, by their ids", async () => {
    const load = vi.fn(async () => detail());
    const entry = { id: 3, agentId: "ada", conversationId: "r", tool: "t", summary: "", startedAt: "2026-12-06T10:00:00.000Z", endedAt: "2026-12-06T10:00:01.000Z", ok: true, replySeq: 1, hasDetail: true } as ActivityEntry;
    const { unmount } = withLoader(<ToolCalls calls={[entry]} />, load);
    fireEvent.click(screen.getByTestId("call-detail-toggle"));
    await waitFor(() => expect(load).toHaveBeenLastCalledWith(3));
    unmount();
    withLoader(<ActivityRow working={[{ agentId: "ada", name: "ada", calls: [
      { id: "c1", tool: "a", summary: "", startedAt: "", done: true, ok: true, hasDetail: true },
      { id: "c2", tool: "b", summary: "", startedAt: "", done: false, hasDetail: true },
    ] }]} />, load);
    expect(screen.getAllByTestId("call-detail-toggle")).toHaveLength(1);
    fireEvent.click(screen.getByTestId("call-detail-toggle"));
    await waitFor(() => expect(load).toHaveBeenLastCalledWith("c1"));
  });
});

describe("D77 data", () => {
  it("D150 prettyInput indents a JSON object or array and leaves anything else as it was", () => {
    expect(prettyInput('{"command":"ls","description":"List"}')).toBe('{\n  "command": "ls",\n  "description": "List"\n}');
    expect(prettyInput('["a","b"]')).toBe('[\n  "a",\n  "b"\n]');
    expect(prettyInput("plain text")).toBe("plain text");
    expect(prettyInput('{"cut":')).toBe('{"cut":');
    expect(prettyInput('"just a string"')).toBe('"just a string"');
  });
  it("plainText strips colour codes and control characters, keeps newlines and tabs", () => {
    expect(plainText("\u001b[31mred\u001b[0m\tok\nnext\u0007\u202e")).toBe("red\tok\nnext");
  });
  it("normalizeActivityDetail keeps only well-typed fields", () => {
    expect(normalizeActivityDetail({ input: 5, inputBytes: -1, output: "o", outputBytes: 2.5, withheld: "yes" })).toEqual({ input: null, inputBytes: 0, inputTruncated: false, output: "o", outputBytes: 0, outputTruncated: false, withheld: false });
    expect(normalizeActivityDetail(null)).toBeUndefined();
  });
  it("the feed keeps hasDetail and tainted only when true", () => {
    const base = { id: 1, agentId: "ada", conversationId: "r", tool: "t", startedAt: "2026-12-06T10:00:00.000Z" };
    expect(normalizeActivity([{ ...base, hasDetail: true, tainted: true }])[0]).toMatchObject({ hasDetail: true, tainted: true });
    expect(normalizeActivity([{ ...base, hasDetail: "true" }])[0]).not.toHaveProperty("hasDetail");
  });
  it("the stream keeps hasDetail from the item and raises tainted from the update", () => {
    let s = initialState();
    s = applyEvent(s, { id: 1, type: "activity", conversationId: "r", agentId: "ada", item: { id: "c", tool: "t", summary: "", startedAt: "2026-12-06T10:00:00.000Z", hasDetail: true, tainted: false } } as never);
    s = applyEvent(s, { id: 2, type: "activity", conversationId: "r", agentId: "ada", update: { id: "c", ok: true, endedAt: "2026-12-06T10:00:01.000Z", tainted: true } } as never);
    expect(s.activity.r?.ada?.[0]).toMatchObject({ hasDetail: true, tainted: true, done: true });
  });
  it("activityDetail: a 404 is undefined, the id is checked and encoded", async () => {
    const a = new Api();
    const call = vi.fn(async () => { throw new ApiError(404, "not_found"); });
    (a as unknown as { call: typeof call }).call = call;
    expect(await a.activityDetail(4)).toBeUndefined();
    expect(call).toHaveBeenCalledWith("GET", "/api/activity/4/detail");
    await expect(a.activityDetail("../x")).rejects.toThrow("invalid id");
    await expect(a.activityDetail(0)).rejects.toThrow("invalid id");
  });
});
