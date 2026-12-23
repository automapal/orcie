import { describe, expect, it } from "vitest";
import { activityToolIcon, activityToolName, bareTool } from "../../src/activityText";
import { setLocale } from "../../src/i18n";

describe("transcript-style activity labels", () => {
  it("names the DSH built-ins the way the transcript reads (Bash, Read, Edit...) and strips MCP prefixes", () => {
    expect(activityToolName("bash")).toBe("Bash");
    expect(activityToolName("read")).toBe("Read");
    expect(activityToolName("apply_patch")).toBe("Apply patch");
    expect(activityToolName("read_image")).toBe("Read image");
    expect(activityToolName("mcp__orcie__remember")).toBe("remember");
    expect(activityToolName("read_room")).toBe("read_room");
    expect(activityToolName("WebSearch")).toBe("WebSearch");
    expect(bareTool("mcp__browser__browser_navigate")).toBe("browser_navigate");
  });

  it("#576: zh-CN names the multi-word steps in Chinese and keeps the one-word built-ins", () => {
    setLocale("zh-CN", { keep: false });
    try {
      expect(activityToolName("apply_patch")).toBe("应用补丁");
      expect(activityToolName("read_image")).toBe("读取图片");
      expect(activityToolName("web_search")).toBe("网页搜索");
      expect(activityToolName("web_fetch")).toBe("抓取网页");
      expect(activityToolName("bash")).toBe("Bash");
    } finally { setLocale("en", { keep: false }); }
  });

  it("gives a step its small icon by what it does", () => {
    expect(activityToolIcon("Think")).toBe("think");
    expect(activityToolIcon("bash")).toBe("terminal");
    expect(activityToolIcon("read")).toBe("file");
    expect(activityToolIcon("edit")).toBe("pencil");
    expect(activityToolIcon("grep")).toBe("search");
    expect(activityToolIcon("browser_navigate")).toBe("browser");
    expect(activityToolIcon("remember")).toBe("tool");
  });
});
