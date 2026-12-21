// #454: the model that actually ran, and the flag when it is not the set one (Usage table; parse; both languages).
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { RanModel, ranModelOf, UsageSection } from "../src/UsageSection";
import { usageReportOf, type UsageReport } from "../src/api";

describe("#454 ran model", () => {
  it("parses ranModel strictly", () => {
    const r = usageReportOf({ agents: [{ key: "a", name: "A", ranModel: "gpt-x", ranProviderId: "p1", ranDiffers: true }, { key: "b", name: "B", ranModel: "<b>", ranProviderId: "p" }, { key: "c", name: "C", ranProviderId: "p" }] }, "7d");
    expect(r.agents[0]).toMatchObject({ ranModel: "gpt-x", ranProviderId: "p1", ranDiffers: true });
    expect(r.agents[1]?.ranModel).toBeUndefined();
    expect(r.agents[2]?.ranModel).toBeUndefined();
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
    expect(screen.getByTestId("t")).toHaveTextContent("Ran m-ran");
    expect(screen.getByTestId("t-differs")).toHaveTextContent("not the set model (m-set)");
    rerender(<RanModel line={{ ranModel: "m-set" }} set="m-set" testId="t" />);
    expect(screen.queryByTestId("t-differs")).toBeNull();
    rerender(<RanModel line={{}} set="m-set" testId="t" />);
    expect(screen.queryByTestId("t")).toBeNull();
  });
  it("shows it in the Usage agents table", async () => {
    const rep: UsageReport = { range: "today", since: "2026-12-14", pricesDate: "2026-12-14", people: [], pairs: [], agents: [{ key: "ada", name: "Ada", turns: 1, inputTokens: 1, cacheWriteTokens: 0, cacheReadTokens: 0, outputTokens: 1, legacyTokens: 2, pricedTokens: 2, estTurns: 0, ranModel: "m-ran", ranDiffers: true }] };
    render(<UsageSection api={{ usage: vi.fn(async () => rep) } as never} onSignedOut={() => undefined} setModels={new Map([["ada", "m-set"]])} />);
    expect(await screen.findByTestId("usage-agents-ran")).toHaveTextContent("Ran m-ran");
    expect(screen.getByTestId("usage-agents-ran-differs")).toBeInTheDocument();
  });
});
