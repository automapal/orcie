// #226 [automapal-orcie-frontend]: Settings → Docker VM and Settings → Usage, in English and Chinese. Focus lands on a control
// or a status line after every action (Escape included), a turned-off Resize says why, and ids come from useId.
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { VmSection } from "../../src/VmSection";
import { UsageSection } from "../../src/UsageSection";
import type { Api, UsageReport } from "../../src/api";
import type { VmDetail, VmStatus } from "../../src/contract";
import { setLocale, t } from "../../src/i18n";

const detail: VmDetail = {
  host: { cpus: 10, memGiB: 32 },
  vm: { cpus: 4, memGiB: 8, diskGiB: 100, memUsedGiB: 5, diskUsedGiB: 50 },
  defaults: { cpus: 4, memGiB: 12, diskGiB: 200 },
  recommendedMax: { cpus: 8, memGiB: 24, diskGiB: 400 },
  agentsCeiling: { cpus: 12, memGiB: 20 },
  alsoStops: [], others: [], browsers: 0, suggestedMemGiB: 0,
} as VmDetail;
const vm = (o: Partial<VmStatus> = {}): VmStatus => ({ runtime: "colima", state: "ok", warnings: [], diskFreeGiB: 50, detail, ...o });

const report: UsageReport = {
  range: "today", since: "2026-12-14", pricesDate: "2026-12-14",
  people: [{ key: "p_mia", name: "Mia", turns: 3, inputTokens: 10, cacheWriteTokens: 0, cacheReadTokens: 0, outputTokens: 10, legacyTokens: 20, pricedTokens: 20, estTurns: 0, costUsd: 0.1 }],
  agents: [{ key: "ada", name: "Ada", turns: 3, inputTokens: 10, cacheWriteTokens: 0, cacheReadTokens: 0, outputTokens: 10, legacyTokens: 20, pricedTokens: 20, estTurns: 0, costUsd: 0.1 }],
  pairs: [{ person: "p_mia", agent: "ada", turns: 3, inputTokens: 10, cacheWriteTokens: 0, cacheReadTokens: 0, outputTokens: 10, legacyTokens: 20, pricedTokens: 20, estTurns: 0, costUsd: 0.1 }],
};

const focused = () => (document.activeElement as HTMLElement | null)?.dataset.testid;
const press = (el: HTMLElement) => { el.focus(); fireEvent.click(el); };
const escape = () => fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
const described = (el: HTMLElement) => (el.getAttribute("aria-describedby") ?? "").split(" ").filter(Boolean).map((i) => document.getElementById(i)?.textContent ?? "").join(" ");

afterEach(() => { act(() => setLocale("en")); localStorage.clear(); });

