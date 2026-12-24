// [automapal-orcie-fe-4] #232: the live activity row has no control inside a control. Each agent's line is a disclosure
// button for its call list (or plain text while there are no calls), and Stop is its sibling; in English and Chinese.
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { ActivityRow, type WorkingAgent } from "../../src/ActivityRow";
import { setLocale } from "../../src/i18n";

afterEach(() => { act(() => setLocale("en")); localStorage.clear(); });

const thinking: WorkingAgent = { agentId: "ada", name: "ada", calls: [] };
const searching: WorkingAgent = { agentId: "bo", name: "bo", calls: [{ id: "c1", tool: "web_search", summary: "x", startedAt: new Date().toISOString(), done: false }] };
const agentOf = (name: string) => screen.getByText(name, { selector: ".who" }).closest(".activity-agent") as HTMLElement;

const locales = [
  { locale: "en", stop: "Stop", thinking: /is thinking…/ },
  { locale: "zh-CN", stop: "停止", thinking: /正在思考…/ },
] as const;

describe.each(locales)("ActivityRow a11y ($locale)", ({ locale, stop }) => {
  it("no interactive element sits inside another", () => {
    act(() => setLocale(locale));
    const { container } = render(<ActivityRow working={[thinking, searching]} onStop={async () => undefined} />);
    expect(container.querySelector("details, summary")).toBeNull();
    for (const b of container.querySelectorAll("button")) {
      expect(b.querySelector("button, a, input, select, textarea, [tabindex]"), b.outerHTML.slice(0, 80)).toBeNull();
    }
    expect(within(agentOf("ada")).getByRole("button", { name: `${stop} ada` })).toBeInTheDocument();
    expect(within(agentOf("bo")).getByRole("button", { name: `${stop} bo` })).toBeInTheDocument();
  });

  it("a thinking agent's line is text, not a control; Stop still works", async () => {
    act(() => setLocale(locale));
    const onStop = vi.fn(async () => undefined);
    render(<ActivityRow working={[thinking]} onStop={onStop} />);
    const row = agentOf("ada");
    expect(within(row).queryByTestId("activity-toggle")).toBeNull();
    expect(within(row).getAllByRole("button")).toHaveLength(1);
    expect(row.querySelector(".shimmer")).not.toBeNull();
    await act(async () => { fireEvent.click(within(row).getByTestId("activity-stop")); });
    expect(onStop).toHaveBeenCalledWith("ada");
  });

  it("the line opens and closes its call list; Stop does not toggle it", async () => {
    act(() => setLocale(locale));
    const onStop = vi.fn(async () => undefined);
    render(<ActivityRow working={[searching]} onStop={onStop} />);
    const row = agentOf("bo");
    const toggle = within(row).getByTestId("activity-toggle");
    const list = document.getElementById(toggle.getAttribute("aria-controls")!)!;
    expect(list).toContainElement(within(row).getByTestId("activity-call"));
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(list).toBeVisible();
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(list).not.toBeVisible();
    await act(async () => { fireEvent.click(within(row).getByTestId("activity-stop")); });
    expect(onStop).toHaveBeenCalledWith("bo");
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(list).toBeVisible();
  });
});

describe("ActivityRow thinking text", () => {
  it.each(locales)("reads the thinking word in $locale", ({ locale, thinking: word }) => {
    act(() => setLocale(locale));
    render(<ActivityRow working={[thinking]} />);
    expect(agentOf("ada").querySelector(".shimmer")).toHaveTextContent(word);
  });
});
