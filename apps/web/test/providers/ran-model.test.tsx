// #454: the model that actually ran, and the flag when it is not the set one (Usage table; parse; both languages).
import { render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { RanModel, ranModelOf, UsageSection } from "../../src/UsageSection";
import { usageReportOf, type UsageReport } from "../../src/api";

describe("#454 ran model", () => {
  it("parses ranModel strictly", () => {
    const tokens = { inputTokens: 3, cacheWriteTokens: 1, cacheReadTokens: 10, outputTokens: 2, legacyTokens: 6, pricedTokens: 7 };
    const r = usageReportOf({ people: [{ key: "p", name: "P", models: [{ model: "m", providerId: "p1", tokens }] }], agents: [
      { key: "a", name: "A", ranModel: "gpt-x", ranProviderId: "p1", ranDiffers: true, ranMismatch24h: true,
        models: [{ model: "gpt-x", providerId: "p1", tokens }, { model: "<bad>", providerId: "p1", tokens }, { model: "bad-tokens", tokens: "no" }] },
      { key: "b", name: "B", ranModel: "<b>", ranProviderId: "p" },
      { key: "c", name: "C", ranProviderId: "p", ranMismatch24h: false },
    ] }, "7d");
    expect(r.agents[0]).toMatchObject({ ranModel: "gpt-x", ranProviderId: "p1", ranDiffers: true });
    expect(r.agents[0]).toMatchObject({ ranMismatch24h: true, models: [{ model: "gpt-x", providerId: "p1", tokens }] });
    expect(r.agents[1]?.ranModel).toBeUndefined();
    expect(r.agents[1]?.models).toBeUndefined();
    expect(r.agents[2]?.ranModel).toBeUndefined();
    expect(r.agents[2]?.ranMismatch24h).toBe(false);
    expect(r.people[0]?.models).toBeUndefined();
  });
  it("differs only when the set model is known and other", () => {
    expect(ranModelOf({ ranModel: "a" }, "a")).toEqual({ ran: "a", differs: false });
    expect(ranModelOf({ ranModel: "a", ranDiffers: true }, "b")).toEqual({ ran: "a", differs: true });
    expect(ranModelOf({ ranModel: "a", ranDiffers: true }, undefined)?.differs).toBe(false);
    expect(ranModelOf({ ranModel: "a" }, "b")?.differs).toBe(false); // the server's verdict, not a string compare
    expect(ranModelOf({}, "b")).toBeUndefined();
  });
  it("renders the flag, and nothing when nothing ran", () => {
    const { rerender } = render(<RanModel line={{ ranModel: "m-ran", ranDiffers: true }} set="m-set" testId="t" />);
    expect(screen.getByTestId("t")).toHaveTextContent("set to m-set, ran m-ran");
    expect(screen.getByTestId("t-differs")).toHaveTextContent("set to m-set, ran m-ran");
    rerender(<RanModel line={{ ranModel: "m-set" }} set="m-set" testId="t" />);
    expect(screen.getByTestId("t")).toHaveTextContent("Ran m-set");
    expect(screen.queryByTestId("t-differs")).toBeNull();
    rerender(<RanModel line={{}} set="m-set" testId="t" />);
    expect(screen.queryByTestId("t")).toBeNull();
  });
  it("shows it in the Usage agents table, with tokens per model that ran", async () => {
    const tokens = (pricedTokens: number) => ({ inputTokens: 1, cacheWriteTokens: 0, cacheReadTokens: 0, outputTokens: 1, legacyTokens: 2, pricedTokens });
    const rep: UsageReport = { range: "today", since: "2026-12-14", pricesDate: "2026-12-14", people: [], pairs: [], agents: [{ key: "ada", name: "Ada", turns: 1, inputTokens: 1, cacheWriteTokens: 0, cacheReadTokens: 0, outputTokens: 1, legacyTokens: 2, pricedTokens: 2, estTurns: 0, ranModel: "m-ran", ranDiffers: true,
      models: [{ model: "m-ran", providerId: "p1", tokens: tokens(1234) }, { model: "haiku", providerId: "claude", tokens: tokens(12) }] }] };
    render(<UsageSection api={{ usage: vi.fn(async () => rep) } as never} onSignedOut={() => undefined} setModels={new Map([["ada", "m-set"]])} />);
    expect(await screen.findByTestId("usage-agents-ran")).toHaveTextContent("set to m-set, ran m-ran");
    expect(screen.getByTestId("usage-agents-ran-differs")).toBeInTheDocument();
    const rows = screen.getAllByTestId("usage-agents-model");
    expect(rows.map((x) => x.getAttribute("data-model"))).toEqual(["m-ran", "haiku"]);
    expect(rows[0]).toHaveTextContent("m-ran");
    expect(within(rows[0]!).getByTestId("usage-agents-model-tokens")).toHaveTextContent("1.2k priced tokens");
    expect(within(rows[1]!).getByTestId("usage-agents-model-tokens")).toHaveTextContent("12 priced tokens");
  });
});
