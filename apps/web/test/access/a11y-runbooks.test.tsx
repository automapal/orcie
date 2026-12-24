// Runbooks panel a11y [automapal-orcie-frontend]: why Save is off is said next to it and tied to it, the name hint and the byte
// count describe their fields (the count is not part of the text field's name), the panel and editor are named by their headings,
// zh-CN says it all in Chinese, and a runbook opened (or New pressed) while another is still loading never shows the other's text.
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Api } from "../../src/api";
import type { Runbook, RunbookSummary } from "../../src/contract";
import { setLocale } from "../../src/i18n";
import { RunbooksPanel } from "../../src/RunbooksPanel";

const ISO = "2026-12-18T10:00:00Z";
const summary = (name: string): RunbookSummary => ({ name, bytes: 5, updatedAt: ISO });
const book = (name: string, text: string): Runbook => ({ name, text, bytes: text.length, updatedAt: ISO });
const panel = (api: Partial<Api>) => render(<RunbooksPanel api={api as Api} agentId="a1" name="Ada" onSignedOut={() => undefined} />);
const description = (el: HTMLElement) => (el.getAttribute("aria-describedby") ?? "").split(/\s+/).filter(Boolean)
  .map((id) => document.getElementById(id)?.textContent ?? "").join(" ");
const opener = (name: string) => screen.getAllByTestId("runbook-open").find((b) => b.textContent === name)!;

afterEach(() => { setLocale("en"); });

describe("runbooks panel a11y", () => {
  it("says why Save is off and ties the hint and the count to their fields", async () => {
    panel({ runbooks: vi.fn(async () => []) });
    expect(screen.getByTestId("runbooks-panel")).toHaveAccessibleName("Runbooks");
    fireEvent.click(await screen.findByTestId("runbook-new"));
    expect(screen.getByTestId("runbook-editor")).toHaveAccessibleName("New runbook");
    const name = screen.getByTestId("runbook-name"), text = screen.getByTestId("runbook-text"), save = screen.getByTestId("runbook-save");
    expect(save).toBeDisabled();
    expect(description(save)).toBe("Name the runbook to save it.");
    expect(description(name)).toBe("Lowercase letters, numbers and hyphens, 1 to 40 characters.");
    fireEvent.change(name, { target: { value: "Bad Name" } });
    expect(description(save)).toBe("Use lowercase letters, numbers and hyphens, 1 to 40 characters.");
    fireEvent.change(name, { target: { value: "deploy" } });
    expect(save).toBeEnabled();
    expect(save).not.toHaveAttribute("aria-describedby");
    expect(screen.queryByTestId("runbook-save-why")).toBeNull();
    expect(text).toHaveAccessibleName("Markdown");
    expect(description(text)).toBe("0 / 8192 bytes");
    fireEvent.change(text, { target: { value: "x".repeat(8193) } });
    expect(text).toHaveAccessibleName("Markdown");
    expect(text).toHaveAttribute("aria-invalid", "true");
    expect(description(text)).toBe("8193 / 8192 bytes A runbook can be at most 8192 bytes.");
    expect(save).toBeDisabled();
    expect(description(save)).toBe("A runbook can be at most 8192 bytes.");
  });

  it("speaks zh-CN", async () => {
    setLocale("zh-CN");
    panel({ runbooks: vi.fn(async () => []) });
    fireEvent.click(await screen.findByTestId("runbook-new"));
    expect(screen.getByTestId("runbook-save-why")).toHaveTextContent("请先为运行手册命名，再保存。");
    expect(screen.getByTestId("runbook-save-why").textContent).not.toMatch(/[A-Za-z]/);
  });

  it("a runbook opened while another loads shows only its own text; New while one loads stays a new runbook", async () => {
    const waits: Record<string, (r: Runbook) => void> = {};
    const runbook = vi.fn((_id: string, n: string) => new Promise<Runbook>((r) => { waits[n] = r; }));
    panel({ runbooks: vi.fn(async () => [summary("alpha"), summary("beta")]), runbook });
    await screen.findAllByTestId("runbook-open");
    fireEvent.click(opener("alpha"));
    fireEvent.click(opener("beta"));
    await act(async () => { waits["beta"]!(book("beta", "B text")); });
    await act(async () => { waits["alpha"]!(book("alpha", "A text")); }); // the first open comes in last
    expect(screen.getByTestId("runbook-text")).toHaveValue("B text");
    expect(screen.getByTestId("runbook-editor")).toHaveAccessibleName("beta");
    fireEvent.click(screen.getByTestId("runbook-cancel"));
    fireEvent.click(opener("alpha"));
    expect(await screen.findByTestId("runbook-loading")).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("runbook-new"));
    await act(async () => { waits["alpha"]!(book("alpha", "A text")); });
    expect(screen.getByTestId("runbook-editor")).toHaveAccessibleName("New runbook");
    expect(screen.getByTestId("runbook-text")).toHaveValue("");
    expect(screen.getByTestId("runbook-name")).toHaveFocus();
  });
});
