// #278 [automapal-orcie-frontend]: Settings → Usage and the browser's Downloads, read by a screen reader, in English and Chinese.
// Usage: a finished load (after a range change too) is said in a status, since the loading line just disappears; each name
// button says what it opens and controls the rows it shows. Downloads: the view is a region named by its heading, the file list
// is named, the Delete question names its buttons' group, the cap field is described by its note, a refused cap marks and
// focuses the field and is tied to it, and a saved cap and a finished Clear are said in a status.
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { UsageSection } from "../../src/UsageSection";
import { DownloadsSection } from "../../src/browser/DownloadsSection";
import type { UsageReport } from "../../src/api";
import { setLocale, t as tr, type TKey } from "../../src/i18n";

afterEach(() => { act(() => setLocale("en")); document.body.innerHTML = ""; });
const described = (el: HTMLElement) => (el.getAttribute("aria-describedby") ?? "").split(" ").filter(Boolean).map((id) => document.getElementById(id)?.textContent ?? "").join(" ");

const line = { inputTokens: 10, cacheWriteTokens: 0, cacheReadTokens: 0, outputTokens: 10, legacyTokens: 20, pricedTokens: 20, estTurns: 0, included: true };
const report: UsageReport = {
  range: "today", since: "2026-12-14", pricesDate: "2026-12-14",
  people: [{ key: "p mia", name: "Mia", turns: 1, ...line }],
  agents: [{ key: "ada", name: "Ada", turns: 1, ...line }, { key: "bo", name: "Bo", turns: 1, ...line }],
  pairs: [{ person: "p mia", agent: "ada", turns: 1, ...line }, { person: "p mia", agent: "bo", turns: 1, ...line }],
};
const FILES = [{ name: "a.pdf", size: 2048, savedAt: "2026-12-14T10:00:00Z" }];

