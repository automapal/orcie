// D140 (#189): the model picker's filter in 简体中文. English stays word for word; model ids and names are never translated.
// The guard in d140-i18n.test.tsx (CONVERTED) fails on new hard-coded words. Author: automapal-orcie-fe-3.
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { LONG_MODEL_LIST, ModelSelect } from "../../src/ModelSelect";
import { setLocale } from "../../src/i18n";

afterEach(() => { act(() => setLocale("en")); localStorage.clear(); });
const options = Array.from({ length: LONG_MODEL_LIST }, (_, i) => ({ value: `m-${i}`, label: i < 3 ? `Sonnet ${i}` : `Haiku ${i}` }));
const pick = () => render(<ModelSelect testId="model" value="m-0" options={options} onChange={() => undefined} caption="Model" className="f" />);

describe("D140 model picker in zh-CN", () => {
  it("the filter box and the match line are in Chinese; model names stay", () => {
    act(() => setLocale("zh-CN"));
    pick();
    expect(screen.getByTestId("model-filter")).toHaveAttribute("placeholder", "筛选 12 个模型");
    expect(screen.getByTestId("model-filter")).toHaveAttribute("aria-label", "筛选这 12 个模型");
    fireEvent.change(screen.getByTestId("model-filter"), { target: { value: "sonnet" } });
    expect(screen.getByTestId("model-matches")).toHaveTextContent("还有 2 个模型匹配。");
    expect(screen.getByRole("option", { name: "Sonnet 1" })).toBeInTheDocument();
    fireEvent.change(screen.getByTestId("model-filter"), { target: { value: "zzz" } });
    expect(screen.getByTestId("model-matches")).toHaveTextContent("没有其他匹配的模型。");
  });
  it("English is unchanged, word for word", () => {
    pick();
    expect(screen.getByTestId("model-filter")).toHaveAttribute("placeholder", "Filter 12 models");
    fireEvent.change(screen.getByTestId("model-filter"), { target: { value: "sonnet 1" } });
    expect(screen.getByTestId("model-matches").textContent).toBe("1 other model matches.");
    fireEvent.change(screen.getByTestId("model-filter"), { target: { value: "sonnet" } });
    expect(screen.getByTestId("model-matches").textContent).toBe("2 other models match.");
  });
});
