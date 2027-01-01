// #375 acceptance audit (Q127) [automapal-orcie-fe-2]: one test per Done-when point of issue 375 (Usage UI: the Legacy-style and
// Priced totals, the four buckets, the formula note, i18n, 320 px reflow and a11y tests), on main as it stands. A point main meets
// is a plain `it`; a gap is `it.fails` with its reason in the title. Drivers: the real UsageSection with a fake api (the
// usage-a11y.test.tsx setup), the real answer parser usageReportOf, the contract's total helpers, and, for reflow, the 640 px
// card rules in styles.css plus the 320 px e2e spec read as text (jsdom has no layout).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { usageLegacyTokens, usagePricedTokens, withUsageTotals } from "@orcie/contract";
import { UsageSection, USAGE_TEXT } from "../../src/UsageSection";
import { usageReportOf, type UsageReport } from "../../src/api";
import { setLocale } from "../../src/i18n";

const ROOT = join(__dirname, "../../../..");
const read = (p: string) => readFileSync(join(ROOT, p), "utf8");

afterEach(() => { act(() => setLocale("en")); localStorage.clear(); });

// Buckets chosen so the two totals differ: legacy = 1000 + 2000 + 500 = 3500, priced = 1000 + 500 + 1.25·2000 + 0.1·4000 = 4400.
const B = { inputTokens: 1_000, cacheWriteTokens: 2_000, cacheReadTokens: 4_000, outputTokens: 500 };
const T = withUsageTotals(B);
const report: UsageReport = {
  range: "today", since: "2026-12-14", pricesDate: "2026-12-14",
  people: [{ key: "p_mia", name: "Mia", turns: 3, ...T, estTurns: 0, costUsd: 0.1 }],
  agents: [{ key: "ada", name: "Ada", turns: 3, ...T, estTurns: 0, costUsd: 0.1 }],
  pairs: [{ person: "p_mia", agent: "ada", turns: 3, ...T, estTurns: 0, costUsd: 0.1 }],
};
async function show() {
  const usage = vi.fn(async (r: string) => ({ ...report, range: r as UsageReport["range"] }));
  render(<UsageSection api={{ usage } as never} onSignedOut={() => undefined} />);
  await screen.findAllByTestId("usage-people-row");
  return usage;
}
const cell = (row: HTMLElement, label: string) => row.querySelector(`td[data-label="${label}"]`)?.textContent;

