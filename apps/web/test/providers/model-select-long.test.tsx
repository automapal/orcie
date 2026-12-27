import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { useState } from "react";
import { ModelSelect, matchesModel, LONG_MODEL_LIST, type ModelOption } from "../../src/ModelSelect";

const many: ModelOption[] = Array.from({ length: 40 }, (_, i) => ({ value: i % 2 ? `gpt-5.${i}` : `o${i}-mini`, label: i % 2 ? `gpt-5.${i}` : `o${i}-mini` }));

function Harness({ options, start, onPick }: { options: ModelOption[]; start: string; onPick?: (v: string) => void }) {
  const [v, setV] = useState(start);
  return <ModelSelect className="x" caption="Model" testId="m" value={v} options={options} onChange={(n) => { setV(n); onPick?.(n); }} />;
}

const shown = () => Array.from((screen.getByTestId("m") as HTMLSelectElement).options).map((o) => o.value);

describe("model picker with a long account list", () => {
  it("a short list is just the select, with no filter box", () => {
    render(<Harness options={many.slice(0, LONG_MODEL_LIST - 1)} start="o0-mini" />);
    expect(screen.queryByTestId("m-filter")).toBeNull();
    expect(shown()).toHaveLength(LONG_MODEL_LIST - 1);
  });

  it("the caption labels the select, not the filter box", () => {
    render(<Harness options={many} start="o0-mini" />);
    expect(screen.getByLabelText("Model")).toBe(screen.getByTestId("m"));
    expect(screen.getByTestId("m-filter")).toHaveAttribute("placeholder", "Filter 40 models");
  });

  it("filtering narrows the list but keeps the chosen model, so the pick does not change", () => {
    const onPick = vi.fn();
    render(<Harness options={many} start="o0-mini" onPick={onPick} />);
    fireEvent.change(screen.getByTestId("m-filter"), { target: { value: "GPT 5.1" } });
    expect(shown()).toEqual(["o0-mini", "gpt-5.1", "gpt-5.11", "gpt-5.13", "gpt-5.15", "gpt-5.17", "gpt-5.19"]);
    expect((screen.getByTestId("m") as HTMLSelectElement).value).toBe("o0-mini");
    expect(screen.getByTestId("m-matches")).toHaveTextContent("6 other models match.");
    expect(onPick).not.toHaveBeenCalled();
    fireEvent.change(screen.getByTestId("m"), { target: { value: "gpt-5.13" } });
    expect(onPick).toHaveBeenCalledWith("gpt-5.13");
  });

  it("says so when nothing else matches, and clearing the filter brings every model back", () => {
    render(<Harness options={many} start="gpt-5.3" />);
    fireEvent.change(screen.getByTestId("m-filter"), { target: { value: "claude" } });
    expect(shown()).toEqual(["gpt-5.3"]);
    expect(screen.getByTestId("m-matches")).toHaveTextContent("No other model matches.");
    fireEvent.change(screen.getByTestId("m-filter"), { target: { value: "" } });
    expect(shown()).toHaveLength(40);
    // The status line stays (empty), so the next count typed is still read out.
    expect(screen.getByTestId("m-matches")).toBeEmptyDOMElement();
  });

  it("matches every typed word in the id or the shown words, ignoring case", () => {
    const o = { value: "gpt-5.5", label: "GPT-5.5 (recommended)" };
    expect(matchesModel(o, "gpt recommended")).toBe(true);
    expect(matchesModel(o, "GPT-5.5")).toBe(true);
    expect(matchesModel(o, "mini")).toBe(false);
  });
});

describe("a long provider list from the server", () => {
  it("keeps every model of an account that lists dozens, drops repeats and bad names", async () => {
    const { Api } = await import("../../src/api");
    const ids = Array.from({ length: 60 }, (_, i) => `gpt-model-${i}`);
    const api = new Api();
    vi.spyOn(api as unknown as { call: () => Promise<unknown> }, "call").mockResolvedValue({
      providers: [{ id: "openai", name: "OpenAI", signedIn: true, models: [...ids, "gpt-model-3", "bad name", 7], defaultModel: "gpt-model-5" }],
    });
    const [p] = await api.modelsByProvider();
    expect(p!.models).toEqual(ids);
    expect(p!.defaultModel).toBe("gpt-model-5");
  });
});
