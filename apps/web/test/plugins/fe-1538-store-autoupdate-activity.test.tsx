// #1538 [automapal-orcie-frontend] (docs/design/plugin-store.md §5.2): the audit kind plugin.store.auto_update, written when the owner
// turns the plugin store's Automatic updates switch on or off, reads in words in en and zh-CN: in the workspace Audit log (where
// the line shows, since its detail "on by …" names no plugin) and in a plugin's Activity (so the raw kind never shows there either).
import { act } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { setLocale, t } from "../../src/i18n";
import { auditWords } from "../../src/AuditPage";
import { pluginKindWords } from "../../src/PluginActivity";

afterEach(() => { act(() => setLocale("en")); });

describe("#1538 plugin.store.auto_update has words", () => {
  it("in the workspace Audit log, in English and 简体中文", () => {
    expect(auditWords("plugin.store.auto_update")).toBe("Automatic plugin updates switched on or off");
    act(() => setLocale("zh-CN"));
    expect(auditWords("plugin.store.auto_update")).toBe("插件自动更新已开启或关闭");
  });
  it("in a plugin's Activity, in English and 简体中文", () => {
    expect(pluginKindWords("plugin.store.auto_update", (x) => t(x))).toBe("Automatic updates switched on or off");
    expect(pluginKindWords("plugin.store.auto_update", (x) => t(x, undefined, "zh-CN"))).toBe("自动更新已开启或关闭");
  });
  it("leaves a near-miss kind as it is", () => {
    expect(auditWords("plugin.store.auto_updated")).toBe("plugin.store.auto_updated");
    expect(pluginKindWords("plugin.store", (x) => t(x))).toBe("plugin.store");
  });
});