describe("#375 acceptance audit", () => {
  it("1. both totals, Legacy-style (input + output + cache write) and Priced (+ 1.25 × cache write + 0.1 × cache read), per person and per agent, in every range", async () => {
    expect([T.legacyTokens, T.pricedTokens]).toEqual([3_500, 4_400]);
    expect(usageLegacyTokens(B)).toBe(3_500);
    expect(usagePricedTokens(B)).toBe(4_400);
    // An old server that sends no totals gets the same sums from the page's parser.
    const parsed = usageReportOf({ range: "7d", people: [{ key: "p_mia", name: "Mia", turns: 1, ...B }], agents: [], pairs: [] }, "7d");
    expect([parsed.people[0]!.legacyTokens, parsed.people[0]!.pricedTokens]).toEqual([3_500, 4_400]);
    const usage = await show();
    for (const range of ["today", "7d", "30d"] as const) {
      if (range !== "today") { fireEvent.click(screen.getByTestId(`usage-range-${range}`)); await waitFor(() => expect(usage).toHaveBeenLastCalledWith(range)); }
      for (const table of ["usage-people", "usage-agents"]) {
        const headers = within(screen.getByTestId(table)).getAllByRole("columnheader").map((h) => h.textContent);
        expect([range, table, headers]).toEqual([range, table, expect.arrayContaining([USAGE_TEXT.legacy, USAGE_TEXT.priced])]);
        const row = screen.getByTestId(`${table}-row`);
        expect([range, table, cell(row, USAGE_TEXT.legacy), cell(row, USAGE_TEXT.priced)]).toEqual([range, table, "3.5k", "4.4k"]);
      }
    }
  });

  it("2. an open detail row shows the four buckets (uncached input, cache write, cache read, output), in both the person and the agent view", async () => {
    await show();
    for (const table of ["usage-people", "usage-agents"]) {
      fireEvent.click(screen.getByTestId(`${table}-open`));
      const b = screen.getByTestId(`${table}-buckets`);
      expect(within(b).getAllByRole("term").map((d) => d.textContent)).toEqual([USAGE_TEXT.uncachedInput, USAGE_TEXT.cacheWrite, USAGE_TEXT.cacheRead, USAGE_TEXT.output]);
      expect(within(b).getAllByRole("definition").map((d) => d.textContent)).toEqual(["1k", "2k", "4k", "500"]);
      // The detail row itself still carries both totals for the pair.
      const detail = screen.getByTestId(`${table}-detail`);
      expect([cell(detail, USAGE_TEXT.legacy), cell(detail, USAGE_TEXT.priced)]).toEqual(["3.5k", "4.4k"]);
    }
  });

  it("3. a one-line note explains both formulas, and each total's header has a tooltip and is described by the note", async () => {
    await show();
    const note = screen.getByTestId("usage-formulas");
    expect(note.textContent).toBe(USAGE_TEXT.formula);
    expect(note.textContent).not.toMatch(/\n/);
    expect(note.textContent).toMatch(/1\.25[\s\S]*0\.1/);
    for (const [label, hint] of [[USAGE_TEXT.legacy, USAGE_TEXT.legacyHint], [USAGE_TEXT.priced, USAGE_TEXT.pricedHint]] as const) {
      for (const th of screen.getAllByRole("columnheader", { name: label })) {
        expect(th).toHaveAttribute("title", hint);
        expect(th.getAttribute("aria-describedby")).toBe(note.id);
      }
    }
  });

  it("4. the labels, note and buckets are in en and zh-CN: every settings.usage key #375 adds is in both catalogs, and the page renders the zh-CN words", async () => {
    const en = JSON.parse(read("apps/web/src/i18n/en.json")) as Record<string, string>;
    const zh = JSON.parse(read("apps/web/src/i18n/zh-CN.json")) as Record<string, string>;
    const keys = ["legacy", "priced", "formula", "legacyHint", "pricedHint", "uncachedInput", "cacheWrite", "cacheRead", "output"].map((k) => `settings.usage.${k}`);
    for (const k of keys) {
      expect([k, typeof en[k], typeof zh[k]]).toEqual([k, "string", "string"]);
      expect([k, zh[k] === en[k]]).toEqual([k, false]);
    }
    act(() => setLocale("zh-CN"));
    await show();
    expect(screen.getByTestId("usage-formulas")).toHaveTextContent(zh["settings.usage.formula"]!);
    expect(screen.getByTestId("usage-people")).toHaveTextContent(zh["settings.usage.legacy"]!);
    expect(screen.getByTestId("usage-people")).toHaveTextContent(zh["settings.usage.priced"]!);
    fireEvent.click(screen.getByTestId("usage-people-open"));
    expect(within(screen.getByTestId("usage-people-buckets")).getAllByRole("term").map((d) => d.textContent)).toEqual(["未缓存输入", "缓存写入", "缓存读取", "输出"]);
  });

  it("5. 320 px reflow: each cell names its column for the phone cards, the buckets wrap, and a 320 px e2e opens both detail rows with the buckets inside the viewport", async () => {
    await show();
    fireEvent.click(screen.getByTestId("usage-people-open"));
    for (const r of [...screen.getAllByTestId("usage-people-row"), screen.getByTestId("usage-people-detail")]) {
      for (const c of r.querySelectorAll("td, th")) expect(c.getAttribute("data-label")).toBeTruthy();
    }
    const css = read("apps/web/src/styles.css");
    const phone = css.slice(css.indexOf("@media (max-width: 640px) {\n  .usage-range"));
    expect(phone).toMatch(/^@media/);
    expect(phone).toMatch(/\.usage-table thead \{ display: none; \}/);
    expect(phone).toMatch(/\.usage-table td::before \{ content: attr\(data-label\)/);
    expect(phone).toMatch(/\.usage-table \.usage-buckets td \{ display: block;/);
    expect(css).toMatch(/\.usage-bucket-list \{ display: flex; flex-wrap: wrap;/);
    const e2e = read("packages/e2e/tests/usage-long-name-320.spec.ts");
    expect(e2e).toMatch(/const W = 320;/);
    for (const id of ["usage-people-buckets", "usage-agents-buckets"]) expect(e2e).toMatch(new RegExp(`insideViewport\\(page, \\[[^\\]]*"${id}"`));
    expect(e2e).toMatch(/noOverflow\(page, "by-agent detail open"\)/);
  });

  it("6. a11y: the totals' headers and cells are in named tables, the buckets are a labelled term list, the row button says what it opens, and unit a11y tests cover the section", async () => {
    await show();
    expect(screen.getAllByRole("table")).toHaveLength(2);
    const open = screen.getByTestId("usage-people-open");
    expect(open).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(open);
    expect(open).toHaveAttribute("aria-expanded", "true");
    // It controls the pair's detail row and its bucket row.
    const controls = open.getAttribute("aria-controls")!.split(" ").map((i) => document.getElementById(i)?.dataset["testid"]);
    expect(controls).toEqual(["usage-people-detail", "usage-people-buckets"]);
    const dl = screen.getByTestId("usage-people-buckets").querySelector("dl")!;
    expect(dl).toHaveAttribute("aria-label", USAGE_TEXT.buckets("Ada"));
    fireEvent.keyDown(open, { key: "Escape" });
    await waitFor(() => expect(open).toHaveAttribute("aria-expanded", "false"));
    // The a11y suites that render this section and check the #375 parts (the formula as the headers' description).
    expect(read("apps/web/test/access/a11y-226-vm-usage.test.tsx")).toMatch(/settings\.usage\.formula/);
    for (const f of ["apps/web/test/providers/usage-a11y.test.tsx", "apps/web/test/access/fe-278-usage-downloads-a11y.test.tsx"]) expect(read(f)).toMatch(/UsageSection/);
  });
});