describe.each(["en", "zh-CN"] as const)("%s", (lang) => {
  const t = (k: string, v?: Record<string, string>) => tr(k as TKey, v, lang);

  describe("Usage", () => {
    it("says what a finished load holds, also after a range change (and when it is empty)", async () => {
      act(() => setLocale(lang));
      const usage = vi.fn(async (r: string) => r === "7d" ? { ...report, range: "7d" as const, people: [], agents: [], pairs: [] } : report);
      render(<UsageSection api={{ usage } as never} onSignedOut={() => undefined} />);
      const said = screen.getByTestId("usage-result");
      expect(said).toHaveAttribute("role", "status");
      await waitFor(() => expect(said).toHaveTextContent(t("settings.usage.shown", { range: t("settings.usage.range.today"), people: "1", agents: "2" })));
      fireEvent.click(screen.getByTestId("usage-range-7d"));
      expect(screen.getByTestId("usage-result")).toBe(said); // the same region, so the change is read
      await waitFor(() => expect(said).toHaveTextContent(t("settings.usage.empty")));
    });

    it("a name button keeps its visible name, says what it opens, and controls the rows it shows", async () => {
      act(() => setLocale(lang));
      render(<UsageSection api={{ usage: vi.fn(async () => report) } as never} onSignedOut={() => undefined} />);
      const open = (await screen.findAllByTestId("usage-people-open"))[0]!;
      expect(open).toHaveAccessibleName("Mia");
      expect(open).toHaveAccessibleDescription(t("settings.usage.openPerson"));
      expect(screen.getAllByTestId("usage-agents-open")[0]).toHaveAccessibleDescription(t("settings.usage.openAgent"));
      expect(open).not.toHaveAttribute("aria-controls");
      fireEvent.click(open);
      const controls = (open.getAttribute("aria-controls") ?? "").split(" ");
      const rows = [...screen.getAllByTestId("usage-people-detail"), ...screen.getAllByTestId("usage-people-buckets")];
      expect(controls).toHaveLength(4);
      expect(controls.map((id) => document.getElementById(id))).toEqual(expect.arrayContaining(rows));
    });
  });

  describe("Downloads", () => {
    const api = (o: { setCap?: (n: number) => Promise<number> } = {}) => ({
      browserDownloads: vi.fn(async () => ({ files: [...FILES], maxMb: 100 })),
      browserClearDownloads: vi.fn(async () => undefined),
      setBrowserDownloadCap: vi.fn(o.setCap ?? (async (n: number) => n)),
    });

    it("is a region named by its heading; the list is named; the Delete question names its group; Clear is said", async () => {
      act(() => setLocale(lang));
      const a = api();
      render(<DownloadsSection api={a} agentId="a_1" agentName="Ada" onSignedOut={() => undefined} />);
      const region = await screen.findByRole("region", { name: t("browser.dl.title") });
      expect(region).toBe(screen.getByTestId("downloads"));
      expect(within(region).getByRole("list", { name: t("browser.dl.files") })).toBe(screen.getByTestId("downloads-list"));
      fireEvent.click(screen.getByTestId("downloads-clear"));
      const group = screen.getByRole("group", { name: t("browser.dl.clearAsk", { count: "1", name: "Ada" }) });
      expect(within(group).getByTestId("downloads-clear-now")).toBeInTheDocument();
      expect(within(group).getByTestId("downloads-clear-cancel")).toBeInTheDocument();
      fireEvent.click(screen.getByTestId("downloads-clear-now"));
      await waitFor(() => expect(screen.getByTestId("downloads-said")).toHaveTextContent(t("browser.dl.cleared")));
      expect(screen.getByTestId("downloads-said")).toHaveAttribute("role", "status");
    });

    it("the cap field reads its note; a refused cap marks and focuses it and is tied to it; a saved cap is said", async () => {
      act(() => setLocale(lang));
      const a = api();
      render(<DownloadsSection api={a} agentId="a_1" agentName="Ada" onSignedOut={() => undefined} />);
      const cap = await screen.findByTestId("downloads-cap");
      expect(cap).toHaveAccessibleName(t("browser.dl.cap"));
      expect(described(cap)).toBe(t("browser.dl.capNote"));
      expect(cap).not.toHaveAttribute("aria-invalid");

      fireEvent.change(cap, { target: { value: "0" } });
      const save = screen.getByTestId("downloads-cap-save");
      save.focus();
      fireEvent.click(save);
      const error = await screen.findByRole("alert");
      expect(a.setBrowserDownloadCap).not.toHaveBeenCalled();
      expect(cap).toHaveAttribute("aria-invalid", "true");
      expect(described(cap)).toContain(error.textContent!);
      expect(described(cap)).toContain(t("browser.dl.capNote"));
      await waitFor(() => expect(cap).toHaveFocus());

      fireEvent.change(cap, { target: { value: "40" } });
      expect(cap).not.toHaveAttribute("aria-invalid");
      fireEvent.click(save);
      await waitFor(() => expect(screen.getByTestId("downloads-said")).toHaveTextContent(t("browser.dl.capSaved", { mb: "40" })));
      expect(screen.queryByRole("alert")).toBeNull();
      expect(described(cap)).toBe(t("browser.dl.capNote"));
    });

    // #278 nit [automapal-orcie-frontend]: no aria-describedby points at an id that isn't rendered, full or compact (refused too).
    it.each([false, true])("every described-by id is on screen (compact: %s)", async (compact) => {
      act(() => setLocale(lang));
      const a = api({ setCap: async () => { throw new Error("no"); } });
      const { container } = render(<DownloadsSection api={a} agentId="a_1" agentName="Ada" onSignedOut={() => undefined} compact={compact} />);
      await screen.findByTestId("downloads-list");
      const dangling = () => [...container.querySelectorAll("[aria-describedby]")].flatMap((el) =>
        el.getAttribute("aria-describedby")!.split(" ").filter((id) => id && !document.getElementById(id)));
      expect(dangling()).toEqual([]);
      if (compact) { expect(screen.queryByTestId("downloads-cap")).toBeNull(); return; }
      fireEvent.change(screen.getByTestId("downloads-cap"), { target: { value: "0" } });
      fireEvent.click(screen.getByTestId("downloads-cap-save"));
      await screen.findByRole("alert");
      expect(dangling()).toEqual([]);
    });
  });
});
