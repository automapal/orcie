// #189 D140: the agent checklist's filter box and its no-match line in 简体中文; English unchanged. AgentPicker is on the
// hard-coded-words guard (CONVERTED). Author: automapal-orcie-fe-2.
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AgentPicker, FILTER_FROM } from "../../src/AgentPicker";
import { setLocale } from "../../src/i18n";
import { CONVERTED } from "../../src/i18n/converted";

afterEach(() => { act(() => setLocale("en")); });
const agents = Array.from({ length: FILTER_FROM + 1 }, (_, i) => ({ id: `a${i}`, name: `Agent${i}`, status: "idle" }));
const picker = () => render(<AgentPicker agents={agents} checked={() => false} onToggle={vi.fn()} testId="pick" idPrefix="p" />);

describe("#189 AgentPicker in zh-CN", () => {
  it("is on the guard", () => { expect(CONVERTED["src/AgentPicker.tsx"]).toContain("AgentPicker"); });

  it("English unchanged", () => {
    picker();
    const box = screen.getByTestId("p-filter");
    expect(box).toHaveAttribute("placeholder", "Filter agents");
    fireEvent.change(box, { target: { value: " zz " } });
    expect(screen.getByText("No agent matches “zz”.")).toBeInTheDocument();
  });

  it("in Chinese, with the typed text as plain text", () => {
    act(() => setLocale("zh-CN"));
    picker();
    const box = screen.getByTestId("p-filter");
    expect(box).toHaveAttribute("placeholder", "筛选智能体");
    expect(box).toHaveAccessibleName("筛选智能体");
    fireEvent.change(box, { target: { value: "<b>zz</b>" } });
    expect(screen.getByText("没有与“<b>zz</b>”匹配的智能体。")).toBeInTheDocument();
  });
});
