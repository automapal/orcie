// [automapal-orcie-fe-4]: two copy fixes from the 1574 Browse walk. The MCP list's empty line sits right above the store
// plugins, so it names MCP servers rather than "plugins". The zh-CN "checked" time has no space between 于 and the time.
import { describe, expect, it } from "vitest";
import en from "../../src/i18n/en.json";
import zh from "../../src/i18n/zh-CN.json";

describe("1574 walk copy", () => {
  it("the MCP list's empty line names MCP servers, not plugins", () => {
    expect(en["connectors.settings.none"]).toMatch(/^No MCP servers connected yet\./);
    expect(en["connectors.settings.none"]).not.toMatch(/plugins/i);
    expect(zh["connectors.settings.none"]).toMatch(/^还没有连接 MCP 服务器。/);
    expect(zh["connectors.settings.none"]).not.toContain("插件");
  });

  it("zh-CN puts no space between 检查于 and the time", () => {
    expect(zh["plugins.store.checked"]).toBe("检查于{when}。");
    expect(zh["plugins.store.checked"].replace("{when}", "刚刚")).toBe("检查于刚刚。");
  });
});
