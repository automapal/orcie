// #313 tool calls under a reply, and a call's Input and output, by keyboard and screen reader, in en and zh-CN. Esc closes
// the open detail first (focus back on its button), then the list (focus on its summary), and is marked handled so a thread
// panel around it stays open. Try again keeps focus in the detail box. Copy, Show all and the toggle say what they act on.
// Author: automapal-orcie-fe-2
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CallDetail, DetailLoader } from "../../src/CallDetail";
import { ToolCalls } from "../../src/ToolCalls";
import type { ActivityDetail } from "../../src/api";
import type { ActivityEntry } from "../../src/contract";
import { setLocale } from "../../src/i18n";

afterEach(() => { act(() => setLocale("en")); localStorage.clear(); });

const detail = (over: Partial<ActivityDetail> = {}): ActivityDetail => ({
  input: '{"query":"grinder"}', inputBytes: 19, inputTruncated: false, output: "one\ntwo", outputBytes: 7, outputTruncated: false, withheld: false, ...over,
});
const call = (id: number, tool: string): ActivityEntry => ({
  id, agentId: "echo", conversationId: "dm-echo", tool, summary: `${tool} summary`, startedAt: "2026-12-24T10:00:00.000Z",
  endedAt: "2026-12-24T10:00:01.000Z", ok: true, replySeq: 4, hasDetail: true,
} as ActivityEntry);
const lines = (n: number) => Array.from({ length: n }, (_, i) => `l${i + 1}`).join("\n");