describe.each(["en", "zh-CN"] as const)("#226 Docker VM (%s)", (lang) => {
  it("a turned-off Resize says why; Resize → Cancel, Escape → Resize; the dialog is described by useId ids", async () => {
    act(() => setLocale(lang));
    render(<VmSection api={{ vmStatus: vi.fn(async () => vm()), vmResize: vi.fn() } as unknown as Api} onSignedOut={() => undefined} pollMs={0} />);
    const resize = await screen.findByTestId("vm-resize");
    expect(resize).toHaveAttribute("aria-disabled", "true");
    expect(described(resize)).toBe(t("settings.vm.resizeWhy.same"));
    fireEvent.click(screen.getByTestId("vm-cpus-more"));
    expect(resize.getAttribute("aria-describedby")).toBeNull();
    press(resize);
    const dialog = screen.getByTestId("vm-confirm");
    expect(described(dialog)).toContain(t("settings.vm.confirm"));
    expect(described(dialog)).toContain(t("settings.vm.nothingElse"));
    expect(dialog.getAttribute("aria-describedby")).not.toContain("vm-confirm-text");
    await waitFor(() => expect(focused()).toBe("vm-resize-cancel"));
    escape();
    expect(screen.queryByTestId("vm-confirm")).toBeNull();
    await waitFor(() => expect(focused()).toBe("vm-resize"));
  });

  it("after a resize, focus follows the restart line and then the result note; Resize says to wait meanwhile", async () => {
    act(() => setLocale(lang));
    // The VM stays "restarting" until the test lets it come back with the new size.
    let phase = 0;
    const api = { vmStatus: vi.fn(async () => phase === 0 ? vm() : phase === 1 ? vm({ state: "restarting" }) : vm({ detail: { ...detail, vm: { ...detail.vm, cpus: 5 } } })),
      vmResize: vi.fn(async () => { phase = 1; return { restartAt: "x", alsoStops: [] }; }) };
    render(<VmSection api={api as unknown as Api} onSignedOut={() => undefined} pollMs={10} />);
    press(await screen.findByTestId("vm-cpus-more"));
    press(screen.getByTestId("vm-resize"));
    press(screen.getByTestId("vm-resize-now"));
    await waitFor(() => expect(focused()).toBe("vm-restarting"));
    expect(described(screen.getByTestId("vm-resize"))).toBe(t("settings.vm.resizeWhy.restarting"));
    phase = 2;
    await waitFor(() => expect(screen.getByTestId("vm-note")).toHaveTextContent(t("settings.vm.done")));
    await waitFor(() => expect(focused()).toBe("vm-note"));
  });

  it("Check again (a resize gone slow) lands on the restart line, not the page", async () => {
    act(() => setLocale(lang));
    let i = 0;
    const states = [vm(), vm({ state: "restarting" })];
    const api = { vmStatus: vi.fn(async () => states[Math.min(i++, 1)]!), vmResize: vi.fn(async () => ({ restartAt: "x", alsoStops: [] })) };
    render(<VmSection api={api as unknown as Api} onSignedOut={() => undefined} pollMs={10} slowMs={0} />);
    press(await screen.findByTestId("vm-cpus-more"));
    press(screen.getByTestId("vm-resize"));
    press(screen.getByTestId("vm-resize-now"));
    const retry = await screen.findByTestId("vm-retry");
    expect(retry).toHaveTextContent(t("settings.vm.checkAgain"));
    press(retry);
    await waitFor(() => expect(focused()).toBe("vm-restarting"));
  });
});

describe.each(["en", "zh-CN"] as const)("#226 Usage (%s)", (lang) => {
  it("Escape on an open row closes it and keeps focus; the tables and headers use useId ids", async () => {
    act(() => setLocale(lang));
    render(<UsageSection api={{ usage: vi.fn(async () => report) } as unknown as Api} onSignedOut={() => undefined} />);
    const open = (await screen.findAllByTestId("usage-people-open"))[0]!;
    press(open);
    expect(open).toHaveAttribute("aria-expanded", "true");
    escape();
    expect(open).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByTestId("usage-people-detail")).toBeNull();
    expect(document.activeElement).toBe(open);
    const table = screen.getByTestId("usage-people");
    expect(document.getElementById(table.getAttribute("aria-labelledby")!)).toHaveTextContent(t("settings.usage.byPerson"));
    const th = screen.getAllByRole("columnheader", { name: t("settings.usage.legacy") })[0]!;
    expect(described(th)).toBe(t("settings.usage.formula"));
    expect(document.getElementById("usage-formulas")).toBeNull();
  });

  it("a failed load offers Retry, and Retry hands focus to the chosen range", async () => {
    act(() => setLocale(lang));
    const usage = vi.fn().mockRejectedValueOnce(new Error("down")).mockResolvedValue(report);
    render(<UsageSection api={{ usage } as unknown as Api} onSignedOut={() => undefined} />);
    const retry = await screen.findByTestId("usage-retry");
    expect(retry).toHaveTextContent(t("common.retry"));
    press(retry);
    await screen.findAllByTestId("usage-people-row");
    expect(usage).toHaveBeenCalledTimes(2);
    await waitFor(() => expect(focused()).toBe("usage-range-today"));
  });
});
