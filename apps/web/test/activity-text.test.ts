import { describe, expect, it } from "vitest";
import { activityToolIcon, activityToolName, bareTool } from "../src/activityText";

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