for (const lang of ["en", "zh-CN"] as const) {
  const w = lang === "en"
    ? { show: "Input and output", hide: "Hide input and output", retry: "Try again", copied: "Copied", input: "Input", output: "Output", loading: "Loading…" }
    : { show: "输入和输出", hide: "隐藏输入和输出", retry: "重试", copied: "已复制", input: "输入", output: "输出", loading: "正在加载…" };

  describe(`#313 tool calls a11y (${lang})`, () => {
    it("Esc closes the open detail and focuses its button, then closes the list and focuses the summary; both mark it handled", async () => {
      act(() => setLocale(lang));
      const outer = vi.fn();
      render(
        <div onKeyDown={(e) => outer(e.defaultPrevented)}>
          <DetailLoader.Provider value={async () => detail()}>
            <ToolCalls calls={[call(1, "recall"), call(2, "remember")]} />
          </DetailLoader.Provider>
        </div>,
      );
      const list = screen.getByTestId("tool-calls") as HTMLDetailsElement;
      const summary = list.querySelector("summary")!;
      list.open = true;
      const toggle = screen.getAllByTestId("call-detail-toggle")[0]!;
      // The toggle names which call it opens (its line), and points at what it opened.
      const line = document.getElementById(toggle.getAttribute("aria-describedby")!)!;
      expect(line).toHaveClass("post-call-line");
      expect(line).toHaveTextContent("recall");
      expect(toggle).not.toHaveAttribute("aria-controls");
      fireEvent.click(toggle);
      expect(toggle).toHaveAttribute("aria-expanded", "true");
      expect(toggle).toHaveTextContent(w.hide);
      const box = screen.getByTestId("call-detail");
      expect(toggle).toHaveAttribute("aria-controls", box.id);
      const copy = await screen.findByTestId("call-output-copy");
      copy.focus();
      fireEvent.keyDown(copy, { key: "Escape" });
      expect(screen.queryByTestId("call-detail")).toBeNull();
      expect(toggle).toHaveFocus();
      expect(toggle).toHaveAttribute("aria-expanded", "false");
      expect(toggle).toHaveTextContent(w.show);
      expect(list.open).toBe(true);
      expect(outer).toHaveBeenLastCalledWith(true);

      fireEvent.keyDown(toggle, { key: "Escape" });
      expect(list.open).toBe(false);
      expect(summary).toHaveFocus();
      expect(outer).toHaveBeenLastCalledWith(true);

      // Closed: Esc is left to whatever is around it.
      fireEvent.keyDown(summary, { key: "Escape" });
      expect(outer).toHaveBeenLastCalledWith(false);
    });

    it("loading is a status; Try again keeps focus in the detail box, which then shows the result", async () => {
      act(() => setLocale(lang));
      let n = 0;
      let release!: () => void;
      const load = vi.fn(() => {
        n += 1;
        if (n === 1) return Promise.reject(new Error("down"));
        return new Promise<ActivityDetail>((ok) => { release = () => ok(detail()); });
      });
      render(<DetailLoader.Provider value={load}><CallDetail id={7} tool="recall" hasDetail tainted={false} /></DetailLoader.Provider>);
      fireEvent.click(screen.getByTestId("call-detail-toggle"));
      expect(await screen.findByTestId("call-detail-error")).toHaveAttribute("role", "alert");
      const retry = screen.getByTestId("call-detail-retry");
      expect(retry).toHaveTextContent(w.retry);
      retry.focus();
      fireEvent.click(retry);
      expect(await screen.findByTestId("call-detail-loading")).toHaveTextContent(w.loading);
      // #237 [automapal-orcie-frontend]: Loading is read from the detail's one persistent status.
      expect(screen.getByTestId("call-detail-status")).toHaveAttribute("role", "status");
      expect(screen.getByTestId("call-detail-status")).toHaveTextContent(w.loading);
      expect(screen.getByTestId("call-detail")).toHaveFocus();
      act(() => release());
      expect(await screen.findByTestId("call-output")).toBeInTheDocument();
      expect(screen.getByTestId("call-detail")).toHaveFocus();
      expect(load).toHaveBeenCalledTimes(2);
    });

    it("Copy and Show all say which block they act on; Copied is announced; Show all says whether it is open", async () => {
      act(() => setLocale(lang));
      Object.assign(navigator, { clipboard: { writeText: vi.fn(async () => undefined) } });
      render(<DetailLoader.Provider value={async () => detail({ output: lines(25) })}><CallDetail id={7} tool="t" hasDetail tainted={false} /></DetailLoader.Provider>);
      fireEvent.click(screen.getByTestId("call-detail-toggle"));
      const copy = await screen.findByTestId("call-output-copy");
      expect(document.getElementById(copy.getAttribute("aria-describedby")!)).toHaveTextContent(w.output);
      expect(document.getElementById(screen.getByTestId("call-input-copy").getAttribute("aria-describedby")!)).toHaveTextContent(w.input);
      const status = screen.getByTestId("call-output-copy-status");
      expect(status).toHaveAttribute("role", "status");
      expect(status).toHaveTextContent("");
      fireEvent.click(copy);
      await waitFor(() => expect(status).toHaveTextContent(w.copied));
      const more = screen.getByTestId("call-output-more");
      expect(more).toHaveAttribute("aria-expanded", "false");
      expect(more).toHaveAttribute("aria-controls", screen.getByTestId("call-output-pre").id);
      fireEvent.click(more);
      expect(more).toHaveAttribute("aria-expanded", "true");
    });
  });
}

describe("#313 a scrolling <pre> takes a Tab stop", () => {
  it("only when its text is taller than the box", async () => {
    const tall = vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockImplementation(function (this: HTMLElement) { return this.textContent!.includes("l12") ? 500 : 50; });
    const box = vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(100);
    try {
      render(<DetailLoader.Provider value={async () => detail({ output: lines(12) })}><CallDetail id={7} tool="t" hasDetail tainted={false} /></DetailLoader.Provider>);
      fireEvent.click(screen.getByTestId("call-detail-toggle"));
      const out = await screen.findByTestId("call-output-pre");
      expect(screen.getByTestId("call-input-pre")).not.toHaveAttribute("tabindex");
      expect(out).not.toHaveAttribute("tabindex"); // folded to 10 lines: fits
      fireEvent.click(screen.getByTestId("call-output-more"));
      await waitFor(() => expect(out).toHaveAttribute("tabindex", "0"));
    } finally { tall.mockRestore(); box.mockRestore(); }
  });
});
