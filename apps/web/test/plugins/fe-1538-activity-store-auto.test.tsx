// #1538 [automapal-orcie-frontend] (docs/design/plugin-store.md §5.2): an update the server made under the Automatic updates switch
// is audited as plugin.updated "<id> <version> verified store auto". A plugin's Activity reads it "Updated automatically from the
// store", in en and zh-CN; any other plugin.updated line (an owner's update, a store install's held update) still reads "Updated".
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { setLocale, t } from "../../src/i18n";
import type { PluginAuditLine } from "../../src/api";
import { PluginActivity, pluginLineWords } from "../../src/PluginActivity";

afterEach(() => { cleanup(); act(() => setLocale("en")); });

const at = new Date(Date.now() - 60_000).toISOString();
const LINES: PluginAuditLine[] = [
  { at, kind: "plugin.updated", detail: "weather 1.2.1 verified store auto" },
  { at, kind: "plugin.updated", detail: "weather 1.2.0 verified store" },
  { at, kind: "plugin.updated", detail: "weather 1.1.0 verified" },
];

describe("#1538 an automatic store update reads in its own words", () => {
  for (const [locale, auto, plain] of [["en", "Updated automatically from the store", "Updated"], ["zh-CN", "已从商店自动更新", "已更新"]] as const) {
    it(`${locale}: in pluginLineWords`, () => {
      const tr = (k: Parameters<typeof t>[0]) => t(k, undefined, locale);
      expect(pluginLineWords("plugin.updated", "weather 1.2.1 verified store auto", tr)).toBe(auto);
      for (const d of ["weather 1.2.0 verified store", "weather 1.2.1 verified", "weather 1.2.1 verified held store auto", "weather 1.2.1 unverified store auto", "weather store auto", ""]) {
        expect(pluginLineWords("plugin.updated", d, tr), d).toBe(plain);
      }
      // Only plugin.updated changes its words; other kinds keep theirs whatever the detail says.
      expect(pluginLineWords("plugin.installed", "weather 1.2.1 verified store auto", tr)).toBe(t("plugins.kind.installed", undefined, locale));
    });
    it(`${locale}: in a plugin's Activity, with the raw kind and detail kept`, async () => {
      act(() => setLocale(locale));
      render(<PluginActivity api={{ pluginAudit: vi.fn(async () => LINES) }} pluginId="weather" />);
      fireEvent.click(screen.getByTestId("plugins-activity"));
      const items = within(await screen.findByTestId("plugins-activity-list")).getAllByTestId("plugins-activity-line");
      const kinds = items.map((li) => li.querySelector(".plugin-activity-kind")!);
      expect(kinds.map((k) => k.textContent)).toEqual([auto, plain, plain]);
      expect(kinds.every((k) => k.getAttribute("data-kind") === "plugin.updated")).toBe(true);
      expect(items[0]!.querySelector(".plugin-activity-detail")!.textContent).toBe("weather 1.2.1 verified store auto");
    });
  }
});
